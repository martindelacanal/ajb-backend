"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const api = require("../lib/api");

async function escenario(t, codigoPredio = "MIRAMAR") {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio, modo: "local", origen: "LOCAL",
    usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, ctx, codigoPredio));
  const llamar = (metodo, ruta, body = {}) => api.ejecutar({ ...ctx, body }, metodo, ruta);
  const get = ruta => llamar("GET", ruta);
  const caja = nombre => db.get(`SELECT c.* FROM predio_caja c JOIN predio_boca b
    ON c.predio_id = b.predio_id AND c.boca_id = b.id WHERE b.nombre = ? ORDER BY c.id LIMIT 1`, [nombre]);
  return { db, ctx, llamar, get, caja };
}

test("las cajas existentes de Recepción imprimen en A5 automáticamente y pueden cambiar a A4", async t => {
  const { db, ctx, llamar, get, caja } = await escenario(t);
  const c = await caja("Recepción");
  const venta = await N.insertar(db, ctx, "predio_venta", { caja_id: c.id, boca_id: c.boca_id,
    fecha: "2026-12-10 10:00:00", total: 100, forma_pago: "EFECTIVO", estado: "CONFIRMADA" });
  for (const ancho of [58, 80]) {
    await db.run("UPDATE predio_caja SET ancho_ticket = ?, impresion_automatica = 0 WHERE id = ?", [ancho, c.id]);
    const detalle = (await get("/cajas/" + c.id)).caja;
    assert.equal(detalle.ancho_ticket, 148);
    assert.equal(detalle.impresion_automatica, 1);
    assert.equal((await get("/listados/cajas")).filas.find(f => f.id === c.id).ancho_ticket, 148);
    assert.equal((await get("/ventas/" + venta)).papel_recepcion, "A5");
  }
  await llamar("PUT", "/cajas/" + c.id, { ...c, ancho_ticket: "210", impresion_automatica: false });
  const guardada = await caja("Recepción");
  assert.equal(guardada.ancho_ticket, 210);
  assert.equal(guardada.impresion_automatica, 1);
  assert.equal((await get("/listados/cajas")).filas.find(f => f.id === c.id).ancho_ticket, 210);
  assert.equal((await get("/ventas/" + venta)).papel_recepcion, "A4", "la reimpresión toma el papel actual");
  const nueva = await llamar("POST", "/cajas", { nombre: "Caja 2", boca_id: c.boca_id });
  assert.equal((await get("/cajas/" + nueva.id)).caja.ancho_ticket, 148);
  assert.deepEqual((await get("/bocas/" + c.boca_id)).cajas.map(f => f.ancho_ticket), [210, 148]);
});

test("el papel se elige por la función de la boca, aunque se renombre o deje de alquilar", async t => {
  const { db, llamar, get, caja } = await escenario(t);
  const c = await caja("Recepción");
  // Configuración anterior a la identificación de Recepción.
  await llamar("PUT", "/bocas/" + c.boca_id, { opciones: { alquileres: false } });
  await db.run("UPDATE predio_config SET valor=? WHERE clave=?", ['{"dividir":1,"alquileres":0}', "boca.opciones." + c.boca_id]);
  await llamar("PUT", "/bocas/" + c.boca_id, { nombre: "Mostrador" });
  const segunda = await llamar("POST", "/bocas", { nombre: "Recepción 2", sentido: "AMBOS", opciones: { alquileres: false } });
  const otra = await caja("Comedor");
  await llamar("PUT", "/bocas/" + otra.boca_id, { nombre: "Recepción del comedor", opciones: { alquileres: true } });
  const bocas = await get("/opciones/bocas");
  assert.equal(bocas.find(b => b.valor === c.boca_id).recepcion, true);
  assert.equal(bocas.find(b => b.valor === segunda.id).recepcion, true);
  assert.ok(!bocas.find(b => b.valor === otra.boca_id).recepcion);
  assert.equal((await get("/cajas/" + c.id)).caja.ancho_ticket, 148);
  await llamar("PUT", "/cajas/" + otra.id, { ...otra, ancho_ticket: 58, impresion_automatica: false });
  const guardada = (await get("/cajas/" + otra.id)).caja;
  assert.equal(guardada.ancho_ticket, 58);
  assert.equal(guardada.impresion_automatica, 0);
});

test("la Recepción del Parador sigue usando tiquetera", async t => {
  const { llamar, get, caja } = await escenario(t, "PARADOR");
  const c = await caja("Recepción");
  assert.ok(!(await get("/opciones/bocas")).some(b => b.recepcion));
  await llamar("PUT", "/cajas/" + c.id, { ...c, ancho_ticket: 210, impresion_automatica: false });
  const guardada = (await get("/cajas/" + c.id)).caja;
  assert.equal(guardada.ancho_ticket, 80);
  assert.equal(guardada.impresion_automatica, 0);
});
