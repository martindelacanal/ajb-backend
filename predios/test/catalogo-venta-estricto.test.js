"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const api = require("../lib/api");

async function datos(t, nombreBoca = "Proveeduría", codigoPredio = "MIRAMAR") {
  const db = crearSqlite(":memory:", { predioId: 1 });
  asegurarEsquema(db);
  t.after(() => db.cerrar());
  const admin = { db, pid: 1, codigoPredio, modo: "local", origen: "LOCAL", usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx((tx) => sembrarPredio(tx, admin, codigoPredio));
  const boca = await db.get("SELECT id FROM predio_boca WHERE nombre = ?", [nombreBoca]);
  const caja = await db.get("SELECT id FROM predio_caja WHERE boca_id = ? LIMIT 1", [boca.id]);
  const cajero = { ...admin, usuario: { id: 2, rol: "CAJERO", nombre: "Caja", bocas: [boca.id] }, sesion: { boca_id: boca.id, caja_id: caja.id } };
  const llamar = (ctx, m, ruta, body = {}, query = {}) => api.ejecutar({ ...ctx, body, query }, m, ruta);
  const crear = async (destino, nombre, stock, precio = 1000, codigo = null) => {
    const p = await llamar(admin, "POST", "/productos", { nombre, destino, precio_venta_manual: precio, codigo });
    if (stock) await db.tx((tx) => N.moverStock(tx, admin, { bocaId: boca.id, productoId: p.id, cantidad: stock, tipo: "AJUSTE" }));
    return p;
  };
  const ingresarYAgotar = (p, tipo = "ALTA") => db.tx(async tx => {
    const par = { bocaId: boca.id, productoId: p.id };
    await N.moverStock(tx, admin, { ...par, cantidad: 1, tipo });
    await N.moverStock(tx, admin, { ...par, cantidad: -1, tipo: "BAJA" });
  });
  return { db, admin, cajero, boca, crear, llamar, ingresarYAgotar };
}

async function datosParador(t) {
  const d = await datos(t, "Recepción", "PARADOR");
  await d.llamar(d.admin, "PUT", "/bocas/" + d.boca.id, { opciones: { alquileres: false } });
  return d;
}

test("fuera de Miramar el buscador sigue exigiendo stock positivo incluso al escribir", async (t) => {
  const { cajero, crear, llamar } = await datosParador(t);
  const conStock = [];
  const agotados = [];
  for (const destino of ["VENTA_DIRECTA", "VENTA_COMPUESTA", "ALQUILER"]) {
    conStock.push(await crear(destino, `${destino} disponible`, 2));
    agotados.push(await crear(destino, `${destino} agotado`, 0));
    await crear(destino, `${destino} negativo`, -1);
    await crear(destino, `${destino} sin precio`, 2, 0);
  }
  await crear("USO_INTERNO", "Interno positivo", 2);
  const lista = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1" });
  assert.deepEqual(new Set(lista.map((p) => p.id)), new Set(conStock.map((p) => p.id)));
  assert.ok(lista.every((p) => p.stock_boca > 0 && p.precio_venta > 0));
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "agotado" }), []);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "negativo" }), []);
  for (const p of agotados) assert.ok(!lista.some((r) => r.id === p.id));
});

