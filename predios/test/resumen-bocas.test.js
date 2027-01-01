"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");

const dia = { desde: "2026-12-27", hasta: "2026-12-27" };
const importes = ({ costo, vendido, sin_costo }) => ({ costo, vendido, sin_costo });
const ventas = ({ vendido, mediodia, noche }) => ({ vendido, mediodia, noche });

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", sesion: {},
    usuario: { id: 1, rol: "ADMIN", nombre: "Administración", bocas: [] } };
  await db.tx(tx => sembrarPredio(tx, ctx, ctx.codigoPredio));
  const bocas = await db.all("SELECT id, nombre FROM predio_boca WHERE activo = 1");
  const id = nombre => bocas.find(b => b.nombre === nombre).id;
  const almacen = id("Almacén"), comedor = id("Comedor"), confiteria = id("Confitería");
  const insertar = (tabla, datos) => N.insertar(db, ctx, tabla, datos);
  const producto = (nombre, precio_compra) => insertar("predio_producto", {
    nombre, precio_compra, activo: 1, destino: "VENTA_DIRECTA",
  });
  const precio = (producto_id, fecha, precio_compra, boca_id = null) => insertar("predio_precio_historial", {
    producto_id, fecha, precio_compra, boca_id, origen: boca_id ? "EDICION_BOCA" : "EDICION",
  });
  const envio = (producto_id, cantidad, datos = {}) => insertar("predio_solicitud", {
    producto_id, cantidad, boca_origen_id: almacen, boca_destino_id: confiteria, estado: "RECIBIDA",
    fecha_solicitud: "2026-12-27 09:00:00", fecha_despacho: "2026-12-27 10:00:00",
    fecha_recepcion: "2026-12-27 11:00:00", ...datos,
  });
  const venta = async (boca_id, total, datos = {}) => {
    const caja = await db.get("SELECT id FROM predio_caja WHERE boca_id = ? LIMIT 1", [boca_id]);
    return insertar("predio_venta", { boca_id, caja_id: caja.id, total, fecha: "2026-12-27 12:00:00",
      estado: "CONFIRMADA", forma_pago: "EFECTIVO", ...datos });
  };
  const consultar = (query = {}, usuario = ctx.usuario) =>
    api.ejecutar({ ...ctx, query, usuario }, "GET", "/estadisticas/resumen-bocas");
  return { db, bocas, comedor, confiteria, insertar, producto, precio, envio, venta, consultar };
}

test("el resumen abre en ayer, incluye las bocas sin actividad y respeta las asignaciones de Supervisión", async t => {
  const { bocas, comedor, confiteria, venta, consultar } = await escenario(t);
  const ayer = U.sumarDias(U.hoy(), -1);
  await venta(comedor, 700, { fecha: ayer + " 12:00:00" });
  const admin = await consultar();
  assert.equal(admin.desde, ayer);
  assert.equal(admin.hasta, ayer);
  assert.equal(admin.criterio, "despacho");
  assert.deepEqual(new Set(admin.filas.map(f => f.boca_id)), new Set(bocas.map(b => b.id)));
  assert.equal(admin.totales.vendido, 700);
  const supervisor = { id: 2, rol: "SUPERVISOR", bocas: [confiteria] };
  const propio = await consultar({}, supervisor);
  assert.deepEqual(propio.filas.map(f => f.boca), ["Confitería"]);
  assert.deepEqual(propio.bocas.map(b => b.id), [confiteria]);
  assert.deepEqual(propio.filas[0].productos, []);
  assert.deepEqual(importes(propio.filas[0]), { costo: 0, vendido: 0, sin_costo: 0 });
  assert.deepEqual(importes(propio.totales), importes(propio.filas[0]));
  const sinAsignacion = await consultar({}, { ...supervisor, bocas: [] });
  assert.deepEqual(sinAsignacion.filas, []);
  assert.deepEqual(sinAsignacion.bocas, []);
  await assert.rejects(consultar({ boca_id: String(comedor) }, supervisor), { status: 403 });
  for (const rol of ["CAJERO", "SEGURIDAD"]) {
    await assert.rejects(consultar({}, { ...supervisor, rol }), { status: 403 });
  }
});

