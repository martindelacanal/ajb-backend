"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const api = require("../lib/api");
const { importarCatalogo } = require("../lib/importacion");
const { digitoControl, gtinValido, proximidadCodigo } = require("../lib/codigo-barras");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  asegurarEsquema(db);
  t.after(() => db.cerrar());
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", ip: "192.168.1.7", usuario: { id: 1, nombre: "Admin", rol: "ADMIN", bocas: [] }, sesion: {} };
  await db.tx(async (tx) => sembrarPredio(tx, ctx, "MIRAMAR"));
  const boca = await db.get("SELECT id FROM predio_boca WHERE nombre = 'Proveeduría'");
  const caja = await db.get("SELECT id FROM predio_caja WHERE boca_id = ? ORDER BY id LIMIT 1", [boca.id]);
  const cajero = { ...ctx, usuario: { id: 2, nombre: "Operador", rol: "CAJERO", bocas: [boca.id] }, sesion: { boca_id: boca.id, caja_id: caja.id } };
  const llamar = (actor, metodo, ruta, body = {}, query = {}) => api.ejecutar({ ...actor, body, query }, metodo, ruta);
  const crear = async (nombre, codigo, destino = "VENTA_DIRECTA") => llamar(ctx, "POST", "/productos", { nombre, codigo, precio_venta_manual: 1000, destino });
  const mover = async (id, cantidad, bocaId = boca.id) => db.tx((tx) => N.moverStock(tx, ctx, { bocaId, productoId: id, cantidad, tipo: "AJUSTE" }));
  const agotar = async (id) => {
    await mover(id, 1);
    await mover(id, -1);
  };
  const fueraDeBoca = async (q) => {
    for (const filtro of [{ venta: "1" }, { contexto: "aviso" }]) {
      assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { q, ...filtro }), []);
    }
    assert.deepEqual(await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: q }),
      { producto: null, estado: "NO_ENCONTRADO" });
  };
  return { db, ctx, cajero, llamar, crear, mover, agotar, fueraDeBoca, boca, caja };
}

test("el dígito de control se calcula sin asumir que un código de 12 dígitos está truncado", () => {
  assert.equal(digitoControl("629104150021"), "3");
  assert.equal(gtinValido("6291041500213"), true);
  assert.equal(gtinValido("036000291452"), true); // UPC válido, no un EAN incompleto.
  assert.equal(gtinValido("6291041500218"), false);
  assert.equal(proximidadCodigo("779089500043", "7790895000430"), 1);
  assert.equal(proximidadCodigo("77908950", "7790895000430"), 5);
  assert.equal(proximidadCodigo("779089500043", "779089500034"), 2);
  assert.equal(proximidadCodigo("123", "1234567890123"), null);
  assert.equal(proximidadCodigo("779089500043", "8888888888888"), null);
});

test("Miramar reconoce el verificador omitido en la importación sin tocar la ficha ni el stock", async (t) => {
  const { db, ctx, cajero, llamar, mover, agotar, fueraDeBoca, boca } = await escenario(t);
  const lecturas = ["7791813444411", "77982735", "070330183575", "17798104820951"];
  await importarCatalogo(ctx, { productos: lecturas.map((q, i) => ({
    nombre: "Envase " + i, codigo: q.slice(0, -1), precio_venta: 1000,
  })) });
  for (const q of lecturas) {
    const codigo = q.slice(0, -1);
    const { id } = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [codigo]);
    const consultar = () => llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: q });
    const vender = () => llamar(cajero, "GET", "/productos/buscar", {}, { q, venta: "1" });
    await fueraDeBoca(q);
    await agotar(id);
    assert.equal((await consultar()).estado, "SIN_STOCK");
    assert.deepEqual(await vender(), []);
    const [aviso] = await llamar(cajero, "GET", "/productos/buscar", {}, { q, contexto: "aviso" });
    assert.equal(aviso.estado_venta, "SIN_STOCK");
    await mover(id, 2);
    const antes = await db.get("SELECT COUNT(*) n FROM predio_outbox");
    const [venta] = await vender();
    assert.equal(venta.id, id);
    assert.equal(venta.codigo, codigo);
    assert.equal(venta.exacto, true);
    assert.equal(venta.sugerido, false);
    assert.equal(venta.coincidencia, "GTIN_IMPORTADO");
    assert.equal(venta.precio_compra, undefined);
    assert.equal((await consultar()).estado, "DISPONIBLE");
    const [compra] = await llamar(ctx, "GET", "/productos/buscar", {}, { q });
    assert.equal(compra.id, id);
    assert.equal(compra.exacto, true);
    const [literal] = await llamar(ctx, "GET", "/productos/buscar", {}, { q: codigo });
    assert.equal(literal.coincidencia, "EXACTA");
    for (const listado of ["productos", "stock"]) {
      const r = await llamar(ctx, "GET", "/listados/" + listado, {}, { q });
      assert.equal(r.total, 1);
      assert.equal(r.filas[0].codigo, codigo);
    }
    assert.equal(await N.stockActual(db, ctx, boca.id, id), 2);
    assert.deepEqual(await db.get("SELECT COUNT(*) n FROM predio_outbox"), antes);
  }
});

