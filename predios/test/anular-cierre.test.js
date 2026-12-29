"use strict";

// Anular un cierre de caja y hacerlo de nuevo: el anulado queda como si no se hubiera hecho y
// en su lugar vale otro, con su propio número y las mismas ventas, aunque la caja haya seguido
// trabajando. También se puede volver a abrir la caja como estaba antes de cerrarla, si nadie
// trabajó después. Nunca se borra nada.

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");
const { autenticar } = require("../lib/api/sesion");

const CLAVE = "Turno-nuevo24";

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  // El Parador conserva el cierre por cajero con fondo para el turno siguiente.
  const admin = { db, pid: 1, codigoPredio: "PARADOR", modo: "local", origen: "LOCAL", ip: "10.0.0.1", usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(async (tx) => {
    await sembrarPredio(tx, admin, admin.codigoPredio);
    await N.insertar(tx, admin, "predio_usuario", { usuario: "admin", nombre: "Admin", rol: "ADMIN", activo: 1, password_hash: U.hashPassword(CLAVE) });
  });
  const boca = await db.get("SELECT * FROM predio_boca WHERE nombre = 'Recepción'");
  const otraBoca = await db.get("SELECT * FROM predio_boca WHERE nombre = 'Almacén'");
  const caja = await db.get("SELECT * FROM predio_caja WHERE boca_id = ? ORDER BY id LIMIT 1", [boca.id]);
  for (const nombre of ["Ana", "Beto"]) {
    const id = await N.insertar(db, admin, "predio_usuario", { usuario: nombre.toLowerCase(), nombre, rol: "CAJERO", activo: 1, password_hash: U.hashPassword(CLAVE) });
    await N.insertar(db, admin, "predio_usuario_boca", { usuario_id: id, boca_id: boca.id });
  }
  const post = (actor, ruta, body = {}) => api.ejecutar({ ...actor, body, query: {} }, "POST", ruta);
  const get = (actor, ruta, query = {}) => api.ejecutar({ ...actor, body: {}, query }, "GET", ruta);
  const gaseosa = await post(admin, "/productos", { nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 100, cantidad_almacen: 90, boca_stock_id: boca.id });
  const puesto = { boca_id: boca.id, caja_id: caja.id };
  // Ingresa de verdad, para probar también qué pasa con las sesiones y los turnos.
  async function entrar(usuario) {
    const { token } = await post(admin, "/login", { usuario, password: CLAVE });
    const actor = async () => ({ ...admin, ip: "10.0.0.3", ...(await autenticar(admin, token)) });
    if (!(await actor()).sesion.turno_id) await post(await actor(), "/sesion/puesto", puesto);
    return actor;
  }
  const vender = async (actor, cantidad = 1, forma = "EFECTIVO") => post(await actor(), "/ventas", { items: [{ producto_id: gaseosa.id, cantidad }], forma_pago: forma });
  const cerrar = async (actor, efectivo_contado, queda_en_caja) => post(await actor(), "/caja/cierre", { efectivo_contado, queda_en_caja });
  const anular = (actor, id, datos) => post(actor, `/caja/cierres/${id}/anular`, { motivo: "Quedó mal contado", ...datos });
  const resumen = async () => (await get(admin, "/caja/estado", { caja_id: caja.id })).resumen;
  const fila = (id) => db.get("SELECT * FROM predio_cierre WHERE id = ?", [id]);
  const importes = async (id) => {
    const c = await fila(id);
    return [c.saldo_esperado, c.efectivo_contado, c.diferencia, c.retiro, c.queda_en_caja].map(Number);
  };
  // Lo que sumó cada concepto entre los movimientos de un cierre.
  const netos = async (id) => {
    const filas = await db.all(`SELECT concepto, SUM(CASE WHEN tipo='INGRESO' THEN importe ELSE -importe END) AS neto FROM predio_caja_movimiento
      WHERE cierre_id = ? GROUP BY concepto ORDER BY concepto`, [id]);
    return Object.fromEntries(filas.map((f) => [f.concepto, U.redondear(Number(f.neto), 2)]));
  };
  return { db, admin, boca, otraBoca, caja, puesto, post, get, entrar, vender, cerrar, anular, resumen, fila, importes, netos };
}

