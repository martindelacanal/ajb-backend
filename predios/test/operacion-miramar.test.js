"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { ajustarMiramar } = require("../lib/ajuste-miramar");
const N = require("../lib/negocio");
const api = require("../lib/api");
const { prepararCaja } = require("../lib/api/recepcion");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", sesion: {},
    usuario: { id: 1, rol: "ADMIN", nombre: "Administración", bocas: [] } };
  await db.tx(tx => sembrarPredio(tx, ctx, ctx.codigoPredio));
  const insertar = (tabla, datos) => N.insertar(db, ctx, "predio_" + tabla, datos);
  const pedir = (metodo, ruta, datos = {}, actor = ctx) => api.ejecutar({ ...actor, query: datos, body: datos }, metodo, ruta);
  return { db, ctx, insertar, pedir };
}

test("la migración no toca una caja en uso ni revoca delegaciones posteriores", async t => {
  const { db, ctx, insertar } = await escenario(t);
  await N.actualizar(db, ctx, "predio_caja", 5, { boca_id: 5, nombre: "Caja 2" });
  const base = { nombre: "Puesto", activo: 1, gestionar_reservas: 1, puede_anular_ticket: 1, puede_cerrar_caja: 1, debe_cambiar_clave: 0 };
  const id = await insertar("usuario", { ...base, rol: "SUPERVISOR", usuario: "supervision" });
  const cajero = await insertar("usuario", { ...base, rol: "CAJERO", usuario: "recepcion" });
  const turno = await insertar("turno", { caja_id: 5, boca_id: 5, usuario_id: cajero, usuario_nombre: "Puesto", inicio: "2026-12-28 14:00:00", estado: "ABIERTO" });
  const aplicar = () => db.tx(tx => ajustarMiramar(tx, 1));
  assert.equal(await aplicar(), false);
  assert.equal((await N.obtener(db, ctx, "predio_caja", 5)).activo, 1);
  assert.equal((await N.obtener(db, ctx, "predio_usuario", id)).gestionar_reservas, 0);
  assert.equal((await N.obtener(db, ctx, "predio_usuario", id)).puede_anular_ticket, 1);
  assert.equal((await N.obtener(db, ctx, "predio_usuario", cajero)).gestionar_reservas, 1);
  await N.actualizar(db, ctx, "predio_turno", turno, { estado: "CERRADO" });
  assert.equal(await aplicar(), true);
  assert.equal((await N.obtener(db, ctx, "predio_caja", 5)).activo, 0);
  await N.actualizar(db, ctx, "predio_usuario", id, { gestionar_reservas: 1 });
  await N.actualizar(db, ctx, "predio_caja", 5, { activo: 1 });
  await aplicar();
  assert.equal((await N.obtener(db, ctx, "predio_usuario", id)).gestionar_reservas, 1);
  assert.equal((await N.obtener(db, ctx, "predio_caja", 5)).activo, 1);
});

test("el vínculo de reservas filtra las opciones y rechaza el cobro directo en otra boca", async t => {
  const { db, ctx, insertar, pedir } = await escenario(t);
  await assert.rejects(pedir("PUT", "/config", { reservas_boca_id: 1 }), { status: 409 });
  await pedir("PUT", "/config", { reservas_boca_id: 6 });
  const opciones = await pedir("GET", "/opciones/cajas_reserva");
  assert.deepEqual(opciones.map(x => x.boca_id), [6]);
  assert.equal((await prepararCaja(db, ctx, { caja_id: opciones[0].valor })).boca_id, 6);
  await insertar("caja_movimiento", { caja_id: 1, boca_id: 2, tipo: "INGRESO", importe: 200,
    fecha: "2026-12-21 09:00:00", concepto: "SALDO_ESTADIA", recibo: "R-0002" });
  await assert.rejects(prepararCaja(db, ctx, { caja_id: 1 }), { status: 409 });
  await assert.rejects(prepararCaja(db, ctx, { caja_id: 1 }, "R-0003"), { status: 409 });
  assert.equal((await prepararCaja(db, ctx, { caja_id: 1 }, "R-0002")).caja_id, 1);
  await assert.rejects(pedir("GET", "/opciones/cajas_reserva", {}, { ...ctx, usuario: { rol: "CAJERO" } }), { status: 403 });
  await pedir("PUT", "/config", { reservas_boca_id: "" });
  assert.ok((await pedir("GET", "/opciones/cajas_reserva")).length > 1);
});