test("Gestión sugiere la ficha importada con verificador inválido sólo para cotejarla", async t => {
  const { ctx, cajero, db, llamar, mover } = await escenario(t);
  const q = "6924840243475", codigo = "692484024347", nombre = "Producto a cotejar";
  assert.equal(gtinValido(q), false);
  await importarCatalogo(ctx, { productos: [{ nombre, codigo, precio_venta: 500 }] });
  const { id } = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [codigo]);
  await mover(id, 2);
  const supervisor = { ...ctx, usuario: { ...cajero.usuario, rol: "SUPERVISOR" } };
  const buscar = (actor, filtros = {}) => llamar(actor, "GET", "/listados/productos", {}, { q, ...filtros });
  const antes = await db.get("SELECT COUNT(*) AS n FROM predio_outbox");
  for (const actor of [ctx, supervisor]) {
    const r = await buscar(actor, { f_activo: "1" });
    assert.deepEqual(r.sugerenciaCodigo, { id, nombre, codigo });
    assert.deepEqual(r.filas, []);
    assert.equal(r.total, 0);
    assert.equal((await buscar(actor, { f_destino: "USO_INTERNO" })).sugerenciaCodigo, undefined);
    assert.equal((await buscar(actor, { f_activo: "0" })).sugerenciaCodigo, undefined);
    const csv = await buscar(actor, { formato: "csv" });
    assert.equal(csv.sugerenciaCodigo, undefined);
    assert.ok(!csv.csv.includes(nombre));
  }
  await assert.rejects(buscar(cajero), { status: 403 });
  assert.equal((await buscar({ ...ctx, codigoPredio: "OTRO" })).sugerenciaCodigo, undefined);
  assert.equal((await buscar(ctx, { f_stock: "sin" })).sugerenciaCodigo, undefined);
  assert.equal((await llamar(ctx, "GET", "/listados/stock", {}, { q })).sugerenciaCodigo, undefined);
  assert.deepEqual(await require("../lib/api/eliminar").elegidos(db, { ...ctx, body: { consulta: { q } } }, "productos"), []);
  assert.equal((await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: q })).estado, "NO_ENCONTRADO");
  const [aproximado] = await llamar(cajero, "GET", "/productos/buscar", {}, { q, venta: "1" });
  assert.equal(aproximado.exacto, false);
  assert.equal(aproximado.coincidencia, "CODIGO_APROXIMADO");
  assert.deepEqual(await db.get("SELECT COUNT(*) AS n FROM predio_outbox"), antes);
});