test("hacer de nuevo un cierre lo anula y deja otro en su lugar, con otro número y las mismas ventas", async (t) => {
  const e = await escenario(t);
  const { db, admin, caja, get, post } = e;
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 500 });
  const ana = await e.entrar("ana");
  const venta = await e.vender(ana, 10);
  // Había $1.500. Ana escribió $150 y dejó $50.
  const { id } = await e.cerrar(ana, 150, 50);
  assert.deepEqual(await e.importes(id), [1500, 150, -1350, 100, 50]);
  assert.equal((await e.resumen()).saldo_esperado, 50);
  assert.deepEqual((await get(admin, "/listados/cierres")).filas.map((f) => [f.id, f.estado, f.reemplaza]), [[id, "DEFINITIVO", null]]);

  const antes = await get(admin, `/caja/cierres/${id}`);
  assert.deepEqual([antes.anulacion.contar, antes.anulacion.reabrir, antes.anulacion.queda_fija], [true, true, false]);
  assert.deepEqual([antes.reemplaza, antes.reemplazado_por, antes.por_rehacer], [null, null, false]);
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", motivo: "", efectivo_contado: 1500 }), /motivo/i);
  await assert.rejects(e.anular(admin, id, { modo: "OTRO", efectivo_contado: 1500 }), { status: 400 });
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 100, queda_en_caja: 200 }), /no puede ser más/);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 1, "un pedido rechazado no deja nada a medias");

  const hecho = await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1490, queda_en_caja: 500, revision: antes.anulacion.revision });
  const nuevo = hecho.id;
  assert.ok(nuevo > id, "lleva otro número");
  assert.deepEqual([hecho.anulado, hecho.modo, hecho.diferencia, hecho.retiro, hecho.queda], [id, "CONTAR", -10, 990, 500]);
  assert.deepEqual(await e.importes(nuevo), [1500, 1490, -10, 990, 500]);
  assert.deepEqual(await e.netos(nuevo), { CIERRE_CAJA: -990, OTROS: -10, SALDO_APERTURA: 500, VENTA: 1000 }, "las ventas pasaron al nuevo");
  assert.deepEqual(await e.netos(id), { CIERRE_CAJA: 0, OTROS: 0 }, "lo que había generado el anulado queda compensado, no borrado");
  const caja1 = await e.resumen();
  assert.deepEqual([caja1.saldo_esperado, caja1.ventas_cantidad, caja1.ultimo_cierre.id], [500, 0, nuevo], "la caja queda como si se hubiera cerrado bien");
  await assert.rejects(post(admin, `/ventas/${venta.id}/anular`, { motivo: "Error" }), new RegExp(`cierre N° ${nuevo}`), "las ventas siguen cerradas");

  // Queda escrito quién lo hizo de nuevo, por qué, y cuál reemplaza a cuál.
  const viejo = await e.fila(id), c = await e.fila(nuevo);
  assert.deepEqual([viejo.estado, viejo.usuario_nombre, viejo.definitivo_usuario_nombre, viejo.observaciones_definitivo], ["ANULADO", "Ana", "Admin", "Quedó mal contado"]);
  assert.deepEqual([c.estado, c.tipo, c.usuario_nombre, c.turno_usuario_nombre, c.observaciones_definitivo, c.autorizacion], ["CERRADO", "DEFINITIVO", "Admin", "Ana", "Quedó mal contado", "ADMIN"]);
  assert.deepEqual([c.fecha, c.turno_id, c.ventas_cantidad, Number(c.ventas_total)], [viejo.fecha, viejo.turno_id, 1, 1000], "es el cierre del mismo turno");
  const anulado = await get(admin, `/caja/cierres/${id}`), despues = await get(admin, `/caja/cierres/${nuevo}`);
  assert.deepEqual([anulado.reemplazado_por, anulado.por_rehacer, anulado.anulacion], [nuevo, false, null]);
  assert.deepEqual([despues.reemplaza, despues.correcciones, despues.anulacion.contar], [id, [], true]);
  assert.equal(despues.efectivo.esperado_ventas, 1000, "el desglose del efectivo sigue igual");
  const registro = async (accion) => JSON.parse((await db.get("SELECT detalle FROM predio_auditoria WHERE accion = ? ORDER BY id DESC LIMIT 1", [accion])).detalle);
  assert.deepEqual([(await registro("Cierre de caja anulado")).cierre_id, (await registro("Cierre de caja anulado")).reemplazo], [id, nuevo]);
  assert.deepEqual([(await registro("Cierre de caja")).cierre_id, (await registro("Cierre de caja")).reemplaza], [nuevo, id]);

  // En las listas, como si el otro no se hubiera hecho.
  const cierres = await get(admin, "/listados/cierres");
  assert.deepEqual(cierres.filas.map((f) => [f.id, f.estado, f.reemplaza]), [[nuevo, "REHECHO", id]]);
  assert.deepEqual([cierres.totales.diferencia, cierres.totales.retiro, cierres.totales.ventas_total], [-10, 990, 1000]);
  const movimientos = await get(admin, "/listados/caja");
  assert.deepEqual([...new Set(movimientos.filas.map((m) => m.cierre_id))], [nuevo]);
  assert.deepEqual([movimientos.filas[0].saldo, movimientos.totales.ingreso, movimientos.totales.egreso], [500, 1500, 1000], "el saldo corre sin lo anulado");
  assert.doesNotMatch((await get(admin, "/listados/caja", { formato: "csv" })).csv, /Anulaci/);
  // Lo anulado se puede consultar: con el filtro, o buscando el número, que trae los dos.
  assert.deepEqual((await get(admin, "/listados/cierres", { f_estado: "ANULADO" })).filas.map((f) => f.id), [id]);
  assert.deepEqual((await get(admin, "/listados/cierres", { q: `N° ${id}` })).filas.map((f) => f.id).sort(), [id, nuevo]);
  assert.deepEqual((await get(admin, "/listados/cierres", { q: String(nuevo) })).filas.map((f) => f.id), [nuevo]);
  const sacados = (await get(admin, "/listados/caja", { f_vista: "anulados" })).filas;
  assert.ok(sacados.length === 4 && sacados.every((m) => m.cierre_id === id), JSON.stringify(sacados));
  for (const q of ["#" + sacados[0].id, "N° " + sacados[0].id]) {
    const exacto = (await get(admin, "/listados/caja", { q })).filas;
    assert.deepEqual(exacto.map(m => [m.id, m.cierre_id, m.cierre_anulado]), [[sacados[0].id, id, 1]]);
    const cajero = { ...admin, usuario: { id: 2, rol: "CAJERO", bocas: [e.boca.id] }, sesion: { caja_id: e.caja.id } };
    assert.equal((await get(cajero, "/listados/caja", { q })).total, 0, "la búsqueda tampoco revela el arqueo");
  }

  // Se puede hacer de nuevo otra vez, pero no con una pantalla vieja.
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1500 }), { codigo: "CIERRE_ANULADO" });
  await assert.rejects(e.anular(admin, nuevo, { modo: "CONTAR", efectivo_contado: 1500, revision: antes.anulacion.revision }), /cambió mientras lo mirabas/);
  const tercero = (await e.anular(admin, nuevo, { modo: "CONTAR", efectivo_contado: 1500, revision: despues.anulacion.revision })).id;
  assert.deepEqual(await e.importes(tercero), [1500, 1500, 0, 1000, 500], "si no se dice cuánto queda, queda lo mismo");
  assert.deepEqual((await get(admin, "/listados/cierres")).filas.map((f) => [f.id, f.reemplaza]), [[tercero, nuevo]]);
  assert.deepEqual([(await get(admin, `/caja/cierres/${id}`)).reemplazado_por, (await get(admin, `/caja/cierres/${nuevo}`)).reemplazado_por], [tercero, tercero]);
  assert.equal((await e.resumen()).saldo_esperado, 500);
});

