"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const api = require("../lib/api");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL",
    usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, admin, admin.codigoPredio));
  const caja = nombre => db.get(`SELECT c.id AS caja_id, b.id AS boca_id FROM predio_caja c
    JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id WHERE b.nombre = ? LIMIT 1`, [nombre]);
  const recepcion = await caja("Recepción");
  const otra = await caja("Comedor");
  const insertar = datos => N.insertar(db, admin, "predio_venta", {
    ...recepcion, fecha: "2026-12-12 11:20:00", estado: "CONFIRMADA", turno_id: 1,
    afiliado_nombre: "Ana Pérez", afiliado_dni: "30111222", forma_pago: "DESCUENTO",
    total: 1500, importe_haberes: 1500, ...datos,
  });
  return { db, admin, recepcion, otra, insertar };
}

test("el listado y los dos CSV de planillas de Recepción separan las partes de un pago y respetan el alcance de ventas", async t => {
  const { admin, recepcion, otra, insertar } = await escenario(t);
  await insertar({});
  await insertar({ turno_id: 2, afiliado_nombre: "Luz Prado", afiliado_dni: null, afiliado_legajo: "M-333",
    forma_pago: "MIXTO", importe_haberes: 700.5 });
  await insertar({ estado: "ANULADA" });
  await insertar({ afiliado_id: 25, liquidacion_id: 7 });
  await insertar({ forma_pago: "EFECTIVO", importe_haberes: null });
  await insertar({ ...otra, turno_id: 3 });

  const filtro = { f_afiliado: "planilla_recepcion" };
  const ventas = (ctx, extra = {}) => api.ejecutar({ ...ctx, query: { ...filtro, ...extra } }, "GET", "/listados/ventas");
  const meta = ctx => api.ejecutar({ ...ctx }, "GET", "/listados/ventas/meta");
  const opciones = m => m.filtros.find(f => f.clave === "afiliado").opciones.map(o => o.valor);
  const muestraOrden = campos => campos.find(c => c.clave === "forma_pago").opciones.some(o => o.valor === "ORDEN_COMPRA");
  const m = await meta(admin);
  assert.ok(opciones(m).includes(filtro.f_afiliado));
  assert.ok(muestraOrden(m.filtros));
  assert.ok(muestraOrden(m.columnas));
  assert.ok(m.totales.includes("importe_haberes"));
  for (const clave of ["importe_haberes", "afiliado_legajo", "afiliado_dni"]) {
    const columna = m.columnas.find(c => c.clave === clave);
    assert.equal(columna.oculta, true);
    assert.deepEqual(columna.visibleConFiltro, { clave: "afiliado", valor: filtro.f_afiliado });
  }
  const lista = await ventas(admin, { orden: "importe_haberes", dir: "desc" });
  assert.deepEqual(lista.filas.map(v => v.importe_haberes), [1500, 700.5, 0]);
  assert.equal(lista.totales.importe_haberes, 2200.5);
  assert.equal((await ventas(admin, { f_afiliado: "planilla_manual" })).totales.importe_haberes, 2200.5);
  assert.equal((await ventas(admin, { q: "M-333" })).total, 1);
  assert.equal((await ventas(admin, { f_estado: "CONFIRMADA" })).total, 2);
  const completo = (await ventas(admin, { formato: "csv" })).csv;
  assert.match(completo, /Cliente;Legajo;DNI;.*Planilla de Recepción/);
  assert.match(completo, /Ana Pérez;;30111222;.*Confirmada;1500,00/);
  assert.match(completo, /Luz Prado;M-333;;.*Pago combinado;.*1500,00;Confirmada;700,50/);
  assert.match(completo, /Anulada;0,00/);
  const resumen = (await ventas(admin, { formato: "csv", modo: "resumen", grupo: "forma_pago" })).csv;
  assert.match(resumen, /Pago combinado;.*;700,50/);
  assert.match(resumen, /TOTAL;.*;2200,50/);
  assert.doesNotMatch((await ventas(admin, { formato: "csv", f_afiliado: "" })).csv, /Planilla de Recepción/);

  const turno = { ...admin, sesion: { ...recepcion, turno_id: 1 } };
  assert.equal((await ventas(turno, { ambito: "turno" })).totales.importe_haberes, 1500);
  assert.doesNotMatch((await ventas(turno, { ambito: "turno", formato: "csv" })).csv, /Luz Prado/);
  assert.equal((await ventas(admin, { f_caja: otra.caja_id })).total, 0);
  const cajero = { ...turno, usuario: { rol: "CAJERO", bocas: [recepcion.boca_id] } };
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [recepcion.boca_id] } };
  const parador = { ...admin, codigoPredio: "PARADOR" };
  for (const ctx of [cajero, supervisor, parador]) {
    const campos = await meta(ctx);
    assert.equal(muestraOrden(campos.filtros), ctx.codigoPredio === "MIRAMAR");
    assert.equal(muestraOrden(campos.columnas), ctx.codigoPredio === "MIRAMAR");
    assert.ok(!opciones(campos).includes(filtro.f_afiliado));
    assert.ok(!campos.columnas.some(c => c.clave === "importe_haberes" || c.visibleConFiltro?.clave === "afiliado"));
    const turismo = campos.columnas.find(c => c.clave === "importe_turismo");
    if (ctx.codigoPredio === "MIRAMAR") assert.deepEqual(turismo.visibleConFiltro, { clave: "forma_pago", valor: "DESCUENTO_TURISMO" });
    else assert.ok(!turismo);
    for (const consulta of [{}, { formato: "csv" }, { formato: "csv", modo: "resumen" }, { f_afiliado: "planilla_manual" }]) {
      await assert.rejects(ventas(ctx, consulta), { status: 403 });
    }
  }
});