test("un código literal cotejado en Miramar se guarda sólo en la ficha importada y pasa a lectura exacta", async t => {
  const { ctx, cajero, db, llamar, mover, agotar, crear } = await escenario(t);
  const { corregirCodigosVerificados } = require("../lib/agente");
  const q = "6924840243475", codigo = q.slice(0, -1), nombre = "Felpudo PVC";
  await importarCatalogo(ctx, { productos: [{ nombre, codigo, precio_venta: 500, precio_compra: 300 }] });
  const { id } = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [codigo]);
  const p = { producto_id: id, nombre_esperado: nombre, codigo_anterior: codigo, codigo_nuevo: q, literal_confirmado: true };
  const corregir = (productos = [p], predio = "MIRAMAR") => corregirCodigosVerificados(db, 1, { productos }, predio);
  await assert.rejects(corregir([{ ...p, literal_confirmado: false }]), { status: 400 });
  await assert.rejects(corregir([p], "OTRO"), { status: 400 });
  await assert.rejects(corregir([p, p]), { status: 400 });
  await assert.rejects(corregir([{ ...p, nombre_esperado: "Otro" }]), { status: 409 });
  await assert.rejects(corregir([{ ...p, codigo_anterior: "100" }]), { status: 400 });
  await assert.rejects(llamar(cajero, "POST", "/productos/" + id + "/codigo-barras", { ...p, confirmar: true }), { codigo: "CODIGO_BARRAS_INVALIDO" });
  const otro = await crear("Otro", "OTRO");
  await db.run("UPDATE predio_producto SET codigo = ? WHERE id = ?", [q, otro.id]);
  await assert.rejects(corregir(), { status: 409 });
  await db.run("UPDATE predio_producto SET codigo = NULL WHERE id = ?", [otro.id]);
  assert.equal((await corregir()).productos[0].estado, "CORREGIDO");
  assert.equal((await corregir()).productos[0].estado, "YA_CORREGIDO");
  const ficha = await llamar(ctx, "GET", "/listados/productos", {}, { q });
  assert.equal(ficha.total, 1);
  assert.equal(ficha.filas[0].id, id);
  assert.equal(ficha.filas[0].codigo, q);
  assert.equal(ficha.sugerenciaCodigo, undefined);
  const aud = await db.all("SELECT detalle FROM predio_auditoria WHERE entidad='producto' AND entidad_id=? AND origen='SISTEMA'", [id]);
  assert.deepEqual(aud.map(a => JSON.parse(a.detalle).codigo), [{ antes: codigo, despues: q }]);
  await agotar(id);
  assert.equal((await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: q })).estado, "SIN_STOCK");
  await mover(id, 1);
  const [item] = await llamar(cajero, "GET", "/productos/buscar", {}, { q, venta: "1" });
  assert.equal(item.id, id);
  assert.equal(item.exacto, true);
  assert.equal(item.precio_venta, 500);
});

test("Gestión descarta lecturas ambiguas, códigos modificados, internos y de balanza", async t => {
  const { ctx, db, llamar, crear } = await escenario(t);
  const q = "6924840243475", codigo = q.slice(0, -1);
  const buscar = (lectura, filtros = {}) => llamar(ctx, "GET", "/listados/productos", {}, { q: lectura, ...filtros });
  await importarCatalogo(ctx, { productos: [codigo, "2000140", "200014000485", "7798273", "07033018357", "1779810482095"]
    .map((cod, i) => ({ nombre: "Producto " + i, codigo: cod })) });
  const p = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [codigo]);
  for (const lectura of ["77982736", "070330183576", "17798104820952"]) {
    assert.equal((await buscar(lectura)).sugerenciaCodigo.codigo, lectura.slice(0, -1));
  }
  for (const lectura of ["20001408", "2000140004851", codigo, "6924840243479"]) {
    assert.equal((await buscar(lectura)).sugerenciaCodigo, undefined);
  }
  await crear("Alta manual", "779181344441");
  assert.equal((await buscar("7791813444412")).sugerenciaCodigo, undefined);
  await llamar(ctx, "PUT", "/productos/" + p.id, { activo: 0 });
  assert.equal((await buscar(q)).sugerenciaCodigo, undefined);
  await llamar(ctx, "PUT", "/productos/" + p.id, { activo: 1 });
  assert.equal((await buscar(q)).sugerenciaCodigo.id, p.id);
  const otra = await crear("Literal", q);
  const literal = await buscar(q);
  assert.equal(literal.filas[0].id, otra.id);
  assert.equal(literal.sugerenciaCodigo, undefined);
  await llamar(ctx, "PUT", "/productos/" + otra.id, { activo: 0 });
  assert.equal((await buscar(q, { f_activo: "1" })).sugerenciaCodigo, undefined);
  await db.run("UPDATE predio_producto SET codigo = ? WHERE id = ?", [codigo, otra.id]);
  assert.equal((await buscar(q)).sugerenciaCodigo, undefined);
  await db.run("UPDATE predio_producto SET codigo = NULL WHERE id = ?", [otra.id]);
  await llamar(ctx, "PUT", "/productos/" + p.id, { codigo: "otro" });
  await llamar(ctx, "PUT", "/productos/" + p.id, { codigo });
  assert.equal((await buscar(q)).sugerenciaCodigo, undefined);
});