test("un cierre se hace de nuevo aunque la caja haya seguido, sin mover nada de lo que vino después", async (t) => {
  const e = await escenario(t);
  const { db, admin, get } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const { id } = await e.cerrar(ana, 900, 200);
  const beto = await e.entrar("beto");
  await e.vender(beto, 3);
  const turnoBeto = (await beto()).sesion.turno_id;
  assert.equal((await e.resumen()).saldo_esperado, 500);

  const { anulacion } = await get(admin, `/caja/cierres/${id}`);
  assert.deepEqual([anulacion.reabrir, anulacion.contar, anulacion.queda_fija], [false, true, true]);
  assert.equal(anulacion.impide_reabrir, "Beto ya está atendiendo la caja");
  await assert.rejects(e.anular(admin, id, { modo: "REABRIR" }), { codigo: "CAJA_CON_ACTIVIDAD" });
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 150 }), /con eso siguió el turno siguiente/);

  // Lo que quedó en la caja ya lo está usando Beto: aunque lo mande, no cambia.
  const uno = (await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1000, queda_en_caja: 0 })).id;
  assert.deepEqual(await e.importes(uno), [1000, 1000, 0, 800, 200]);
  const actual = await e.resumen();
  assert.deepEqual([actual.saldo_esperado, actual.efectivo.saldo_inicial, actual.efectivo.ventas, actual.ventas_cantidad], [500, 200, 300, 1]);
  assert.equal((await beto()).sesion.turno_id, turnoBeto);
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turnoBeto])).estado, "ABIERTO");

  // Con otro cierre después, el que se hace de nuevo lleva un número mayor, pero sigue antes.
  const dos = await e.cerrar(beto, 500, 200);
  const opciones = (await get(admin, `/caja/cierres/${uno}`)).anulacion;
  assert.equal(opciones.impide_reabrir, `después se hizo el cierre N° ${dos.id}`);
  await assert.rejects(e.anular(admin, uno, { modo: "REABRIR" }), new RegExp(`después se hizo el cierre N° ${dos.id}`));
  const tres = (await e.anular(admin, uno, { modo: "CONTAR", efectivo_contado: 990 })).id;
  assert.ok(tres > dos.id);
  assert.deepEqual(await e.importes(tres), [1000, 990, -10, 790, 200]);
  assert.deepEqual(await e.importes(dos.id), [500, 500, 0, 300, 200], "el cierre siguiente no se mueve");
  const final = await e.resumen();
  assert.deepEqual([final.saldo_esperado, final.ultimo_cierre.id, final.ventas_cantidad], [200, dos.id, 0], "el último cierre de la caja sigue siendo el de Beto");
  assert.equal((await get(admin, `/caja/cierres/${id}`)).reemplazado_por, tres);
  assert.equal((await get(admin, "/caja/panel")).cajas.find((x) => x.id === e.caja.id).por_rehacer, null);
  assert.equal((await get(admin, `/caja/cierres/${dos.id}`)).anulacion.reabrir, true, "y es el que se puede volver a abrir");
  const vigentes = (await get(admin, "/listados/cierres")).filas;
  assert.deepEqual(vigentes.map((f) => f.id).sort(), [dos.id, tres]);
});