test("la planilla de Recepción vinculada antes del cambio queda fuera de Gestión sin afectar las órdenes de otras bocas", async t => {
  const { db, admin, recepcion, otra, insertar } = await escenario(t);
  const get = (ruta, query = {}) => api.ejecutar({ ...admin, query }, "GET", ruta);
  const post = (ruta, body) => api.ejecutar({ ...admin, body }, "POST", ruta);
  const { id } = await post("/afiliados", { nombre: "Ana Pérez", dni: "30111222", limite: 3000 });
  const anterior = await insertar({ afiliado_id: id });
  const planillas = () => get("/listados/ventas", { f_afiliado: "planilla_recepcion" });
  const detalle = () => get("/afiliados/" + id);
  const pendientes = () => get("/listados/afiliados", { f_deuda: "pendiente" });
  const liquidar = () => post("/afiliados/" + id + "/liquidaciones", { forma_pago: "DESCUENTO_HABERES" });
  assert.equal((await planillas()).totales.importe_haberes, 1500);
  const ficha = await detalle();
  assert.equal(ficha.disponible.disponible, 3000);
  assert.equal(ficha.pendiente_liquidar.cantidad, 0);
  assert.deepEqual(ficha.consumos, []);
  assert.equal((await pendientes()).total, 0);
  assert.equal((await post("/afiliados/limites/previa", { filtros: { deuda: "pendiente" } })).cantidad, 0);
  await assert.rejects(post("/afiliados/limites/masivo", { filtros: { deuda: "pendiente" }, nuevo_limite: 1 }), { status: 404 });
  await assert.rejects(liquidar(), { status: 409 });

  // La modificación del nombre no cambia de circuito la venta. Una anulación
  // pendiente de Recepción tampoco impide liquidar una orden en Gestión.
  await api.ejecutar({ ...admin, body: { nombre: "Mostrador" } }, "PUT", "/bocas/" + recepcion.boca_id);
  await N.insertar(db, admin, "predio_permiso", { tipo: "ANULAR_VENTA", estado: "PENDIENTE",
    referencia_id: anterior, fecha_solicitud: "2026-12-12 11:22:00" });
  const orden = await insertar({ ...otra, afiliado_id: id, forma_pago: "ORDEN_COMPRA", total: 1250, importe_haberes: 1250 });
  const ordenMixta = await insertar({ ...otra, afiliado_id: id, forma_pago: "MIXTO", total: 900, importe_haberes: 300 });
  const p = (await pendientes()).filas[0];
  assert.equal(p.pendiente, 1550);
  assert.equal(p.disponible, 1450);
  assert.equal((await detalle()).pendiente_liquidar.total, 1550);
  assert.equal((await get("/afiliados/buscar", { q: "30111222" })).resultados[0].disponible, 1450);
  const consumos = await get("/listados/afiliado_consumos", { f_afiliado: id });
  assert.deepEqual(consumos.filas.map(v => v.id), [ordenMixta, orden]);
  const ordenes = await get("/listados/ventas", { f_forma_pago: "ORDEN_COMPRA" });
  assert.deepEqual(ordenes.filas.map(v => v.id), [orden]);
  assert.match((await get("/listados/ventas", { formato: "csv" })).csv, /Orden de compra/);
  assert.equal((await planillas()).totales.importe_haberes, 1500);
  const liq = await liquidar();
  assert.equal(liq.total, 1550);
  assert.equal((await detalle()).disponible.disponible, 3000);
  assert.equal((await pendientes()).total, 0);
  assert.equal((await N.obtener(db, admin, "predio_venta", anterior)).liquidacion_id, null);
  assert.equal((await N.obtener(db, admin, "predio_venta", orden)).liquidacion_id, liq.id);
  assert.equal((await N.obtener(db, admin, "predio_venta", ordenMixta)).liquidacion_id, liq.id);
  assert.equal((await planillas()).totales.importe_haberes, 1500);
});