for (const nombre of ["Comedor", "Confitería", "Eventos", "Proveeduría", "Recepción"]) {
  test(nombre + " descuenta los compuestos en negativo y revierte el movimiento al anular", async t => {
    const { db, admin, cajero, boca, crear, llamar, ingresarYAgotar } = await datos(t, nombre);
    const plato = await crear("VENTA_COMPUESTA", "RAVIOLES", 0, 12000, "7790001");
    const sinPrecio = await crear("VENTA_COMPUESTA", "Pasta sin precio", 0, 0);
    await ingresarYAgotar(plato);
    await ingresarYAgotar(sinPrecio);
    for (const q of ["", "ravio", "7790001"]) {
      const lista = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q });
      assert.deepEqual(lista.map(p => p.id), [plato.id]);
      assert.equal(lista[0].sin_control_stock, true);
      assert.equal(lista[0].unidad, null);
    }
    const lectura = await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790001" });
    assert.equal(lectura.estado, "DISPONIBLE");
    assert.equal(lectura.producto.sin_control_stock, true);
    const [aviso] = await llamar(cajero, "GET", "/productos/buscar", {}, { contexto: "aviso", q: "Ravioles" });
    assert.equal(aviso.estado_venta, "DISPONIBLE");
    await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: plato.id, confirmar: true }), { codigo: "STOCK_DISPONIBLE" });
    const cliente = nombre === "Recepción" ? { nombre: "Cliente Prueba", dni: "12345678" } : undefined;
    const vender = p => llamar(cajero, "POST", "/ventas", { forma_pago: "QR", cliente, items: [{ producto_id: p.id, cantidad: 2 }] });
    await assert.rejects(vender(sinPrecio), { codigo: "SIN_PRECIO" });
    const venta = await vender(plato);
    assert.equal(venta.total, 24000);
    assert.equal(venta.ticket.items[0].cantidad, 2);
    assert.equal(await N.stockActual(db, admin, boca.id, plato.id), -2);
    const [agotado] = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "7790001" });
    assert.equal(agotado.stock_boca, -2);
    assert.equal(agotado.sin_control_stock, true);
    const segunda = await vender(plato);
    assert.equal(await N.stockActual(db, admin, boca.id, plato.id), -4);
    await llamar(admin, "POST", "/ventas/" + venta.id + "/anular", { motivo: "Pedido duplicado" });
    assert.equal(await N.stockActual(db, admin, boca.id, plato.id), -2);
    await llamar(admin, "POST", "/ventas/" + segunda.id + "/anular", { motivo: "Pedido cancelado" });
    assert.equal(await N.stockActual(db, admin, boca.id, plato.id), 0);
    const movimientos = await db.all("SELECT tipo, cantidad FROM predio_movimiento WHERE referencia_tipo='venta' AND referencia_id=? ORDER BY id", [venta.id]);
    assert.deepEqual(movimientos.map(m => [m.tipo, m.cantidad]), [["VENTA", -2], ["ANULACION_VENTA", 2]]);
  });
}

test("el nombre de la boca y una bandera del cliente no exceptúan a otros predios", async t => {
  const { cajero, crear, llamar } = await datos(t, "Comedor");
  const plato = await crear("VENTA_COMPUESTA", "Ravioles", 0, 12000);
  const otra = { ...cajero, codigoPredio: "PARADOR" };
  assert.deepEqual(await llamar(otra, "GET", "/productos/buscar", {}, { venta: "1" }), []);
  await assert.rejects(llamar(otra, "POST", "/ventas", {
    forma_pago: "QR", items: [{ producto_id: plato.id, cantidad: 1, sin_control_stock: true }],
  }), { codigo: "SIN_STOCK" });
});

test("el saldo en cero, una venta anterior y su anulación no equivalen a un ingreso en Miramar", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datos(t);
  const directo = await crear("VENTA_DIRECTA", "Agua", 0, 500, "7790020");
  const compuesto = await crear("VENTA_COMPUESTA", "Pastas", 0, 1500, "7790021");
  const mover = (tipo, cantidad) => db.tx(tx => N.moverStock(tx, admin,
    { bocaId: boca.id, productoId: compuesto.id, cantidad, tipo }));
  await db.tx(tx => N.bloquearSaldoStock(tx, admin, boca.id, directo.id));
  await mover("VENTA", -2);
  const noRecibido = { status: 409, codigo: "PRODUCTO_NO_RECIBIDO" };
  for (const [p, codigo] of [[directo, "7790020"], [compuesto, "7790021"]]) {
    for (const query of [{ venta: "1" }, { contexto: "aviso" }]) {
      assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { ...query, q: codigo }), []);
    }
    assert.deepEqual(await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo }),
      { estado: "NO_ENCONTRADO", producto: null });
    await assert.rejects(llamar(cajero, "POST", "/ventas", {
      items: [{ producto_id: p.id, cantidad: 1, sin_control_stock: true }], forma_pago: "QR",
    }), noRecibido);
    await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: p.id, confirmar: true }), noRecibido);
  }
  assert.equal(await N.stockActual(db, admin, boca.id, compuesto.id), -2);
  await mover("ANULACION_VENTA", 2);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1" }), []);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { contexto: "aviso" }), []);
  const aviso = await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { busqueda: "Producto faltante", confirmar: true });
  assert.equal(aviso.puede_vender, false);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 0);
});

