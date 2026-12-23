"use strict";

// Anular un cierre de caja para hacerlo de nuevo: contar otra vez el efectivo (conserva el
// número y sirve aunque la caja haya seguido) o volver a abrir la caja como estaba antes
// de cerrarla (sólo si nadie trabajó después). Nunca se borra nada.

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
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", ip: "10.0.0.1", usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(async (tx) => {
    await sembrarPredio(tx, admin, "MIRAMAR");
    await N.insertar(tx, admin, "predio_usuario", { usuario: "admin", nombre: "Admin", rol: "ADMIN", activo: 1, password_hash: U.hashPassword(CLAVE) });
  });
  const boca = await db.get("SELECT * FROM predio_boca WHERE nombre = 'Proveeduría'");
  const otraBoca = await db.get("SELECT * FROM predio_boca WHERE nombre = 'Recepción'");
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

test("contar de nuevo corrige el cierre con su mismo número: diferencia, retiro y lo que queda", async (t) => {
  const e = await escenario(t);
  const { db, admin, caja, get, post } = e;
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 500 });
  const ana = await e.entrar("ana");
  await e.vender(ana, 10);
  // Había $1.500. Ana escribió $150 y dejó $50.
  const { id } = await e.cerrar(ana, 150, 50);
  assert.deepEqual(await e.importes(id), [1500, 150, -1350, 100, 50]);
  assert.equal((await e.resumen()).saldo_esperado, 50);

  const antes = await get(admin, `/caja/cierres/${id}`);
  assert.deepEqual([antes.anulacion.contar, antes.anulacion.reabrir, antes.anulacion.queda_fija], [true, true, false]);
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", motivo: "", efectivo_contado: 1500 }), /motivo/i);
  await assert.rejects(e.anular(admin, id, { modo: "OTRO", efectivo_contado: 1500 }), { status: 400 });
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 150, queda_en_caja: 50 }), /los mismos importes/);
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 100, queda_en_caja: 200 }), /no puede ser más/);

  const hecho = await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1490, queda_en_caja: 500, revision: antes.anulacion.revision });
  assert.deepEqual([hecho.id, hecho.modo, hecho.diferencia], [id, "CONTAR", -10]);
  assert.deepEqual(await e.importes(id), [1500, 1490, -10, 990, 500]);
  assert.equal((await e.resumen()).saldo_esperado, 500, "la caja queda como si se hubiera cerrado bien");
  assert.deepEqual(await e.netos(id), { CIERRE_CAJA: -990, OTROS: -10, SALDO_APERTURA: 500, VENTA: 1000 });
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 1, "no aparece otro cierre");

  // Queda escrito quién lo corrigió, por qué y qué decía antes.
  const c = await e.fila(id);
  assert.deepEqual([c.estado, c.usuario_nombre, c.definitivo_usuario_nombre, c.observaciones_definitivo], ["CERRADO", "Ana", "Admin", "Quedó mal contado"]);
  const despues = await get(admin, `/caja/cierres/${id}`);
  assert.deepEqual(despues.correcciones.map((x) => [x.usuario, x.motivo, x.contado, x.queda, x.retiro, x.diferencia]), [["Admin", "Quedó mal contado", 150, 50, 100, -1350]]);
  assert.equal(despues.efectivo.esperado_ventas, 1000, "el desglose del efectivo sigue igual");
  const auditoria = JSON.parse((await db.get("SELECT detalle FROM predio_auditoria WHERE accion = 'Cierre de caja corregido'")).detalle);
  assert.deepEqual([auditoria.cierre_id, auditoria.antes.contado, auditoria.despues.contado], [id, 150, 1490]);
  const enLista = (await get(admin, "/listados/cierres")).filas[0];
  assert.deepEqual([enLista.estado, Number(enLista.diferencia), enLista.motivo], ["CORREGIDO", -10, "Quedó mal contado"]);
  assert.equal((await get(admin, "/listados/cierres", { f_estado: "CORREGIDO" })).total, 1);

  // Se puede volver a corregir, pero no con una pantalla vieja.
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1500, revision: antes.anulacion.revision }), /cambió mientras lo mirabas/);
  await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1500, revision: despues.anulacion.revision });
  assert.deepEqual(await e.importes(id), [1500, 1500, 0, 1000, 500], "si no se dice cuánto queda, queda lo mismo");
  assert.equal((await get(admin, `/caja/cierres/${id}`)).correcciones.length, 2);
});

