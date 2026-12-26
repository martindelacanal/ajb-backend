"use strict";

// Antes de actualizar la notebook, ampliar sólo los costos de la réplica MySQL.
// Sin --apply únicamente verifica. SQLite ya almacena los costos como NUMERIC.
// El modelo LAN no cambia. Tras crear las tablas base, ampliar la escala de
// estos campos sólo en MySQL, conservando los doce dígitos enteros anteriores.
const { columnasDe } = require("../predios/lib/esquema");
const objetivo = "DECIMAL(15,3)";

const COLUMNAS = {
  predio_producto: ["precio_compra"],
  predio_precio_historial: ["precio_compra"],
  predio_compra_item: ["precio_unitario", "precio_anterior"],
};

async function planificar(c) {
  const cambios = [];
  for (const [tabla, nombres] of Object.entries(COLUMNAS)) {
    const [columnas] = await c.query(`SHOW COLUMNS FROM \`${tabla}\``);
    const modificar = [];
    for (const nombre of nombres) {
      const col = columnas.find(f => f.Field === nombre);
      if (!col) throw Error(`Falta ${tabla}.${nombre}`);
      const tipo = columnasDe(tabla)[nombre];
      const requerido = tipo.endsWith("!");
      const sql = objetivo + (requerido ? " NOT NULL DEFAULT 0" : "");
      const actual = col.Type.toUpperCase();
      // MySQL 8 puede devolver el texto "NULL" en Extra para tablas temporales.
      // Evitar cualquier reducción de precisión o cambio de valores por defecto.
      if (!["money", "money!"].includes(tipo) || (actual !== objetivo && actual !== "DECIMAL(14,2)") ||
          col.Null !== (requerido ? "NO" : "YES") || (col.Extra && col.Extra !== "NULL") ||
          (requerido ? col.Default == null || Number(col.Default) !== 0 : col.Default !== null)) {
        throw Error(`Definición incompatible de ${tabla}.${nombre}`);
      }
      if (actual !== objetivo) modificar.push(`MODIFY COLUMN \`${nombre}\` ${sql}`);
    }
    if (modificar.length) cambios.push(`ALTER TABLE \`${tabla}\` ${modificar.join(", ")}`);
  }
  return cambios;
}

async function verificarEsquema(c) {
  const cambios = await planificar(c);
  if (cambios.length) throw Error(`Falta ampliar los costos de ${cambios.length} tabla(s) a tres decimales`);
}

async function aplicarMigracion(c) {
  const [[lock]] = await c.query("SELECT GET_LOCK('ajb:migrar-predios-precios',15) AS tomado");
  if (Number(lock.tomado) !== 1) throw Error("Otra migración de precios está en curso");
  try {
    const cambios = await planificar(c);
    for (const sql of cambios) await c.query(sql);
    await verificarEsquema(c);
    return { sentenciasDDL: cambios.length };
  } finally {
    await c.query("SELECT RELEASE_LOCK('ajb:migrar-predios-precios')");
  }
}

async function main() {
  const fs = require("node:fs");
  const mysql = require("mysql2/promise");
  const { parsearArgumentos, obtenerEntornos, crearOpcionesConexion } = require("./migrar-webauthn-v1");
  const opciones = parsearArgumentos();
  for (const { nombre, config } of obtenerEntornos(opciones, fs.readFileSync(opciones.envFile, "utf8"))) {
    if (!opciones.allowProduction && (nombre === "production" || !["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST.toLowerCase()))) {
      throw Error("Un host remoto o producción requiere --allow-production");
    }
    const c = await mysql.createConnection(crearOpcionesConexion(config));
    try {
      if (opciones.apply) console.log(await aplicarMigracion(c));
      else await verificarEsquema(c);
      console.log(`[predios-costos] ${nombre}: esquema verificado`);
    } finally { await c.end(); }
  }
}

if (require.main === module) main().catch(e => { console.error(e.code || e.message); process.exitCode = 1; });
module.exports = { planificar, aplicarMigracion, verificarEsquema };