test("si el turno siguiente ya tomó el cambio, un formulario viejo no confirma otro retiro en silencio", async (t) => {
  const e = await escenario(t);
  const { admin, caja, get, post } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const { id } = await e.cerrar(ana, 900, 200);
  const opciones = async () => (await get(admin, `/caja/cierres/${id}`)).anulacion;
  const antes = await opciones();
  assert.equal(antes.queda_fija, false);
  // La apertura por el mismo importe no genera ningún movimiento nuevo.
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 200 });
  const actual = await opciones();
  assert.deepEqual([actual.reabrir, actual.queda_fija], [false, true]);
  await assert.rejects(e.anular(admin, id, { modo: "REABRIR" }), { codigo: "CAJA_CON_ACTIVIDAD" });
  const datos = { modo: "CONTAR", efectivo_contado: 1000, queda_en_caja: 50, revision: antes.revision };
  await assert.rejects(e.anular(admin, id, datos), { status: 409 });
  assert.equal((await e.fila(id)).estado, "CERRADO");
  const nuevo = await e.anular(admin, id, { ...datos, revision: actual.revision, queda_en_caja: 200 });
  assert.deepEqual([nuevo.retiro, nuevo.queda, (await e.resumen()).saldo_esperado], [800, 200, 200]);
  assert.equal((await get(admin, `/caja/cierres/${nuevo.id}`)).anulacion.queda_fija, true);
});

test("no se puede reabrir un segundo cierre ni reemplazar un pendiente distinto al que se vio", async (t) => {
  const e = await escenario(t);
  const { admin, caja, get, post } = e;
  const datos = { caja_id: caja.id, efectivo_contado: 0, queda_en_caja: 0 };
  const uno = await post(admin, "/caja/cierre", datos);
  const dos = await post(admin, "/caja/cierre", datos);
  await e.anular(admin, dos.id, { modo: "REABRIR" });
  await assert.rejects(e.anular(admin, uno.id, { modo: "REABRIR" }), { codigo: "CAJA_CON_ACTIVIDAD" });
  const tres = await post(admin, "/caja/cierre", { ...datos, por_rehacer_id: dos.id });
  await e.anular(admin, tres.id, { modo: "REABRIR" });
  await assert.rejects(post(admin, "/caja/cierre", { ...datos, por_rehacer_id: dos.id }), { status: 409 });
  const original = await get(admin, `/caja/cierres/${dos.id}`);
  assert.deepEqual([original.reemplazado_por, original.pendiente_id], [null, tres.id]);
  assert.equal((await e.fila(uno.id)).estado, "CERRADO");
});

test("buscar un número intermedio muestra el último reemplazo y las ventas una sola vez", async (t) => {
  const e = await escenario(t);
  const { admin, get } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const uno = await e.cerrar(ana, 900, 200);
  const rehacer = (id) => e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1000, queda_en_caja: 200 });
  const dos = await rehacer(uno.id), tres = await rehacer(dos.id), cuatro = await rehacer(tres.id);
  const lista = await get(admin, "/listados/cierres", { q: "N° " + dos.id });
  assert.deepEqual(lista.filas.map(f => f.id), [cuatro.id, tres.id, dos.id]);
  assert.equal(lista.totales.ventas_total, 1000);
  assert.deepEqual((await get(admin, "/listados/cierres", { q: String(cuatro.id) })).filas.map(f => f.id), [cuatro.id]);
});