test("los compuestos admiten saldo positivo anterior o una entrada real, incluso agotada", async t => {
  const { db, admin, boca, cajero, crear, llamar, ingresarYAgotar } = await datos(t);
  const anterior = await crear("VENTA_COMPUESTA", "Saldo anterior", 0);
  await db.tx(tx => N.insertar(tx, admin, "predio_stock", { boca_id: boca.id, producto_id: anterior.id, cantidad: 1 }));
  const ids = [anterior.id];
  for (const tipo of ["ALTA", "ALTA_INICIAL", "AJUSTE", "AJUSTE_CONTEO", "COMPRA"]) {
    const p = await crear("VENTA_COMPUESTA", "Entrada por " + tipo, 0);
    await ingresarYAgotar(p, tipo);
    ids.push(p.id);
  }
  const lista = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1" });
  assert.deepEqual(new Set(lista.map(p => p.id)), new Set(ids));
  const venta = await llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items: ids.map(producto_id => ({ producto_id, cantidad: 2 })) });
  assert.equal(venta.ticket.items.length, ids.length);
});

test("un código exacto de otra boca no sugiere un producto parecido de la propia", async t => {
  const { db, admin, cajero, crear, llamar } = await datos(t);
  const codigo = "77901001";
  const ajeno = await crear("VENTA_COMPUESTA", "Menú de otra boca", 0, 1500, codigo);
  const almacen = await N.bocaAlmacen(db, admin);
  await db.tx(tx => N.moverStock(tx, admin, { bocaId: almacen.id, productoId: ajeno.id, cantidad: 2, tipo: "ALTA" }));
  const propio = await crear("VENTA_COMPUESTA", "Menú de la boca", 1, 1500, codigo + "2");
  for (const query of [{ venta: "1" }, { contexto: "aviso" }, {}]) {
    const buscar = q => llamar(cajero, "GET", "/productos/buscar", {}, { ...query, q });
    assert.deepEqual(await buscar(codigo), []);
    assert.deepEqual((await buscar("Menú")).map(p => p.id), [propio.id]);
  }
  assert.deepEqual((await llamar(cajero, "GET", "/opciones/productos")).map(p => p.valor), [propio.id]);
  assert.equal((await llamar(cajero, "GET", "/listados/stock", {}, { f_producto: String(ajeno.id), f_estado: "todos" })).total, 0);
  assert.equal((await llamar(admin, "GET", "/opciones/productos")).length, 2);
  const conAlmacen = { ...cajero, usuario: { ...cajero.usuario, bocas: [...cajero.usuario.bocas, almacen.id] } };
  assert.equal((await llamar(conAlmacen, "GET", "/productos/buscar", {}, { q: "Menú" })).length, 2);
  assert.deepEqual((await llamar(conAlmacen, "GET", "/productos/buscar", {}, { venta: "1", q: "Menú" })).map(p => p.id), [propio.id]);
  const pedido = await llamar(cajero, "GET", "/productos/buscar", {}, { contexto: "pedido", boca_id: almacen.id, q: codigo });
  assert.ok(pedido.some(p => p.id === ajeno.id));
});

test("el alquiler por día sigue disponible en Recepción aunque la boca no haya recibido mercadería", async t => {
  const { cajero, crear, llamar } = await datos(t, "Recepción");
  const alquiler = await crear("ALQUILER", "Acampe", 0, 1500, "7790022");
  await crear("VENTA_COMPUESTA", "Plato sin recibir", 0);
  for (const query of [{ venta: "1" }, { contexto: "aviso" }]) {
    assert.deepEqual((await llamar(cajero, "GET", "/productos/buscar", {}, query)).map(p => p.id), [alquiler.id]);
  }
  const lectura = await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790022" });
  assert.equal(lectura.estado, "DISPONIBLE");
  assert.equal(lectura.producto.por_dia, true);
});