test("cada recepción usa el costo general al despacho, redondea por renglón y avisa los costos faltantes", async t => {
  const { confiteria, producto, precio, envio, consultar } = await escenario(t);
  const cafe = await producto("Café", 99);
  await precio(cafe, "2026-12-26 14:00:00", 10);
  await precio(cafe, "2026-12-26 14:00:00", 12.345);
  await precio(cafe, "2026-12-27 09:30:00", 90, confiteria);
  await precio(cafe, "2026-12-27 10:01:00", 99);
  await envio(cafe, 1);
  await envio(cafe, 1, { baja_automatica: 1 });
  await envio(cafe, 0.5);
  const sinPrecio = await producto("Harina", 0);
  await precio(sinPrecio, "2026-12-26 14:00:00", 0);
  await envio(sinPrecio, 5);
  await envio(await producto("Pan", 0), 3);
  const informe = await consultar({ ...dia, criterio: "recepcion" });
  // 12,35 + 12,35 + 6,17. Los dos renglones sin costo quedan identificados.
  assert.deepEqual(importes(informe.totales), { costo: 30.87, vendido: 0, sin_costo: 2 });
  const fila = informe.filas.find(f => f.boca_id === confiteria);
  assert.deepEqual(importes(fila), importes(informe.totales));
  assert.deepEqual(fila.productos.map(p => [p.producto, p.cantidad, p.costo_unitario, p.costo]), [
    ["Café", 1, 12.345, 12.35], ["Café", 1, 12.345, 12.35], ["Café", 0.5, 12.345, 6.17],
    ["Harina", 5, null, null], ["Pan", 3, null, null],
  ]);
});

test("sin diferencias se conserva cada renglón del envío con cantidad, unidad y costo al despacho", async t => {
  const { comedor, insertar, precio, envio, consultar } = await escenario(t);
  const queso = await insertar("predio_producto", {
    nombre: "Queso", unidad: "KG", precio_compra: 10500, activo: 1, destino: "VENTA_DIRECTA",
  });
  await precio(queso, "2026-12-26 10:00:00", 9500);
  await precio(queso, "2026-12-28 09:00:00", 10500);
  const fechas = { fecha_despacho: "2026-12-27 17:07:58", fecha_recepcion: "2026-12-28 11:57:39" };
  const id = await envio(queso, 3.91, { ...fechas, boca_destino_id: comedor, lote: 97 });
  await envio(queso, 2, fechas); // Otra boca.
  const filtro = { ...dia, hasta: "2026-12-28", boca_id: comedor };
  const [fila] = (await consultar(filtro)).filas;
  assert.equal(fila.comparacion.diferencia, 0);
  assert.deepEqual(fila.comparacion.detalle, []);
  assert.deepEqual(fila.productos, [{
    id, lote: 97, producto: "Queso", cantidad: 3.91, unidad: "KG",
    costo_unitario: 9500, costo: 37145, criterio: "ambos", ...fechas,
  }]);
  const [recibida] = (await consultar({ ...filtro, criterio: "recepcion" })).filas;
  assert.deepEqual(recibida.productos, fila.productos);
});

test("la fecha del ingreso y la del despacho pueden diferir, y un envío cancelado nunca suma", async t => {
  const { producto, precio, envio, consultar } = await escenario(t);
  const pan = await producto("Pan", 100);
  await precio(pan, "2026-12-26 10:00:00", 100);
  await envio(pan, 1, { fecha_recepcion: "2026-12-28 00:00:00" });
  await envio(pan, 2, { estado: "DESPACHADA", fecha_recepcion: null });
  await envio(pan, 4, { estado: "ANULADA", fecha_recepcion: null, fecha_anulacion: "2026-12-27 10:30:00" });
  await envio(pan, 8, { estado: "PENDIENTE", fecha_despacho: null, fecha_recepcion: null });
  assert.equal((await consultar({ ...dia, criterio: "recepcion" })).totales.costo, 0);
  const salida = await consultar(dia);
  assert.equal(salida.criterio, "despacho");
  assert.equal(salida.totales.costo, 300);
  const fila = salida.filas.find(f => f.costo === 300);
  const { detalle } = fila.comparacion;
  assert.deepEqual(fila.productos, detalle);
  assert.deepEqual(detalle.map(d => [d.costo, d.fecha_recepcion]), [[100, "2026-12-28 00:00:00"], [200, null]]);
  const periodo = { ...dia, hasta: "2026-12-28" };
  assert.equal((await consultar({ ...periodo, criterio: "recepcion" })).totales.costo, 100);
  assert.equal((await consultar({ ...periodo, criterio: "despacho" })).totales.costo, 300);
});