test("al rehacer un cierre sus movimientos siguen antes de las ventas del siguiente turno en el mismo segundo", async (t) => {
  const e = await escenario(t);
  const { admin, get, db } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const uno = await e.cerrar(ana, 900, 200);
  const beto = await e.entrar("beto");
  await e.vender(beto, 3);
  // Los dos turnos se suceden en el mismo segundo.
  const fecha = (await e.fila(uno.id)).fecha;
  await db.run("UPDATE predio_caja_movimiento SET fecha = ?", [fecha]);
  const nuevo = await e.anular(admin, uno.id, { modo: "CONTAR", efectivo_contado: 1000 });
  const lista = async () => (await get(admin, "/listados/caja")).filas.map(m => [m.cierre_id, m.saldo]);
  assert.deepEqual(await lista(), [[null, 500], [nuevo.id, 200], [nuevo.id, 1000]]);
  const dos = await e.cerrar(beto, 500, 0);
  const ultimo = await e.anular(admin, nuevo.id, { modo: "CONTAR", efectivo_contado: 1000 });
  await db.run("UPDATE predio_caja_movimiento SET fecha = ?", [fecha]);
  await db.run("UPDATE predio_cierre SET fecha = ?", [fecha]);
  assert.deepEqual(await lista(), [[dos.id, 0], [dos.id, 500], [ultimo.id, 200], [ultimo.id, 1000]]);
  assert.deepEqual((await get(admin, "/listados/cierres")).filas.map(f => f.id), [dos.id, ultimo.id]);
});

test("volver a abrir la caja anula el cierre, devuelve el turno a quien lo cerró y avisa que falta cerrarla", async (t) => {
  const e = await escenario(t);
  const { db, admin, caja, get, post } = e;
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 500 });
  const ana = await e.entrar("ana");
  const venta = await e.vender(ana, 4);
  await e.vender(ana, 1, "QR");
  // Una diferencia que cargó Administración durante el turno no es del cierre: tiene que volver.
  await post(admin, "/caja/ajuste", { caja_id: caja.id, concepto: "OTROS", tipo: "INGRESO", importe: 20, observaciones: "Encontrado bajo el cajón" });
  const turnoAna = (await ana()).sesion.turno_id;
  const antes = await e.resumen();
  const { id } = await e.cerrar(ana, 100, 0);
  assert.equal((await e.resumen()).saldo_esperado, 0);
  assert.equal((await get(admin, "/listados/cierres")).totales.diferencia, -820);

  // Ana vuelve a entrar para avisar que se equivocó: no vendió nada, así que no molesta.
  const anaDeNuevo = await e.entrar("ana");
  const turnoNuevo = (await anaDeNuevo()).sesion.turno_id;
  assert.notEqual(turnoNuevo, turnoAna);
  assert.equal((await get(admin, `/caja/cierres/${id}`)).anulacion.reabrir, true);

  const hecho = await e.anular(admin, id, { modo: "REABRIR", motivo: "Se cerró antes de tiempo" });
  assert.deepEqual([hecho.modo, hecho.caja_id, hecho.turno_id], ["REABRIR", caja.id, turnoAna]);
  assert.deepEqual(await e.resumen(), antes, "la caja vuelve a estar igual que antes de cerrarla");
  assert.deepEqual(await e.netos(id), { CIERRE_CAJA: 0, OTROS: 0 }, "lo que generó el cierre queda compensado, no borrado");
  const c = await e.fila(id);
  assert.deepEqual([c.estado, c.definitivo_usuario_nombre, c.observaciones_definitivo], ["ANULADO", "Admin", "Se cerró antes de tiempo"]);
  assert.equal((await anaDeNuevo()).sesion.turno_id, turnoAna, "Ana sigue en su turno de antes");
  assert.deepEqual((await db.all("SELECT id FROM predio_turno WHERE estado = 'ABIERTO'")).map((x) => x.id), [turnoAna]);
  assert.equal((await get(await anaDeNuevo(), "/caja/estado")).apertura.importe, 500, "y con su apertura confirmada");

  // Un cierre anulado no se vuelve a anular ni suma en los totales. Mientras no se cierre otra
  // vez, la caja, el cierre y la lista dicen que falta hacerlo.
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1 }), { codigo: "CIERRE_ANULADO" });
  const falta = async () => [
    (await get(admin, "/caja/panel")).cajas.find((x) => x.id === caja.id).por_rehacer, (await get(admin, "/caja/estado", { caja_id: caja.id })).por_rehacer,
    (await get(await anaDeNuevo(), "/caja/cierre/previa")).por_rehacer,
  ].map((x) => x && x.id);
  assert.deepEqual(await falta(), [id, id, id]);
  const reabierto = await get(admin, `/caja/cierres/${id}`);
  assert.deepEqual([reabierto.anulacion, reabierto.por_rehacer, reabierto.reemplazado_por], [null, true, null]);
  const lista = await get(admin, "/listados/cierres");
  assert.deepEqual([lista.filas[0].estado, Number(lista.totales.diferencia), Number(lista.totales.retiro)], ["POR_REHACER", 0, 0]);
  assert.ok((await get(admin, "/listados/caja")).filas.every((m) => m.cierre_id === null), "los movimientos que se ven son los del turno, sin cerrar");
  // Ella no ve las compensaciones ni el retiro anulado entre sus movimientos: sólo los del turno.
  const suyos = (await get(await anaDeNuevo(), "/listados/caja")).filas;
  assert.ok(suyos.length && suyos.every((m) => !/cierre/i.test(m.observaciones || "")), JSON.stringify(suyos));

  // Con la caja abierta otra vez se puede anular una venta y seguir vendiendo.
  await post(admin, `/ventas/${venta.id}/anular`, { motivo: "Era otra cosa" });
  await e.vender(anaDeNuevo, 2);
  const dos = await e.cerrar(anaDeNuevo, 720, 500);
  assert.ok(dos.id > id);
  assert.deepEqual(await e.importes(dos.id), [720, 720, 0, 220, 500]);
  const segundo = await e.fila(dos.id);
  assert.deepEqual([segundo.turno_id, segundo.ventas_cantidad, Number(segundo.ventas_total), segundo.autorizacion], [turnoAna, 2, 300, "CAJERO"], "el cierre nuevo toma todo el turno");
  assert.deepEqual((await get(admin, "/listados/cierres")).filas.map((f) => [f.id, f.estado, f.reemplaza]), [[dos.id, "REHECHO", id]]);
  assert.deepEqual([(await get(admin, "/caja/panel")).cajas.find((x) => x.id === caja.id).por_rehacer, (await get(admin, `/caja/cierres/${id}`)).reemplazado_por], [null, dos.id]);
  // El que sigue ya no reemplaza a nadie.
  const beto = await e.entrar("beto");
  await e.vender(beto, 1);
  const otro = await e.cerrar(beto, 600, 0);
  assert.equal((await get(admin, `/caja/cierres/${otro.id}`)).reemplaza, null);
});

