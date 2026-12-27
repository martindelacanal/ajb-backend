"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../lib/api");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const N = require("../lib/negocio");
const { sembrarPredio } = require("../lib/semilla");
const { hoy } = require("../lib/util");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, modo: "local", origen: "LOCAL", codigoPredio: "MIRAMAR", sesion: {} };
  await db.tx(tx => sembrarPredio(tx, ctx, "MIRAMAR"));
  const almacen = (await N.bocaAlmacen(db, ctx)).id;
  const comedor = (await db.get("SELECT id FROM predio_boca WHERE nombre = 'Comedor'")).id;
  const otra = (await db.get("SELECT id FROM predio_boca WHERE nombre = 'Confitería'")).id;
  const llamar = (usuario, codigoPredio = "MIRAMAR") => (metodo, ruta, body = {}, query = {}) =>
    api.ejecutar({ ...ctx, usuario, body, query, codigoPredio }, metodo, ruta);
  const admin = llamar({ id: 90, nombre: "Administración", rol: "ADMIN" });
  const deposito = llamar({ id: 91, nombre: "Depósito", rol: "SUPERVISOR", bocas: [almacen] });
  const salon = llamar({ id: 92, nombre: "Salón", rol: "SUPERVISOR", bocas: [comedor] });
  const saldo = (boca, id) => N.stockActual(db, ctx, boca, id);
  return { db, almacen, comedor, otra, llamar, admin, deposito, salon, saldo };
}

const producto = { nombre: "Café", precio_compra: 1000, margen: 40, destino: "VENTA_DIRECTA" };

test("las opciones de alta muestran el margen sólo de las bocas asignadas a Supervisión", async t => {
  const { admin, salon, llamar, comedor, almacen } = await escenario(t);
  const ruta = "/opciones/bocas_producto";
  await admin("PUT", "/bocas/" + comedor, { margen_venta: 0 });
  await admin("PUT", "/bocas/" + almacen, { margen_venta: 40 });
  assert.deepEqual((await salon("GET", ruta)).map(f => [f.valor, f.margen_venta]), [[comedor, 0]]);
  assert.equal((await admin("GET", ruta)).find(f => f.valor === almacen).margen_venta, 40);
  assert.ok((await salon("GET", "/opciones/bocas")).every(f => f.margen_venta === undefined));
  const cajero = llamar({ id: 93, nombre: "Caja", rol: "CAJERO", bocas: [almacen] });
  await assert.rejects(cajero("GET", ruta), { status: 403 });
});

test("Supervisión sin Almacén puede dar de alta, consultar y editar el producto y su precio general", async t => {
  const { salon, comedor, almacen, saldo, db } = await escenario(t);
  const { id } = await salon("POST", "/productos", { ...producto, cantidad_almacen: 3, boca_stock_id: comedor });
  const ruta = "/productos/" + id;
  assert.equal(await saldo(comedor, id), 3);
  assert.equal(await saldo(almacen, id), 0);
  const ficha = await salon("GET", ruta);
  assert.equal(ficha.producto.precio_compra, 1000);
  assert.equal(ficha.producto.margen, 40);
  assert.equal(ficha.producto.precio_venta, 1400);
  assert.deepEqual(ficha.stock.map(f => [f.boca_id, f.cantidad]), [[comedor, 3]]);
  await salon("PUT", ruta, { nombre: "Café molido", codigo: "00123", precio_compra: 2000, margen: 25 });
  const editado = (await salon("GET", ruta)).producto;
  assert.equal(editado.nombre, "Café molido");
  assert.equal(editado.codigo, "00123");
  assert.equal(editado.precio_venta, 2500);
  await salon("PUT", ruta, { precio_venta_manual: 2700 });
  assert.equal((await salon("GET", ruta)).producto.precio_venta, 2700);
  const auditoria = await db.all("SELECT usuario_id FROM predio_auditoria WHERE entidad = 'producto' AND entidad_id = ?", [id]);
  assert.deepEqual(auditoria.map(f => f.usuario_id), [92, 92, 92]);
});

test("una cuenta de Supervisión sin bocas activas accede sólo a los datos generales del producto", async t => {
  const { llamar, admin, comedor } = await escenario(t);
  const operar = llamar({ id: 94, nombre: "Supervisión", rol: "SUPERVISOR", bocas: [] });
  const { id } = await operar("POST", "/productos", { ...producto, cantidad_almacen: 0 });
  const ruta = "/productos/" + id;
  await admin("PUT", ruta, { margenes_boca: [{ boca_id: comedor, margen: 20 }] });
  await operar("PUT", ruta, { precio_compra: 2000 });
  const ficha = await operar("GET", ruta);
  assert.equal(ficha.producto.precio_venta, 2800);
  assert.deepEqual(ficha.stock, []);
  assert.deepEqual(ficha.margenes_boca, []);
  assert.deepEqual(ficha.precios.map(f => f.boca_id), [null, null]);
});