test("en Comedor se sigue controlando la venta directa en un carrito mixto", async t => {
  const { db, admin, cajero, boca, crear, llamar, ingresarYAgotar } = await datos(t, "Comedor");
  const plato = await crear("VENTA_COMPUESTA", "Ravioles", 0, 12000);
  const bebida = await crear("VENTA_DIRECTA", "Agua", 0, 2000, "7790002");
  await ingresarYAgotar(plato);
  await ingresarYAgotar(bebida);
  const lista = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1" });
  assert.deepEqual(lista.map(p => p.id), [plato.id]);
  const vender = () => llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items: [
    { producto_id: plato.id, cantidad: 1 }, { producto_id: bebida.id, cantidad: 1, sin_control_stock: true },
  ] });
  const lectura = await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790002" });
  assert.equal(lectura.estado, "SIN_STOCK");
  await assert.rejects(vender(), e => e.codigo === "SIN_STOCK" && e.faltantes.length === 1 && e.faltantes[0].producto_id === bebida.id);
  assert.equal(await N.stockActual(db, admin, boca.id, plato.id), 0);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 0);
  await db.tx(tx => N.moverStock(tx, admin, { bocaId: boca.id, productoId: bebida.id, cantidad: 1, tipo: "AJUSTE" }));
  const venta = await vender();
  assert.equal(venta.total, 14000);
  assert.equal(await N.stockActual(db, admin, boca.id, plato.id), -1);
  assert.equal(await N.stockActual(db, admin, boca.id, bebida.id), 0);
  await llamar(admin, "POST", "/ventas/" + venta.id + "/anular", { motivo: "Pedido duplicado" });
  assert.equal(await N.stockActual(db, admin, boca.id, bebida.id), 1);
  assert.equal(await N.stockActual(db, admin, boca.id, plato.id), 0);
});

test("un único envío de milanesas permite seguir vendiendo a precio de caja sin afectar el Almacén", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datos(t);
  const almacen = await N.bocaAlmacen(db, admin);
  const plato = await crear("VENTA_COMPUESTA", "Milanesa", 0, 8500);
  const saldo = id => N.stockActual(db, admin, id, plato.id);
  await db.tx(tx => N.moverStock(tx, admin, { bocaId: almacen.id, productoId: plato.id, cantidad: 3, tipo: "AJUSTE" }));
  const enviar = () => llamar(admin, "POST", "/traspasos", { boca_origen_id: almacen.id, boca_destino_id: boca.id, producto_id: plato.id, cantidad: 1 });
  await enviar();
  const venta = await llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items: [{ producto_id: plato.id, cantidad: 5 }] });
  assert.equal(venta.total, 42500);
  assert.equal(await saldo(boca.id), -4);
  assert.equal(await saldo(almacen.id), 2);
  await enviar();
  assert.equal(await saldo(boca.id), -3);
  await llamar(admin, "POST", "/ventas/" + venta.id + "/anular", { motivo: "Error de carga" });
  assert.equal(await saldo(boca.id), 2);
  assert.equal(await saldo(almacen.id), 1);
});

test("la balanza permite vender un compuesto por encima del saldo y registra el peso", async t => {
  const { db, admin, cajero, boca, llamar, ingresarYAgotar } = await datos(t);
  const p = await llamar(admin, "POST", "/productos", { nombre: "Queso", destino: "VENTA_COMPUESTA", unidad: "KG", precio_venta_manual: 20000, codigo: "2000140" });
  const etiqueta = "2000140004850";
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: etiqueta }), []);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: etiqueta }),
    { estado: "NO_ENCONTRADO", producto: null });
  await ingresarYAgotar(p, "ALTA_INICIAL");
  const [leido] = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: etiqueta });
  assert.equal(leido.peso, 0.485);
  assert.equal(leido.sin_control_stock, true);
  const venta = await llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items: [{ producto_id: p.id, cantidad: leido.peso, etiqueta }] });
  assert.equal(venta.total, 9700);
  assert.equal(await N.stockActual(db, admin, boca.id, p.id), -0.485);
});

