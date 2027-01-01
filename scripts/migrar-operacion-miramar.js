"use strict";

// Aditiva y repetible. Nunca modifica la réplica operativa de cajas de Miramar.
const fs = require("node:fs");
const net = require("node:net");
const mysql = require("mysql2/promise");
const { parsearArgumentos, obtenerEntornos, crearOpcionesConexion } = require("./migrar-webauthn-v1");

const tablas = {
  turismo_convenio_predio: `id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    predio_id INT NOT NULL, nombre VARCHAR(65) NOT NULL,
    descuento_pct DECIMAL(5,2) NOT NULL DEFAULT 0, activo TINYINT NOT NULL DEFAULT 1,
    actualizado_por INT NULL, actualizado_en DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    UNIQUE KEY uq_tcp_nombre (predio_id,nombre),
    FOREIGN KEY (predio_id) REFERENCES predio(id), CHECK (descuento_pct BETWEEN 0 AND 100)`,
  turismo_usuario_convenio: `usuario_id INT NOT NULL, convenio_id INT NOT NULL,
    activo TINYINT NOT NULL DEFAULT 1, actualizado_por INT NOT NULL,
    actualizado_en DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY(usuario_id,convenio_id), FOREIGN KEY (usuario_id) REFERENCES usuario(id),
    FOREIGN KEY (convenio_id) REFERENCES turismo_convenio_predio(id)`,
  turismo_reporte_predio: `predio_id INT NOT NULL PRIMARY KEY, correo TINYINT NOT NULL DEFAULT 0,
    notificacion TINYINT NOT NULL DEFAULT 0, frecuencia ENUM('DIARIA','SEMANAL','MENSUAL') NOT NULL DEFAULT 'SEMANAL',
    hora TINYINT UNSIGNED NOT NULL DEFAULT 8, actualizado_por INT NOT NULL,
    actualizado_en DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    FOREIGN KEY (predio_id) REFERENCES predio(id), CHECK (hora < 24)`,
  turismo_reporte_envio: `predio_id INT NOT NULL, usuario_id INT NOT NULL,
    canal ENUM('CORREO','NOTIFICACION') NOT NULL, desde DATE NOT NULL, hasta DATE NOT NULL,
    intento DATETIME NOT NULL, terminado DATETIME NULL, intentos TINYINT NOT NULL DEFAULT 1,
    PRIMARY KEY (predio_id,usuario_id,canal,desde,hasta)`,
  turismo_pase_dia: `id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, predio_id INT NOT NULL,
    huella CHAR(64) CHARACTER SET ascii NOT NULL, perfil ENUM('afiliado','convenio','particular') NOT NULL,
    documento INT NOT NULL, operador_id INT NOT NULL, vencimiento DATETIME NOT NULL,
    reserva_id INT NULL, solicitud CHAR(64) CHARACTER SET ascii NULL, UNIQUE KEY uq_tpd_huella(huella),
    INDEX idx_tpd_doc(predio_id,documento,vencimiento), INDEX idx_tpd_vto(vencimiento),
    FOREIGN KEY(predio_id) REFERENCES predio(id)`
};
const nombres = { 1: "Afiliados y grupo familiar directo", 2: "Invitados familiares", 3: "Invitados", 4: "Particulares" };
const error = mensaje => Object.assign(new Error(mensaje), { publica: true });
async function estado(db) {
  const [tablasActuales] = await db.query("SELECT TABLE_NAME AS nombre FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?)", [Object.keys(tablas)]);
  const [columnas] = await db.query("SHOW COLUMNS FROM usuario LIKE 'desafiliacion_en_proceso'");
  const [tipos] = await db.query("SELECT id,nombre FROM tipo_persona WHERE id IN (1,2,3,4)");
  const [predios] = await db.query("SELECT id FROM predio WHERE codigo='MIRAMAR'");
  await db.query("SELECT usuario_id,principal,cod_sit,afiliado FROM usuario_padron LIMIT 0");
  if (predios.length !== 1 || tipos.length !== 4) throw error("Falta Miramar o alguno de los cuatro tipos de tarifa.");
  if (columnas.length && (!/^tinyint/.test(columnas[0].Type) || columnas[0].Null !== "NO" || String(columnas[0].Default) !== "0")) {
    throw error("Existe una columna de desafiliación incompatible.");
  }
  const pendientes = Object.keys(tablas).filter(t => !tablasActuales.some(f => f.nombre === t));
  const [suteba] = pendientes.includes("turismo_convenio_predio") ? [[]] :
    await db.query("SELECT id FROM turismo_convenio_predio WHERE predio_id=? AND nombre='SUTEBA'", [predios[0].id]);
  return { predio: predios[0].id, pendientes, agregarColumna: !columnas.length,
    tipos: tipos.filter(t => t.nombre !== nombres[t.id]).map(t => t.id), agregarSuteba: !suteba.length };
}

