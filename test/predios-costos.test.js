"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../predios/lib/db-sqlite");
const { columnasDe, ddlTabla, tipoSql } = require("../predios/lib/esquema");
const { aplicarMigracion, verificarEsquema } = require("../scripts/migrar-predios-costos");

const filas = {
  predio_producto: { nombre: "Jamón", destino: "VENTA_DIRECTA", precio_compra: 9.125, precio_venta: 12.5 },
  predio_precio_historial: { producto_id: 1, fecha: "2026-12-26 10:00:00", precio_compra: 9.125 },
  predio_compra_item: { compra_id: 1, producto_id: 1, cantidad: 1000, precio_unitario: 9.125, precio_anterior: 8.999, subtotal: 9125 },
};

test("SQLite conserva las milésimas con el esquema LAN vigente y el tipo base de ventas sigue en centavos", async t => {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  for (const [tabla, fila] of Object.entries(filas)) {
    const cols = Object.keys(fila);
    await db.run(`INSERT INTO ${tabla} (predio_id,id,${cols}) VALUES (1,1,${cols.map(() => "?")})`, Object.values(fila));
    assert.deepEqual(await db.get(`SELECT ${cols} FROM ${tabla}`), fila);
  }
  assert.equal(tipoSql(columnasDe("predio_venta_item").precio_unitario, "mysql"), "DECIMAL(14,2) NOT NULL DEFAULT 0");
});

test("la migración valida todas las definiciones antes de modificar y libera el bloqueo si hay una incompatible", async () => {
  const consultas = [];
  const c = { async query(sql) {
    consultas.push(sql);
    if (sql.includes("GET_LOCK")) return [[{ tomado: 1 }]];
    if (sql.includes("RELEASE_LOCK")) return [];
    if (sql.includes("predio_compra_item")) return [[
      { Field: "precio_unitario", Type: "decimal(14,2)", Null: "NO", Default: "0.00" },
      { Field: "precio_anterior", Type: "decimal(18,4)", Null: "YES", Default: null },
    ]];
    return [[{ Field: "precio_compra", Type: "decimal(14,2)", Null: "YES", Default: null }]];
  } };
  await assert.rejects(aplicarMigracion(c), /incompatible de predio_compra_item.precio_anterior/);
  assert.ok(!consultas.some(q => q.startsWith("ALTER")));
  assert.match(consultas.at(-1), /RELEASE_LOCK/);
});

test("MySQL migra una sola vez, conserva el rango anterior y replica los costos completos", {
  skip: !process.env.PREDIOS_TEST_MYSQL_ENV,
}, async t => {
  const { parsearBloquesEnv, crearOpcionesConexion } = require("../scripts/migrar-webauthn-v1");
  const config = parsearBloquesEnv(require("node:fs").readFileSync(process.env.PREDIOS_TEST_MYSQL_ENV, "utf8")).develop;
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST));
  const c = await require("mysql2/promise").createConnection({ ...crearOpcionesConexion(config), decimalNumbers: true });
  t.after(() => c.end());
  await c.query("CREATE TEMPORARY TABLE predio (id INT PRIMARY KEY)");
  await c.query("INSERT INTO predio VALUES (1)");
  for (const tabla of Object.keys(filas)) {
    await c.query(ddlTabla(tabla, "mysql").replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMPORARY TABLE"));
  }
  await c.query("INSERT INTO predio_compra_item(predio_id,id,precio_unitario) VALUES(1,2,999999999999.99)");
  await assert.rejects(verificarEsquema(c), /Falta ampliar/);
  assert.deepEqual(await aplicarMigracion(c), { sentenciasDDL: 3 });
  assert.deepEqual(await aplicarMigracion(c), { sentenciasDDL: 0 });
  for (const tabla of Object.keys(filas)) {
    const [columnas] = await c.query(`SHOW COLUMNS FROM ${tabla}`);
    for (const col of columnas.filter(k => k.Field.startsWith("precio_") || k.Field === "subtotal")) {
      const costo = ["precio_compra", "precio_unitario", "precio_anterior"].includes(col.Field);
      assert.equal(col.Type.toUpperCase(), costo ? "DECIMAL(15,3)" : "DECIMAL(14,2)");
    }
  }
  const [[anterior]] = await c.query("SELECT precio_unitario,precio_anterior FROM predio_compra_item WHERE id=2");
  assert.deepEqual(anterior, { precio_unitario: 999999999999.99, precio_anterior: null });

  const { precioBocaSql, precioVenta } = require("../predios/lib/precio-boca");
  for (const [costo, margen] of [[100, 0], [100.001, 0], [80, 25], [80.001, 25], [98989999.99, 9899.99]]) {
    const [[precio]] = await c.query(`SELECT ${precioBocaSql} AS venta
      FROM (SELECT CAST(? AS DECIMAL(15,3)) AS precio_compra, 0 AS precio_venta) p
      CROSS JOIN (SELECT NULL AS margen) mb
      CROSS JOIN (SELECT CAST(? AS DECIMAL(7,2)) AS margen_venta) b`, [costo, margen]);
    assert.equal(precio.venta, precioVenta(costo, margen));
  }

  // Las tablas temporales de esta sesión no aparecen en information_schema.
  const replica = { query: (sql, params) => sql.includes("information_schema.columns")
    ? [Object.keys(columnasDe(params[0])).map(c => ({ c }))]
    : c.query(sql, params) };
  const central = require("../api/services/predios-central");
  await central.aplicarCambios(replica, { id: 1 }, Object.entries(filas).map(([tabla, datos]) => ({ tabla, id: 1, datos })));
  for (const [tabla, fila] of Object.entries(filas)) {
    const [leida] = await central.instantaneaTabla(c, 1, tabla);
    for (const [col, valor] of Object.entries(fila)) if (typeof valor === "number") assert.equal(leida[col], valor);
  }
});