test("Confitería vende más tazas que el rinde y anula el consumo exacto aunque cambie la receta", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datos(t, "Confitería");
  const paquete = await crear("USO_INTERNO", "Paquete de café", 1);
  const taza = await crear("VENTA_COMPUESTA", "Taza de café", 0, 3000, "7790004");
  const receta = rendimiento => llamar(admin, "PUT", "/productos/" + taza.id, { receta: { insumo_id: paquete.id, rendimiento } });
  await receta(60);
  const vender = cantidad => llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items: [{ producto_id: taza.id, cantidad }] });
  const venta = await vender(75);
  assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), -0.25);
  assert.equal(await N.stockActual(db, admin, boca.id, taza.id), 0);
  const [p] = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Taza" });
  assert.equal(p.stock_boca, -15);
  assert.equal(p.sin_control_stock, true);
  const lectura = await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790004" });
  assert.equal(lectura.estado, "DISPONIBLE");
  assert.equal(lectura.producto.stock_boca, -15);
  await assert.rejects(vender(0.5), /cantidad entera/);
  await vender(15);
  assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), -0.5);
  await receta(20);
  await llamar(admin, "POST", "/ventas/" + venta.id + "/anular", { motivo: "Error de carga" });
  assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), 0.75);
  await llamar(admin, "PUT", "/productos/" + paquete.id, { activo: 0 });
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Taza" }), []);
  assert.equal((await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790004" })).estado, "SIN_STOCK");
  await assert.rejects(vender(1), { codigo: "SIN_STOCK" });
});

test("la porción requiere que la boca haya recibido el insumo actual de la receta", async t => {
  const { admin, cajero, crear, llamar, ingresarYAgotar } = await datos(t, "Confitería");
  const paquete = await crear("USO_INTERNO", "Café molido", 0);
  const taza = await crear("VENTA_COMPUESTA", "Taza", 0, 1500, "7790023");
  await ingresarYAgotar(taza);
  await llamar(admin, "PUT", "/productos/" + taza.id, { receta: { insumo_id: paquete.id, rendimiento: 10 } });
  const buscar = () => llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Taza" });
  const cobrar = () => llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items: [{ producto_id: taza.id, cantidad: 1 }] });
  assert.deepEqual(await buscar(), []);
  await assert.rejects(cobrar(), { status: 409, codigo: "PRODUCTO_NO_RECIBIDO" });
  await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: paquete.id, confirmar: true, insumo: true }),
    { status: 409, codigo: "PRODUCTO_NO_RECIBIDO" });
  await ingresarYAgotar(paquete);
  assert.deepEqual((await buscar()).map(p => p.id), [taza.id]);
  assert.equal((await cobrar()).ticket.items[0].producto_id, taza.id);
});

test("vender tazas no exime de controlar la venta directa del mismo paquete", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datos(t);
  const paquete = await crear("VENTA_DIRECTA", "Paquete de café", 1);
  const taza = await crear("VENTA_COMPUESTA", "Taza", 0);
  await llamar(admin, "PUT", "/productos/" + taza.id, { receta: { insumo_id: paquete.id, rendimiento: 6 } });
  const porcion = { producto_id: taza.id, cantidad: 1 };
  const directo = { producto_id: paquete.id, cantidad: 1, sin_control_stock: true };
  const venta = items => llamar(cajero, "POST", "/ventas", { forma_pago: "QR", items });
  for (const items of [[porcion, directo], [directo, porcion]]) {
    await assert.rejects(venta([...items, directo]), e => e.codigo === "SIN_STOCK" && e.faltantes[0].pedido === 2);
    const v = await venta(items);
    assert.deepEqual(v.ticket.items.map(i => i.producto_id), items.map(i => i.producto_id));
    assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), -0.166);
    const movimientos = await db.all("SELECT saldo FROM predio_movimiento WHERE tipo = 'VENTA' AND referencia_id = ? ORDER BY id", [v.id]);
    assert.deepEqual(movimientos.map(m => m.saldo), [0, -0.166]);
    const [p] = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Taza" });
    assert.equal(p.stock_boca, -1);
    await assert.rejects(venta(items), { codigo: "SIN_STOCK" });
    await llamar(admin, "POST", "/ventas/" + v.id + "/anular", { motivo: "Revertir" });
    assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), 1);
  }
});

