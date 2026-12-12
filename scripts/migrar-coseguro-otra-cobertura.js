"use strict";

// Antes de desplegar la API. Por defecto sólo revisa develop.
// node scripts/migrar-coseguro-otra-cobertura.js --check
// node scripts/migrar-coseguro-otra-cobertura.js --apply --confirm=COSEGURO_OTRA_COBERTURA
// Para producción agregar --target=production --allow-production --puerto-tunel=<puerto>
const fs = require("node:fs");
const net = require("node:net");
const mysql = require("mysql2/promise");
const { parsearArgumentos, obtenerEntornos, crearOpcionesConexion } = require("./migrar-webauthn-v1");

async function existeColumna(db) {
  const [columnas] = await db.query("SHOW COLUMNS FROM coseguro_solicitud WHERE Field = 'importe_otra_cobertura'");
  if (!columnas.length) return false;
  const campo = columnas[0];
  if (campo.Type.toLowerCase() !== "decimal(12,2)" || campo.Null !== "NO" ||
      campo.Default == null || Number(campo.Default) !== 0) {
    throw new Error("La columna importe_otra_cobertura ya existe con una definición distinta");
  }
  return true;
}

async function migrar(db, aplicar = false) {
  if (await existeColumna(db)) return "verificada";
  if (!aplicar) return "pendiente";
  // Columna al final para que InnoDB no copie la tabla ni reescriba solicitudes históricas.
  await db.query("SET SESSION lock_wait_timeout = 10");
  await db.query(`ALTER TABLE coseguro_solicitud
    ADD COLUMN importe_otra_cobertura DECIMAL(12,2) NOT NULL DEFAULT 0
      COMMENT 'Importe del comprobante cubierto por terceros',
    ALGORITHM=INSTANT`);
  if (!await existeColumna(db)) throw new Error("No se pudo verificar importe_otra_cobertura");
  return "agregada";
}

async function main() {
  const opciones = parsearArgumentos();
  if (opciones.target === "all") throw new Error("Indicá un solo destino");
  if (opciones.target === "production" && !opciones.allowProduction) throw new Error("Producción requiere --allow-production");
  if (opciones.apply && opciones.confirmacion !== "COSEGURO_OTRA_COBERTURA") {
    throw new Error("Aplicar requiere --confirm=COSEGURO_OTRA_COBERTURA");
  }
  const puerto = process.argv.find((arg) => arg.startsWith("--puerto-tunel="))?.slice("--puerto-tunel=".length);
  if (puerto !== undefined && (!/^\d{1,5}$/.test(puerto) || Number(puerto) < 1 || Number(puerto) > 65535)) {
    throw new Error("Puerto de túnel inválido");
  }
  const [entorno] = obtenerEntornos(opciones, fs.readFileSync(opciones.envFile, "utf8"));
  const config = crearOpcionesConexion(entorno.config);
  if (puerto) config.stream = () => net.connect({ host: "127.0.0.1", port: Number(puerto) });
  if (config.ssl && entorno.config.DB_SSL_MODE.trim().toLowerCase() === "verify-full") config.ssl.verifyIdentity = true;
  const db = await mysql.createConnection(config);
  try {
    const [[lock]] = await db.query("SELECT GET_LOCK('ajb:coseguro-categorias-odontologia', 15) AS adquirido");
    if (Number(lock.adquirido) !== 1) throw new Error("Hay otra migración de coseguro en curso");
    const estado = await migrar(db, opciones.apply);
    console.log(JSON.stringify({ entorno: entorno.nombre, importe_otra_cobertura: estado }));
  } finally {
    await db.end();
  }
}

if (require.main === module) main().catch((error) => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
module.exports = { migrar };