test("un UPC válido exige cotejo y un código editado deja de considerarse importado", async (t) => {
  const { ctx, cajero, db, llamar, mover, fueraDeBoca } = await escenario(t);
  const codigo = "036000291452";
  await importarCatalogo(ctx, { productos: [{ nombre: "Envase", codigo, precio_venta: 500 }] });
  const { id } = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [codigo]);
  const comedor = await db.get("SELECT id FROM predio_boca WHERE nombre = 'Comedor'");
  await mover(id, 1, comedor.id);
  const q = codigo + digitoControl(codigo);
  await fueraDeBoca(q);
  await mover(id, 2);
  const venta = q => llamar(cajero, "GET", "/productos/buscar", {}, { q, venta: "1" });
  assert.equal((await venta(codigo))[0].coincidencia, "EXACTA");
  const [dudoso] = await venta(q);
  assert.equal(dudoso.coincidencia, "GTIN_POR_CONFIRMAR");
  assert.equal(dudoso.exacto, false);
  assert.equal(dudoso.sugerido, true);
  const consultar = codigo => llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo });
  assert.deepEqual(await consultar(q), { producto: null, estado: "REQUIERE_CONFIRMACION" });
  const editado = codigo.slice(1);
  await llamar(ctx, "PUT", "/productos/" + id, { codigo: editado });
  const lectura = editado + digitoControl(editado);
  assert.equal((await consultar(lectura)).estado, "NO_ENCONTRADO");
  assert.equal((await venta(lectura))[0].coincidencia, "CODIGO_APROXIMADO");
  assert.equal((await consultar(editado)).estado, "DISPONIBLE");
});

test("no confunde lecturas inválidas, balanza, otros predios ni códigos repetidos con un GTIN importado", async (t) => {
  const { ctx, cajero, db, llamar, crear, mover } = await escenario(t);
  const q = "7790895000430";
  await importarCatalogo(ctx, { productos: ["779089500043", "2000140", "200014000485", "779181344441"]
    .map((codigo, i) => ({ nombre: "Importado " + i, codigo, precio_venta: i === 3 ? 0 : 1000 })) });
  for (const producto of await db.all("SELECT id FROM predio_producto")) await mover(producto.id, 2);
  const consultar = (codigo, actor = cajero) => llamar(actor, "GET", "/productos/consultar-codigo", {}, { codigo });
  assert.equal((await consultar("7791813444411")).estado, "SIN_PRECIO");
  assert.equal((await consultar("7790895000436")).estado, "NO_ENCONTRADO");
  assert.equal((await consultar(q, { ...cajero, codigoPredio: "OTRO" })).estado, "NO_ENCONTRADO");
  assert.equal((await consultar("20001407")).estado, "NO_ENCONTRADO");
  const balanza = await consultar("2000140004850");
  assert.equal(balanza.producto.codigo, "2000140");
  assert.equal(balanza.producto.peso, 0.485);
  const repetido = await crear("Otra ficha", "otro");
  await db.run("UPDATE predio_producto SET codigo = ? WHERE id = ?", [q.slice(0, -1), repetido.id]);
  assert.equal((await consultar(q)).estado, "NO_ENCONTRADO");
  const [aprox] = await llamar(cajero, "GET", "/productos/buscar", {}, { q, venta: "1" });
  assert.equal(aprox.sugerido, true);
  assert.equal(aprox.exacto, false);
});