test("sólo Recepción en el predio genera pases y el cartel apunta al servidor público sin claves", async t => {
  const { ctx, pedir } = await escenario(t);
  const agente = {
    estadoPublico: () => ({ servidor: "https://prueba.example.org/api/" }),
    recepcion: async (accion, datos) => ({ accion, datos }),
  };
  const operador = { ...ctx, servicios: { agente }, usuario: { id: 2, rol: "CAJERO", gestionar_reservas: 1 } };
  const ruta = "/recepcion/pase-dia";
  assert.deepEqual(await pedir("GET", ruta, {}, operador), { url: "https://prueba.example.org/api/predios-app/MIRAMAR/dia.html" });
  const b = { dni: "99000002", perfil: "particular", verificado: true };
  assert.deepEqual(await pedir("POST", ruta, { ...b, id: 92 }, operador), { accion: "paseDia", datos: b });
  for (const cambio of [{ usuario: { rol: "SUPERVISOR" } }, { usuario: { rol: "SEGURIDAD" } }, { origen: "REMOTO" }, { codigoPredio: "OTRO" }]) {
    await assert.rejects(pedir("POST", ruta, b, { ...operador, ...cambio }), { status: 403 });
  }
  await assert.rejects(pedir("POST", ruta, b, { ...operador, modo: "central" }), { status: 409 });
});

test("proyección por boca y categoría, sin duplicar tickets, insumos, anulaciones ni alquileres", async t => {
  const { ctx, insertar, pedir } = await escenario(t);
  const supervisor = { ...ctx, usuario: { id: 2, rol: "SUPERVISOR", bocas: [2] } };
  const bebida = await insertar("producto", { nombre: "Gaseosa", destino: "VENTA_DIRECTA", activo: 1 });
  const plato = await insertar("producto", { nombre: "Porción", destino: "VENTA_COMPUESTA", activo: 1 });
  const insumo = await insertar("producto", { nombre: "Harina", destino: "INSUMO", unidad: "KG", activo: 1 });
  const otra = await insertar("producto", { nombre: "Otra boca", destino: "VENTA_DIRECTA", activo: 1 });
  for (const [boca_id, producto_id, cantidad] of [[2, bebida, 3], [3, bebida, 100], [2, insumo, 0.5], [3, otra, 2]]) {
    await insertar("stock", { boca_id, producto_id, cantidad });
  }
  async function venta(boca_id, estado, fecha) {
    const venta_id = await insertar("venta", { boca_id, caja_id: 1, fecha, total: 640, estado, forma_pago: "EFECTIVO" });
    for (const [producto_id, cantidad, destino] of [[bebida, 5, "VENTA_DIRECTA"], [bebida, 2, "VENTA_DIRECTA"], [plato, 3, "VENTA_COMPUESTA"], [bebida, 20, "ALQUILER"]]) {
      await insertar("venta_item", { venta_id, producto_id, cantidad, destino, precio_unitario: 10, subtotal: 10 * cantidad });
    }
    await insertar("movimiento", { fecha, boca_id, producto_id: insumo, tipo: "VENTA", cantidad: -0.625, referencia_tipo: "venta", referencia_id: venta_id });
  }
  await venta(2, "CONFIRMADA", "2026-12-27 23:59:59");
  await venta(2, "ANULADA", "2026-12-26 14:00:00");
  await venta(2, "CONFIRMADA", "2026-12-28 00:00:00");
  await venta(3, "CONFIRMADA", "2026-12-26 14:00:00");
  const datos = { categoria: " Gaseosas ", productos: [bebida] };
  await assert.rejects(pedir("PUT", "/productos/categoria/lote", datos, supervisor), { status: 403 });
  await pedir("PUT", "/productos/categoria/lote", datos);
  assert.ok(!Object.keys((await pedir("GET", "/config")).config).some(k => k.startsWith("producto.categoria.")));
  const consulta = { desde: "2026-12-26", hasta: "2026-12-27", dias: 3 };
  const proyectar = (q = {}, actor = supervisor) => pedir("GET", "/estadisticas/proyeccion", { ...consulta, ...q }, actor);
  const { filas, muestra } = await proyectar();
  assert.equal(muestra, 2);
  assert.equal(filas.length, 3);
  const b = filas.find(f => f.id === bebida);
  assert.deepEqual([b.categoria, b.vendido, b.importe, b.estimado, b.stock, b.compra], ["Gaseosas", 7, 70, 11, 3, 8]);
  assert.equal(filas.find(f => f.id === plato).compra, 0);
  assert.equal(filas.find(f => f.id === insumo).compra, 0.438);
  assert.equal((await proyectar({}, ctx)).filas.find(f => f.id === bebida).compra, 0);
  await assert.rejects(proyectar({ boca_id: 3 }), { status: 403 });
  await assert.rejects(proyectar({}, { ...ctx, usuario: { rol: "CAJERO" } }), { status: 403 });
  for (const invalida of [{ dias: "1.5" }, { dias: 0 }, { hasta: "2026-02-29" }, { desde: "2026-12-30" }]) {
    await assert.rejects(proyectar(invalida));
  }
});
