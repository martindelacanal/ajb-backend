"use strict";

// Aplicar a la réplica antes de publicar el paquete. No altera cuentas ni sus roles.
const { columnasDe, tipoSql } = require("../predios/lib/esquema");
const campo = "puede_enviar_mercaderia";
const tipo = tipoSql(columnasDe("predio_usuario")[campo], "mysql");

async function columna(c) {
  const [[fila]] = await c.query("SHOW COLUMNS FROM predio_usuario WHERE Field = ?", [campo]);
  return fila;
}

async function verificarEsquema(c) {
  const fila = await columna(c);
  if (!fila) throw new Error("Falta predio_usuario." + campo);
  if (fila.Type.toUpperCase() !== tipo.split(" ")[0] || fila.Null !== "NO" || String(fila.Default) !== "0") {
    throw new Error("Definición incompatible de predio_usuario." + campo);
  }
}

async function aplicarMigracion(c) {
  const [[lock]] = await c.query("SELECT GET_LOCK('ajb:predios-permiso-envios',15) AS tomado");
  if (Number(lock.tomado) !== 1) throw new Error("Otra migración está en curso");
  try {
    if (!await columna(c)) await c.query(`ALTER TABLE predio_usuario ADD COLUMN ${campo} ${tipo}`);
    await verificarEsquema(c);
  } finally {
    await c.query("SELECT RELEASE_LOCK('ajb:predios-permiso-envios')");
  }
}

async function main() {
  const fs = require("node:fs");
  const mysql = require("mysql2/promise");
  const { parsearArgumentos, obtenerEntornos, crearOpcionesConexion } = require("./migrar-webauthn-v1");
  const opciones = parsearArgumentos();
  for (const { nombre, config } of obtenerEntornos(opciones, fs.readFileSync(opciones.envFile, "utf8"))) {
    if (!opciones.allowProduction && (nombre === "production" || !["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST.toLowerCase()))) {
      throw new Error("Producción y hosts remotos requieren --allow-production");
    }
    const c = await mysql.createConnection(crearOpcionesConexion(config));
    try {
      if (opciones.apply) await aplicarMigracion(c);
      else await verificarEsquema(c);
      console.log(`[predios-permiso-envios] Esquema verificado en ${nombre}`);
    } finally { await c.end(); }
  }
}

if (require.main === module) main().catch(e => { console.error(e.code || e.message); process.exitCode = 1; });
module.exports = { aplicarMigracion, verificarEsquema };