test("un código completo tiene prioridad aunque sólo la ficha corta tenga stock", async (t) => {
  const { ctx, cajero, db, llamar, crear, mover, agotar, fueraDeBoca } = await escenario(t);
  const q = "546845311654";
  await importarCatalogo(ctx, { productos: [{ nombre: "Almuerzo", codigo: q.slice(0, -1), precio_venta: 1000 }] });
  const p = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [q.slice(0, -1)]);
  await mover(p.id, 2);
  const literal = await crear("Cena", q);
  const comedor = await db.get("SELECT id FROM predio_boca WHERE nombre = 'Comedor'");
  await mover(literal.id, 1, comedor.id);
  await fueraDeBoca(q);
  await agotar(literal.id);
  const venta = () => llamar(cajero, "GET", "/productos/buscar", {}, { q, venta: "1" });
  assert.deepEqual(await venta(), []);
  const r = await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: q });
  assert.equal(r.producto.id, literal.id);
  assert.equal(r.estado, "SIN_STOCK");
  await mover(literal.id, 1);
  assert.equal((await venta())[0].id, literal.id);
});

test("Miramar oculta en la caja los productos recibidos sólo en otra boca y rechaza avisos y ventas por ID", async (t) => {
  const { db, ctx, cajero, llamar, crear, mover, fueraDeBoca, boca } = await escenario(t);
  const codigo = "7790895000430";
  const p = await crear("Envase de Comedor", codigo);
  const comedor = await db.get("SELECT id FROM predio_boca WHERE nombre = 'Comedor'");
  const caja = await db.get("SELECT id FROM predio_caja WHERE boca_id = ? ORDER BY id LIMIT 1", [comedor.id]);
  const otroCajero = { ...cajero, usuario: { ...cajero.usuario, bocas: [comedor.id] }, sesion: { boca_id: comedor.id, caja_id: caja.id } };
  await mover(p.id, 3, comedor.id);
  assert.equal((await llamar(otroCajero, "GET", "/productos/consultar-codigo", {}, { codigo })).estado, "DISPONIBLE");
  assert.equal((await llamar(ctx, "GET", "/productos/buscar", {}, { q: codigo }))[0].id, p.id);
  await fueraDeBoca(codigo);
  for (const filtro of [{ venta: "1" }, { contexto: "aviso" }]) {
    assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { q: "Envase", ...filtro }), []);
  }
  const rechazo = { status: 409, codigo: "PRODUCTO_NO_RECIBIDO" };
  await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", {
    producto_id: p.id, busqueda: codigo, confirmar: true,
  }), rechazo);
  await assert.rejects(llamar(cajero, "POST", "/ventas", {
    items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "QR", confirmar_sin_stock: true,
  }), rechazo);
  assert.equal(await N.stockActual(db, ctx, comedor.id, p.id), 3);
  assert.equal(await N.stockActual(db, ctx, boca.id, p.id), 0);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_movimiento WHERE boca_id = ?", [boca.id])).n, 0);
  for (const tabla of ["predio_venta", "predio_venta_pago", "predio_aviso"]) {
    assert.equal((await db.get(`SELECT COUNT(*) AS n FROM ${tabla}`)).n, 0);
  }
});

