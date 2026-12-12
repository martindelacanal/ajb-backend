"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const api = require("../lib/api");
const N = require("../lib/negocio");
const U = require("../lib/util");

// La misma persona firma una planilla en Recepción y hace dos compras en Comedor.
// De los $16.000 que consumió allí, abonó $4.000 en efectivo al comprar.
async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL",
    usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, admin, admin.codigoPredio));
  const get = (ruta, query = {}) => api.ejecutar({ ...admin, query, body: {} }, "GET", ruta);
  const post = (ruta, body, actor = admin) => api.ejecutar({ ...actor, query: {}, body }, "POST", ruta);
  async function abrir(nombre, id) {
    const caja = await db.get(`SELECT c.id AS caja_id, c.boca_id FROM predio_caja c
      JOIN predio_boca b ON c.predio_id=b.predio_id AND c.boca_id=b.id WHERE b.nombre=? LIMIT 1`, [nombre]);
    const turno_id = await N.insertar(db, admin, "predio_turno", {
      ...caja, usuario_id: id, usuario_nombre: nombre, inicio: U.fechaHora(), estado: "ABIERTO",
    });
    return { ...admin, usuario: { id, rol: "CAJERO", nombre, bocas: [caja.boca_id] }, sesion: { ...caja, turno_id } };
  }
  const comedor = await abrir("Comedor", 2);
  const recepcion = await abrir("Recepción", 3);
  const { caja_id, boca_id } = comedor.sesion;
  await api.ejecutar({ ...admin, query: {}, body: { opciones: { dividir: true } } }, "PUT", "/bocas/" + boca_id);
  const af = await post("/afiliados", { nombre: "Ana Pérez", legajo: "114", limite: 12000 });
  const alojamiento = await post("/productos", { nombre: "Cabaña", destino: "ALQUILER", precio_venta_manual: 19000 });
  const menu = await post("/productos", { nombre: "Menú", destino: "VENTA_DIRECTA", precio_venta_manual: 8000,
    cantidad_almacen: 4, boca_stock_id: boca_id });
  const venta = producto => ({ cliente: { afiliado_id: af.id }, items: [{ producto_id: producto.id, cantidad: 1 }] });
  const aparte = await post("/ventas", { ...venta(alojamiento), forma_pago: "DESCUENTO" }, recepcion);
  const orden = await post("/ventas", { ...venta(menu), forma_pago: "ORDEN_COMPRA" }, comedor);
  const mixta = await post("/ventas", { ...venta(menu), forma_pago: "MIXTO",
    pagos: [{ forma: "ORDEN_COMPRA", importe: 4000 }, { forma: "EFECTIVO", importe: 4000 }] }, comedor);
  const ficha = "/afiliados/" + af.id;
  const liquidar = (datos, actor) => post(ficha + "/liquidaciones", datos, actor);
  const cupo = async () => (await get(ficha)).disponible.disponible;
  const caja = async () => (await get("/caja/estado", { caja_id })).resumen;
  const planilla = async () => get("/listados/ventas", { f_afiliado: "planilla_recepcion" });
  assert.equal(await cupo(), 0);
  assert.equal((await get(ficha)).pendiente_liquidar.total, 12000);
  return { get, post, liquidar, cupo, caja, caja_id, comedor, planilla, aparte, orden, mixta };
}

for (const forma of ["EFECTIVO", "QR", "TRANSFERENCIA", "TARJETA_DEBITO", "TARJETA_CREDITO"]) {
  test("liquidar órdenes con 10% de descuento y pago inmediato por " + forma, async t => {
    const s = await escenario(t);
    const efectivo = forma === "EFECTIVO";
    const datos = { forma_pago: forma, porcentaje_descuento: 10, cuotas: 1, pagada: true,
      recibo: "000123", caja_id: efectivo ? s.caja_id : null };
    const { id } = await s.liquidar(datos);
    const { liquidacion: l, ventas } = await s.get("/liquidaciones/" + id);
    assert.equal(l.estado, "PAGADA");
    assert.equal(l.forma_pago, forma);
    assert.ok(l.fecha_pago);
    assert.equal(l.recibo, datos.recibo);
    assert.equal(l.caja_id, datos.caja_id);
    assert.equal(l.total_consumos, 12000);
    assert.equal(l.porcentaje_descuento, 10);
    assert.equal(l.total, 10800);
    assert.equal(l.valor_cuota, 10800);
    assert.deepEqual(ventas.map(v => [v.id, v.total]).sort((a, b) => a[0] - b[0]), [[s.orden.id, 8000], [s.mixta.id, 4000]]);
    const planilla = await s.planilla();
    assert.deepEqual(planilla.filas.map(v => v.id), [s.aparte.id]);
    assert.equal(planilla.totales.importe_haberes, 19000);
    assert.equal(await s.cupo(), 12000);
    await assert.rejects(s.liquidar(datos), { status: 409 });
    const informe = await s.get("/listados/liquidaciones", { f_forma_pago: forma, f_estado: "PAGADA" });
    assert.equal(informe.total, 1);
    assert.equal(informe.totales.total, 10800);
    const caja = await s.caja();
    assert.equal(caja.ventas_total, 16000);
    assert.equal(caja.ventas_efectivo, 4000);
    assert.equal(caja.efectivo.otros_cobros, efectivo ? 10800 : 0);
    assert.equal(caja.saldo_esperado, efectivo ? 14800 : 4000);
  });
}

test("el descuento por haberes se firma en cuotas, libera cupo y no agrega efectivo a la caja", async t => {
  const s = await escenario(t);
  const datos = { forma_pago: "DESCUENTO_HABERES", cuotas: 3 };
  await assert.rejects(s.liquidar(datos, s.comedor), { status: 403 });
  await assert.rejects(s.liquidar({ ...datos, pagada: true }), { status: 400 });
  await assert.rejects(s.liquidar({ ...datos, porcentaje_descuento: 101 }), { status: 400 });
  assert.equal(await s.cupo(), 0);
  const { id } = await s.liquidar(datos);
  const ruta = "/liquidaciones/" + id;
  const { liquidacion: l } = await s.get(ruta);
  assert.equal(l.estado, "PENDIENTE");
  assert.equal(l.fecha_pago, null);
  assert.equal(l.forma_pago, "DESCUENTO_HABERES");
  assert.equal(l.cuotas, 3);
  assert.equal(l.total, 12000);
  assert.equal(l.valor_cuota, 4000);
  assert.equal(await s.cupo(), 12000);
  await s.post(ruta + "/pagar", { recibo: "DEP-123" });
  await assert.rejects(s.post(ruta + "/pagar", { recibo: "DEP-123" }), { status: 409 });
  assert.equal((await s.get(ruta)).liquidacion.estado, "PAGADA");
  assert.equal((await s.caja()).saldo_esperado, 4000);
  await s.post(ruta + "/anular", { motivo: "Corrección de la liquidación" });
  assert.equal(await s.cupo(), 0);
  assert.equal((await s.planilla()).totales.importe_haberes, 19000);
});
