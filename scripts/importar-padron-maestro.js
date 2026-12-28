"use strict";

// Migración inicial solamente. Revisar con --check y repetir agregando
// --apply --confirm=IMPORTAR_MAESTRO --sha256=<huella de la revisión>.
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const mysql = require("mysql2/promise");
const { obtenerEntornos, crearOpcionesConexion, parsearArgumentos } = require("./migrar-webauthn-v1");
const { leerMaestro, preparar, error } = require("./padron-maestro");
const { obtenerPadron } = require("../api/services/padron-miramar");

const TABLA = `CREATE TABLE IF NOT EXISTS usuario_padron (
  legajo VARCHAR(45) NOT NULL PRIMARY KEY,
  usuario_id INT NULL,
  principal TINYINT NOT NULL,
  creado TINYINT NOT NULL,
  cod_sit VARCHAR(12) NOT NULL,
  dtal VARCHAR(12) NULL,
  fuente_afiliacion CHAR(64) CHARACTER SET ascii NULL,
  afiliado TINYINT NULL,
  revision VARCHAR(160) NULL,
  fila INT UNSIGNED NOT NULL,
  archivo_sha256 CHAR(64) CHARACTER SET ascii NOT NULL,
  origen JSON NOT NULL,
  importado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_up_usuario (usuario_id, principal),
  CONSTRAINT fk_up_usuario FOREIGN KEY (usuario_id) REFERENCES usuario(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`;

async function prepararEsquema(db, produccion) {
  await db.query(TABLA);
  const [columnas] = await db.query("SHOW COLUMNS FROM usuario_padron");
  if (!columnas.some(c => c.Field === "dtal")) {
    await db.query(`ALTER TABLE usuario_padron ADD COLUMN dtal VARCHAR(12) NULL,
      ADD COLUMN fuente_afiliacion CHAR(64) CHARACTER SET ascii NULL, ALGORITHM=INSTANT`);
  }
  if (!produccion) return;
  // El runtime sólo consulta la proyección necesaria para identificar personas.
  const [[{ base }]] = await db.query("SELECT DATABASE() AS base");
  const [cuentas] = await db.query("SELECT User,Host FROM mysql.user WHERE User='miajb_runtime'");
  if (cuentas.length !== 1) throw error("No se pudo identificar la cuenta de ejecución");
  const c = cuentas[0];
  await db.query(`GRANT SELECT (usuario_id, legajo, principal, afiliado, creado, cod_sit, dtal)
    ON ${mysql.escapeId(base)}.usuario_padron TO ${mysql.escape(c.User)}@${mysql.escape(c.Host)}`);
}

async function guardarUsuarios(db, usuarios) {
  const altas = usuarios.filter(u => u.creado);
  for (let i = 0; i < altas.length; i += 1000) {
    const lote = altas.slice(i, i + 1000);
    // Igual que el alta masiva sin bienvenida. Marcador aleatorio individual
    // sin clave válida de acceso. No hay credenciales comunes ni envíos.
    const valores = lote.map(u => [4, 4, 1, "N", u.nombre || null, u.apellido, u.documento, u.legajo,
      u.departamental_id, u.telefono, u.direccion, "N", 0, 0, 0, 0, 0,
      "!sin-acceso:" + crypto.randomBytes(24).toString("base64url")]);
    const [res] = await db.query(`INSERT INTO usuario (rol_id, tipo_persona_id, parentesco_id, es_familiar,
      nombre, apellido, documento, legajo, departamental_id, telefono, direccion, habilitado,
      area_turismo, area_coseguro, modulo_turismo, modulo_coseguro, modulo_olimpiadas, password) VALUES ?`, [valores]);
    if (res.affectedRows !== lote.length || res.warningStatus) throw error("Alta incompleta o advertencia de conversión");
    // No inferir consecutividad de AUTO_INCREMENT ni enlazar por DNI ausente.
    const [ids] = await db.query("SELECT id,legajo FROM usuario WHERE id >= ? ORDER BY id LIMIT ?",
      [res.insertId, lote.length]);
    if (ids.length !== lote.length || ids.some((u, j) => u.legajo !== lote[j].legajo)) throw error("No se pudieron reconciliar las altas");
    ids.forEach((u, j) => { lote[j].usuario_id = u.id; });
  }
}

