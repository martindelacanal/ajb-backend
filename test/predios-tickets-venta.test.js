"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../predios/lib/db-sqlite");
const { crearMysql } = require("../predios/lib/db-mysql");
const { columnasDe, ddlTabla } = require("../predios/lib/esquema");
const { registrarVenta, referenciaTicket } = require("../predios/lib/tickets-venta");
const { ejecutar } = require("../predios/lib/listados");
const { insertar } = require("../predios/lib/negocio");

test("el ticket por boca viaja de SQLite a Mi AJB y conserva su número en el listado, los avisos y el CSV", {
  skip: !process.env.PREDIOS_TEST_MYSQL_ENV,
}, async t => {
  const { parsearBloquesEnv, crearOpcionesConexion } = require("../scripts/migrar-webauthn-v1");
  const config = parsearBloquesEnv(require("node:fs").readFileSync(process.env.PREDIOS_TEST_MYSQL_ENV, "utf8")).develop;
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST));
  const c = await require("mysql2/promise").createConnection({
    ...crearOpcionesConexion(config), decimalNumbers: true, dateStrings: true,
  });
  t.after(() => c.end());
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", usuario: { rol: "ADMIN" }, modo: "local" };
  await db.tx(async tx => {
    for (const nombre of ["Confitería", "Comedor"]) {
      const boca_id = await insertar(tx, ctx, "predio_boca", { nombre });
      await insertar(tx, ctx, "predio_caja", { boca_id, nombre });
    }
    for (const [boca_id, fecha] of [[1, "2026-12-31 23:59:59"], [2, "2027-01-01 00:00:00"],
      [1, "2027-01-01 00:01:00"], [1, "2027-01-01 00:02:00"]]) {
      await registrarVenta(tx, ctx, { boca_id, caja_id: boca_id, fecha, forma_pago: "EFECTIVO", estado: "CONFIRMADA", total: 10 });
    }
  });

  await c.query("CREATE TEMPORARY TABLE predio (id INT PRIMARY KEY)");
  await c.query("INSERT INTO predio VALUES (1)");
  const cambios = [];
  for (const tabla of ["predio_boca", "predio_caja", "predio_recepcion_recibo", "predio_venta", "predio_permiso", "predio_venta_item"]) {
    await c.query(ddlTabla(tabla, "mysql").replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMPORARY TABLE"));
    for (const datos of await db.all(`SELECT * FROM ${tabla}`)) cambios.push({ tabla, id: datos.id, datos });
  }
  // Las tablas temporales de esta conexión no aparecen en information_schema.
  const replica = { query: (sql, params) => sql.includes("information_schema.columns")
    ? [Object.keys(columnasDe(params[0])).map(c => ({ c }))]
    : c.query(sql, params) };
  await require("../api/services/predios-central").aplicarCambios(replica, { id: 1 }, cambios);
  const central = { ...ctx, db: crearMysql(c, { predioId: 1 }), modo: "central" };
  assert.equal(await referenciaTicket(central.db, 1, 3), "1 · Confitería");
  const listar = query => ejecutar(central, "ventas", query);
  const filtro = { f_boca: 1, f_ticket: "000001", f_desde: "2027-01-01" };
  assert.deepEqual((await listar(filtro)).filas.map(v => [v.id, v.numero_ticket]), [[3, 1]]);
  assert.deepEqual((await listar({ q: "#1" })).filas.map(v => v.id), [3, 2, 1]);
  assert.deepEqual((await listar({ orden: "numero_ticket", dir: "desc" })).filas.map(v => v.id), [4, 3, 2, 1]);
  const csv = { ...filtro, formato: "csv" };
  assert.equal((await listar(csv)).csv, (await ejecutar(ctx, "ventas", csv)).csv);
});
