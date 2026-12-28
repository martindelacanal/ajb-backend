"use strict";

// Conciliación del listado completo de afiliaciones vigentes con el maestro.
// Se compara el legajo y se verifica la identidad, sin incorporar usuarios
// nuevos, reactivar cuentas ni modificar documentación, roles o permisos.
const fs = require("node:fs");
const net = require("node:net");
const mysql = require("mysql2/promise");
const { obtenerEntornos, crearOpcionesConexion, parsearArgumentos } = require("./migrar-webauthn-v1");
const { prepararEsquema } = require("./importar-padron-maestro");
const { leerMaestro, clave, error } = require("./padron-maestro");
const { sedeMiAjb, SITUACION } = require("../api/data/padron");
const { obtenerPadron } = require("../api/services/padron-miramar");

function conciliar(padron, filas, sedes) {
  const registros = new Map(padron.map(p => [p.legajo, p]));
  const incluidos = new Set();
  const departamentos = new Map(sedes.map(s => [clave(s.nombre), s.id]));
  if (!filas.length || registros.size !== padron.length) throw error("Revisá los archivos de origen");
  for (const { legajo, original, numero } of filas) {
    const p = registros.get(legajo);
    if (!p || incluidos.has(legajo)) throw error(`Legajo desconocido o duplicado en la fila ${numero}`);
    if (p.cod_sit === "4" || String(original.cod_sit) !== p.cod_sit ||
        clave(original.apeynom) !== clave(p.origen.apeynom) ||
        Number(original.nro_doc) !== Number(p.origen.nro_doc) ||
        String(original.dtal) !== String(p.origen.dtal)) {
      throw error(`La fila ${numero} requiere revisión de identidad, situación o sede`);
    }
    incluidos.add(legajo);
  }
  const grupos = new Map();
  const cambios = [];
  const resumen = { filas: filas.length, afiliados_con_ficha: 0, afiliados_sin_nombre: 0,
    afiliados_sin_sede: 0, bajas: 0, solo_bajas: 0, coexistentes: 0, nuevos_principales: 0, cambios_usuario: 0 };
  for (const p of padron) {
    if (!Object.hasOwn(SITUACION, p.cod_sit)) throw error("Código de situación desconocido");
    const afiliado = Number(incluidos.has(p.legajo));
    if (afiliado && !p.usuario_id) resumen.afiliados_sin_nombre++;
    if (afiliado && !sedeMiAjb(p.origen.dtal)) resumen.afiliados_sin_sede++;
    if (p.cod_sit === "4") resumen.bajas++;
    const r = { ...p, afiliado, dtal: String(p.origen.dtal ?? "") };
    cambios.push(r);
    if (!r.usuario_id) continue;
    if (!grupos.has(r.usuario_id)) grupos.set(r.usuario_id, []);
    grupos.get(r.usuario_id).push(r);
  }
  const usuarios = [];
  for (const grupo of grupos.values()) {
    const principal = grupo.find(p => p.principal);
    if (!principal || grupo.filter(p => p.principal).length !== 1) throw error("Falta un principal único");
    const vigentes = grupo.filter(p => p.cod_sit !== "4");
    if (!vigentes.length) { resumen.solo_bajas++; continue; }
    if (vigentes.length < grupo.length) resumen.coexistentes++;
    if (vigentes.some(p => p.afiliado)) resumen.afiliados_con_ficha++;
    // Las cuentas previas se conservan sin tocar su sede, rol o legajo.
    if (!principal.creado) continue;
    vigentes.sort((a,b) => b.afiliado - a.afiliado || b.principal - a.principal || Number(a.legajo) - Number(b.legajo));
    const nuevo = vigentes[0];
    const sede = sedeMiAjb(nuevo.dtal);
    const departamento = sede ? departamentos.get(clave(sede)) : null;
    if (sede && !departamento) throw error(`Falta la departamental ${sede} en el catálogo`);
    if (nuevo !== principal) {
      principal.principal = 0;
      nuevo.principal = 1;
      resumen.nuevos_principales++;
    }
    // Sólo corregir datos que siguen siendo los originales o ya coinciden.
    if (nuevo.legajo !== principal.legajo_actual || departamento !== principal.sede_actual) {
      const sedeInicial = String(principal.origen.dtal) === "2" ? "Provincia" : sedeMiAjb(principal.origen.dtal);
      const previa = departamentos.get(clave(sedeInicial)) || null;
      if (principal.legajo_actual !== principal.legajo || principal.sede_actual !== previa ||
          principal.habilitado !== "N" || principal.rol_id !== 4) {
        throw error(`La ficha de la fila ${principal.fila} fue modificada. Revisala antes de continuar`);
      }
      usuarios.push([principal.usuario_id, principal.legajo_actual, principal.sede_actual, nuevo.legajo, departamento]);
    }
  }
  resumen.cambios_usuario = usuarios.length;
  return { cambios, usuarios, resumen };
}