test("la búsqueda de ventas respeta boca, stock y coincidencias aproximadas sin marcarlas exactas", async (t) => {
  const { cajero, llamar, crear, mover, agotar } = await escenario(t);
  const truncado = await crear("Coca en stock", "779089500043");
  const agotado = await crear("Coca agotada", "7790895000997");
  const interna = await crear("Coca de uso interno", "7790895000898", "USO_INTERNO");
  const servicio = await crear("Alquiler sin movimientos", null, "ALQUILER");
  await mover(truncado.id, 3);
  await agotar(agotado.id);
  await mover(interna.id, 9);
  const lista = await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1" });
  assert.deepEqual(new Set(lista.map((p) => p.id)), new Set([truncado.id]));
  const leido = await llamar(cajero, "GET", "/productos/buscar", {}, { q: "7790895000430", venta: "1" });
  assert.equal(leido[0].id, truncado.id);
  assert.equal(leido[0].exacto, false);
  assert.equal(leido[0].sugerido, true);
  assert.equal(leido[0].coincidencia, "CODIGO_APROXIMADO");
  assert.equal(leido[0].precio_compra, undefined);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { q: "7790895000997", venta: "1" }), []);
  const excepcion = await llamar(cajero, "GET", "/productos/buscar", {}, { q: "Coca", venta: "1", sin_stock: "1" });
  assert.deepEqual(excepcion, []);
  const diagnostico = await llamar(cajero, "GET", "/productos/consultar-codigo", {}, { codigo: "7790895000997" });
  assert.equal(diagnostico.estado, "SIN_STOCK");
  assert.equal(diagnostico.producto.id, agotado.id);
  assert.deepEqual(await llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", sin_stock: "1" }), []);
  await assert.rejects(llamar(cajero, "GET", "/productos/buscar", {}, { venta: "1", boca_id: "999" }), { status: 403 });
  await assert.rejects(llamar({ ...cajero, sesion: {} }, "GET", "/productos/buscar", {}, { venta: "1" }), { status: 409, codigo: "SIN_PUESTO" });
});

test("Supervisión corrige desde Compras sin elegir caja y deja constancia del cotejo", async (t) => {
  const { db, ctx, cajero, llamar, crear } = await escenario(t);
  const almacen = await N.bocaAlmacen(db, ctx);
  const supervisor = { ...ctx, usuario: { id: 3, nombre: "Supervisión", rol: "SUPERVISOR", bocas: [almacen.id] } };
  const codigo = "779031098583", q = "7790310985830";
  await importarCatalogo(ctx, { productos: [{ nombre: "Envase 85 g", codigo, precio_venta: 500 }] });
  const buscar = () => llamar(supervisor, "GET", "/productos/buscar", {}, { q });
  const [p] = await buscar();
  assert.equal(p.coincidencia, "GTIN_POR_CONFIRMAR");
  const corregir = (actor, cambios = {}) => llamar(actor, "POST", `/productos/${p.id}/codigo-barras`, {
    codigo_anterior: codigo, codigo_nuevo: q, confirmar: true, ...cambios,
  });
  await assert.rejects(corregir({ ...cajero, sesion: {} }), { status: 409, codigo: "SIN_PUESTO" });
  await assert.rejects(llamar(supervisor, "GET", "/productos/buscar", {}, { q, venta: "1" }), { status: 409, codigo: "SIN_PUESTO" });
  await assert.rejects(corregir(supervisor, { confirmar: false }), { status: 400 });
  await assert.rejects(corregir(supervisor, { codigo_nuevo: "7790310985831" }), { status: 400, codigo: "CODIGO_BARRAS_INVALIDO" });
  const repetido = await crear("Otra presentación", q);
  await assert.rejects(corregir(supervisor), { status: 409, codigo: "CODIGO_DUPLICADO" });
  await llamar(ctx, "PUT", `/productos/${repetido.id}`, { activo: 0 });
  assert.equal((await corregir(supervisor)).codigo, q);
  const [exacto] = await buscar();
  assert.equal(exacto.id, p.id);
  assert.equal(exacto.coincidencia, "EXACTA");
  const auditorias = await db.all("SELECT usuario_id, detalle FROM predio_auditoria WHERE entidad = 'producto' AND entidad_id = ? AND accion LIKE 'Corrección%'", [p.id]);
  assert.equal(auditorias.length, 1);
  assert.equal(auditorias[0].usuario_id, supervisor.usuario.id);
  const detalle = JSON.parse(auditorias[0].detalle);
  assert.deepEqual(detalle.codigo, { antes: codigo, despues: q });
  assert.equal(detalle.boca_id, null);
  assert.equal(detalle.caja_id, null);
});

test("sólo quien gestiona el catálogo corrige códigos de uso interno, aun si el cajero tiene puesto", async (t) => {
  const { ctx, cajero, llamar, crear } = await escenario(t);
  const supervisor = { ...ctx, usuario: { ...cajero.usuario, rol: "SUPERVISOR" } };
  const p = await crear("Insumo interno", "779089500043", "USO_INTERNO");
  const cuerpo = { codigo_anterior: "779089500043", codigo_nuevo: "7790895000430", confirmar: true };
  const corregir = actor => llamar(actor, "POST", `/productos/${p.id}/codigo-barras`, cuerpo);
  await assert.rejects(corregir(cajero), { status: 403 });
  assert.equal((await corregir(supervisor)).codigo, cuerpo.codigo_nuevo);
});