test("el selector de aviso muestra los recibidos activos de la boca, incluidos los agotados, sin revelar costos", async (t) => {
  const { admin, cajero, crear, llamar, ingresarYAgotar } = await datos(t);
  const directo = await crear("VENTA_DIRECTA", "Directo agotado", 0);
  const compuesto = await crear("VENTA_COMPUESTA", "Compuesto agotado", 0);
  const alquiler = await crear("ALQUILER", "Alquiler sin precio", 0, 0);
  const interno = await crear("USO_INTERNO", "Interno informativo", 2);
  const baja = await crear("VENTA_DIRECTA", "Dado de baja", 0);
  for (const p of [directo, compuesto, alquiler, baja]) await ingresarYAgotar(p);
  await crear("VENTA_COMPUESTA", "Compuesto nunca recibido", 0);
  await llamar(admin, "PUT", `/productos/${baja.id}`, { activo: 0 });
  const lista = await llamar(cajero, "GET", "/productos/buscar", {}, { contexto: "aviso" });
  assert.deepEqual(new Set(lista.map((p) => p.id)), new Set([directo.id, compuesto.id, alquiler.id, interno.id]));
  assert.equal(lista.find((p) => p.id === directo.id).estado_venta, "SIN_STOCK");
  assert.equal((await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: directo.id, confirmar: true })).puede_vender, false);
  assert.equal(lista.find((p) => p.id === alquiler.id).estado_venta, "SIN_PRECIO");
  assert.equal(lista.find((p) => p.id === interno.id).estado_venta, "USO_INTERNO");
  assert.ok(lista.every((p) => p.precio_compra === undefined && p.margen === undefined));
  assert.equal((await llamar(cajero, "GET", "/productos/buscar", {}, { contexto: "aviso", q: "Compuesto" }))[0].id, compuesto.id);
  await assert.rejects(llamar({ ...cajero, sesion: {} }, "GET", "/productos/buscar", {}, { contexto: "aviso" }), { codigo: "SIN_PUESTO" });
  await assert.rejects(llamar(cajero, "GET", "/productos/buscar", {}, { contexto: "aviso", boca_id: "999" }), { status: 403 });
});

test("el aviso y las banderas de clientes anteriores no habilitan excepciones de stock", async (t) => {
  const { db, admin, cajero, boca, crear, llamar } = await datosParador(t);
  await db.tx(tx => N.guardarConfig(tx, admin, "vender_sin_stock", "1"));
  for (const destino of ["VENTA_DIRECTA", "VENTA_COMPUESTA", "ALQUILER"]) {
    const p = await crear(destino, destino, 0);
    const aviso = await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: p.id, cantidad: 2, confirmar: true });
    assert.equal(aviso.puede_vender, false);
    const cuerpo = { items: [{ producto_id: p.id, cantidad: 2 }], forma_pago: "QR", confirmar_sin_stock: true, avisos_sin_stock: [{ id: aviso.id, producto_id: p.id }] };
    await assert.rejects(llamar(cajero, "POST", "/ventas", cuerpo), { codigo: "SIN_STOCK" });
    assert.equal(await N.stockActual(db, admin, boca.id, p.id), 0);
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 0);
  }
  const interno = await crear("USO_INTERNO", "No vendible", 0);
  await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: interno.id, confirmar: true }), { codigo: "PRODUCTO_NO_VENDIBLE" });
});