async function porLotes(db, sql, filas) {
  for (let i = 0; i < filas.length; i += 1000) {
    const [r] = await db.query(sql, [filas.slice(i, i + 1000)]);
    if (r.warningStatus) throw error("Advertencia al preparar la conciliación");
  }
}

async function actualizar(db, { filas, huella }, aplicar = false) {
  const [[lock]] = await db.query("SELECT GET_LOCK('ajb:importacion-afiliados', 15) AS adquirido");
  if (!Number(lock.adquirido)) throw error("Hay otra importación en curso");
  try {
    await db.query("SET SESSION innodb_lock_wait_timeout = 8");
    await db.query("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'");
    const [padron] = await db.query(`SELECT p.usuario_id,p.legajo,p.principal,p.creado,p.cod_sit,p.fila,
      JSON_OBJECT('nro_doc', p.origen->'$.nro_doc', 'apeynom', p.origen->'$.apeynom', 'dtal', p.origen->'$.dtal') AS origen,
      u.legajo AS legajo_actual, u.departamental_id AS sede_actual, u.habilitado,u.rol_id
      FROM usuario_padron p LEFT JOIN usuario u ON u.id=p.usuario_id`);
    const [sedes] = await db.query("SELECT id,nombre FROM departamental");
    const { cambios, usuarios, resumen } = conciliar(padron, filas, sedes);
    if (!aplicar) return { simulacion: true, huella, ...resumen };
    await db.query(`CREATE TEMPORARY TABLE tmp_afiliacion (
      legajo VARCHAR(45) PRIMARY KEY, dtal VARCHAR(12), afiliado TINYINT, principal TINYINT, usuario_id INT, cod_sit VARCHAR(12)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    await db.query(`CREATE TEMPORARY TABLE tmp_personas (
      id INT PRIMARY KEY, legajo_anterior VARCHAR(45), sede_anterior INT, legajo VARCHAR(45), sede INT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    await porLotes(db, "INSERT INTO tmp_afiliacion VALUES ?", cambios.map(p =>
      [p.legajo, p.dtal, p.afiliado, p.principal, p.usuario_id, p.cod_sit]));
    await porLotes(db, "INSERT INTO tmp_personas VALUES ?", usuarios);
    await db.beginTransaction();
    const [r] = await db.query(`UPDATE usuario u JOIN tmp_personas t ON t.id=u.id
      SET u.legajo=t.legajo, u.departamental_id=t.sede
      WHERE u.legajo=t.legajo_anterior AND (u.departamental_id <=> t.sede_anterior)
        AND u.rol_id=4 AND u.habilitado='N' AND u.usuario_familiar_id IS NULL`);
    if (r.affectedRows !== usuarios.length) throw error("Se modificaron usuarios durante la conciliación");
    await db.query(`INSERT INTO historial_usuario (usuario_id,tipo_operacion,tabla_afectada,campo_modificado,
      valor_anterior,valor_nuevo,observaciones)
      SELECT id, 'UPDATE', 'usuario', 'padron', JSON_OBJECT('legajo',legajo_anterior,'departamental_id',sede_anterior),
        JSON_OBJECT('legajo',legajo,'departamental_id',sede), 'Conciliación de legajo principal y departamental'
      FROM tmp_personas`);
    await db.query(`UPDATE usuario_padron p JOIN tmp_afiliacion t ON t.legajo=p.legajo
      SET p.dtal=t.dtal, p.afiliado=t.afiliado, p.principal=t.principal, p.fuente_afiliacion=?
      WHERE p.cod_sit=t.cod_sit AND (p.usuario_id <=> t.usuario_id)`, [huella]);
    const [[control]] = await db.query(`SELECT COUNT(*) n, SUM(p.afiliado) total
      FROM usuario_padron p JOIN tmp_afiliacion t ON t.legajo=p.legajo
      WHERE p.fuente_afiliacion=? AND p.afiliado=t.afiliado AND p.dtal=t.dtal AND p.principal=t.principal
        AND p.cod_sit=t.cod_sit AND (p.usuario_id <=> t.usuario_id)`, [huella]);
    if (Number(control.n) !== padron.length || Number(control.total) !== filas.length) throw error("No coinciden los totales de afiliación");
    const copia = await obtenerPadron(db);
    const ids = new Set(copia.personas.map(p => `${p.usuario_id}:${p.legajo}`));
    if (cambios.some(p => p.usuario_id && (ids.has(`${p.usuario_id}:${p.legajo}`) !== (p.cod_sit !== "4")))) {
      throw error("No se pudieron reconciliar los legajos publicados");
    }
    await db.commit();
    return { aplicado: true, huella, ...resumen, sincronizables: copia.total, version: copia.version };
  } catch (e) {
    if (aplicar) await db.rollback();
    throw e;
  } finally {
    if (aplicar) await db.query("DROP TEMPORARY TABLE IF EXISTS tmp_afiliacion,tmp_personas");
    await db.query("SELECT RELEASE_LOCK('ajb:importacion-afiliados')");
  }
}

async function main() {
  const o = parsearArgumentos();
  const valor = k => process.argv.find(a => a.startsWith("--" + k + "="))?.slice(k.length + 3);
  if (o.target === "all" || (o.target === "production" && !o.allowProduction)) throw error("Indicá un destino único y --allow-production para producción");
  if (!valor("archivo")) throw error("Falta el padrón completo de afiliaciones");
  const maestro = await leerMaestro(fs.readFileSync(valor("archivo")), { reducido: true });
  if (o.apply && (o.confirmacion !== "CONCILIAR_PADRON" || valor("sha256") !== maestro.huella)) {
    throw error("Revisá --check y confirmá la lista completa con --confirm=CONCILIAR_PADRON y --sha256=<huella>");
  }
  const [entorno] = obtenerEntornos(o, fs.readFileSync(o.envFile, "utf8"));
  const config = crearOpcionesConexion(entorno.config);
  const puerto = valor("puerto-tunel");
  if (puerto !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(puerto) || Number(puerto) > 65535) throw error("Puerto de túnel inválido");
    config.stream = () => net.connect({ host: "127.0.0.1", port: Number(puerto) });
  }
  if (config.ssl) config.ssl.verifyIdentity = true;
  const db = await mysql.createConnection(config);
  try {
    if (o.apply) await prepararEsquema(db, o.target === "production");
    console.log(JSON.stringify({ entorno: entorno.nombre, ...await actualizar(db, maestro, o.apply) }));
  } finally { await db.end(); }
}

if (require.main === module) main().catch(e => {
  console.error(e.esPadron ? e.message : e.code || "Error al conciliar el padrón");
  process.exitCode = 1;
});

module.exports = { conciliar, actualizar };