test("el detalle del Comedor explica la diferencia del 27 y la recepción del 28 sin volver a contar el envío", async t => {
  const { comedor, producto, precio, envio, consultar } = await escenario(t);
  const boca = { boca_destino_id: comedor };
  const picadillo = await producto("Picadillo", 919);
  const aceitunas = await producto("Aceitunas", 43204.90);
  await precio(picadillo, "2026-12-26 10:00:00", 919);
  await precio(aceitunas, "2026-12-26 10:00:00", 43204.90);
  await precio(aceitunas, "2026-12-28 09:00:00", 50000);
  const recibido = "2026-12-28 11:57:39";
  await envio(picadillo, 1, boca); // Ambas fechas dentro del período.
  await envio(aceitunas, 1, { ...boca, lote: 105, fecha_despacho: "2026-12-27 19:26:10", fecha_recepcion: recibido });
  const id = await envio(picadillo, 24, { ...boca, lote: 104, fecha_despacho: "2026-12-27 19:25:36", fecha_recepcion: recibido });
  const filtro = { ...dia, boca_id: comedor };
  const informe = async cambios => (await consultar({ ...filtro, ...cambios })).filas[0];
  const { comparacion: salida, productos } = await informe();
  assert.deepEqual(productos.map(p => [p.producto, p.cantidad, p.criterio]),
    [["Picadillo", 1, "ambos"], ["Picadillo", 24, "despacho"], ["Aceitunas", 1, "despacho"]]);
  assert.deepEqual(productos.slice(1), salida.detalle);
  assert.deepEqual([salida.enviado, salida.recibido, salida.diferencia], [66179.90, 919, 65260.90]);
  assert.deepEqual(salida.detalle.map(d => [d.producto, d.cantidad, d.costo, d.criterio]),
    [["Picadillo", 24, 22056, "despacho"], ["Aceitunas", 1, 43204.90, "despacho"]]);
  const item = salida.detalle[0];
  assert.deepEqual([item.id, item.lote, item.fecha_despacho, item.fecha_recepcion], [id, 104, "2026-12-27 19:25:36", recibido]);
  const recibida = await informe({ criterio: "recepcion" });
  assert.deepEqual(recibida.comparacion, salida);
  assert.deepEqual(recibida.productos, productos);
  const { comparacion: ingreso } = await informe({ desde: "2026-12-28", hasta: "2026-12-28" });
  assert.equal(ingreso.diferencia, -65260.90);
  assert.deepEqual(ingreso.detalle.map(d => d.criterio), ["recepcion", "recepcion"]);
  const ambosDias = await informe({ hasta: "2026-12-28" });
  assert.deepEqual(ambosDias.comparacion.detalle, []);
  assert.deepEqual(ambosDias.productos, productos.map(p => ({ ...p, criterio: "ambos" })));
});

test("Supervisión ve solo las diferencias propias aunque se compensen o falte el costo", async t => {
  const { comedor, confiteria, producto, precio, envio, consultar } = await escenario(t);
  const pan = await producto("Pan", 10.125);
  await precio(pan, "2026-12-26 08:00:00", 10.125);
  const enCamino = { estado: "DESPACHADA", fecha_recepcion: null };
  await envio(pan, 1, { ...enCamino, boca_destino_id: comedor });
  await envio(pan, 1, { fecha_solicitud: "2026-12-26 09:00:00", fecha_despacho: "2026-12-26 23:59:59" });
  await envio(pan, 1, enCamino);
  await envio(await producto("Leche", 0), 3, enCamino);
  const supervisor = { id: 2, rol: "SUPERVISOR", bocas: [confiteria] };
  const { filas } = await consultar(dia, supervisor);
  assert.deepEqual(filas.map(f => f.boca_id), [confiteria]);
  const c = filas[0].comparacion;
  assert.deepEqual([c.diferencia, c.sin_costo_enviado, c.sin_costo_recibido], [0, 1, 0]);
  assert.deepEqual(c.detalle.map(d => [d.criterio, d.costo]), [["recepcion", 10.13], ["despacho", 10.13], ["despacho", null]]);
  assert.deepEqual(filas[0].productos, c.detalle);
  assert.deepEqual(filas[0].productos.map(p => p.costo_unitario), [10.125, 10.125, null]);
});

test("el informe suma una vez cada ticket confirmado y filtra ambos importes por boca y día", async t => {
  const { comedor, confiteria, producto, precio, envio, venta, insertar, consultar } = await escenario(t);
  const leche = await producto("Leche", 80);
  await precio(leche, "2026-12-26 12:00:00", 80);
  await envio(leche, 2);
  await envio(leche, 3, { boca_destino_id: comedor });
  const venta_id = await venta(confiteria, 90.5, { forma_pago: "MIXTO", fecha: "2026-12-27 00:00:00" });
  await insertar("predio_venta_pago", { venta_id, forma: "EFECTIVO", importe: 50 });
  await insertar("predio_venta_pago", { venta_id, forma: "TRANSFERENCIA", importe: 40.5 });
  await venta(confiteria, 9.5, { fecha: "2026-12-27 23:59:59" });
  await venta(confiteria, 900, { estado: "ANULADA" });
  await venta(confiteria, 400, { fecha: "2026-12-26 23:59:59" });
  await venta(confiteria, 500, { fecha: "2026-12-28 00:00:00" });
  await venta(comedor, 250);
  assert.deepEqual(importes((await consultar(dia)).totales), { costo: 400, vendido: 350, sin_costo: 0 });
  const filtrado = await consultar({ ...dia, boca_id: String(confiteria) });
  assert.deepEqual(filtrado.filas.map(f => f.boca_id), [confiteria]);
  assert.deepEqual(importes(filtrado.totales), { costo: 160, vendido: 100, sin_costo: 0 });
  assert.deepEqual(importes(filtrado.filas[0]), importes(filtrado.totales));
});