test("un cierre que se había corregido sobre sí mismo también se hace de nuevo", async (t) => {
  const e = await escenario(t);
  const { db, admin, caja, get } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const { id } = await e.cerrar(ana, 900, 200);
  // Así corregía la versión anterior: el mismo número, con dos movimientos más y la nota de lo que decía.
  const c = await e.fila(id), fecha = c.fecha;
  for (const m of [{ concepto: "OTROS", tipo: "INGRESO", observaciones: "Corrección de lo contado" }, { concepto: "CIERRE_CAJA", tipo: "EGRESO", observaciones: "Corrección del retiro" }]) {
    await N.insertar(db, admin, "predio_caja_movimiento", { caja_id: caja.id, boca_id: caja.boca_id, fecha, ...m, importe: 100, observaciones: `${m.observaciones} · cierre N° ${id}`, cierre_id: id });
  }
  await N.actualizar(db, admin, "predio_cierre", id, { efectivo_contado: 1000, diferencia: 0, retiro: 800,
    efectivo_detalle: JSON.stringify({ ...JSON.parse(c.efectivo_detalle), correcciones: [{ fecha, usuario: "Admin", motivo: "Contó mal", contado: 900, queda: 200, retiro: 700, diferencia: -100 }] }) });
  assert.equal((await get(admin, "/listados/cierres")).filas[0].estado, "CORREGIDO");

  const nuevo = (await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1000, queda_en_caja: 0 })).id;
  assert.deepEqual(await e.importes(nuevo), [1000, 1000, 0, 1000, 0]);
  assert.deepEqual([await e.netos(id), await e.netos(nuevo)], [{ CIERRE_CAJA: 0, OTROS: 0 }, { CIERRE_CAJA: -1000, VENTA: 1000 }]);
  assert.equal((await e.resumen()).saldo_esperado, 0);
  const detalle = await get(admin, `/caja/cierres/${nuevo}`);
  assert.deepEqual([detalle.reemplaza, detalle.correcciones], [id, []]);
  assert.deepEqual((await get(admin, "/listados/cierres")).filas.map((f) => [f.id, f.estado]), [[nuevo, "REHECHO"]]);
});