test("en el Parador dos tamaños vendidos juntos exigen saldo del mismo paquete de la boca", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datosParador(t);
  const paquete = await crear("USO_INTERNO", "Paquete de café", 0.1);
  const chico = await crear("VENTA_COMPUESTA", "Café chico", 0, 1000, "7790895067556");
  const grande = await crear("VENTA_COMPUESTA", "Café grande", 0);
  for (const [p, rendimiento] of [[chico, 40], [grande, 20]]) {
    await llamar(admin, "PUT", "/productos/" + p.id, { receta: { insumo_id: paquete.id, rendimiento } });
  }
  assert.equal((await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790895067556" })).producto.stock_boca, 4);
  const porciones = await llamar(cajero, "GET", "/productos/buscar", {}, { q: "Café", venta: "1" });
  assert.equal(porciones.find(p => p.id === grande.id).stock_boca, 2);
  const intento = { items: [{ producto_id: chico.id, cantidad: 3 }, { producto_id: grande.id, cantidad: 1 }], forma_pago: "QR" };
  await assert.rejects(llamar(cajero, "POST", "/ventas", intento), e => e.codigo === "SIN_STOCK" && e.faltantes[0].pedido === 0.125 && e.faltantes[0].producto_id === paquete.id);
  const aviso = await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: paquete.id, cantidad: 0.125, insumo: true, confirmar: true });
  assert.equal(aviso.puede_vender, false);
  const venta = await llamar(cajero, "POST", "/ventas", { ...intento, items: [{ producto_id: chico.id, cantidad: 2 }, { producto_id: grande.id, cantidad: 1 }] });
  assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), 0);
  assert.equal(venta.ticket.items.length, 2);
  assert.equal((await db.get("SELECT SUM(cantidad) AS consumo FROM predio_movimiento WHERE tipo = 'VENTA' AND motivo = 'CONSUMO_ESTIMADO' AND referencia_id = ?", [venta.id])).consumo, -0.1);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Café" }), []);
  await llamar(admin, "PUT", "/productos/" + chico.id, { receta: { insumo_id: paquete.id, rendimiento: 10 } });
  await llamar(admin, "POST", "/ventas/" + venta.id + "/anular", { motivo: "Pedido duplicado" });
  assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), 0.1);
});

test("en el Parador los compuestos sin receta y los alquileres exigen la cantidad disponible", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datosParador(t);
  for (const destino of ["VENTA_COMPUESTA", "ALQUILER"]) {
    const p = await crear(destino, destino, 2);
    const cobrar = cantidad => llamar(cajero, "POST", "/ventas", { items: [{ producto_id: p.id, cantidad }], forma_pago: "QR" });
    await assert.rejects(cobrar(3), { codigo: "SIN_STOCK" });
    const venta = await cobrar(2);
    assert.equal(await N.stockActual(db, admin, boca.id, p.id), destino === "ALQUILER" ? 2 : 0);
    await llamar(admin, "POST", "/ventas/" + venta.id + "/anular", { motivo: "Revertir prueba" });
    assert.equal(await N.stockActual(db, admin, boca.id, p.id), 2);
  }
});

test("entre los despachos únicamente el traspaso fraccionable confirmado puede dejar su origen en negativo", async t => {
  const { db, admin, boca, crear, llamar } = await datos(t);
  const destino = await db.get("SELECT id FROM predio_boca WHERE id <> ? AND es_destino = 1 LIMIT 1", [boca.id]);
  const queso = await crear("USO_INTERNO", "Queso por pieza", 0);
  const porcion = await crear("VENTA_COMPUESTA", "Porción de queso", 0);
  await llamar(admin, "PUT", "/productos/" + porcion.id, { receta: { insumo_id: queso.id, rendimiento: 8 } });
  const comun = await crear("VENTA_DIRECTA", "Gaseosa", 0);
  const cuerpo = producto_id => ({ boca_origen_id: boca.id, boca_destino_id: destino.id, lineas: [{ producto_id, cantidad: 0.5 }] });
  await assert.rejects(llamar(admin, "POST", "/traspasos", { ...cuerpo(comun.id), confirmar_fraccionado: true }), { codigo: "SIN_STOCK" });
  await assert.rejects(llamar(admin, "POST", "/traspasos", { ...cuerpo(queso.id), confirmar_sin_stock: true }), { codigo: "STOCK_INSUFICIENTE" });
  await llamar(admin, "POST", "/traspasos", { ...cuerpo(queso.id), confirmar_fraccionado: true });
  assert.equal(await N.stockActual(db, admin, boca.id, queso.id), -0.5);
  assert.equal(await N.stockActual(db, admin, destino.id, queso.id), 0.5);
  await assert.rejects(llamar(admin, "POST", "/bajas", { boca_id: boca.id, producto_id: queso.id, cantidad: 1, motivo: "VENCIMIENTO", confirmar_sin_stock: true }), { codigo: "SIN_STOCK" });
  const solicitud = await llamar(admin, "POST", "/solicitudes", { ...cuerpo(comun.id), confirmar_sin_stock: true });
  await assert.rejects(llamar(admin, "POST", "/solicitudes/" + solicitud.ids[0] + "/despachar", { confirmar_fraccionado: true }), { codigo: "SIN_STOCK" });
  const s = await llamar(admin, "GET", "/solicitudes/" + solicitud.ids[0]);
  assert.equal(s.solicitud.estado, "PENDIENTE");
});