async function guardarLegajos(db, plan, huella) {
  const filas = [];
  function agregar(registro, u, motivo) {
    filas.push([registro.legajo, u?.usuario_id ?? null, Number(u?.legajo === registro.legajo),
      Number(!!u?.creado), String(registro.original.cod_sit), registro.original.dtal ?? null, u ? u.revision : motivo,
      registro.numero, huella, JSON.stringify(registro.original)]);
  }
  for (const u of plan.usuarios) for (const f of u.registros) agregar(f, u);
  for (const f of plan.sinNombre) agregar(f, null, "sin_nombre");
  for (const f of plan.bajas) agregar(f, null, "baja_historica");
  for (let i = 0; i < filas.length; i += 1000) {
    const lote = filas.slice(i, i + 1000);
    const [r] = await db.query(`INSERT INTO usuario_padron
      (legajo, usuario_id, principal, creado, cod_sit, dtal, revision, fila, archivo_sha256, origen) VALUES ?`, [lote]);
    if (r.affectedRows !== lote.length || r.warningStatus) throw error("No se pudieron registrar todos los legajos");
  }
  const [auditoria] = await db.query(`INSERT INTO historial_usuario
    (usuario_id,tipo_operacion,tabla_afectada,campo_modificado,valor_nuevo,observaciones)
    SELECT usuario_id, 'CREATE', 'usuario', 'importacion', JSON_OBJECT('fila',fila,'origen','MAESTRO'),
      'Alta desde padrón histórico, sin acceso ni beneficios'
    FROM usuario_padron WHERE creado=1 AND principal=1 AND archivo_sha256=?`, [huella]);
  if (auditoria.affectedRows !== plan.usuarios.filter(u => u.creado).length) throw error("Auditoría incompleta");
}

async function importar(db, { filas, huella }, { aplicar = false, produccion = false } = {}) {
  const [[lock]] = await db.query("SELECT GET_LOCK('ajb:importacion-afiliados', 15) AS adquirido");
  if (!Number(lock.adquirido)) throw error("Hay otra importación de usuarios en curso");
  try {
    const [tablas] = await db.query("SHOW TABLES LIKE 'usuario_padron'");
    if (tablas.length) {
      const [anteriores] = await db.query(`SELECT archivo_sha256, COUNT(*) AS filas, COUNT(DISTINCT usuario_id) AS personas,
        COUNT(usuario_id) AS legajos, SUM(principal AND creado) AS usuarios_creados FROM usuario_padron GROUP BY archivo_sha256`);
      if (anteriores.length) {
        if (anteriores.length !== 1 || anteriores[0].archivo_sha256 !== huella || anteriores[0].filas !== filas.length) {
          throw error("Ya hay un padrón distinto o incompleto. No se modificó");
        }
        return { ya_importado: true, ...anteriores[0] };
      }
    }
    const [[rol]] = await db.query("SELECT nombre FROM rol WHERE id=4");
    if (rol?.nombre !== "invitado") throw error("Catálogo de roles incompatible");
    if (aplicar) {
      await db.query("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'");
      await db.query("SET SESSION innodb_lock_wait_timeout = 8");
      // MySQL confirma el DDL de manera implícita. Hacerlo antes de la transacción de datos.
      await prepararEsquema(db, produccion);
      await db.beginTransaction();
    }
    const [existentes] = await db.query("SELECT id,nombre,apellido,documento,legajo FROM usuario");
    const [sedes] = await db.query("SELECT id,nombre FROM departamental");
    const plan = preparar(filas, existentes, sedes);
    const altas = plan.usuarios.filter(u => u.creado);
    const resumen = { archivo_sha256: huella, filas: filas.length, legajos: filas.length - plan.sinNombre.length - plan.bajas.length,
      bajas: plan.bajas.length,
      sin_nombre: plan.sinNombre.length, personas: plan.usuarios.length, nuevos: altas.length,
      existentes: plan.usuarios.length - altas.length, sin_dni: altas.filter(u => !u.documento).length,
      revisar: plan.usuarios.filter(u => u.revision).length };
    if (!aplicar) return { simulacion: true, ...resumen };
    await guardarUsuarios(db, plan.usuarios);
    await guardarLegajos(db, plan, huella);
    const [[control]] = await db.query(`SELECT COUNT(*) AS altas, SUM(u.habilitado <> 'N' OR u.email IS NOT NULL
      OR u.modulo_turismo OR u.modulo_coseguro OR u.modulo_olimpiadas OR u.rol_id <> 4) AS con_acceso
      FROM usuario_padron p JOIN usuario u ON u.id = p.usuario_id WHERE p.creado=1 AND p.principal=1`);
    if (control.altas !== altas.length || Number(control.con_acceso)) throw error("No se verificaron los permisos de las altas");
    const padron = await obtenerPadron(db);
    const claves = new Set(padron.personas.map(f => `${f.usuario_id}:${f.legajo}`));
    if (plan.usuarios.some(u => u.registros.some(f => !claves.has(`${u.usuario_id}:${f.legajo}`)))) {
      throw error("El padrón no contiene todos los legajos");
    }
    await db.commit();
    return { aplicado: true, ...resumen, sincronizables: padron.total, version: padron.version };
  } catch (e) {
    if (aplicar) await db.rollback();
    throw e;
  } finally {
    await db.query("SELECT RELEASE_LOCK('ajb:importacion-afiliados')");
  }
}