test("si los movimientos no coinciden con los totales del cierre, no se hace de nuevo ni se toca nada", async (t) => {
  const e = await escenario(t);
  const { db, admin } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const { id } = await e.cerrar(ana, 900, 200);
  await db.run("UPDATE predio_cierre SET ingresos = 1100 WHERE id = ?", [id]);
  const foto = async () => JSON.stringify([await db.all("SELECT * FROM predio_cierre"), await db.all("SELECT * FROM predio_caja_movimiento ORDER BY id")]);
  const antes = await foto();
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1000 }), { codigo: "CIERRE_INCONSISTENTE" });
  await assert.rejects(e.anular(admin, id, { modo: "REABRIR" }), { codigo: "CIERRE_INCONSISTENTE" });
  assert.equal(await foto(), antes);
  await db.run("UPDATE predio_cierre SET ingresos = 1000 WHERE id = ?", [id]);
  await db.run("UPDATE predio_caja_movimiento SET importe = 600 WHERE cierre_id = ? AND concepto = 'CIERRE_CAJA'", [id]);
  const sinParteDelRetiro = await foto();
  for (const modo of ["CONTAR", "REABRIR"]) {
    await assert.rejects(e.anular(admin, id, { modo, efectivo_contado: 1000 }), { codigo: "CIERRE_INCONSISTENTE" });
    assert.equal(await foto(), sinParteDelRetiro);
  }
});

test("una nota de un ajuste que termina con el mismo número no se compensa como parte del cierre", async (t) => {
  const e = await escenario(t);
  const { caja, admin, db, post } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  const ajuste = await post(admin, "/caja/ajuste", { caja_id: caja.id, concepto: "OTROS", tipo: "INGRESO", importe: 50, observaciones: "Recibo N° 1" });
  const { id } = await e.cerrar(ana, 900, 200);
  assert.equal(id, 1);
  await db.run("UPDATE predio_caja_movimiento SET fecha = ? WHERE id = ?", [(await e.fila(id)).fecha, ajuste.id]);
  const hecho = await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1050 });
  const asociado = () => db.get("SELECT cierre_id FROM predio_caja_movimiento WHERE id = ?", [ajuste.id]);
  assert.equal((await asociado()).cierre_id, hecho.id);
  await e.anular(admin, hecho.id, { modo: "REABRIR" });
  assert.equal((await asociado()).cierre_id, null);
  assert.equal((await e.resumen()).saldo_esperado, 1050);
});

test("la caja no se vuelve a abrir si después hubo ventas o movimientos, o si está deshabilitada", async (t) => {
  const e = await escenario(t);
  const { db, admin, caja, get, post } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 4);
  const { id } = await e.cerrar(ana, 400, 0);
  await db.run("UPDATE predio_caja SET activo = 0 WHERE id = ?", [caja.id]);
  await assert.rejects(e.anular(admin, id, { modo: "REABRIR" }), /deshabilitada/);
  await db.run("UPDATE predio_caja SET activo = 1 WHERE id = ?", [caja.id]);

  // Administración cargó el cambio del turno siguiente.
  const { id: apertura } = await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 300 });
  assert.equal((await get(admin, `/caja/cierres/${id}`)).anulacion.impide_reabrir, "ya hay ventas o movimientos posteriores");
  await assert.rejects(e.anular(admin, id, { modo: "REABRIR" }), { codigo: "CAJA_CON_ACTIVIDAD" });
  await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 390 });
  assert.equal((await e.resumen()).saldo_esperado, 300, "la apertura cargada después no se toca");
  assert.equal((await get(admin, "/caja/estado", { caja_id: caja.id })).apertura.id, apertura, "y sigue valiendo para el turno que empieza");
  assert.equal(Number((await db.get("SELECT importe FROM predio_apertura WHERE id = ?", [apertura])).importe), 300);
});

test("sólo anulan Administración y Supervisión, dentro de sus bocas, y a distancia hay que mandar la revisión", async (t) => {
  const e = await escenario(t);
  const { admin, boca, otraBoca, get } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 4);
  const { id } = await e.cerrar(ana, 300, 0);
  const bien = { modo: "CONTAR", efectivo_contado: 400 };
  await assert.rejects(e.anular(await ana(), id, bien), { status: 403 });
  const supervisor = { ...admin, usuario: { id: 9, rol: "SUPERVISOR", nombre: "Marisa", bocas: [boca.id] } };
  await assert.rejects(e.anular({ ...supervisor, usuario: { ...supervisor.usuario, bocas: [otraBoca.id] } }, id, bien), { status: 403 });
  await assert.rejects(e.anular(admin, 9999, bien), { status: 404 });
  const aDistancia = { ...supervisor, origen: "REMOTO" };
  await assert.rejects(e.anular(aDistancia, id, bien), /Volvé a abrirlo/);
  const { anulacion } = await get(aDistancia, `/caja/cierres/${id}`);
  const nuevo = await e.fila((await e.anular(aDistancia, id, { ...bien, revision: anulacion.revision })).id);
  assert.deepEqual([(await e.fila(id)).definitivo_usuario_nombre, nuevo.usuario_nombre, nuevo.autorizacion], ["Marisa", "Marisa", "SUPERVISOR"]);
  // La misma orden, si llegara dos veces, no se aplica de nuevo.
  await assert.rejects(e.anular(aDistancia, id, { ...bien, revision: anulacion.revision }), { status: 409 });
});