test("las porciones cobradas por separado descuentan un paquete cada seis, también bajo cero", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datos(t);
  const paquete = await crear("USO_INTERNO", "Paquete", 1);
  const taza = await crear("VENTA_COMPUESTA", "Taza", 0);
  await llamar(admin, "PUT", "/productos/" + taza.id, { receta: { insumo_id: paquete.id, rendimiento: 6 } });
  for (let restantes = 6; restantes > -6; restantes--) {
    const [p] = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Taza" });
    assert.equal(p.stock_boca, restantes);
    await llamar(cajero, "POST", "/ventas", { items: [{ producto_id: taza.id, cantidad: 1 }], forma_pago: "QR" });
  }
  assert.equal(await N.stockActual(db, admin, boca.id, paquete.id), -1);
});


test("cruzar cero desde un saldo fraccionario conserva cada porción y la precisión de milésimas", () => {
  const Porciones = require("../lib/porciones");
  for (const rendimiento of [6, 60, 70, 600, 750, 1000]) {
    for (const inicial of [0.1, 0.001, 0, -0.1]) {
      let saldo = inicial;
      for (let i = 0; i < rendimiento; i++) {
        saldo = Math.round(1000 * (saldo - Porciones.consumo(saldo, rendimiento, 1, true))) / 1000;
        assert.equal(Math.floor(Math.round(saldo * 1000) * rendimiento / 1000), Math.floor(inicial * rendimiento) - i - 1);
      }
      assert.equal(Porciones.consumo(inicial, rendimiento, rendimiento, true), 1);
      // Si el envío no equivale a porciones enteras, sólo se puede perder
      // una milésima en el redondeo de todo el paquete.
      if (Number.isInteger(inicial * rendimiento)) assert.equal(saldo, inicial - 1);
      else assert.ok(Math.abs(Math.round((saldo - inicial + 1) * 1000)) <= 1);
    }
  }
});

test("los rendimientos altos conservan cada porción hasta la última milésima", async t => {
  const { db, admin, cajero, boca, crear, llamar } = await datosParador(t);
  const Porciones = require("../lib/porciones");
  for (const rinde of [600, 750]) {
    let saldo = 1;
    for (let restantes = rinde; restantes > 0; restantes--) {
      assert.equal(Porciones.disponibles(saldo, rinde), restantes);
      saldo = Math.round(1000 * (saldo - Porciones.consumo(saldo, rinde, 1))) / 1000;
    }
    assert.equal(saldo, 0);
    const base = await crear("USO_INTERNO", "Paquete " + rinde, 1);
    const p = await crear("VENTA_COMPUESTA", "Porción " + rinde, 0);
    await llamar(admin, "PUT", "/productos/" + p.id, { receta: { insumo_id: base.id, rendimiento: rinde } });
    const buscar = () => llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", q: "Porción " + rinde });
    const cobrar = cantidad => llamar(cajero, "POST", "/ventas", { items: [{ producto_id: p.id, cantidad }], forma_pago: "QR" });
    assert.equal((await buscar())[0].stock_boca, rinde);
    await assert.rejects(cobrar(rinde + 1), { codigo: "SIN_STOCK" });
    await cobrar(rinde - 1);
    assert.equal((await buscar())[0].stock_boca, 1);
    await cobrar(1);
    assert.equal(await N.stockActual(db, admin, boca.id, base.id), 0);
  }
});