test("el corte separa mediodía y noche en cada caja sin duplicar el costo enviado a la boca", async t => {
  const { db, bocas, producto, precio, envio, venta, consultar } = await escenario(t);
  const boca = bocas.find(b => b.nombre === "Proveeduría").id;
  // Los tickets de una caja retirada siguen formando parte de los informes.
  await N.insertar(db, { pid: 1 }, "predio_caja", { nombre: "Caja 2", boca_id: boca, activo: 0 });
  const [caja1, caja2] = await db.all("SELECT id FROM predio_caja WHERE boca_id = ? ORDER BY nombre", [boca]);
  const pan = await producto("Pan", 100);
  await precio(pan, "2026-12-26 10:00:00", 100);
  await envio(pan, 2, { boca_destino_id: boca });
  await venta(boca, 10.5, { caja_id: caja1.id, fecha: "2026-12-27 16:59:59" });
  await venta(boca, 20, { caja_id: caja1.id, fecha: "2026-12-27 17:00:00" });
  await venta(boca, 30, { caja_id: caja2.id, fecha: "2026-12-27 12:00:00" });
  await venta(boca, 40.5, { caja_id: caja2.id, fecha: "2026-12-27 19:30:00" });
  await venta(boca, 500, { caja_id: caja2.id, fecha: "2026-12-27 20:00:00", estado: "ANULADA" });
  await venta(boca, 60, { caja_id: caja1.id, fecha: "2026-12-28 13:30:00" });

  const filtro = { ...dia, boca_id: String(boca), corte: "17:00" };
  const { filas, totales } = await consultar(filtro);
  assert.equal(totales.costo, 200);
  assert.equal(filas[0].costo, 200);
  assert.deepEqual(ventas(totales), { vendido: 101, mediodia: 40.5, noche: 60.5 });
  assert.deepEqual(ventas(filas[0]), ventas(totales));
  const cajas = filas[0].cajas;
  assert.equal(cajas.length, 2);
  const primera = cajas.find(c => c.caja_id === caja1.id);
  const segunda = cajas.find(c => c.caja_id === caja2.id);
  assert.equal(primera.caja, "Caja 1");
  assert.equal(segunda.caja, "Caja 2");
  assert.deepEqual(ventas(primera), { vendido: 30.5, mediodia: 10.5, noche: 20 });
  assert.deepEqual(ventas(segunda), { vendido: 70.5, mediodia: 30, noche: 40.5 });

  const otroCorte = await consultar({ ...filtro, corte: "17:01" });
  assert.deepEqual(ventas(otroCorte.totales), { vendido: 101, mediodia: 60.5, noche: 40.5 });
  const dosDias = await consultar({ ...filtro, hasta: "2026-12-28" });
  assert.deepEqual(ventas(dosDias.totales), { vendido: 161, mediodia: 100.5, noche: 60.5 });
  // Si se vuelve a habilitar, también aparece los días sin ventas.
  await N.actualizar(db, { pid: 1 }, "predio_caja", caja2.id, { activo: 1 });
  const siguiente = await consultar({ ...filtro, desde: "2026-12-28", hasta: "2026-12-28" });
  const sinVentas = siguiente.filas[0].cajas.find(c => c.caja_id === caja2.id);
  assert.deepEqual(ventas(sinVentas), { vendido: 0, mediodia: 0, noche: 0 });
});

test("el resumen rechaza fechas, criterios y horas de corte inválidos", async t => {
  const { consultar } = await escenario(t);
  for (const filtro of [{ desde: "2026-02-30" }, { hasta: "ayer" }, { desde: "2026-12-28" }, { criterio: "otro" },
    { corte: "24:00" }, { corte: "17:60" }, { corte: "9:00" }, { corte: "17:00:00" }]) {
    await assert.rejects(consultar({ ...dia, ...filtro }), { status: 400 });
  }
});
