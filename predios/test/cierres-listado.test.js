"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { insertar } = require("../lib/negocio");
const { ejecutar, meta } = require("../lib/listados");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", usuario: { id: 1, rol: "ADMIN" } };
  async function caja(nombre) {
    const boca_id = await insertar(db, admin, "predio_boca", { nombre });
    const caja_id = await insertar(db, admin, "predio_caja", { boca_id, nombre: "Caja 1" });
    return { boca_id, caja_id };
  }
  const confiteria = await caja("Confitería");
  const recepcion = await caja("Recepción");
  const cierre = (caja, datos) => insertar(db, admin, "predio_cierre", {
    ...caja, fecha: "2026-12-29 08:00:00", tipo: "DEFINITIVO", estado: "CERRADO", ...datos,
  });
  return { admin, confiteria, recepcion, cierre };
}

test("el listado y el CSV de Miramar separan los medios por cierre y suman sólo los vigentes", async t => {
  const { admin, confiteria, recepcion, cierre } = await escenario(t);
  const detalle = pagos => JSON.stringify(Object.entries(pagos).map(([forma_pago, total]) => ({ forma_pago, total, cantidad: 1 })));
  const datos = { ventas_cantidad: 4, ventas_total: 300.75, ventas_efectivo: 80, retiro: 60, diferencia: -5,
    ventas_detalle: detalle({ QR: 100.25, EFECTIVO: 80, TARJETA_CREDITO: 40, TARJETA_DEBITO: 20.5, TRANSFERENCIA: 10, ORDEN_COMPRA: 50 }) };
  const anterior = await cierre(confiteria, { ...datos, estado: "ANULADO" });
  const actual = await cierre(confiteria, { ...datos, efectivo_detalle: JSON.stringify({ reemplaza: anterior, lugar: anterior }) });
  await cierre(recepcion, { ventas_cantidad: 2, ventas_total: 500, ventas_detalle: detalle({ DESCUENTO: 300, DESCUENTO_TURISMO: 150, SALDO: 50 }) });

  const columnas = meta(admin, "cierres").columnas.filter(c => !c.oculta).map(c => c.clave);
  for (const clave of ["ventas_efectivo", "ventas_electronico", "ventas_qr", "ventas_descuento", "ventas_orden_compra"]) assert.ok(columnas.includes(clave));
  const { filas, totales, total } = await ejecutar(admin, "cierres", { orden: "ventas_electronico", dir: "desc" });
  assert.equal(total, 2);
  assert.deepEqual(filas.map(f => [f.ventas_efectivo, f.ventas_electronico, f.ventas_qr, f.ventas_descuento, f.ventas_orden_compra]),
    [[80, 170.75, 100.25, 0, 50], [0, 0, 0, 300, 0]]);
  assert.equal(filas[0].id, actual);
  assert.deepEqual([totales.ventas_total, totales.ventas_electronico, totales.ventas_saldo, totales.ventas_descuento_turismo, totales.diferencia, totales.retiro],
    [800.75, 170.75, 50, 150, -5, 60]);
  const ambos = await ejecutar(admin, "cierres", { q: String(anterior) });
  assert.equal(ambos.total, 2);
  assert.equal(ambos.totales.ventas_qr, 100.25);

  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [confiteria.boca_id] } };
  const { csv } = await ejecutar(supervisor, "cierres", { formato: "csv" });
  const [titulos, fila, fin] = csv.split("\r\n");
  assert.equal(fin, "");
  assert.doesNotMatch(csv, /Recepción/);
  const valor = titulo => fila.split(";")[titulos.split(";").indexOf(titulo)];
  assert.equal(valor("Pago electrónico"), "170,75");
  assert.equal(valor("QR (incluido)"), "100,25");
  assert.equal(valor("Descuento por planilla"), "0,00");
  assert.equal(valor("Orden de compra"), "50,00");
  await assert.rejects(ejecutar({ ...admin, usuario: { rol: "CAJERO" } }, "cierres"), { status: 403 });
  assert.ok(!meta({ ...admin, codigoPredio: "PARADOR" }, "cierres").columnas.some(c => c.clave === "ventas_electronico"));
});

test("el listado distingue un medio sin cobros de un cierre histórico sin desglose completo", async t => {
  const { admin, confiteria, cierre } = await escenario(t);
  for (const ventas_detalle of [null, "[]", "ilegible", '["desconocido"]', '[{"forma_pago":"MIXTO","total":100}]', '[{"forma_pago":"QR","total":60}]']) {
    await cierre(confiteria, { ventas_total: 100, ventas_efectivo: 40, ventas_detalle });
  }
  await cierre(confiteria, { ventas_total: 0, ventas_detalle: "[]" });
  const { filas, totales } = await ejecutar(admin, "cierres", { orden: "id", dir: "desc" });
  assert.equal(filas[0].ventas_qr, 0);
  for (const f of filas.slice(1)) assert.deepEqual([f.ventas_efectivo, f.ventas_qr, f.ventas_electronico, f.ventas_descuento], [40, null, null, null]);
  assert.deepEqual([totales.ventas_total, totales.ventas_efectivo, totales.ventas_electronico], [600, 240, null]);
});