test("el alta inicial y el ajuste de Almacén respetan las bocas asignadas, incluso con la boca predeterminada", async t => {
  const { db, salon, deposito, almacen, otra, saldo } = await escenario(t);
  for (const destino of [{}, { boca_stock_id: almacen }, { boca_stock_id: otra }]) {
    await assert.rejects(salon("POST", "/productos", { ...producto, cantidad_almacen: 5, ...destino }), { status: 403 });
  }
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_producto")).n, 0);
  const { id } = await deposito("POST", "/productos", { ...producto, cantidad_almacen: 5 });
  const ruta = "/productos/" + id;
  assert.equal(await saldo(almacen, id), 5);
  await assert.rejects(salon("PUT", ruta, { nombre: "No guardar", cantidad_almacen: 0 }), { status: 403 });
  assert.equal((await deposito("GET", ruta)).producto.nombre, producto.nombre);
  assert.equal(await saldo(almacen, id), 5);
  await deposito("PUT", ruta, { cantidad_almacen: 8 });
  assert.equal(await saldo(almacen, id), 8);
  const movimientos = await db.all("SELECT boca_id, cantidad, usuario_id FROM predio_movimiento WHERE producto_id = ? ORDER BY id", [id]);
  assert.deepEqual(movimientos.map(m => [m.boca_id, m.cantidad, m.usuario_id]), [[almacen, 5, 91], [almacen, 3, 91]]);
});

test("la ficha y la edición de excepciones se limitan a las bocas propias sin borrar márgenes de otras bocas", async t => {
  const { admin, salon, comedor, otra } = await escenario(t);
  const ajena = { boca_id: otra, margen: 60 };
  await assert.rejects(salon("POST", "/productos", { ...producto, margenes_boca: [ajena] }), { status: 403 });
  const { id } = await admin("POST", "/productos", { ...producto, boca_stock_id: otra, cantidad_almacen: 12,
    margenes_boca: [{ boca_id: comedor, margen: 10 }, ajena] });
  const ruta = "/productos/" + id;
  const consultar = () => salon("GET", ruta);
  const ficha = await consultar();
  assert.deepEqual(ficha.stock.map(f => f.boca_id), [comedor]);
  assert.deepEqual(ficha.margenes_boca.map(f => [f.boca_id, f.margen]), [[comedor, 10]]);
  assert.deepEqual(new Set(ficha.precios.map(f => f.boca_id)), new Set([null, comedor]));
  const propia = { boca_id: comedor, margen: 0 };
  await assert.rejects(salon("PUT", ruta, { precio_compra: 500, margenes_boca: [propia, { ...ajena, margen: 15 }] }), { status: 403 });
  const intacta = await consultar();
  assert.equal(intacta.producto.precio_compra, 1000);
  assert.equal(intacta.margenes_boca[0].margen, 10);
  await salon("PUT", ruta, { precio_compra: 2000, margenes_boca: [propia] });
  assert.equal((await consultar()).margenes_boca[0].precio_venta, 2000);
  await salon("PUT", ruta, { margenes_boca: [] });
  const final = await consultar();
  assert.equal(final.margenes_boca[0].margen, null);
  assert.equal(final.margenes_boca[0].precio_venta, 2800);
  assert.deepEqual(new Set(final.precios.map(f => f.boca_id)), new Set([null, comedor]));
  const completa = await admin("GET", ruta);
  assert.equal(completa.margenes_boca.find(f => f.boca_id === otra).margen, 60);
  assert.deepEqual(completa.precios.filter(f => f.boca_id === otra).map(f => f.precio_venta), [3200, 1600]);
});

test("Supervisión no puede eliminar productos y las cuentas de Caja y Seguridad no pueden abrir ni editar fichas", async t => {
  const { admin, salon, deposito, llamar, almacen } = await escenario(t);
  const { id } = await admin("POST", "/productos", producto);
  for (const supervisor of [salon, deposito]) {
    await assert.rejects(supervisor("POST", "/productos/eliminar/previa", { ids: [id] }), { status: 403 });
    await assert.rejects(supervisor("POST", "/productos/eliminar", { ids: [id] }), { status: 403 });
  }
  for (const rol of ["CAJERO", "SEGURIDAD"]) {
    const operar = llamar({ id: 93, nombre: rol, rol, bocas: [almacen] });
    await assert.rejects(operar("GET", "/productos/" + id), { status: 403 });
    await assert.rejects(operar("PUT", "/productos/" + id, { precio_compra: 1 }), { status: 403 });
    await assert.rejects(operar("POST", "/productos", { nombre: "Otro producto" }), { status: 403 });
  }
  assert.equal((await admin("GET", "/productos/" + id)).producto.precio_compra, 1000);
});