test("contar de nuevo también sirve cuando otra persona ya siguió en la caja, sin tocarle el turno", async (t) => {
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
  await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1000, queda_en_caja: 0 });
  assert.deepEqual(await e.importes(id), [1000, 1000, 0, 800, 200]);
  const actual = await e.resumen();
  assert.deepEqual([actual.saldo_esperado, actual.efectivo.saldo_inicial, actual.efectivo.ventas, actual.ventas_cantidad], [500, 200, 300, 1]);
  assert.equal((await beto()).sesion.turno_id, turnoBeto);
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turnoBeto])).estado, "ABIERTO");

  // Ni un cierre más viejo se puede reabrir cuando ya hay otro después, pero sí contar.
  const dos = await e.cerrar(beto, 500, 200);
  const opciones = (await get(admin, `/caja/cierres/${id}`)).anulacion;
  assert.equal(opciones.impide_reabrir, `después se hizo el cierre N° ${dos.id}`);
  await assert.rejects(e.anular(admin, id, { modo: "REABRIR" }), new RegExp(`después se hizo el cierre N° ${dos.id}`));
  await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 990 });
  assert.deepEqual(await e.importes(id), [1000, 990, -10, 790, 200]);
  assert.deepEqual(await e.importes(dos.id), [500, 500, 0, 300, 200], "el cierre siguiente no se mueve");
  assert.equal((await e.resumen()).saldo_esperado, 200);
});

test("volver a abrir la caja anula el cierre, devuelve el turno a quien lo cerró y se cierra de nuevo", async (t) => {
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

  // Un cierre anulado no se vuelve a anular ni suma en los totales.
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1 }), { codigo: "CIERRE_ANULADO" });
  assert.equal((await get(admin, `/caja/cierres/${id}`)).anulacion, null);
  const lista = await get(admin, "/listados/cierres");
  assert.deepEqual([lista.filas[0].estado, Number(lista.totales.diferencia), Number(lista.totales.retiro)], ["ANULADO", 0, 0]);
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
  assert.deepEqual([segundo.turno_id, segundo.ventas_cantidad, Number(segundo.ventas_total)], [turnoAna, 2, 300], "el cierre nuevo toma todo el turno");
  assert.deepEqual((await get(admin, "/listados/cierres")).filas.map((f) => [f.id, f.estado]), [[dos.id, "DEFINITIVO"], [id, "ANULADO"]]);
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
  await e.anular(aDistancia, id, { ...bien, revision: anulacion.revision });
  assert.equal((await e.fila(id)).definitivo_usuario_nombre, "Marisa");
  // La misma orden, si llegara dos veces, no se aplica de nuevo.
  await assert.rejects(e.anular(aDistancia, id, { ...bien, revision: anulacion.revision }), { status: 409 });
});

test("al tomar una caja que otro dejó abierta, el conteo mal hecho también se corrige", async (t) => {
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
  await e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 1000 });
  assert.deepEqual(await e.importes(id), [1000, 1000, 0, 0, 1000]);
  assert.equal((await e.resumen()).saldo_esperado, 1200);
  const estado = await get(await beto(), "/caja/estado");
  assert.deepEqual([Number(estado.apertura.importe), estado.cambio_inicial], [1000, 1000]);

  // Después de que Beto cierra, la diferencia ya quedó en su cierre.
  const { id: siguiente } = await e.cerrar(beto, 1200, 0);
  const cerrada = (await get(admin, `/caja/cierres/${id}`)).anulacion;
  assert.equal(cerrada.contar, false);
  assert.match(cerrada.impide_contar, new RegExp(`N° ${siguiente}`));
  await assert.rejects(e.anular(admin, id, { modo: "CONTAR", efectivo_contado: 900 }), { codigo: "CIERRE_POSTERIOR" });
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_caja_movimiento WHERE caja_id = ? AND cierre_id IS NULL", [caja.id])).n, 0);
});

test("al reabrir un turno con conteo de stock, el conteo ya hecho sigue valiendo", async (t) => {
  const e = await escenario(t);
  const { db, admin, get, post } = e;
  await api.ejecutar({ ...admin, body: { conteo_cierre_activo: "1", conteo_cierre_porcentaje: "50" }, query: {} }, "PUT", "/config");
  const ana = await e.entrar("ana");
  await e.vender(ana, 4);
  await assert.rejects(e.cerrar(ana, 400, 0), { codigo: "CONTEO_PENDIENTE" });
  const pedido = await post(await ana(), "/conteos/cierre", { caja_id: e.caja.id });
  await post(await ana(), `/conteos/${pedido.conteo.id}/enviar`, { items: pedido.conteo.items.map((i) => ({ id: i.id, cantidad: 86 })) });
  const { id } = await e.cerrar(ana, 40, 0);
  assert.equal((await db.get("SELECT cierre_id FROM predio_conteo WHERE id = ?", [pedido.conteo.id])).cierre_id, id);
  await e.anular(admin, id, { modo: "REABRIR" });
  assert.equal((await db.get("SELECT cierre_id FROM predio_conteo WHERE id = ?", [pedido.conteo.id])).cierre_id, null);
  const deNuevo = await e.entrar("ana");
  const dos = await e.cerrar(deNuevo, 400, 0);
  assert.equal((await db.get("SELECT cierre_id FROM predio_conteo WHERE id = ?", [pedido.conteo.id])).cierre_id, dos.id, "no hay que contar los productos otra vez");
  assert.equal((await get(admin, "/caja/panel")).cajas.find((c) => c.id === e.caja.id).turno, null);
});