async function main() {
  const opciones = parsearArgumentos();
  const valor = k => process.argv.find(a => a.startsWith("--" + k + "="))?.slice(k.length + 3);
  if (opciones.target === "all" || (opciones.target === "production" && !opciones.allowProduction)) {
    throw error("Indicá un destino único y --allow-production para producción");
  }
  const soloEsquema = process.argv.includes("--solo-esquema");
  if (soloEsquema && (!opciones.apply || opciones.confirmacion !== "ESQUEMA_PADRON")) {
    throw error("El esquema requiere --apply --confirm=ESQUEMA_PADRON");
  }
  if (!soloEsquema && !valor("archivo")) throw error("Falta --archivo=<ruta del maestro>");
  const maestro = soloEsquema ? null : await leerMaestro(fs.readFileSync(valor("archivo")));
  if (!soloEsquema && opciones.apply && (opciones.confirmacion !== "IMPORTAR_MAESTRO" || valor("sha256") !== maestro.huella)) {
    throw error("Revisá --check y confirmá el archivo con --confirm=IMPORTAR_MAESTRO --sha256=<huella>");
  }
  const [entorno] = obtenerEntornos(opciones, fs.readFileSync(opciones.envFile, "utf8"));
  const config = crearOpcionesConexion(entorno.config);
  const puerto = valor("puerto-tunel");
  if (puerto !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(puerto) || Number(puerto) > 65535) throw error("Puerto de túnel inválido");
    config.stream = () => net.connect({ host: "127.0.0.1", port: Number(puerto) });
  }
  if (config.ssl) config.ssl.verifyIdentity = true;
  const db = await mysql.createConnection(config);
  try {
    if (soloEsquema) {
      await prepararEsquema(db, entorno.nombre === "production");
      console.log(JSON.stringify({ entorno: entorno.nombre, esquema: true }));
      return;
    }
    console.log(JSON.stringify({ entorno: entorno.nombre, ...await importar(db, maestro,
      { aplicar: opciones.apply, produccion: entorno.nombre === "production" }) }));
  } finally { await db.end(); }
}

if (require.main === module) main().catch(e => {
  // Los errores de MySQL pueden contener valores de las filas o la sentencia.
  console.error(e.esPadron ? e.message : e.code || "No se pudo procesar el maestro");
  process.exitCode = 1;
});
module.exports = { importar, prepararEsquema };