test("la corrección exige cotejo, GTIN válido, código anterior vigente y unicidad", async (t) => {
  const { db, ctx, cajero, llamar, crear, mover } = await escenario(t);
  const p = await crear("Coca cotejada", "779089500043");
  const cuerpo = { codigo_anterior: "779089500043", codigo_nuevo: "7790895000430", confirmar: true };
  await assert.rejects(llamar(cajero, "POST", `/productos/${p.id}/codigo-barras`, { ...cuerpo, confirmar: false }), { status: 400 });
  await assert.rejects(llamar(cajero, "POST", `/productos/${p.id}/codigo-barras`, { ...cuerpo, codigo_nuevo: "7790895000436" }), { status: 400, codigo: "CODIGO_BARRAS_INVALIDO" });
  await assert.rejects(llamar(cajero, "POST", `/productos/${p.id}/codigo-barras`, { ...cuerpo, codigo_anterior: "779089500042" }), { status: 409, codigo: "CODIGO_MODIFICADO" });
  const repetido = await crear("Ya tiene ese código", cuerpo.codigo_nuevo);
  await assert.rejects(llamar(cajero, "POST", `/productos/${p.id}/codigo-barras`, cuerpo), { status: 409, codigo: "CODIGO_DUPLICADO" });
  await llamar(ctx, "PUT", `/productos/${repetido.id}`, { activo: 0 });
  const r = await llamar(cajero, "POST", `/productos/${p.id}/codigo-barras`, cuerpo);
  assert.equal(r.codigo, cuerpo.codigo_nuevo);
  const ficha = await db.get("SELECT * FROM predio_producto WHERE predio_id = 1 AND id = ?", [p.id]);
  assert.equal(ficha.codigo, cuerpo.codigo_nuevo);
  assert.equal(ficha.precio_venta, 1000);
  assert.equal(ficha.nombre, "Coca cotejada");
  await mover(p.id, 1);
  const exactos = await llamar(cajero, "GET", "/productos/buscar", {}, { q: cuerpo.codigo_nuevo, venta: "1" });
  assert.equal(exactos[0].exacto, true);
  assert.equal(exactos[0].sugerido, false);
  const audit = await db.get("SELECT detalle FROM predio_auditoria WHERE entidad_id = ? AND accion LIKE 'Corrección%'", [p.id]);
  assert.equal(JSON.parse(audit.detalle).codigo.antes, cuerpo.codigo_anterior);
  assert.ok(await db.get("SELECT seq FROM predio_outbox WHERE tabla = 'predio_producto' AND fila_id = ?", [p.id]));
});

test("el intento sin stock avisa a administradores sin modificar stock y funciona con ventas prohibidas", async (t) => {
  const { db, ctx, cajero, llamar, crear, mover, agotar, boca, caja } = await escenario(t);
  const p = await crear("Agotado", "7790895000430");
  await agotar(p.id);
  await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: p.id }), { status: 400 });
  await db.tx((tx) => N.guardarConfig(tx, ctx, "vender_sin_stock", "0"));
  const aviso = await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: p.id, busqueda: p.codigo, confirmar: true });
  assert.equal(aviso.puede_vender, false);
  const fila = await db.get("SELECT * FROM predio_aviso WHERE id = ?", [aviso.id]);
  assert.equal(fila.tipo, "VENTA_SIN_STOCK");
  assert.equal(fila.usuario_id, null);
  const detalle = JSON.parse(fila.detalle);
  assert.equal(detalle.boca_id, boca.id);
  assert.equal(detalle.caja_id, caja.id);
  assert.equal(detalle.usuario, "Operador");
  assert.equal(detalle.producto_id, p.id);
  assert.match(detalle.fecha, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(await N.stockActual(db, ctx, boca.id, p.id), 0);
  assert.ok(await db.get("SELECT seq FROM predio_outbox WHERE tabla = 'predio_aviso' AND fila_id = ?", [aviso.id]));
  await mover(p.id, 2);
  await assert.rejects(llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: p.id, confirmar: true }), { status: 409, codigo: "STOCK_DISPONIBLE" });
  const insuficiente = await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { producto_id: p.id, cantidad: 3, confirmar: true });
  assert.ok(insuficiente.id);
  const desconocido = await llamar(cajero, "POST", "/ventas/avisar-sin-stock", { busqueda: "Producto no registrado", confirmar: true });
  assert.equal(desconocido.puede_vender, false);
  assert.ok((await llamar(ctx, "GET", "/avisos")).notificaciones.some((a) => a.id === aviso.id));
  assert.ok(!(await llamar(cajero, "GET", "/avisos")).notificaciones.some((a) => a.id === aviso.id));
});

