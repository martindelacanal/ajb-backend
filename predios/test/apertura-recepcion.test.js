"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");

async function escenario(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-26T08:00:00-03:00") });
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", usuario: { id: 1, rol: "ADMIN", nombre: "Admin" }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, admin, "MIRAMAR"));
  const caja = await db.get("SELECT c.* FROM predio_caja c JOIN predio_boca b ON b.id=c.boca_id WHERE b.nombre='Recepción'");
  const post = (actor, ruta, body) => api.ejecutar({ ...actor, body, query: {} }, "POST", ruta);
  const get = (actor, ruta) => api.ejecutar({ ...actor, body: {}, query: {} }, "GET", ruta);
  async function abrir(id, nombre) {
    const turno = await N.insertar(db, admin, "predio_turno", { caja_id: caja.id, boca_id: caja.boca_id,
      usuario_id: id, usuario_nombre: nombre, inicio: U.fechaHora(), estado: "ABIERTO" });
    return { ...admin, usuario: { id, nombre, rol: "CAJERO", bocas: [caja.boca_id] },
      sesion: { caja_id: caja.id, boca_id: caja.boca_id, turno_id: turno } };
  }
  return { db, admin, caja, abrir, post, get };
}

test("Recepción permite nuevo cambio aunque la apertura de $0 y el cierre coincidan en el segundo", async (t) => {
  const { db, admin, caja, abrir, post, get } = await escenario(t);
  const ana = await abrir(2, "Ana");
  const inicial = await post(ana, "/caja/apertura/declarar", { importe: 0 });
  await assert.rejects(post(ana, "/caja/cierre", { efectivo_contado: 0 }), { status: 403, codigo: "CIERRE_GESTION" });
  const cierre = await post(admin, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 0 });
  const beto = await abrir(3, "Beto");
  const estado = await get(beto, "/caja/estado");
  assert.deepEqual([estado.apertura, estado.cambio_inicial, estado.puede_declarar_apertura], [null, 0, true]);
  assert.equal((await get(beto, "/avisos")).apertura, null);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_caja_movimiento")).n, 0);
  await assert.rejects(post(admin, `/caja/apertura/${inicial.id}/verificar`, { correcto: true }), { status: 409, codigo: "APERTURA_CERRADA" });

  await post(beto, "/caja/apertura/declarar", { importe: 0 });
  await post(admin, `/caja/cierres/${cierre.id}/anular`, { modo: "CONTAR", motivo: "Recuento", efectivo_contado: 100 });
  assert.equal((await get(beto, "/caja/estado")).apertura.importe, 0, "recontar a Ana conserva la apertura de Beto");
  await post(admin, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 0 });
  const carla = await abrir(4, "Carla");
  await post(carla, "/caja/apertura/declarar", { importe: 30000 });
  assert.equal((await get(carla, "/caja/estado")).cambio_inicial, 30000);
});

test("Recepción conserva el cambio cargado por Administración después de cerrar y al reabrir", async (t) => {
  const { admin, caja, abrir, post, get } = await escenario(t);
  const ana = await abrir(2, "Ana");
  await post(admin, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 0 });
  const beto = await abrir(3, "Beto");
  const apertura = await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 0 });
  await assert.rejects(post(ana, `/caja/apertura/${apertura.id}/verificar`, { correcto: false }), { status: 409 });
  assert.equal((await get(beto, "/avisos")).apertura.verificacion, "PENDIENTE");
  await post(beto, `/caja/apertura/${apertura.id}/verificar`, { correcto: true });
  const cierre = await post(admin, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 0 });
  assert.equal((await get(beto, "/avisos")).apertura, null);
  await post(admin, `/caja/cierres/${cierre.id}/anular`, { modo: "REABRIR", motivo: "Faltó una venta" });
  assert.equal((await get(beto, "/caja/estado")).apertura.verificacion, "CORRECTO");
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 0 });
  const segundo = await post(admin, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 0 });
  await post(admin, `/caja/cierres/${segundo.id}/anular`, { modo: "CONTAR", motivo: "Recuento", efectivo_contado: 0 });
  const carla = await abrir(4, "Carla");
  assert.equal((await get(carla, "/caja/estado")).puede_declarar_apertura, true);
});