test("al tomar una caja que otro dejó abierta, el conteo mal hecho también se hace de nuevo", async (t) => {
  const e = await escenario(t);
  const { db, admin, caja, puesto, get, post } = e;
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  await post(await ana(), "/logout");
  const { token } = await post(admin, "/login", { usuario: "beto", password: CLAVE });
  const beto = async () => ({ ...admin, ip: "10.0.0.4", ...(await autenticar(admin, token)) });
  const { relevo } = await post(await beto(), "/sesion/puesto", { ...puesto, relevo: true, efectivo_contado: 100 });
  const id = relevo.cierre_id;
  await e.vender(beto, 2);
  assert.deepEqual(await e.importes(id), [1000, 100, -900, 0, 100]);
  assert.equal((await e.resumen()).saldo_esperado, 300);

  // Todo lo contado siguió en la caja, así que al corregirlo cambia también con lo que siguió Beto.
  const { anulacion } = await get(admin, `/caja/cierres/${id}`);
  assert.deepEqual([anulacion.contar, anulacion.sigue_todo, anulacion.reabrir], [true, true, false]);
  const nuevo = (await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 990 })).id;
  assert.deepEqual(await e.importes(nuevo), [1000, 990, -10, 0, 990]);
  // Y otra vez: sigue siendo el conteo de quien tomó la caja.
  assert.equal((await get(admin, `/caja/cierres/${nuevo}`)).anulacion.sigue_todo, true);
  const ultimo = (await e.anular(admin, nuevo, { modo: "CONTAR", efectivo_contado: 1000 })).id;
  assert.deepEqual(await e.importes(ultimo), [1000, 1000, 0, 0, 1000]);
  assert.equal((await e.resumen()).saldo_esperado, 1200);
  const estado = await get(await beto(), "/caja/estado");
  assert.deepEqual([Number(estado.apertura.importe), estado.cambio_inicial, estado.resumen.ventas_cantidad], [1000, 1000, 1]);

  // Después de que Beto cierra, la diferencia ya quedó en su cierre.
  const { id: siguiente } = await e.cerrar(beto, 1200, 0);
  const cerrada = (await get(admin, `/caja/cierres/${ultimo}`)).anulacion;
  assert.equal(cerrada.contar, false);
  assert.match(cerrada.impide_contar, new RegExp(`N° ${siguiente}`));
  await assert.rejects(e.anular(admin, ultimo, { modo: "CONTAR", efectivo_contado: 900 }), { codigo: "CIERRE_POSTERIOR" });
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_caja_movimiento WHERE caja_id = ? AND cierre_id IS NULL", [caja.id])).n, 0);
});

test("al anular un cierre con conteo de stock, el conteo ya hecho sigue valiendo", async (t) => {
  const e = await escenario(t);
  const { db, admin, get, post } = e;
  await api.ejecutar({ ...admin, body: { conteo_cierre_activo: "1", conteo_cierre_porcentaje: "50" }, query: {} }, "PUT", "/config");
  const ana = await e.entrar("ana");
  await e.vender(ana, 4);
  await assert.rejects(e.cerrar(ana, 400, 0), { codigo: "CONTEO_PENDIENTE" });
  const pedido = await post(await ana(), "/conteos/cierre", { caja_id: e.caja.id });
  await post(await ana(), `/conteos/${pedido.conteo.id}/enviar`, { items: pedido.conteo.items.map((i) => ({ id: i.id, cantidad: 86 })) });
  const { id } = await e.cerrar(ana, 40, 0);
  const cierreDelConteo = async () => (await db.get("SELECT cierre_id FROM predio_conteo WHERE id = ?", [pedido.conteo.id])).cierre_id;
  assert.equal(await cierreDelConteo(), id);
  const nuevo = (await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 300 })).id;
  assert.equal(await cierreDelConteo(), nuevo, "pasa al que reemplaza al anulado");
  await e.anular(admin, nuevo, { modo: "REABRIR" });
  assert.equal(await cierreDelConteo(), null);
  const deNuevo = await e.entrar("ana");
  const dos = await e.cerrar(deNuevo, 400, 0);
  assert.equal(await cierreDelConteo(), dos.id, "no hay que contar los productos otra vez");
  assert.equal((await get(admin, "/caja/panel")).cajas.find((c) => c.id === e.caja.id).turno, null);
});
