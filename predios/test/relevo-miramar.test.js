"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const api = require("../lib/api");
const N = require("../lib/negocio");
const U = require("../lib/util");

test("Confitería conserva la caja entre turnos, incluso si el relevo llega al día siguiente", async t => {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T23:30:00-03:00") });
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", usuario: { id: 99, rol: "ADMIN", nombre: "Admin" }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, admin, "MIRAMAR"));
  const caja = await db.get("SELECT c.id AS caja_id, c.boca_id FROM predio_caja c JOIN predio_boca b ON b.id=c.boca_id WHERE b.nombre='Confitería'");
  async function cajero(nombre) {
    const datos = { usuario: nombre, nombre, rol: "CAJERO", activo: 1 };
    const id = await N.insertar(db, admin, "predio_usuario", datos);
    await N.insertar(db, admin, "predio_usuario_boca", { usuario_id: id, boca_id: caja.boca_id });
    await db.run("INSERT INTO predio_sesion(token_hash,usuario_id,creada) VALUES (?,?,?)", [nombre, id, U.fechaHora()]);
    return { ...admin, usuario: { ...datos, id, bocas: [caja.boca_id] }, sesion: { token_hash: nombre } };
  }
  const ana = await cajero("Ana"), juan = await cajero("Juan"), luz = await cajero("Luz");
  const post = (actor, ruta, body = {}) => api.ejecutar({ ...actor, body, query: {} }, "POST", ruta);
  const tomar = (actor, extra) => post(actor, "/sesion/puesto", { ...caja, ...extra });
  const inicio = U.fechaHora();
  const primero = (await tomar(ana)).puesto;
  Object.assign(ana.sesion, primero);
  const turno = { ...caja, usuario_id: ana.usuario.id, turno_id: primero.turno_id };
  await db.run("INSERT INTO predio_sesion(token_hash,usuario_id,creada,boca_id,caja_id,turno_id) VALUES ('otra',?,?,?,?,?)",
    [ana.usuario.id, inicio, caja.boca_id, caja.caja_id, turno.turno_id]);
  await post(ana, "/caja/apertura/declarar", { importe: 400 });
  await N.insertar(db, ana, "predio_venta", { ...turno, fecha: inicio, estado: "CONFIRMADA", forma_pago: "QR", total: 800 });
  await N.insertar(db, ana, "predio_conteo", { ...turno, fecha_inicio: inicio, estado: "PENDIENTE" });
  await assert.rejects(post(ana, "/sesion/salir-puesto"), { codigo: "TURNO_ABIERTO", message: /Terminar turno/ });
  const confirmacion = { relevo: true, turno_anterior_id: primero.turno_id };
  await assert.rejects(tomar(juan, confirmacion), { codigo: "CAJA_EN_USO" });

  t.mock.timers.tick(9 * 3600000);
  await assert.rejects(tomar(juan), { codigo: "CAJA_OCUPADA", contar: false, continua: true, turno_anterior_id: primero.turno_id });
  await assert.rejects(tomar(juan, { relevo: true }), { codigo: "PAGINA_ANTERIOR" });
  await assert.rejects(tomar(juan, { ...confirmacion, efectivo_contado: 400 }), { codigo: "PAGINA_ANTERIOR" });
  const { relevo, puesto } = await tomar(juan, confirmacion);
  assert.deepEqual(relevo, { anterior: "Ana", desde: inicio, continua: true });
  Object.assign(juan.sesion, puesto);
  await assert.rejects(tomar(luz, confirmacion), { codigo: "TURNO_CAMBIADO" });
  assert.deepEqual(await db.all("SELECT usuario_nombre, estado FROM predio_turno ORDER BY id"), [
    { usuario_nombre: "Ana", estado: "CERRADO" }, { usuario_nombre: "Juan", estado: "ABIERTO" },
  ]);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_sesion WHERE usuario_id=? AND caja_id IS NULL AND turno_id IS NULL AND boca_id IS NULL", [ana.usuario.id])).n, 2);
  assert.equal((await db.get("SELECT estado FROM predio_conteo")).estado, "ANULADO");
  const auditado = await db.get("SELECT usuario_nombre, detalle FROM predio_auditoria WHERE accion='Fin de turno por relevo'");
  assert.equal(auditado.usuario_nombre, "Juan");
  assert.equal(JSON.parse(auditado.detalle).turno_id, primero.turno_id);
  await assert.rejects(post(juan, "/caja/apertura/declarar", { importe: 400 }), { codigo: "CAJA_CONTINUA" });
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_cierre")).n, 0);
  assert.deepEqual(await db.all("SELECT importe FROM predio_apertura"), [{ importe: 400 }]);
  assert.deepEqual(await db.all("SELECT importe, cierre_id FROM predio_caja_movimiento"), [{ importe: 400, cierre_id: null }]);

  await N.insertar(db, juan, "predio_venta", { ...caja, turno_id: puesto.turno_id, usuario_id: juan.usuario.id,
    fecha: U.fechaHora(), estado: "CONFIRMADA", forma_pago: "DESCUENTO", total: 200 });
  const cierre = await post(admin, "/caja/cierre", { caja_id: caja.caja_id, efectivo_contado: 400 });
  assert.deepEqual(await db.all("SELECT tipo, ventas_cantidad, ventas_total, saldo_esperado FROM predio_cierre"),
    [{ tipo: "DEFINITIVO", ventas_cantidad: 2, ventas_total: 1000, saldo_esperado: 400 }]);
  const get = ruta => api.ejecutar({ ...admin, query: {} }, "GET", ruta);
  const documento = await get("/caja/cierres/" + cierre.id + "/ventas");
  assert.deepEqual(documento.arqueo.turnos.map(t => t.usuario_nombre), ["Ana", "Juan"]);
  assert.ok(documento.arqueo.turnos.every(t => t.fin));
  assert.deepEqual(documento.arqueo.movimientos.map(m => [m.tipo, m.importe]), [["INGRESO", 400], ["EGRESO", 400]]);
  assert.equal(documento.arqueo.cierres[0].queda_en_caja, 0);
  const detalle = await get("/caja/cierres/" + cierre.id);
  assert.deepEqual(detalle.jornada.cierres, [cierre.id]);
  assert.equal(detalle.jornada.ventas_total, 1000);
  assert.deepEqual(detalle.jornada.ventas_por_forma.map(p => [p.forma_pago, p.total]), [["DESCUENTO", 200], ["QR", 800]]);
  const recuento = await post(admin, "/caja/cierres/" + cierre.id + "/anular", { modo: "CONTAR", motivo: "Recuento", efectivo_contado: 390 });
  const corregido = await get("/caja/cierres/" + recuento.id + "/ventas");
  assert.deepEqual(corregido.cierre.cierres, [recuento.id]);
  assert.equal(corregido.total, 1000);
  assert.equal(corregido.arqueo.cierres[0].diferencia, -10);
  assert.equal(corregido.arqueo.cierres[0].queda_en_caja, 0);
  await assert.rejects(get("/caja/cierres/" + cierre.id + "/ventas"), { status: 409 });
  // Una réplica con saldo neto correcto pero sin los movimientos no debe imprimir.
  await db.run("UPDATE predio_caja_movimiento SET cierre_id=NULL WHERE cierre_id=?", [recuento.id]);
  await assert.rejects(get("/caja/cierres/" + recuento.id + "/ventas"), /Revisá la sincronización/);
});