test("un intento bloqueado no genera cobro, movimiento ni aviso automático", async (t) => {
  const { db, cajero, llamar, crear, agotar } = await escenario(t);
  const p = await crear("Venta bloqueada", "7790895000430");
  await agotar(p.id);
  for (const confirmar_sin_stock of [false, true, "false"]) {
    const cuerpo = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "QR", confirmar_sin_stock };
    await assert.rejects(llamar(cajero, "POST", "/ventas", cuerpo), { status: 409, codigo: "SIN_STOCK" });
  }
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_movimiento")).n, 2);
  for (const tabla of ["predio_venta", "predio_venta_pago", "predio_aviso"]) {
    assert.equal((await db.get(`SELECT COUNT(*) AS n FROM ${tabla}`)).n, 0);
  }
});

test("dos cajas que intentan consumir la última unidad no venden ambas sin advertencia", async (t) => {
  const { db, ctx, cajero, llamar, crear, mover, boca } = await escenario(t);
  const p = await crear("Última unidad", "7790895000430");
  await mover(p.id, 1);
  await db.tx((tx) => N.guardarConfig(tx, ctx, "vender_sin_stock", "0"));
  const segundaCaja = await db.get("SELECT id FROM predio_caja WHERE boca_id = ? AND id <> ? LIMIT 1", [boca.id, cajero.sesion.caja_id]);
  const otra = { ...cajero, usuario: { ...cajero.usuario, id: 3 }, sesion: { ...cajero.sesion, caja_id: segundaCaja.id } };
  const cuerpo = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "QR" };
  const resultados = await Promise.allSettled([llamar(cajero, "POST", "/ventas", cuerpo), llamar(otra, "POST", "/ventas", cuerpo)]);
  assert.equal(resultados.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(resultados.find((r) => r.status === "rejected").reason.codigo, "SIN_STOCK");
  assert.equal(await N.stockActual(db, ctx, boca.id, p.id), 0);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 1);
});

test("la validación de venta usa el saldo actual bloqueado aunque una instantánea anterior mostraba unidades", async (t) => {
  const { db, ctx, cajero, llamar, crear, agotar } = await escenario(t);
  const p = await crear("Agotado por otra caja", "7790895000430");
  await agotar(p.id);
  await db.tx((tx) => N.guardarConfig(tx, ctx, "vender_sin_stock", "0"));
  // Modelo de REPEATABLE READ: las lecturas normales todavía ven 1; FOR UPDATE
  // ve 0, que es el saldo confirmado por la caja que consumió la última unidad.
  const snapshotDb = { ...db, tx: (trabajo) => db.tx((tx) => trabajo({
    ...tx, forUpdate: " FOR UPDATE",
    get(sql, params) {
      if (/^SELECT cantidad FROM predio_stock/.test(sql) && !sql.endsWith(" FOR UPDATE")) return Promise.resolve({ cantidad: 1 });
      return tx.get(sql.replace(/ FOR UPDATE$/, ""), params);
    },
  })) };
  await assert.rejects(llamar({ ...cajero, db: snapshotDb }, "POST", "/ventas", {
    items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "QR",
  }), { status: 409, codigo: "SIN_STOCK" });
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 0);
});