async function migrar(db, { aplicar = false, produccion = false } = {}) {
  const antes = await estado(db);
  if (!aplicar) return antes;
  const [[{ base }]] = await db.query("SELECT DATABASE() AS base");
  const [cuentas] = await db.query("SELECT Host AS host FROM mysql.user WHERE User='miajb_runtime'");
  if (produccion && cuentas.length !== 1) throw error("Revisá la cuenta de ejecución.");
  await db.query("SET SESSION lock_wait_timeout=6");
  if (antes.agregarColumna) await db.query("ALTER TABLE usuario ADD COLUMN desafiliacion_en_proceso TINYINT(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT");
  for (const [tabla, columnas] of Object.entries(tablas)) {
    await db.query(`CREATE TABLE IF NOT EXISTS ${tabla} (${columnas}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    for (const { host } of cuentas) {
      const borrar = tabla === "turismo_pase_dia" ? ", DELETE" : "";
      await db.query(`GRANT SELECT, INSERT, UPDATE${borrar} ON ??.?? TO 'miajb_runtime'@?`, [base, tabla, host]);
    }
  }
  await db.beginTransaction();
  try {
    for (const id of antes.tipos) await db.query("UPDATE tipo_persona SET nombre=? WHERE id=?", [nombres[id], id]);
    if (antes.agregarSuteba) await db.query("INSERT INTO turismo_convenio_predio(predio_id,nombre) VALUES (?,'SUTEBA')", [antes.predio]);
    await db.commit();
  } catch (e) { await db.rollback(); throw e; }
  return estado(db);
}
async function main() {
  const o = parsearArgumentos();
  const prod = o.target === "production";
  if (o.target === "all" || (prod && !o.allowProduction)) throw error("Indicá un solo destino y --allow-production para producción.");
  if (o.apply && o.confirmacion !== "OPERACION_MIRAMAR") throw error("Revisá --check y confirmá con --apply --confirm=OPERACION_MIRAMAR.");
  const [entorno] = obtenerEntornos(o, fs.readFileSync(o.envFile, "utf8"));
  const opciones = crearOpcionesConexion(entorno.config);
  if (!prod && !["127.0.0.1","localhost","::1"].includes(opciones.host)) throw error("Se esperaba una base local.");
  const puerto = process.argv.find(a => a.startsWith("--puerto-tunel="))?.split("=")[1];
  if (puerto !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(puerto) || Number(puerto) > 65535) throw error("Puerto de túnel inválido.");
    opciones.stream = () => net.connect({ host: "127.0.0.1", port: Number(puerto) });
  }
  if (prod && (!opciones.ssl?.ca || opciones.ssl.rejectUnauthorized === false)) throw error("Configurá TLS con la CA de la base.");
  if (opciones.ssl) opciones.ssl.verifyIdentity = true;
  const db = await mysql.createConnection(opciones);
  try {
    const resultado = await migrar(db, { aplicar: o.apply, produccion: prod });
    console.log(JSON.stringify({ destino: o.target, aplicar: o.apply, ...resultado }));
  } finally { await db.end(); }
}
if (require.main === module) main().catch(e => {
  console.error(e.publica ? e.message : (e.code || "No se pudo verificar el esquema."));
  process.exitCode = 1;
});
module.exports = { estado, migrar };