test("para registrar compras y abrir el comprobante completo Supervisión sigue necesitando Almacén", async t => {
  const { admin, salon, deposito, almacen, saldo } = await escenario(t);
  const { id } = await admin("POST", "/productos", producto);
  const proveedor = await admin("POST", "/proveedores", { razon_social: "Distribuidora" });
  const factura = { proveedor_id: proveedor.id, factura: "F-1", fecha_factura: hoy(), total_factura: 2000,
    items: [{ producto_id: id, cantidad: 2, precio_unitario: 1000 }] };
  await assert.rejects(salon("POST", "/compras", factura), { status: 403 });
  const compra = await deposito("POST", "/compras", factura);
  assert.equal(await saldo(almacen, id), 2);
  const ruta = "/compras/" + compra.id;
  assert.equal((await deposito("GET", ruta)).compra.boca_id, almacen);
  await assert.rejects(salon("GET", ruta), { status: 403 });
});

test("el historial por código muestra proveedores y costos pagados, también sin acceso al comprobante completo", async t => {
  const { admin, deposito, salon, llamar, almacen } = await escenario(t);
  const ruta = "/listados/compras_productos";
  const { id } = await admin("POST", "/productos", { ...producto, codigo: "00123456" });
  const otro = await admin("POST", "/productos", { ...producto, nombre: "Café en grano", codigo: "00123457" });
  const a = await admin("POST", "/proveedores", { razon_social: "Norte" });
  const b = await admin("POST", "/proveedores", { razon_social: "Sur" });
  const item = { producto_id: id, cantidad: 2, precio_unitario: 12.345 };
  await admin("POST", "/compras", { proveedor_id: a.id, factura: "F-1", fecha_factura: "2026-11-01",
    items: [item, { ...item, producto_id: otro.id }], total_factura: 49.38 });
  await admin("POST", "/compras", { proveedor_id: b.id, remito: "R-2", fecha_remito: "2026-11-02",
    items: [{ ...item, precio_unitario: 10 }], total_factura: 20 });
  const anulada = await admin("POST", "/compras", { proveedor_id: b.id, factura: "ANU", fecha_factura: "2026-11-03",
    items: [item], total_factura: 24.69 });
  await admin("POST", "/compras/" + anulada.id + "/anular", { motivo: "Duplicada" });
  await admin("POST", "/compras/temporal", { proveedor_id: a.id, factura: "BORRADOR", operacion: "a".repeat(32), items: [item] });

  const sinBocas = llamar({ id: 96, rol: "SUPERVISOR", bocas: [] });
  for (const consultar of [salon, sinBocas]) {
    assert.ok((await consultar("GET", ruta + "/meta")).columnas.some(c => c.clave === "precio_unitario"));
    const r = await consultar("GET", ruta, {}, { q: "00123456" });
    assert.deepEqual(r.filas.map(f => [f.fecha_factura, f.proveedor, f.precio_unitario, f.factura || f.remito, f.detalle_disponible]),
      [["2026-11-02", "Sur", 10, "R-2", 0], ["2026-11-01", "Norte", 12.345, "F-1", 0]]);
    assert.deepEqual(r.totales, { cantidad: 4, subtotal: 44.69 });
    const csv = await consultar("GET", ruta, {}, { formato: "csv", f_producto: id });
    assert.match(csv.csv, /12,345/);
    assert.doesNotMatch(csv.csv, /ANU|BORRADOR|en grano|detalle_disponible/);
    assert.equal((await consultar("GET", ruta, {}, { f_producto: id, f_desde: "2026-11-02" })).total, 1);
  }
  for (const consultar of [admin, deposito]) {
    const r = await consultar("GET", ruta, {}, { f_producto: id });
    assert.equal(r.total, 4);
    assert.ok(r.filas.every(f => f.detalle_disponible === 1));
    assert.deepEqual(r.totales, { cantidad: 4, subtotal: 44.69 });
  }
  for (const [rol, codigo] of [["SUPERVISOR", "PARADOR"], ["CAJERO", "MIRAMAR"], ["SEGURIDAD", "MIRAMAR"]]) {
    const consultar = llamar({ id: 97, rol, bocas: [almacen] }, codigo);
    await assert.rejects(consultar("GET", ruta + "/meta"), { status: 403 });
    await assert.rejects(consultar("GET", ruta, {}, { formato: "csv" }), { status: 403 });
  }
});
