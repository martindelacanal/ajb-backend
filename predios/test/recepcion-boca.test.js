"use strict";

// Recepción como una boca más de venta: alquileres por día sin depender del stock, medios de
// cobro habilitados por boca, nota de la venta, varias sesiones del mismo usuario, salir sin
// cerrar la caja, tomar una caja que otro dejó abierta y cambio inicial declarado por quien abre.

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");
const { autenticar } = require("../lib/api/sesion");

const CLAVE = "Turno-nuevo24";

const cliente = { dni: "30111222", nombre: "Ana Pérez" };

async function escenario(t, codigoPredio = "MIRAMAR") {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio, modo: "local", origen: "LOCAL", ip: "10.0.0.1", usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(async (tx) => {
    await sembrarPredio(tx, admin, codigoPredio);
    await N.insertar(tx, admin, "predio_usuario", { usuario: "admin", nombre: "Admin", rol: "ADMIN", activo: 1, password_hash: U.hashPassword(CLAVE) });
  });
  const bocaDe = (nombre) => db.get("SELECT * FROM predio_boca WHERE nombre = ?", [nombre]);
  const cajaDe = (boca) => db.get("SELECT * FROM predio_caja WHERE boca_id = ? ORDER BY id LIMIT 1", [boca.id]);
  const recepcion = await bocaDe("Recepción");
  const proveeduria = await bocaDe("Proveeduría");
  const cajaRecepcion = await cajaDe(recepcion);
  const cajaProveeduria = proveeduria && await cajaDe(proveeduria);
  const post = (actor, ruta, body = {}) => api.ejecutar({ ...actor, body, query: {} }, "POST", ruta);
  const put = (actor, ruta, body = {}) => api.ejecutar({ ...actor, body, query: {} }, "PUT", ruta);
  const get = (actor, ruta, query = {}) => api.ejecutar({ ...actor, body: {}, query }, "GET", ruta);
  let siguiente = 20;
  // Cajero con el turno abierto en una caja, sin pasar por la pantalla de ingreso.
  async function turnoDe(caja, nombre) {
    const id = siguiente++;
    const turno = await N.insertar(db, admin, "predio_turno", { caja_id: caja.id, boca_id: caja.boca_id, usuario_id: id, usuario_nombre: nombre, inicio: U.fechaHora(), estado: "ABIERTO" });
    return { ...admin, ip: "10.0.0.2", usuario: { id, rol: "CAJERO", nombre, bocas: [caja.boca_id] }, sesion: { boca_id: caja.boca_id, caja_id: caja.id, turno_id: turno } };
  }
  // Cajeros reales, para probar el ingreso, la salida y el relevo.
  async function crearCajero(usuario, bocas) {
    const id = await N.insertar(db, admin, "predio_usuario", { usuario, nombre: usuario, rol: "CAJERO", activo: 1, password_hash: U.hashPassword(CLAVE) });
    for (const boca of bocas) await N.insertar(db, admin, "predio_usuario_boca", { usuario_id: id, boca_id: boca.id });
    return id;
  }
  const ingresar = (usuario) => post(admin, "/login", { usuario, password: CLAVE });
  const actor = async (token) => ({ ...admin, ip: "10.0.0.3", ...(await autenticar(admin, token)) });
  const producto = (datos) => post(admin, "/productos", datos);
  const stock = (boca, id) => N.stockActual(db, admin, boca.id, id);
  return { db, admin, recepcion, proveeduria, cajaRecepcion, cajaProveeduria, post, put, get, turnoDe, crearCajero, ingresar, actor, producto, stock };
}

test("Recepción identifica cada venta y conserva al particular sólo en el comprobante", async (t) => {
  const e = await escenario(t);
  const { db, post, get, put, admin } = e;
  const caja = await e.turnoDe(e.cajaRecepcion, "Emilia");
  const p = await e.producto({ nombre: "Carbón", destino: "VENTA_DIRECTA", precio_venta_manual: 500, cantidad_almacen: 4, boca_stock_id: e.recepcion.id });
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "QR" };
  await put(admin, "/bocas/" + e.recepcion.id, { opciones: { alquileres: false } });
  for (const datos of [undefined, {}, { nombre: "Ana Pérez" }, { dni: "123" }, { dni: "12345678", nombre: "Ana" },
    { dni: "12345678", nombre: "  " }, { legajo: "x", nombre: "Ana Pérez" }, { legajo: "1", ...cliente }]) {
    await assert.rejects(post(caja, "/ventas", { ...venta, cliente: datos }), { status: 400 });
  }
  await assert.rejects(post(caja, "/ventas", { ...venta, cliente: { ...cliente, nombre: "Ana" }, forma_pago: "DESCUENTO" }), /nombre y apellido/);
  assert.equal(await e.stock(e.recepcion, p.id), 4);
  const una = await post(caja, "/ventas", { ...venta, cliente: { ...cliente, dni: "30.111.222" } });
  assert.equal(una.ticket.recepcion, true);
  assert.equal(una.ticket.papel_recepcion, "A5");
  assert.deepEqual(una.ticket.afiliado, { ...cliente, id: null, legajo: null, departamental: null, disponible: null });
  const dos = await post(caja, "/ventas", { ...venta, cliente: { legajo: "M-313", nombre: "Luz Prado" } });
  assert.equal(dos.ticket.afiliado.legajo, "M-313");
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_afiliado")).n, 0);
  assert.equal((await get(admin, "/listados/ventas", { q: "M-313" })).filas[0].afiliado, "Luz Prado");
  await put(admin, "/cajas/" + e.cajaRecepcion.id, { ...e.cajaRecepcion, ancho_ticket: 210 });
  const copia = await post(caja, "/ventas/" + una.id + "/impresion");
  assert.equal(copia.papel_recepcion, "A4");
  assert.deepEqual(copia.afiliado, una.ticket.afiliado);
  const otra = await post({ ...caja, codigoPredio: "PARADOR" }, "/ventas", venta);
  assert.ok(!otra.ticket.recepcion);
  assert.equal(otra.ticket.afiliado, null);
});

test("Recepción identifica empleados por el padrón y valida la selección al cobrar sin abrirles cuenta", async t => {
  const e = await escenario(t);
  const persona = { usuario_id: 9, legajo: "2", nombre: "Prueba, Ana", documento: "33222111", afiliado: false };
  const servicios = { padron: (_, f) => f.numero === "2" || (f.usuario_id === 9 && f.legajo === "2") ? [persona] : [] };
  const caja = { ...await e.turnoDe(e.cajaRecepcion, "Caja"), servicios };
  const p = await e.producto({ nombre: "Alquiler de mesa", destino: "ALQUILER", precio_venta_manual: 1000 });
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "DESCUENTO" };
  const identificacion = { padron_id: 9, legajo: "2" };
  const datos = await e.get(caja, "/afiliados/buscar", { q: "02", identificacion: 1, recepcion: 1 });
  assert.deepEqual(datos, { resultados: [], padron: [{ ...identificacion, nombre: persona.nombre, dni: persona.documento,
    afiliado: false, situacion: null, departamental_padron: null }] });
  await assert.rejects(e.post(caja, "/ventas", { ...venta, cliente: { ...identificacion, legajo: "20" } }), { status: 409 });
  await assert.rejects(e.post(caja, "/ventas", { ...venta, cliente: { ...identificacion, afiliado_id: 2 } }), { status: 400 });
  await assert.rejects(e.post(caja, "/ventas", { ...venta, cliente: { legajo: "2", nombre: "Dato manual" } }), /figura en el padrón/);
  for (const forma_pago of ["DESCUENTO", "EFECTIVO", "DESCUENTO_TURISMO"]) {
    const r = await e.post(caja, "/ventas", { ...venta, forma_pago, cliente: { ...identificacion, nombre: "Ignorar dato" } });
    assert.deepEqual(r.ticket.afiliado, {
      id: null, nombre: persona.nombre, legajo: persona.legajo, dni: persona.documento, departamental: null, disponible: null,
    });
  }
  const otra = { ...await e.turnoDe(e.cajaProveeduria, "Caja 2"), servicios };
  const producto = await e.producto({ nombre: "Galletas", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 2, boca_stock_id: e.proveeduria.id });
  await assert.rejects(e.post(otra, "/ventas", {
    items: [{ producto_id: producto.id, cantidad: 1 }], forma_pago: "ORDEN_COMPRA", cliente: identificacion,
  }), /ficha de Gestión/);
  for (const tabla of ["predio_afiliado", "predio_liquidacion", "predio_estadia_mov", "predio_huesped"]) {
    assert.equal((await e.db.get("SELECT COUNT(*) AS n FROM " + tabla)).n, 0, tabla);
  }
});

test("la planilla manual queda en la venta de Recepción, sin alta en el padrón ni cargos en otras bocas", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, get, put } = e;
  const caja = await e.turnoDe(e.cajaRecepcion, "Martina");
  const otra = await e.turnoDe(e.cajaProveeduria, "Laura");
  const p = await e.producto({ nombre: "Acampe", destino: "ALQUILER", precio_venta_manual: 1000 });
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "DESCUENTO", cliente, operacion: U.uuid() };
  const una = await post(caja, "/ventas", venta);
  assert.equal((await post(caja, "/ventas", venta)).id, una.id);
  assert.deepEqual(una.ticket.afiliado, { ...cliente, legajo: null, id: null, disponible: null, departamental: null });
  assert.equal(una.ticket.venta.importe_haberes, 1000);
  const mixta = { ...venta, operacion: U.uuid(), cliente: { legajo: "114", nombre: "Luz Prado" }, forma_pago: "MIXTO",
    pagos: [{ forma: "DESCUENTO", importe: 700 }, { forma: "EFECTIVO", importe: 300 }] };
  const dos = await post(caja, "/ventas", mixta);
  const copia = await post(caja, "/ventas/" + dos.id + "/impresion");
  assert.deepEqual(copia.afiliado, { ...mixta.cliente, dni: null, id: null, disponible: null, departamental: null });
  assert.equal(copia.venta.importe_haberes, 700);
  assert.match(copia.empresa.texto_autorizacion, /SETECIENTOS PESOS/);
  const resumen = (await get(caja, "/caja/estado")).resumen;
  assert.equal(resumen.ventas_efectivo, undefined);
  assert.equal((await get(admin, "/caja/estado", { caja_id: caja.sesion.caja_id })).resumen.ventas_efectivo, 300);
  assert.equal(resumen.ventas_por_forma.find(f => f.forma_pago === "DESCUENTO").total, 1700);
  assert.deepEqual((await get(caja, "/caja/cierre/previa")).resumen.ventas_por_forma, [{ forma_pago: "DESCUENTO", cantidad: 2, total: 1700 }]);
  for (const tabla of ["predio_afiliado", "predio_liquidacion", "predio_estadia_mov", "predio_huesped"]) {
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM " + tabla)).n, 0, tabla);
  }
  await put(admin, "/bocas/" + e.proveeduria.id, { opciones: { alquileres: true, dividir: true } });
  for (const ajena of [otra, { ...caja, codigoPredio: "PARADOR" }]) {
    for (const pedido of [venta, mixta]) {
      await assert.rejects(post(ajena, "/ventas", { ...pedido, operacion: U.uuid() }), /se liquida al salir/);
    }
  }
  assert.deepEqual((await get(otra, "/afiliados/buscar", { q: "114", identificacion: 1 })).resultados, []);
  await assert.rejects(get(otra, "/ventas/" + dos.id), { status: 403 });
  assert.equal((await get(otra, "/listados/ventas")).filas.length, 0);
  assert.equal((await post(admin, "/ventas/" + dos.id + "/anular", { motivo: "Cancelada" })).devolver_efectivo, 300);
  const final = (await get(caja, "/caja/estado")).resumen;
  assert.equal((await get(admin, "/caja/estado", { caja_id: caja.sesion.caja_id })).resumen.ventas_efectivo, 0);
  assert.equal(final.ventas_por_forma.find(f => f.forma_pago === "DESCUENTO").total, 1000);
  // Si después llega la ficha del padrón, la planilla anterior sigue separada.
  const af = await post(admin, "/afiliados", { ...cliente, legajo: "M-0045", limite: 500 });
  assert.equal((await get(admin, "/afiliados/" + af.id)).disponible.disponible, 500);
  assert.equal((await post(caja, "/ventas", venta)).id, una.id);
  for (const q of ["30.111.222", "M-0045", "m0045", "030111222"]) {
    assert.equal((await get(caja, "/afiliados/buscar", { q, identificacion: 1 })).resultados[0].id, af.id);
    await assert.rejects(post(caja, "/ventas", { ...venta, operacion: U.uuid(), cliente: { legajo: q, nombre: "Ana Pérez" } }), /figura en el padrón/);
  }
  await put(admin, "/afiliados/" + af.id, { habilitado_descuento: false });
  await assert.rejects(post(caja, "/ventas", { ...venta, operacion: U.uuid() }), /figura en el padrón/);
});

test("Descuento Turismo identifica lo pagado en otra departamental y sólo la diferencia se cobra en Recepción", async t => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  const caja = await e.turnoDe(e.cajaRecepcion, "Sofía");
  const otra = await e.turnoDe(e.cajaProveeduria, "Isabel");
  const p = await e.producto({ nombre: "Dormi", destino: "ALQUILER", precio_venta_manual: 1000 });
  const af = await post(admin, "/afiliados", { ...cliente, legajo: "L-770", limite: 100 });
  const forma = "DESCUENTO_TURISMO";
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: forma, cliente: { afiliado_id: af.id } };
  const dividida = { ...venta, forma_pago: "MIXTO", cliente: { legajo: "42", nombre: "José Sol" },
    pagos: [{ forma: "EFECTIVO", importe: 250 }, { forma, importe: 750 }] };
  for (const actor of [otra, { ...caja, codigoPredio: "PARADOR" }]) {
    for (const pedido of [venta, dividida]) await assert.rejects(post(actor, "/ventas", pedido), { codigo: "FORMA_NO_HABILITADA", forma });
  }
  await assert.rejects(post(caja, "/ventas", { ...venta, cliente: null }), /DNI o legajo/);
  await assert.rejects(post(caja, "/ventas", { ...venta, cliente }), /figura en el padrón/);
  const una = await post(caja, "/ventas", venta);
  const dos = await post(caja, "/ventas", dividida);
  const copia = await post(caja, "/ventas/" + dos.id + "/impresion");
  assert.deepEqual(copia.pagos.map(p => [p.forma, p.importe]), [["EFECTIVO", 250], [forma, 750]]);
  assert.equal(una.ticket.afiliado.nombre, cliente.nombre);
  for (const ticket of [una.ticket, copia]) {
    assert.equal(ticket.venta.importe_haberes, null);
    assert.equal(ticket.venta.autorizacion_descuento, null);
    assert.equal(ticket.venta.afiliado_id, null);
  }
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_caja_movimiento WHERE venta_id=?", [una.id])).n, 0);
  assert.equal((await db.get(`SELECT COUNT(*) n FROM predio_venta_pago p JOIN predio_outbox o
    ON o.tabla='predio_venta_pago' AND o.fila_id=p.id WHERE p.forma=?`, [forma])).n, 2);
  const ficha = await get(admin, "/afiliados/" + af.id);
  assert.equal(ficha.disponible.disponible, 100);
  assert.equal(ficha.pendiente_liquidar.cantidad, 0);
  assert.deepEqual(ficha.consumos, []);
  assert.equal((await get(admin, "/listados/ventas", { f_afiliado: "planilla_recepcion" })).total, 0);
  const resumen = (await get(admin, "/caja/estado", { caja_id: e.cajaRecepcion.id })).resumen;
  assert.equal(resumen.ventas_efectivo, 250);
  assert.equal(resumen.ventas_por_forma.find(f => f.forma_pago === forma).total, 1750);
  // Si una parte se firma acá, sólo esa parte va al lote local.
  const tres = await post(caja, "/ventas", { ...dividida, pagos: [{ forma, importe: 600 }, { forma: "DESCUENTO", importe: 400 }] });
  assert.equal(tres.ticket.venta.importe_haberes, 400);
  const turismo = { f_forma_pago: forma };
  const ambas = { ...turismo, f_afiliado: "planilla_recepcion" };
  assert.equal((await get(admin, "/listados/ventas", ambas)).totales.importe_haberes, 400);
  assert.equal((await get(admin, "/listados/ventas", ambas)).totales.importe_turismo, 600);
  await assert.rejects(get(caja, "/listados/ventas", ambas), { status: 403 });
  await assert.rejects(get({ ...admin, codigoPredio: "PARADOR" }, "/listados/ventas", turismo), { status: 403 });
  assert.equal((await get(otra, "/listados/ventas", turismo)).total, 0);
  assert.equal((await post(admin, "/ventas/" + dos.id + "/anular", { motivo: "Corrección" })).devolver_efectivo, 250);
  const lista = await get(admin, "/listados/ventas", turismo);
  assert.deepEqual(lista.filas.map(f => f.importe_turismo), [600, 0, 1000]);
  assert.equal(lista.totales.importe_turismo, 1600);
  const csv = adicional => get(admin, "/listados/ventas", { ...turismo, formato: "csv", ...adicional });
  assert.match((await csv()).csv, /Pago combinado;.*Anulada;0,00/);
  assert.match((await csv({ modo: "resumen", grupo: "forma_pago" })).csv, /TOTAL;.*;1600,00/);
});

test("al cerrar Recepción se retiran el efectivo y el cambio, y cada medio y la diferencia quedan en su cierre", async t => {
  const e = await escenario(t);
  const { admin, post, get, cajaRecepcion: caja } = e;
  const caja_id = caja.id;
  const p = await e.producto({ nombre: "Dormis", destino: "ALQUILER", precio_venta_manual: 1000 });
  const ana = await e.turnoDe(caja, "Ana");
  await post(ana, "/caja/apertura/declarar", { importe: 30000 });
  const medios = ["EFECTIVO", "QR", "DESCUENTO", "DESCUENTO_TURISMO", "TRANSFERENCIA", "TARJETA_DEBITO", "TARJETA_CREDITO"];
  for (const forma_pago of medios) {
    await post(ana, "/ventas", { items: [{ producto_id: p.id, cantidad: 1 }], cliente, forma_pago });
  }
  const previa = () => get(admin, "/caja/cierre/previa", { caja_id });
  const antes = await previa();
  assert.equal(antes.sin_arrastre, true);
  assert.equal(antes.resumen.saldo_esperado, 31000);
  assert.equal(antes.resumen.ventas_total, medios.length * 1000);
  const contado = { caja_id, efectivo_contado: 32000, revision: antes.revision };
  const previaAna = await get(ana, "/caja/cierre/previa");
  assert.deepEqual([previaAna.puede_cerrar, previaAna.puede_terminar_turno, previaAna.jornada], [false, true, undefined]);
  await assert.rejects(post(ana, "/caja/cierre", contado), { status: 403, codigo: "CIERRE_GESTION" });
  await assert.rejects(post(admin, "/caja/cierre", { ...contado, queda_en_caja: 30000 }), { codigo: "CIERRE_SIN_ARRASTRE" });
  assert.equal((await previa()).revision, antes.revision);
  const hecho = await post(admin, "/caja/cierre", contado);
  assert.equal(hecho.diferencia, 1000);
  const detalle = await get(admin, "/caja/cierres/" + hecho.id);
  assert.deepEqual([detalle.cierre.tipo, detalle.cierre.diferencia, detalle.cierre.retiro, detalle.cierre.queda_en_caja],
    ["DEFINITIVO", 1000, 32000, 0]);
  assert.deepEqual(detalle.ventas_por_forma.map(p => p.forma_pago).sort(), medios.slice().sort());
  const beto = await e.turnoDe(caja, "Beto");
  const r = (await previa()).resumen;
  assert.deepEqual([r.saldo_inicial, r.saldo_esperado, r.ventas_cantidad, r.ventas_total, r.ventas_por_forma], [0, 0, 0, 0, []]);
  await post(beto, "/caja/apertura/declarar", { importe: 20000 });
  const nuevo = (await previa()).resumen;
  assert.deepEqual([nuevo.efectivo.cambio, nuevo.saldo_esperado, nuevo.ventas_total], [20000, 20000, 0]);
});

test("el control de Recepción muestra sólo el turno actual de esa caja y vuelve a cero al cerrar", async t => {
  const e = await escenario(t);
  const { db, admin, post, get, cajaRecepcion: caja } = e;
  const ruta = "/caja/ventas-recepcion";
  const caja_id = caja.id;
  const actual = (actor = admin) => get(actor, ruta, { caja_id: String(caja_id) });
  const producto = await e.producto({ nombre: "Dormi", destino: "ALQUILER", precio_venta_manual: 1000 });
  const venta = { items: [{ producto_id: producto.id, cantidad: 1 }], cliente, forma_pago: "QR" };
  const primero = await e.turnoDe(caja, "Ana");
  const qr = await post(primero, "/ventas", venta);
  assert.equal((await actual()).turno_actual.ultimo_cierre_id, null);
  assert.deepEqual((await actual()).por_forma, [{ forma: "QR", total: 1000 }]);
  const cierre = await post(admin, "/caja/cierre", { caja_id, efectivo_contado: 1000 });
  assert.equal(cierre.diferencia, 1000);
  const vacio = await actual();
  assert.deepEqual(vacio.turno_actual, {
    caja_id, caja: caja.nombre, ultimo_cierre_id: cierre.id, turno_id: null, inicio: null, usuario_nombre: null,
  });
  assert.deepEqual([vacio.ventas, vacio.por_forma, vacio.total, vacio.confirmadas], [[], [], 0, 0]);

  // La segunda caja de la misma boca también tiene actividad, pero su QR no entra.
  const otraId = await N.insertar(db, admin, "predio_caja", { boca_id: caja.boca_id, nombre: "Segunda", activo: 1 });
  await post(await e.turnoDe({ ...caja, id: otraId }, "Luis"), "/ventas", venta);
  const segundo = await e.turnoDe(caja, "Nora");
  const mixta = await post(segundo, "/ventas", { ...venta, forma_pago: "MIXTO",
    pagos: [{ forma: "EFECTIVO", importe: 125.25 }, { forma: "DESCUENTO_TURISMO", importe: 874.75 }] });
  const anulada = await post(segundo, "/ventas", venta);
  await post(admin, "/ventas/" + anulada.id + "/anular", { motivo: "Duplicado" });
  const planilla = await post(segundo, "/ventas", { ...venta, forma_pago: "DESCUENTO" });
  const { fecha } = await db.get("SELECT fecha FROM predio_cierre WHERE id=?", [cierre.id]);
  await db.run("UPDATE predio_venta SET fecha=?", [fecha]);
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [e.recepcion.id] } };
  const lista = await actual(supervisor);
  assert.equal(lista.turno_actual.turno_id, segundo.sesion.turno_id);
  assert.equal(lista.turno_actual.usuario_nombre, "Nora");
  assert.deepEqual(lista.ventas.map(v => v.id), [mixta.id, anulada.id, planilla.id]);
  assert.equal(lista.ventas[1].anulada, true);
  assert.deepEqual([lista.total, lista.confirmadas], [2000, 2]);
  assert.deepEqual(lista.por_forma, [{ forma: "EFECTIVO", total: 125.25 }, { forma: "DESCUENTO_TURISMO", total: 874.75 }, { forma: "DESCUENTO", total: 1000 }]);
  assert.equal((await get(admin, "/caja/cierre/previa", { caja_id })).resumen.ventas_total, lista.total);
  assert.deepEqual((await get(admin, ruta, { cierre_id: cierre.id })).ventas.map(v => v.id), [qr.id]);
  assert.equal((await get(admin, ruta, { desde: fecha.slice(0, 10), hasta: fecha.slice(0, 10) })).total, 4000);
  await assert.rejects(actual(segundo), { status: 403 });
  await assert.rejects(actual({ ...supervisor, usuario: { rol: "SUPERVISOR", bocas: [e.proveeduria.id] } }), { status: 403 });
  await assert.rejects(get(admin, ruta, { caja_id: e.cajaProveeduria.id }), { status: 403 });
  await assert.rejects(get(admin, ruta, { caja_id, cierre_id: cierre.id }), { status: 400 });
  await assert.rejects(get(admin, ruta, { caja_id, desde: U.hoy() }), { status: 400 });
});

test("el listado de Recepción respeta el corte, los pagos divididos y el cierre definitivo", async t => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  const ruta = "/caja/ventas-recepcion";
  const caja_id = e.cajaRecepcion.id;
  const p = await e.producto({ nombre: "Parcela", destino: "ALQUILER", precio_venta_manual: 1000 });
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], cliente, forma_pago: "QR" };
  const uno = await e.turnoDe(e.cajaRecepcion, "Carmen");
  const inicial = await post(uno, "/ventas", venta);
  const primero = await post(admin, "/caja/cierre", { caja_id, efectivo_contado: 0 });
  const dos = await e.turnoDe(e.cajaRecepcion, "Pedro");
  const mixta = await post(dos, "/ventas", { ...venta, forma_pago: "MIXTO", cliente: { nombre: "Juan Pérez", legajo: "M-22" },
    pagos: [{ forma: "EFECTIVO", importe: 275.45 }, { forma: "DESCUENTO_TURISMO", importe: 724.55 }] });
  const anulada = await post(dos, "/ventas", venta);
  await post(admin, "/ventas/" + anulada.id + "/anular", { motivo: "Duplicado" });
  const planilla = await post(dos, "/ventas", { ...venta, forma_pago: "DESCUENTO" });
  const cierre = await post(admin, "/caja/cierre", { caja_id, efectivo_contado: 275, queda_en_caja: 0 });
  const query = { cierre_id: cierre.id };
  // El listado sale de un cierre completo y vigente: uno pendiente o anulado no sirve.
  for (const estado of ["PENDIENTE", "ANULADO"]) {
    await db.run("UPDATE predio_cierre SET estado=? WHERE id=?", [estado, cierre.id]);
    assert.equal((await get(admin, "/caja/cierres/" + cierre.id)).listado_recepcion, false, estado);
    await assert.rejects(get(admin, ruta, query), { status: 409 });
  }
  await db.run("UPDATE predio_cierre SET estado='CERRADO' WHERE id=?", [cierre.id]);
  const tres = await e.turnoDe(e.cajaRecepcion, "Luz");
  const ultima = await post(tres, "/ventas", venta);
  // Forzar la coincidencia de segundos de todos los tickets con el cierre, sin depender del reloj del test.
  const { fecha } = await db.get("SELECT fecha FROM predio_cierre WHERE id=?", [cierre.id]);
  await db.run("UPDATE predio_venta SET fecha=?", [fecha]);
  // Hacerlo de nuevo no cambia qué ventas entran, aunque ya haya otro cierre después: ni en él,
  // ni en el que sigue.
  const siguiente = await post(admin, "/caja/cierre", { caja_id, efectivo_contado: 0 });
  const nuevo = await post(admin, "/caja/cierres/" + cierre.id + "/anular", { modo: "CONTAR", motivo: "Contó mal", efectivo_contado: 275.45 });
  assert.ok(nuevo.id > siguiente.id);
  await assert.rejects(get(admin, ruta, query), /está anulado/);
  query.cierre_id = nuevo.id;
  const listaSiguiente = await get(admin, ruta, { cierre_id: siguiente.id });
  assert.equal(listaSiguiente.cierre.reemplaza, null);
  assert.deepEqual(listaSiguiente.ventas.map(v => v.id), [ultima.id]);
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [e.recepcion.id] } };
  assert.equal((await get(supervisor, "/caja/cierres/" + nuevo.id)).listado_recepcion, true);
  assert.equal((await get(dos, "/caja/cierres/" + nuevo.id)).listado_recepcion, undefined);
  await assert.rejects(get(dos, ruta, query), { status: 403 });
  const lista = await get(supervisor, ruta, query);
  assert.equal(lista.cierre.id, nuevo.id);
  assert.equal(lista.cierre.reemplaza, cierre.id);
  assert.deepEqual(lista.ventas.map(v => v.id), [mixta.id, anulada.id, planilla.id]);
  assert.equal(lista.ventas[0].legajo, "M-22");
  assert.equal(lista.ventas[1].anulada, true);
  assert.equal(lista.ventas[2].nombre, cliente.nombre);
  assert.equal(lista.confirmadas, 2);
  assert.equal(lista.total, 2000);
  assert.deepEqual(lista.por_forma, [{ forma: "EFECTIVO", total: 275.45 }, { forma: "DESCUENTO_TURISMO", total: 724.55 }, { forma: "DESCUENTO", total: 1000 }]);
  assert.deepEqual((await get(admin, ruta, { cierre_id: primero.id })).ventas.map(v => v.id), [inicial.id]);
  assert.ok(ultima.id > planilla.id);
  await db.run("DELETE FROM predio_venta_pago WHERE venta_id=? AND forma='EFECTIVO'", [mixta.id]);
  await assert.rejects(get(admin, ruta, query), { status: 409 });
});

test("consultar diciembre varias veces sólo lee las ventas de Recepción autorizadas, incluidos ambos extremos", async t => {
  const e = await escenario(t);
  const { db, admin, get, post } = e;
  const ruta = "/caja/ventas-recepcion";
  const rango = { desde: "2026-12-01", hasta: "2026-12-31" };
  const recepcion = await e.turnoDe(e.cajaRecepcion, "Carmen");
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [e.recepcion.id] } };
  const otro = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [e.proveeduria.id] } };
  const insertar = (caja, fecha) => N.insertar(db, admin, "predio_venta", {
    caja_id: caja.id, boca_id: caja.boca_id, fecha, forma_pago: "QR", total: 150, estado: "CONFIRMADA",
  });
  await insertar(e.cajaRecepcion, "2026-11-30 23:59:59");
  const inicio = await insertar(e.cajaRecepcion, "2026-12-01 00:00:00");
  await insertar(e.cajaProveeduria, "2026-12-05 12:16:04");
  const ajeno = await post(admin, "/caja/cierre", { caja_id: e.cajaProveeduria.id, efectivo_contado: 0 });
  const huesped_id = await N.insertar(db, admin, "predio_huesped", { reserva_id: 12, ...cliente, entrada: U.hoy(), saldo: 1000 });
  const producto = await e.producto({ nombre: "Carbón", destino: "VENTA_DIRECTA", precio_venta_manual: 500, cantidad_almacen: 4, boca_stock_id: e.recepcion.id });
  const mixta = await post(recepcion, "/ventas", { items: [{ producto_id: producto.id, cantidad: 1 }], forma_pago: "MIXTO",
    pagos: [{ forma: "EFECTIVO", importe: 200 }, { forma: "SALDO", importe: 300, huesped_id }] });
  await db.run("UPDATE predio_venta SET fecha=? WHERE id=?", ["2026-12-15 18:00:00", mixta.id]);
  const fin = await insertar(e.cajaRecepcion, "2026-12-31 23:59:59");
  await insertar(e.cajaRecepcion, "2027-01-01 00:00:00");

  // total_changes también detecta escrituras que dejarían los mismos importes,
  // incluidos cambios de contadores, movimientos, cierres y reimpresiones.
  const estado = () => db.get(`SELECT total_changes() AS escrituras,
    (SELECT saldo FROM predio_huesped WHERE id=?) AS saldo,
    (SELECT cantidad FROM predio_stock WHERE boca_id=? AND producto_id=?) AS stock,
    (SELECT COUNT(*) FROM predio_caja_movimiento) AS movimientos,
    (SELECT COUNT(*) FROM predio_cierre) AS cierres,
    (SELECT impresiones FROM predio_venta WHERE id=?) AS impresiones`, [huesped_id, e.recepcion.id, producto.id, mixta.id]);
  const antes = await estado();
  const lista = await get(admin, ruta, rango);
  assert.deepEqual(lista.ventas.map(v => v.id), [inicio, mixta.id, fin]);
  assert.equal(lista.total, 800);
  assert.deepEqual(lista.por_forma, [{ forma: "QR", total: 300 }, { forma: "EFECTIVO", total: 200 }, { forma: "SALDO", total: 300 }]);
  assert.deepEqual(await get(admin, ruta, rango), lista);
  assert.deepEqual(await get(supervisor, ruta, rango), lista);
  assert.deepEqual(await estado(), antes);
  assert.equal((await get(admin, "/caja/panel")).listado_recepcion, true);
  assert.equal((await get(otro, "/caja/panel")).listado_recepcion, false);
  await assert.rejects(get(admin, ruta, { cierre_id: ajeno.id }), { status: 403 });
  for (const actor of [recepcion, otro, { ...admin, codigoPredio: "PARADOR" }]) {
    await assert.rejects(get(actor, ruta, rango), { status: 403 });
  }
  await assert.rejects(get(admin, ruta, { desde: rango.hasta, hasta: rango.desde }), { status: 400 });
  await assert.rejects(get(admin, ruta, {}), { status: 400 });
});

test("las órdenes de compra comparten el cupo de Gestión y liquidan sólo su parte, incluso al reintentar", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, get, put } = e;
  const caja = await e.turnoDe(e.cajaProveeduria, "Claudia");
  await put(admin, "/bocas/" + e.proveeduria.id, { opciones: { dividir: true } });
  const producto = await e.producto({ nombre: "Pan", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 8, boca_stock_id: e.proveeduria.id });
  const af = await post(admin, "/afiliados", { ...cliente, legajo: "A-4455", limite: 1250 });
  const buscar = async q => (await get(caja, "/afiliados/buscar", { q, identificacion: 1 })).resultados;
  assert.deepEqual((await buscar("a-4455")).map(f => f.id), [af.id]);
  assert.deepEqual((await buscar("30.111.222")).map(f => f.id), [af.id]);
  assert.deepEqual(await buscar("Ana"), []);
  const venta = { items: [{ producto_id: producto.id, cantidad: 1 }], cliente: { afiliado_id: af.id }, forma_pago: "ORDEN_COMPRA" };
  const dividida = { ...venta, operacion: U.uuid(), forma_pago: "MIXTO",
    pagos: [{ forma: "EFECTIVO", importe: 300 }, { forma: "ORDEN_COMPRA", importe: 700 }] };
  const combinadaConSaldo = { ...dividida, pagos: [{ forma: "SALDO", importe: 300, huesped_id: 1 }, dividida.pagos[1]] };
  await assert.rejects(post(caja, "/ventas", combinadaConSaldo), /combinar una orden/);
  await assert.rejects(post(caja, "/ventas", { ...dividida, cliente }), /elegí una ficha/);
  await assert.rejects(post(caja, "/ventas", { ...dividida, recibido: 50 }), /no alcanza/);
  assert.equal((await buscar(cliente.dni))[0].disponible, 1250);
  const mixta = await post(caja, "/ventas", dividida);
  assert.equal((await post(caja, "/ventas", dividida)).id, mixta.id);
  assert.equal(mixta.ticket.orden_compra, true);
  assert.equal((await post(caja, "/ventas/" + mixta.id + "/impresion")).orden_compra, true);
  assert.equal(mixta.ticket.venta.importe_haberes, 700);
  assert.match(mixta.ticket.empresa.texto_autorizacion, /SETECIENTOS PESOS/);
  assert.equal(mixta.ticket.afiliado.nombre, cliente.nombre);
  assert.equal(mixta.ticket.afiliado.disponible, 550);
  await assert.rejects(post(caja, "/ventas", venta), { codigo: "SIN_DISPONIBLE", disponible: 550 });
  const resumen = (await get(caja, "/caja/estado")).resumen;
  assert.equal((await get(admin, "/caja/estado", { caja_id: caja.sesion.caja_id })).resumen.ventas_efectivo, 300);
  assert.equal(resumen.ventas_por_forma.find(f => f.forma_pago === "ORDEN_COMPRA").total, 700);
  assert.equal((await post(admin, "/ventas/" + mixta.id + "/anular", { motivo: "Se cancela" })).devolver_efectivo, 300);
  assert.equal((await buscar(cliente.dni))[0].disponible, 1250);
  await put(admin, "/afiliados/" + af.id, { habilitado_descuento: false });
  await assert.rejects(post(caja, "/ventas", venta), /habilitado/);
  await put(admin, "/afiliados/" + af.id, { habilitado_descuento: true });
  const soloOrden = await post(caja, "/ventas", venta);
  assert.equal(soloOrden.ticket.afiliado.disponible, 250);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_caja_movimiento WHERE venta_id=?", [soloOrden.id])).n, 0);
  const liquidar = () => post(admin, "/afiliados/" + af.id + "/liquidaciones", { forma_pago: "DESCUENTO_HABERES" });
  assert.equal((await liquidar()).total, 1000);
  await assert.rejects(post(admin, "/ventas/" + soloOrden.id + "/anular", { motivo: "Prueba" }), /liquidación/);
  await post(caja, "/ventas", { ...dividida, operacion: U.uuid() });
  assert.equal((await liquidar()).total, 700);
});

test("un mismo legajo puede pagar alojamiento por planilla y conservar todo su cupo para el Comedor", async t => {
  const e = await escenario(t);
  const { db, admin, get, post, put } = e;
  const recepcion = await e.turnoDe(e.cajaRecepcion, "Julia");
  const cajaComedor = await db.get("SELECT c.* FROM predio_caja c JOIN predio_boca b ON c.boca_id=b.id AND b.predio_id=c.predio_id WHERE b.nombre='Comedor' LIMIT 1");
  const comedor = await e.turnoDe(cajaComedor, "Pedro");
  const otra = await e.turnoDe(e.cajaProveeduria, "Lucía");
  const af = await post(admin, "/afiliados", { ...cliente, legajo: "114", limite: 100000 });
  const cabana = await e.producto({ nombre: "Cabaña", destino: "ALQUILER", precio_venta_manual: 80000 });
  const plato = await e.producto({ nombre: "Menú", destino: "VENTA_DIRECTA", precio_venta_manual: 60000, cantidad_almacen: 4, boca_stock_id: cajaComedor.boca_id });
  const bebida = await e.producto({ nombre: "Bebida", destino: "VENTA_DIRECTA", precio_venta_manual: 40000, cantidad_almacen: 5, boca_stock_id: e.proveeduria.id });
  const ficha = { afiliado_id: af.id };
  const consulta = { q: "114", identificacion: 1 };
  const limite = async () => (await get(comedor, "/afiliados/buscar", consulta)).resultados[0].disponible;
  const venta = (p, forma) => ({ items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: forma, cliente: ficha });
  const hospedaje = venta(cabana, "DESCUENTO");
  const orden = venta(plato, "ORDEN_COMPRA");
  assert.equal((await get(comedor, "/saldos/presentes", { q: "114" })).length, 0);
  assert.deepEqual((await get(recepcion, "/afiliados/buscar", { ...consulta, recepcion: 1 })).resultados,
    [{ id: af.id, legajo: "114", ...cliente }]);
  const primera = await post(recepcion, "/ventas", hospedaje);
  assert.equal(primera.ticket.venta.importe_haberes, 80000);
  assert.deepEqual(primera.ticket.afiliado, { ...cliente, legajo: "114", id: null, departamental: null, disponible: null });
  assert.equal(await limite(), 100000);
  assert.equal((await get(admin, "/afiliados/" + af.id)).pendiente_liquidar.cantidad, 0);
  await assert.rejects(post(recepcion, "/ventas", venta(cabana, "ORDEN_COMPRA")), { codigo: "FORMA_NO_HABILITADA" });
  await assert.rejects(post({ ...comedor, codigoPredio: "PARADOR" }, "/ventas", orden), { codigo: "FORMA_NO_HABILITADA" });
  await assert.rejects(post(comedor, "/ventas", { ...orden, cliente }), /elegí una ficha/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_huesped")).n, 0);
  const pedido = await post(comedor, "/ventas", orden);
  assert.equal(pedido.ticket.orden_compra, true);
  assert.equal(pedido.ticket.afiliado.id, af.id);
  assert.equal(pedido.ticket.afiliado.disponible, 40000);
  assert.equal(await limite(), 40000);
  await assert.rejects(post(comedor, "/ventas", orden), { codigo: "SIN_DISPONIBLE", disponible: 40000 });
  const otraOrden = venta(bebida, "ORDEN_COMPRA");
  const simultaneas = await Promise.allSettled([post(otra, "/ventas", otraOrden), post(otra, "/ventas", otraOrden)]);
  assert.equal(simultaneas.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(simultaneas.find(r => r.status === "rejected").reason.codigo, "SIN_DISPONIBLE");
  assert.equal(await limite(), 0);
  await put(admin, "/afiliados/" + af.id, { habilitado_descuento: false });
  await assert.rejects(post(comedor, "/ventas", orden), /no está habilitado/);
  const dividida = await post(recepcion, "/ventas", { ...hospedaje, forma_pago: "MIXTO",
    pagos: [{ forma: "EFECTIVO", importe: 10000 }, { forma: "DESCUENTO", importe: 70000 }] });
  assert.equal(dividida.ticket.venta.importe_haberes, 70000);
  assert.equal(await limite(), 0);
  const liquidacion = await post(admin, "/afiliados/" + af.id + "/liquidaciones", { forma_pago: "DESCUENTO_HABERES" });
  assert.equal(liquidacion.total, 100000);
  const planillas = await get(admin, "/listados/ventas", { f_afiliado: "planilla_recepcion" });
  assert.equal(planillas.totales.importe_haberes, 150000);
  assert.equal(planillas.total, 2);
  assert.equal(await limite(), 100000);
  await assert.rejects(post(comedor, "/ventas", orden), /no está habilitado/);
  await put(admin, "/afiliados/" + af.id, { habilitado_descuento: true, limite: 0 });
  await assert.rejects(post(comedor, "/ventas", orden), { codigo: "SIN_DISPONIBLE", disponible: 0 });
  const planillaSinCupo = await post(recepcion, "/ventas", hospedaje);
  assert.equal(planillaSinCupo.ticket.venta.importe_haberes, 80000);
  assert.equal(await limite(), 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_estadia_mov")).n, 0);
});

test("con saldo se identifica al huésped y la planilla sólo puede corresponderle a él", async (t) => {
  const e = await escenario(t);
  const { db, admin, post } = e;
  const caja = await e.turnoDe(e.cajaRecepcion, "Jorge");
  const p = await e.producto({ nombre: "Dormi", destino: "ALQUILER", precio_venta_manual: 1000 });
  const id = await N.insertar(db, admin, "predio_huesped", { reserva_id: 12, ...cliente, entrada: U.hoy(), saldo: 1300 });
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "SALDO", huesped_id: id };
  assert.equal((await post(caja, "/ventas", venta)).ticket.afiliado.dni, cliente.dni);
  const dividida = { ...venta, forma_pago: "MIXTO", pagos: [{ forma: "SALDO", importe: 300, huesped_id: id }, { forma: "DESCUENTO", importe: 700 }] };
  await assert.rejects(post(caja, "/ventas", { ...dividida, cliente: { afiliado_id: 23 } }), /huésped/);
  const ticket = (await post(caja, "/ventas", dividida)).ticket;
  assert.equal(ticket.afiliado.id, null);
  assert.equal(ticket.afiliado.dni, cliente.dni);
  assert.equal(ticket.afiliado.disponible, null);
  assert.equal(ticket.venta.importe_haberes, 700);
  assert.equal((await N.obtener(db, admin, "predio_huesped", id)).saldo, 0);
});

test("Recepción cobra los alquileres por día sin depender del stock y lo demás como cualquier boca", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  const cabana = await e.producto({ nombre: "Cabaña para 4", codigo: "7790001", destino: "ALQUILER", precio_venta_manual: 30000 });
  const acampe = await e.producto({ nombre: "Acampe por persona", destino: "ALQUILER", precio_venta_manual: 10000 });
  const mica = await e.turnoDe(e.cajaRecepcion, "Mica");

  // Aparece para vender aunque no tenga stock, marcada como «por día».
  const encontrados = await get(mica, "/productos/buscar", { q: "caba", venta: "1" });
  assert.deepEqual(encontrados.map((p) => [p.id, p.por_dia, p.precio_venta]), [[cabana.id, true, 30000]]);
  const escaneado = await get(mica, "/productos/consultar-codigo", { codigo: "7790001" });
  assert.equal(escaneado.estado, "DISPONIBLE");
  assert.equal(escaneado.producto.por_dia, true);

  // «Ocho acampes de diez mil pesos por dos días» y una cabaña por dos días, en un solo ticket.
  const venta = await post(mica, "/ventas", {
    cliente, items: [{ producto_id: cabana.id, cantidad: 1, dias: 2, precio_unitario: 30000 }, { producto_id: acampe.id, cantidad: 8, dias: 2 }],
    forma_pago: "EFECTIVO", observaciones: "Flia. Pérez · cabaña 3",
  });
  assert.equal(venta.total, 1 * 2 * 30000 + 8 * 2 * 10000);
  const renglones = await db.all("SELECT producto_id, cantidad, precio_unitario, subtotal, unidad, etiquetas FROM predio_venta_item WHERE venta_id = ? ORDER BY id", [venta.id]);
  assert.deepEqual(renglones.map((r) => ({ ...r })), [
    { producto_id: cabana.id, cantidad: 2, precio_unitario: 30000, subtotal: 60000, unidad: "DIA", etiquetas: JSON.stringify({ dias: 2, unidades: 1 }) },
    { producto_id: acampe.id, cantidad: 16, precio_unitario: 10000, subtotal: 160000, unidad: "DIA", etiquetas: JSON.stringify({ dias: 2, unidades: 8 }) },
  ]);
  assert.deepEqual(venta.ticket.items.map((i) => [i.unidades, i.dias]), [[1, 2], [8, 2]]);
  assert.equal(venta.ticket.venta.observaciones, "Flia. Pérez · cabaña 3");
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_movimiento WHERE referencia_tipo = 'venta' AND referencia_id = ?", [venta.id])).n, 0,
    "un alquiler por día no mueve stock");

  // Sin indicar los días, es un día.
  const unDia = await post(mica, "/ventas", { cliente, items: [{ producto_id: acampe.id, cantidad: 3 }], forma_pago: "QR" });
  assert.equal(unDia.total, 30000);
  assert.deepEqual(unDia.ticket.items.map((i) => [i.unidades, i.dias, i.cantidad]), [[3, 1, 3]]);

  const vender = (quien, item) => post(quien, "/ventas", { cliente, items: [item], forma_pago: "EFECTIVO" });
  for (const dias of [0, 366, 1.5, "dos"]) {
    await assert.rejects(vender(mica, { producto_id: acampe.id, cantidad: 1, dias }), { status: 400 }, `días: ${dias}`);
  }
  await assert.rejects(vender(mica, { producto_id: acampe.id, cantidad: 1.5, dias: 2 }), { status: 400 });

  // El administrador le carga stock directo a Recepción al crear el producto, sin traspaso.
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 6, boca_stock_id: e.recepcion.id });
  assert.equal(await e.stock(e.recepcion, gaseosa.id), 6);
  assert.equal(await N.stockActual(db, admin, (await N.bocaAlmacen(db, admin)).id, gaseosa.id), 0);
  await assert.rejects(vender(mica, { producto_id: gaseosa.id, cantidad: 1, dias: 2 }), { codigo: "SIN_COBRO_POR_DIA" });
  await vender(mica, { producto_id: gaseosa.id, cantidad: 2 });
  assert.equal(await e.stock(e.recepcion, gaseosa.id), 4);
  await assert.rejects(vender(mica, { producto_id: gaseosa.id, cantidad: 5 }), { codigo: "SIN_STOCK" });

  // En una boca sin alquileres por día todo sigue como antes: el alquiler necesita stock.
  const nacho = await e.turnoDe(e.cajaProveeduria, "Nacho");
  assert.deepEqual(await get(nacho, "/productos/buscar", { q: "caba", venta: "1" }), []);
  await assert.rejects(vender(nacho, { producto_id: cabana.id, cantidad: 1 }), { codigo: "PRODUCTO_NO_RECIBIDO" });
  await db.tx(async t => {
    const par = { bocaId: nacho.sesion.boca_id, productoId: cabana.id };
    await N.moverStock(t, admin, { ...par, cantidad: 1, tipo: "ALTA" });
    await N.moverStock(t, admin, { ...par, cantidad: -1, tipo: "BAJA" });
  });
  await assert.rejects(vender(nacho, { producto_id: cabana.id, cantidad: 1, dias: 2 }), { codigo: "SIN_COBRO_POR_DIA" });
  await assert.rejects(vender(nacho, { producto_id: cabana.id, cantidad: 1 }), { codigo: "SIN_STOCK" });
  assert.deepEqual(await get(nacho, "/ventas/alquileres"), { habilitado: false, fecha: U.hoy(), productos: [] });
});

test("Recepción conserva cada acampe en su renglón al cobrar, reintentar y reimprimir un único ticket", async (t) => {
  const e = await escenario(t);
  const caja = await e.turnoDe(e.cajaRecepcion, "Mica");
  const acampe = await e.producto({ nombre: "Acampe afiliado", destino: "ALQUILER", precio_venta_manual: 6300 });
  const item = (dias) => ({ producto_id: acampe.id, cantidad: 1, dias, precio_unitario: 6300 });
  const pedido = { operacion: U.uuid(), cliente, forma_pago: "EFECTIVO", items: [item(4), item(10), item(4)] };
  const venta = await e.post(caja, "/ventas", pedido);
  const repetida = await e.post(caja, "/ventas", pedido);
  assert.equal(repetida.id, venta.id);
  const imprimir = () => e.post(caja, "/ventas/" + venta.id + "/impresion");
  for (const ticket of [venta.ticket, repetida.ticket, await imprimir(), await imprimir()]) {
    assert.deepEqual(ticket.items.map(i => [i.producto_id, i.unidades, i.dias, i.subtotal]),
      [[acampe.id, 1, 4, 25200], [acampe.id, 1, 10, 63000], [acampe.id, 1, 4, 25200]]);
    assert.equal(ticket.venta.total, 113400);
  }
  assert.deepEqual(await e.db.all("SELECT importe FROM predio_caja_movimiento WHERE venta_id=?", [venta.id]), [{ importe: 113400 }]);
  const panel = async () => (await e.get(caja, "/ventas/alquileres")).productos[0];
  assert.equal((await panel()).ocupados, 3);
  await e.db.run("UPDATE predio_venta SET fecha=? WHERE id=?", [U.sumarDias(U.hoy(), -4) + " 09:00:00", venta.id]);
  assert.equal((await panel()).ocupados, 1, "sólo queda vigente el acampe de diez días");
});

test("los productos repetidos de Recepción comparten el control de stock y conservan el peso de cada etiqueta", async (t) => {
  const e = await escenario(t);
  const caja = await e.turnoDe(e.cajaRecepcion, "Mica");
  const p = await e.producto({ nombre: "Carbón", destino: "VENTA_DIRECTA", codigo: "2000140", unidad: "KG",
    precio_venta_manual: 2000, cantidad_almacen: 2, boca_stock_id: e.recepcion.id });
  const items = [{ producto_id: p.id, cantidad: 0.485, etiqueta: "2000140004850" },
    { producto_id: p.id, cantidad: 0.2 }, { producto_id: p.id, cantidad: 1.065, etiqueta: "2000140010653" }];
  const vender = (lista) => e.post(caja, "/ventas", { cliente, items: lista, forma_pago: "QR" });
  await assert.rejects(vender([...items, items[0]]), { codigo: "SIN_STOCK" });
  assert.equal(await e.stock(e.recepcion, p.id), 2);
  const venta = await vender(items);
  assert.equal(venta.total, 3500);
  assert.deepEqual(venta.ticket.items.map(i => [i.cantidad, JSON.parse(i.etiquetas)]), [
    [0.485, [{ codigo: "2000140004850", kg: 0.485 }]], [0.2, null], [1.065, [{ codigo: "2000140010653", kg: 1.065 }]],
  ]);
  assert.equal(await e.stock(e.recepcion, p.id), 0.25);
  await e.post(e.admin, "/ventas/" + venta.id + "/anular", { motivo: "Se arrepintió" });
  assert.equal(await e.stock(e.recepcion, p.id), 2);
});

test("otras bocas que alquilan siguen agrupando el mismo producto por duración", async (t) => {
  const e = await escenario(t);
  await e.put(e.admin, "/bocas/" + e.proveeduria.id, { opciones: { alquileres: true } });
  const caja = await e.turnoDe(e.cajaProveeduria, "Nacho");
  const silla = await e.producto({ nombre: "Silla", destino: "ALQUILER", precio_venta_manual: 2000 });
  const items = [4, 10, 4].map(dias => ({ producto_id: silla.id, cantidad: 1, dias }));
  const venta = await e.post(caja, "/ventas", { items, forma_pago: "QR" });
  assert.deepEqual(venta.ticket.items.map(i => [i.unidades, i.dias]), [[2, 4], [1, 10]]);
});

test("el panel de alquileres informa cuántas unidades quedan libres hoy", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  // El stock que se le carga en Recepción dice cuántas unidades existen.
  const dormi = await e.producto({ nombre: "Dormi", destino: "ALQUILER", precio_venta_manual: 20000, cantidad_almacen: 3, boca_stock_id: e.recepcion.id });
  const silla = await e.producto({ nombre: "Silla", destino: "ALQUILER", precio_venta_manual: 2000 });
  const mica = await e.turnoDe(e.cajaRecepcion, "Mica");
  const panel = async () => {
    const r = await get(mica, "/ventas/alquileres");
    assert.equal(r.habilitado, true);
    return Object.fromEntries(r.productos.map((p) => [p.nombre, p]));
  };
  let p = await panel();
  assert.deepEqual([p.Dormi.existentes, p.Dormi.ocupados, p.Dormi.libres], [3, 0, 3]);
  assert.deepEqual([p.Silla.existentes, p.Silla.ocupados, p.Silla.libres], [null, 0, null], "sin unidades cargadas no hay tope");

  const venta = await post(mica, "/ventas", {
    cliente, items: [{ producto_id: dormi.id, cantidad: 2, dias: 3 }, { producto_id: silla.id, cantidad: 4, dias: 1 }], forma_pago: "QR", observaciones: "Parcela 12",
  });
  p = await panel();
  assert.deepEqual([p.Dormi.ocupados, p.Dormi.libres, p.Dormi.excedido], [2, 1, false]);
  assert.deepEqual({ ...p.Dormi.vigentes[0] }, { venta_id: venta.id, unidades: 2, dias: 3, desde: U.hoy(), hasta: U.sumarDias(U.hoy(), 3), nota: "Parcela 12" });
  assert.deepEqual([p.Silla.ocupados, p.Silla.libres], [4, null]);
  assert.equal(await e.stock(e.recepcion, dormi.id), 3, "cobrar no cambia las unidades que existen");

  // El panel avisa pero no bloquea: se puede cobrar más de lo que figura libre.
  const segunda = await post(mica, "/ventas", { cliente, items: [{ producto_id: dormi.id, cantidad: 2, dias: 1 }], forma_pago: "QR" });
  p = await panel();
  assert.deepEqual([p.Dormi.ocupados, p.Dormi.libres, p.Dormi.excedido], [4, 0, true]);

  // Los días cumplidos y las ventas anuladas liberan las unidades.
  await db.run("UPDATE predio_venta SET fecha = ? WHERE id = ?", [`${U.sumarDias(U.hoy(), -3)} 10:00:00`, venta.id]);
  p = await panel();
  assert.deepEqual([p.Dormi.ocupados, p.Dormi.libres, p.Silla.ocupados], [2, 1, 0]);
  await post(admin, `/ventas/${segunda.id}/anular`, { motivo: "Se arrepintió" });
  p = await panel();
  assert.deepEqual([p.Dormi.ocupados, p.Dormi.libres], [0, 3]);
  assert.equal(await e.stock(e.recepcion, dormi.id), 3, "anular un alquiler por día tampoco mueve stock");
});

test("la transferencia y el pago dividido se cobran sólo en las bocas que los tienen habilitados", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, put, get } = e;
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000 });
  for (const boca of [e.recepcion, e.proveeduria]) {
    await db.tx((tx) => N.moverStock(tx, admin, { productoId: gaseosa.id, bocaId: boca.id, cantidad: 30, tipo: "AJUSTE" }));
  }
  const mica = await e.turnoDe(e.cajaRecepcion, "Mica");
  const nacho = await e.turnoDe(e.cajaProveeduria, "Nacho");
  const items = [{ producto_id: gaseosa.id, cantidad: 2 }];
  const transferencia = { cliente, items, forma_pago: "TRANSFERENCIA", codigo_pago: "0001" };
  const dividido = (segunda) => ({ cliente, items, forma_pago: "MIXTO", pagos: [{ forma: "EFECTIVO", importe: 500 }, { forma: segunda, importe: 1500 }] });

  // Recepción: todo habilitado sin configurar nada.
  await post(mica, "/ventas", transferencia);
  await post(mica, "/ventas", dividido("QR"));
  await post(mica, "/ventas", dividido("TRANSFERENCIA"));
  // Proveeduría: un solo medio de pago y sin transferencia.
  await assert.rejects(post(nacho, "/ventas", transferencia), { status: 409, codigo: "FORMA_NO_HABILITADA", forma: "TRANSFERENCIA" });
  await assert.rejects(post(nacho, "/ventas", dividido("QR")), { status: 409, codigo: "FORMA_NO_HABILITADA", forma: "MIXTO" });
  await post(nacho, "/ventas", { items, forma_pago: "QR" });
  await post(nacho, "/ventas", { items, forma_pago: "EFECTIVO" });
  assert.equal(await e.stock(e.proveeduria, gaseosa.id), 26, "las ventas rechazadas no movieron stock");

  // Administración lo cambia por boca. Lo que no se indica conserva su valor.
  assert.deepEqual((await get(admin, `/bocas/${e.proveeduria.id}`)).opciones, { transferencia: false, dividir: false, alquileres: false, personalizadas: false });
  await put(admin, `/bocas/${e.proveeduria.id}`, { opciones: { transferencia: true } });
  assert.deepEqual((await get(admin, `/bocas/${e.proveeduria.id}`)).opciones, { personalizadas: true, transferencia: true, dividir: false, alquileres: false });
  await post(nacho, "/ventas", transferencia);
  await assert.rejects(post(nacho, "/ventas", dividido("QR")), { codigo: "FORMA_NO_HABILITADA" });
  await put(admin, `/bocas/${e.recepcion.id}`, { opciones: { dividir: false } });
  assert.deepEqual((await get(admin, `/bocas/${e.recepcion.id}`)).opciones, { personalizadas: true, transferencia: true, dividir: false, alquileres: true, recepcion: true });
  await assert.rejects(post(mica, "/ventas", dividido("QR")), { codigo: "FORMA_NO_HABILITADA", forma: "MIXTO" });
  await post(mica, "/ventas", transferencia);
  await assert.rejects(put(admin, `/bocas/${e.recepcion.id}`, { opciones: "todas" }), { status: 400 });
  const auditoria = await db.get("SELECT detalle FROM predio_auditoria WHERE accion = 'Modificación de boca' AND entidad_id = ? ORDER BY id DESC LIMIT 1", [e.recepcion.id]);
  assert.deepEqual(JSON.parse(auditoria.detalle).opciones, { dividir: { antes: true, despues: false } });
  // Las opciones de las bocas no se mezclan con la configuración general del predio.
  assert.equal(Object.keys(await N.leerConfig(db, admin)).some((clave) => clave.startsWith("boca.opciones.")), false);
});

test("una boca que cambia de nombre conserva sus opciones y una nueva las recibe por su nombre", async (t) => {
  const e = await escenario(t);
  const { admin, post, put, get } = e;
  // Recepción nunca fue configurada: al renombrarla no pierde lo que ya cobraba.
  await put(admin, `/bocas/${e.recepcion.id}`, { nombre: "Mostrador" });
  assert.deepEqual((await get(admin, `/bocas/${e.recepcion.id}`)).opciones, { personalizadas: true, transferencia: true, dividir: true, alquileres: true, recepcion: true });
  // Y una boca común no las gana por pasar a llamarse «Recepción».
  await put(admin, `/bocas/${e.proveeduria.id}`, { nombre: "Recepción del parador" });
  const renombrada = (await get(admin, `/bocas/${e.proveeduria.id}`)).opciones;
  assert.deepEqual([renombrada.transferencia, renombrada.dividir, renombrada.alquileres], [false, false, false]);
  // Altas: «Recepción 2» arranca habilitada; otra boca, sólo con lo que se le marque.
  const segunda = await post(admin, "/bocas", { nombre: "Recepción 2", sentido: "AMBOS" });
  assert.deepEqual((await get(admin, `/bocas/${segunda.id}`)).opciones, { transferencia: true, dividir: true, alquileres: true, recepcion: true, personalizadas: false });
  const kiosco = await post(admin, "/bocas", { nombre: "Kiosco", sentido: "AMBOS", opciones: { dividir: true } });
  assert.deepEqual((await get(admin, `/bocas/${kiosco.id}`)).opciones, { personalizadas: true, transferencia: false, dividir: true, alquileres: false });
});

test("la nota de la venta se puede completar después, sin tocar los importes", async (t) => {
  const e = await escenario(t);
  const { db, post, get } = e;
  const acampe = await e.producto({ nombre: "Acampe", destino: "ALQUILER", precio_venta_manual: 10000 });
  const mica = await e.turnoDe(e.cajaRecepcion, "Mica");
  const venta = await post(mica, "/ventas", { cliente, items: [{ producto_id: acampe.id, cantidad: 2, dias: 1 }], forma_pago: "EFECTIVO" });
  assert.equal(venta.ticket.venta.observaciones, null);
  const guardada = await post(mica, `/ventas/${venta.id}/nota`, { nota: "  Carpa azul, parcela 7  " });
  assert.equal(guardada.observaciones, "Carpa azul, parcela 7");
  const detalle = await get(mica, `/ventas/${venta.id}`);
  assert.equal(detalle.venta.observaciones, "Carpa azul, parcela 7");
  assert.equal(detalle.venta.total, 20000);
  assert.deepEqual([detalle.items[0].unidades, detalle.items[0].dias], [2, 1]);
  // Sólo quien puede ver la venta puede cambiarle la nota.
  const nacho = await e.turnoDe(e.cajaProveeduria, "Nacho");
  await assert.rejects(post(nacho, `/ventas/${venta.id}/nota`, { nota: "Otra" }), { status: 403 });
  await assert.rejects(post(mica, `/ventas/${venta.id}/nota`, { nota: "x".repeat(256) }), { status: 400 });
  assert.equal((await post(mica, `/ventas/${venta.id}/nota`, { nota: "" })).observaciones, null);
  const auditadas = await db.all("SELECT detalle FROM predio_auditoria WHERE accion = 'Nota de la venta' AND entidad_id = ? ORDER BY id", [venta.id]);
  assert.deepEqual(auditadas.map((a) => JSON.parse(a.detalle)), [
    { antes: null, despues: "Carpa azul, parcela 7" }, { antes: "Carpa azul, parcela 7", despues: null },
  ]);
});

test("un usuario trabaja desde varias sesiones a la vez y salir no cierra su caja", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  await e.crearCajero("mica", [e.recepcion]);
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 20, boca_stock_id: e.recepcion.id });
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };
  const vender = (quien) => post(quien, "/ventas", { cliente, items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" });

  // Primera PC: elige la caja. Segunda PC (u otra pestaña): entra directo al mismo turno.
  const pc1 = await e.ingresar("mica");
  const eleccion = await post(await e.actor(pc1.token), "/sesion/puesto", puesto);
  const turno = eleccion.puesto.turno_id;
  assert.deepEqual(eleccion.puesto.opciones, { transferencia: true, dividir: true, alquileres: true, recepcion: true, compuestos_sin_stock: true });
  const pc2 = await e.ingresar("mica");
  assert.equal(pc2.puesto.turno_id, turno);
  assert.equal((await e.actor(pc1.token)).sesion.turno_id, turno, "la primera sesión sigue en su caja");
  await vender(await e.actor(pc1.token));
  await vender(await e.actor(pc2.token));
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_venta WHERE turno_id = ?", [turno])).n, 2);

  // Sale de una PC: el turno queda abierto y la otra sigue cobrando.
  const salida = await post(await e.actor(pc1.token), "/logout");
  assert.deepEqual(salida, { ok: true, turno_abierto: { turno_id: turno, caja_id: e.cajaRecepcion.id, caja: e.cajaRecepcion.nombre, boca: "Recepción", inicio: salida.turno_abierto.inicio } });
  await vender(await e.actor(pc2.token));
  // Sale de la última («me voy al baño»): la caja sigue abierta a su nombre.
  assert.equal((await post(await e.actor(pc2.token), "/logout")).turno_abierto.turno_id, turno);
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turno])).estado, "ABIERTO");
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_sesion")).n, 0);
  assert.equal((await get(admin, "/caja/panel")).cajas.find((c) => c.id === e.cajaRecepcion.id).turno.usuario_nombre, "mica");

  // Vuelve a ingresar: está en la misma caja, con el mismo turno y sus ventas.
  const vuelta = await e.ingresar("mica");
  assert.equal(vuelta.puesto.turno_id, turno);
  assert.equal(vuelta.puesto.caja_id, e.cajaRecepcion.id);
  const estado = await get(await e.actor(vuelta.token), "/caja/estado");
  assert.equal(estado.resumen.ventas_cantidad, 3);
  assert.equal(estado.resumen.saldo_esperado, undefined);
  assert.equal((await get(admin, "/caja/estado", { caja_id: e.cajaRecepcion.id })).resumen.saldo_esperado, 3000);
  // Para dejar el puesto con ventas hay que terminar el turno.
  await assert.rejects(post(await e.actor(vuelta.token), "/sesion/salir-puesto"), { codigo: "TURNO_ABIERTO" });
});

test("al salir, un turno sin movimientos se libera salvo que otra sesión lo siga usando", async (t) => {
  const e = await escenario(t);
  const { db, post } = e;
  await e.crearCajero("beto", [e.recepcion]);
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };
  const pc1 = await e.ingresar("beto");
  const turno = (await post(await e.actor(pc1.token), "/sesion/puesto", puesto)).puesto.turno_id;
  const pc2 = await e.ingresar("beto");
  assert.equal(pc2.puesto.turno_id, turno);
  assert.equal((await post(await e.actor(pc1.token), "/logout")).turno_abierto.turno_id, turno, "la otra sesión sigue en la caja");
  assert.equal((await e.actor(pc2.token)).sesion.turno_id, turno);
  assert.deepEqual(await post(await e.actor(pc2.token), "/logout"), { ok: true, turno_abierto: null });
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turno])).estado, "CERRADO");
  assert.equal((await e.ingresar("beto")).puesto, null, "no quedó atado a ninguna caja");
});

test("en el Parador el relevo sigue contando el efectivo y cerrando la caja del turno anterior", async (t) => {
  const e = await escenario(t, "PARADOR");
  const { db, admin, post, get } = e;
  await e.crearCajero("mica", [e.recepcion]);
  const idBeto = await e.crearCajero("beto", [e.recepcion]);
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 20, boca_stock_id: e.recepcion.id });
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };
  const vender = (quien, forma = "EFECTIVO") => post(quien, "/ventas", { cliente, items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: forma });

  // Mica abre con $5.000 de cambio, vende, cierra sesión y se va sin cerrar la caja.
  const sesionMica = await e.ingresar("mica");
  const turnoMica = (await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto)).puesto.turno_id;
  await post(await e.actor(sesionMica.token), "/caja/apertura/declarar", { importe: 5000 });
  const ventaMica = await vender(await e.actor(sesionMica.token));
  await vender(await e.actor(sesionMica.token));
  await vender(await e.actor(sesionMica.token), "QR");
  assert.equal((await post(await e.actor(sesionMica.token), "/logout")).turno_abierto.turno_id, turnoMica);

  // Beto ve a nombre de quién está antes de entrar, y el sistema le pide contar el efectivo.
  const sesionBeto = await e.ingresar("beto");
  assert.equal(sesionBeto.puesto, null);
  const cajaListada = sesionBeto.puestos.find((p) => p.boca_id === e.recepcion.id).cajas[0];
  assert.deepEqual([cajaListada.caja_id, cajaListada.ocupante, cajaListada.ocupada_desde !== null], [e.cajaRecepcion.id, "mica", true]);
  await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", puesto), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.codigo, "CAJA_OCUPADA");
    assert.equal(error.puede_relevar, true);
    assert.equal(error.contar, true);
    assert.equal(error.ocupante, "mica");
    assert.doesNotMatch(error.message, /\d{3}/, "no adelanta cuánto tendría que haber");
    assert.match(error.ultima_actividad, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, "informa cuándo fue la última venta o movimiento");
    return true;
  });
  // Tampoco la toma si confirma sin contar o escribe algo que no es un importe.
  await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", { ...puesto, relevo: true }), { codigo: "FALTA_CONTAR" });
  await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", { ...puesto, relevo: true, efectivo_contado: "-1" }), { status: 400 });
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turnoMica])).estado, "ABIERTO", "sin contar no cambia nada");

  // Como Mica cerró sesión, Beto la toma en el acto aunque la última venta sea de recién.
  const relevo = await post(await e.actor(sesionBeto.token), "/sesion/puesto", { ...puesto, relevo: true, efectivo_contado: 6900 });
  assert.deepEqual({ ...relevo.relevo, cierre_id: null, desde: null }, { cierre_id: null, contado: 6900, anterior: "mica", desde: null });
  const turnoBeto = relevo.puesto.turno_id;
  assert.notEqual(turnoBeto, turnoMica);
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turnoMica])).estado, "CERRADO");
  assert.deepEqual({ ...(await db.get("SELECT usuario_id, estado FROM predio_turno WHERE id = ?", [turnoBeto])) }, { usuario_id: idBeto, estado: "ABIERTO" });

  // Lo de Mica queda en un cierre definitivo, con lo que contó Beto. Todo sigue en la caja.
  const cierre = await db.get("SELECT * FROM predio_cierre WHERE id = ?", [relevo.relevo.cierre_id]);
  assert.deepEqual([cierre.tipo, cierre.estado, cierre.autorizacion, cierre.usuario_nombre, cierre.turno_usuario_nombre], ["DEFINITIVO", "CERRADO", "RELEVO", "beto", "mica"]);
  assert.deepEqual([cierre.saldo_esperado, cierre.efectivo_contado, cierre.diferencia, cierre.retiro, cierre.queda_en_caja].map(Number), [7000, 6900, -100, 0, 6900]);
  assert.equal(Number(cierre.ventas_cantidad), 3);
  const asentado = JSON.parse((await db.get("SELECT detalle FROM predio_auditoria WHERE accion = 'Cierre de caja' ORDER BY id DESC LIMIT 1")).detalle);
  assert.deepEqual([asentado.cierre_id, asentado.contado, asentado.diferencia, asentado.autorizacion.metodo, asentado.autorizacion.anterior], [cierre.id, 6900, -100, "RELEVO", "mica"]);
  const enListado = async (filtros = {}) => (await get(admin, "/listados/cierres", filtros)).filas.find((f) => f.id === cierre.id);
  const listado = await enListado({ f_diferencia: "con" });
  assert.deepEqual([listado.estado, listado.turno_usuario_nombre, Number(listado.efectivo_contado), Number(listado.diferencia)], ["DEFINITIVO", "mica", 6900, -100]);

  // Beto arranca con lo que contó, sin que le pidan otra vez el cambio. Mica ya no opera esa caja.
  const beto = await e.actor(sesionBeto.token);
  const estadoBeto = await get(beto, "/caja/estado");
  assert.deepEqual([estadoBeto.cambio_inicial, estadoBeto.resumen.ventas_cantidad, estadoBeto.apertura.importe, estadoBeto.apertura.verificacion, estadoBeto.puede_declarar_apertura],
    [6900, 0, 6900, "CORRECTO", false]);
  assert.equal((await get(beto, "/avisos")).apertura.verificacion, "CORRECTO", "no le queda nada por confirmar");
  const vueltaMica = await e.ingresar("mica");
  assert.equal(vueltaMica.puesto, null, "al volver a ingresar ya no está en esa caja");
  await vender(beto);
  await assert.rejects(post(admin, `/ventas/${ventaMica.id}/anular`, { motivo: "Error" }), /caja se cerró/);
  assert.equal((await get(admin, "/caja/estado", { caja_id: e.cajaRecepcion.id })).resumen.saldo_esperado, 7900);

  // Administración se entera, con la diferencia. A Beto no se le dice.
  const avisos = await get(admin, "/avisos");
  assert.equal(avisos.cierres_temporales, 0);
  const aviso = avisos.notificaciones.find((n) => n.tipo === "CIERRE_CAJA");
  assert.match(aviso.mensaje, /^mica se fue sin cerrar la caja y beto la tomó.*faltante de \$\s?100,00/);
  const detalle = await get(beto, `/caja/cierres/${cierre.id}`);
  assert.deepEqual([detalle.cierre.autorizacion, detalle.cierre.turno_usuario_nombre, detalle.cierre.efectivo_contado], ["RELEVO", "mica", 6900]);
  assert.doesNotMatch(JSON.stringify(detalle), /7000|saldo_esperado|diferencia/);
  assert.ok(!(await get(beto, "/listados/caja")).filas.some((m) => /Faltante|Sobrante/.test(m.observaciones || "")));
  await assert.rejects(post(beto, `/caja/cierres/${cierre.id}/anular`, { modo: "CONTAR", motivo: "Conté mal", efectivo_contado: 7000 }), { status: 403 });
});

test("una caja en uso no se puede tomar: hay que esperar unos minutos o que su responsable cierre sesión", async (t) => {
  const e = await escenario(t);
  const { db, post } = e;
  await e.crearCajero("mica", [e.recepcion]);
  await e.crearCajero("beto", [e.recepcion]);
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 20, boca_stock_id: e.recepcion.id });
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };
  const vender = (quien) => post(quien, "/ventas", { cliente, items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" });

  // Mica está cobrando, con el sistema abierto. Beto no puede sacarle la caja ni confirmando.
  const sesionMica = await e.ingresar("mica");
  const turnoMica = (await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto)).puesto.turno_id;
  await vender(await e.actor(sesionMica.token));
  const sesionBeto = await e.ingresar("beto");
  for (const cuerpo of [puesto, { ...puesto, relevo: true, turno_anterior_id: turnoMica }]) {
    await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", cuerpo), (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.codigo, "CAJA_EN_USO");
      assert.equal(error.ocupante, "mica");
      assert.equal(error.puede_relevar, undefined);
      assert.match(error.disponible_desde, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      assert.ok(error.disponible_desde > error.ultima_actividad);
      return true;
    });
  }
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turnoMica])).estado, "ABIERTO");
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 0);
  assert.equal((await e.actor(sesionMica.token)).sesion.turno_id, turnoMica, "Mica sigue en su caja");
  await vender(await e.actor(sesionMica.token));

  // Pasan unos minutos sin ventas (se fue y dejó la pantalla abierta): ahora sí se puede.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 4 * 60000 });
  const nuevo = await e.actor(sesionBeto.token);
  await assert.rejects(post(nuevo, "/sesion/puesto", puesto), {
    codigo: "CAJA_OCUPADA", puede_relevar: true, turno_anterior_id: turnoMica, contar: false, continua: true,
  });
  const confirmar = { ...puesto, relevo: true, turno_anterior_id: turnoMica };
  await assert.rejects(post(nuevo, "/sesion/puesto", { ...puesto, relevo: true }), { codigo: "PAGINA_ANTERIOR" });
  await assert.rejects(post(nuevo, "/sesion/puesto", { ...confirmar, efectivo_contado: 2000 }), { codigo: "PAGINA_ANTERIOR" });
  await assert.rejects(post(nuevo, "/sesion/puesto", { ...confirmar, turno_anterior_id: turnoMica + 1 }), { codigo: "TURNO_CAMBIADO" });
  assert.equal((await e.actor(sesionMica.token)).sesion.turno_id, turnoMica);
  const relevo = await post(nuevo, "/sesion/puesto", confirmar);
  assert.deepEqual([relevo.relevo.continua, relevo.relevo.anterior, relevo.relevo.cierre_id, relevo.relevo.contado], [true, "mica", undefined, undefined]);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_caja_movimiento WHERE cierre_id IS NULL AND turno_id=?", [turnoMica])).n, 2);
  const beto = await e.actor(sesionBeto.token);
  const estado = await e.get(beto, "/caja/estado");
  assert.deepEqual([estado.cambio_inicial, estado.apertura, estado.puede_declarar_apertura, estado.resumen.ventas_cantidad], [0, null, false, 2]);
  await assert.rejects(post(beto, "/caja/apertura/declarar", { importe: 2000 }), { codigo: "CAJA_CONTINUA" });
  // Recién cuando Administración cierra, la caja vuelve a cero y se puede declarar el nuevo cambio.
  const cierre = await post(e.admin, "/caja/cierre", { caja_id: puesto.caja_id, efectivo_contado: 1900 });
  const ruta = "/caja/cierres/" + cierre.id;
  const anterior = await e.get(e.admin, ruta);
  assert.deepEqual([anterior.cierre.saldo_esperado, anterior.cierre.retiro, anterior.cierre.diferencia, anterior.cierre.queda_en_caja], [2000, 1900, -100, 0]);
  assert.equal(anterior.anulacion.sin_arrastre, true);
  await post(await e.actor(sesionBeto.token), "/sesion/puesto", puesto);
  const siguiente = await e.actor(sesionBeto.token);
  const reiniciada = await e.get(siguiente, "/caja/estado");
  assert.deepEqual([reiniciada.cambio_inicial, reiniciada.apertura, reiniciada.puede_declarar_apertura, reiniciada.resumen.ventas_cantidad], [0, null, true, 0]);
  await post(siguiente, "/caja/apertura/declarar", { importe: 30000 });
  const recuento = { modo: "CONTAR", efectivo_contado: 2000, motivo: "Faltó contar un billete" };
  await assert.rejects(post(e.admin, ruta + "/anular", { ...recuento, queda_en_caja: 100 }), { codigo: "CIERRE_SIN_ARRASTRE" });
  const corregido = await post(e.admin, ruta + "/anular", recuento);
  assert.deepEqual([corregido.queda, corregido.retiro, corregido.diferencia], [0, 2000, 0]);
  assert.equal((await e.get(e.admin, "/caja/estado", { caja_id: puesto.caja_id })).resumen.saldo_esperado, 30000);
  // La sesión que Mica dejó abierta ya no opera esa caja.
  const mica = await e.actor(sesionMica.token);
  assert.equal(mica.sesion.turno_id, null);
  await assert.rejects(vender(mica), (error) => ["SIN_PUESTO", "CAJA_OCUPADA"].includes(error.codigo));
});

test("una venta con la fecha adelantada (reloj corregido) no deja la caja trabada", async (t) => {
  const e = await escenario(t);
  const { db, post } = e;
  await e.crearCajero("mica", [e.recepcion]);
  await e.crearCajero("beto", [e.recepcion]);
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 20, boca_stock_id: e.recepcion.id });
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };
  const sesionMica = await e.ingresar("mica");
  await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto);
  await post(await e.actor(sesionMica.token), "/ventas", { cliente, items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" });
  await db.run("UPDATE predio_venta SET fecha = '2099-01-01 00:00:00'");
  const sesionBeto = await e.ingresar("beto");
  await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", puesto), { codigo: "CAJA_OCUPADA", puede_relevar: true });
});

test("en el Parador el relevo de una caja en uso por Administración deja el aviso de cierre", async (t) => {
  const e = await escenario(t, "PARADOR");
  const { db, admin, post, get } = e;
  await e.crearCajero("mica", [e.recepcion]);
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 20, boca_stock_id: e.recepcion.id });
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };
  const sesionMica = await e.ingresar("mica");
  await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto);
  await post(await e.actor(sesionMica.token), "/ventas", { cliente, items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" });
  const sesionAdmin = await e.ingresar("admin");
  await assert.rejects(post(await e.actor(sesionAdmin.token), "/sesion/puesto", puesto), { codigo: "CAJA_OCUPADA", puede_relevar: true });
  const relevo = await post(await e.actor(sesionAdmin.token), "/sesion/puesto", { ...puesto, relevo: true, efectivo_contado: 1000 });
  const corte = await db.get("SELECT autorizacion, saldo_esperado, diferencia FROM predio_cierre WHERE id = ?", [relevo.relevo.cierre_id]);
  assert.deepEqual({ ...corte }, { autorizacion: "RELEVO", saldo_esperado: 1000, diferencia: 0 });

  // El aviso es para el resto de Administración: a quien tomó la caja le queda sólo en el historial.
  const otra = await N.insertar(db, admin, "predio_usuario", { usuario: "otra", nombre: "Otra", rol: "ADMIN", activo: 1, password_hash: U.hashPassword(CLAVE) });
  const cierres = (lista) => lista.filter((n) => n.tipo === "CIERRE_CAJA");
  assert.equal(cierres((await get(await e.actor(sesionAdmin.token), "/avisos")).notificaciones).length, 0);
  assert.deepEqual(cierres((await get(await e.actor(sesionAdmin.token), "/avisos/historial")).filas).map((n) => n.leido), [true]);
  assert.equal(cierres((await get({ ...admin, usuario: { ...admin.usuario, id: otra, nombre: "Otra" } }, "/avisos")).notificaciones).length, 1);
});

test("una caja abierta sin movimientos se toma sin contar, y las anulaciones pendientes lo frenan", async (t) => {
  const e = await escenario(t);
  const { db, post } = e;
  await e.crearCajero("mica", [e.recepcion]);
  await e.crearCajero("beto", [e.recepcion]);
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 20, boca_stock_id: e.recepcion.id });
  const puesto = { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id };

  // Mica entró y no hizo nada: Beto la toma y no hay nada que contar ni que cerrar.
  const sesionMica = await e.ingresar("mica");
  const turnoVacio = (await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto)).puesto.turno_id;
  const sesionBeto = await e.ingresar("beto");
  await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", puesto), { codigo: "CAJA_OCUPADA", contar: false, turno_anterior_id: turnoVacio });
  await assert.rejects(post(await e.actor(sesionBeto.token), "/sesion/puesto", { ...puesto, relevo: true, turno_anterior_id: turnoVacio + 1 }), { codigo: "TURNO_CAMBIADO" });
  const liberada = await post(await e.actor(sesionBeto.token), "/sesion/puesto", { ...puesto, relevo: true });
  assert.deepEqual({ ...liberada.relevo, desde: null }, { liberado: true, anterior: "mica", desde: null });
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [turnoVacio])).estado, "CERRADO");
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 0);

  // Beto vende y pide anular un ticket; mientras esté pendiente, Mica no puede tomar la caja
  // (ni siquiera cuando ya pasaron los minutos en los que se la considera en uso).
  const beto = await e.actor(sesionBeto.token);
  const venta = await post(beto, "/ventas", { cliente, items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" });
  await post(beto, "/permisos", { tipo: "ANULAR_VENTA", referencia_id: venta.id, detalle: "Ticket duplicado" });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 4 * 60000 });
  const micaDeNuevo = await e.actor(sesionMica.token);
  await assert.rejects(post(micaDeNuevo, "/sesion/puesto", { ...puesto, relevo: true, turno_anterior_id: liberada.puesto.turno_id }), { codigo: "ANULACIONES_PENDIENTES" });
  await assert.rejects(post(beto, "/caja/fin-turno", { turno_id: liberada.puesto.turno_id }), { codigo: "ANULACIONES_PENDIENTES" });
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [liberada.puesto.turno_id])).estado, "ABIERTO");
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 0, "no quedó nada a medias");
});

test("quien abre la caja declara su cambio y carga el dinero que recibe, pero no puede retirar", async (t) => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  const mica = await e.turnoDe(e.cajaRecepcion, "Mica");
  assert.equal((await get(mica, "/caja/estado")).puede_declarar_apertura, true);
  // Sólo quien atiende la caja declara su cambio: ni Administración desde afuera ni otra cuenta parada en esa caja.
  await assert.rejects(post(admin, "/caja/apertura/declarar", { caja_id: e.cajaRecepcion.id, importe: 5000 }), { status: 400 });
  const adminEnLaCaja = { ...admin, sesion: { boca_id: e.recepcion.id, caja_id: e.cajaRecepcion.id, turno_id: null } };
  await assert.rejects(post(adminEnLaCaja, "/caja/apertura/declarar", { importe: 5000 }), { status: 403, codigo: "SIN_TURNO" });
  await assert.rejects(post(mica, "/caja/apertura/declarar", { importe: -1 }), { status: 400 });

  const declarada = await post(mica, "/caja/apertura/declarar", { importe: 5000, observacion: "Me lo dio Adrián" });
  assert.deepEqual([declarada.coincide, declarada.importe], [true, 5000]);
  let estado = await get(mica, "/caja/estado");
  assert.deepEqual([estado.apertura.importe, estado.apertura.verificacion, estado.puede_declarar_apertura, estado.cambio_inicial], [5000, "CORRECTO", false, 5000]);
  await assert.rejects(post(mica, "/caja/apertura/declarar", { importe: 8000 }), { status: 409, codigo: "APERTURA_VIGENTE" });

  // Más cambio durante el turno: sólo suma, con el detalle de quién se lo dio.
  await assert.rejects(post(mica, "/caja/ingreso", { importe: 2000 }), { status: 400 });
  for (const importe of [0, -500]) await assert.rejects(post(mica, "/caja/ingreso", { importe, observaciones: "Prueba" }), { status: 400 });
  const recibido = await post(mica, "/caja/ingreso", { importe: 2000, observaciones: "Cambio que trajo Federico" });
  assert.equal(recibido.saldo, undefined);
  const movimiento = await db.get("SELECT concepto, tipo, importe, turno_id, usuario_nombre, observaciones FROM predio_caja_movimiento WHERE id = ?", [recibido.id]);
  assert.deepEqual({ ...movimiento }, { concepto: "INGRESO_DINERO", tipo: "INGRESO", importe: 2000, turno_id: mica.sesion.turno_id, usuario_nombre: "Mica", observaciones: "Cambio que trajo Federico" });
  estado = await get(admin, "/caja/estado", { caja_id: e.cajaRecepcion.id });
  assert.deepEqual([estado.resumen.saldo_esperado, estado.resumen.efectivo.cambio], [7000, 7000]);

  // Retirar dinero sigue siendo de Administración o Supervisión.
  const retiro = { caja_id: e.cajaRecepcion.id, concepto: "RETIRO_DINERO", tipo: "EGRESO", importe: 1000, observaciones: "Retiro" };
  await assert.rejects(post(mica, "/caja/ajuste", retiro), { status: 403 });
  await post(admin, "/caja/ajuste", retiro);
  assert.equal((await get(admin, "/caja/estado", { caja_id: e.cajaRecepcion.id })).resumen.saldo_esperado, 6000);
  // Nadie carga dinero en una caja que no está atendiendo.
  const nacho = await e.turnoDe(e.cajaProveeduria, "Nacho");
  await assert.rejects(post({ ...nacho, sesion: { ...nacho.sesion, caja_id: e.cajaRecepcion.id } }, "/caja/ingreso", { importe: 100, observaciones: "Prueba" }), { status: 403, codigo: "SIN_TURNO" });
  await assert.rejects(post(admin, "/caja/ingreso", { importe: 100, observaciones: "Prueba" }), { status: 400 });
});

test("en todas las cajas de Miramar el cajero termina su turno y sólo el cierre de gestión deja la caja en cero", async t => {
  const e = await escenario(t);
  const { db, admin, post, get } = e;
  const cajas = await db.all("SELECT id, boca_id FROM predio_caja WHERE activo=1");
  assert.ok(cajas.length > 1);
  for (const caja of cajas) {
    const cajero = await e.turnoDe(caja, "Ana");
    await post(cajero, "/caja/apertura/declarar", { importe: 100 * caja.id });
    const previa = await get(cajero, "/caja/cierre/previa");
    assert.deepEqual([previa.puede_cerrar, previa.puede_terminar_turno, previa.sin_arrastre], [false, true, true]);
    await assert.rejects(post(cajero, "/caja/cierre", { efectivo_contado: 100 * caja.id }), { status: 403, codigo: "CIERRE_GESTION" });
    await post(cajero, "/caja/fin-turno", { turno_id: previa.turno.id, revision: previa.revision });
  }
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_turno WHERE estado='ABIERTO'")).n, 0);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 24 * 3600000 });
  for (const caja of cajas) {
    const previa = await get(admin, "/caja/cierre/previa", { caja_id: caja.id });
    assert.equal(previa.resumen.saldo_esperado, 100 * caja.id);
    const contado = { caja_id: caja.id, efectivo_contado: 100 * caja.id };
    await assert.rejects(post(admin, "/caja/cierre", { ...contado, queda_en_caja: 1 }), { codigo: "CIERRE_SIN_ARRASTRE" });
    const cierre = await post(admin, "/caja/cierre", contado);
    assert.deepEqual([cierre.retiro, cierre.queda, cierre.diferencia], [100 * caja.id, 0, 0]);
    const siguiente = await get(await e.turnoDe(caja, "Beto"), "/caja/estado");
    assert.deepEqual([siguiente.puede_declarar_apertura, siguiente.cambio_inicial], [true, 0]);
  }
});

test("en Proveeduría el relevo conserva las ventas y el cambio hasta que Supervisión cierra y retira todo", async t => {
  const e = await escenario(t);
  const { db, admin, post, get, proveeduria, cajaProveeduria } = e;
  const puesto = { boca_id: proveeduria.id, caja_id: cajaProveeduria.id };
  await e.crearCajero("mica", [proveeduria]);
  const sesionMica = await e.ingresar("mica");
  const turno = (await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto)).puesto.turno_id;
  const mica = await e.actor(sesionMica.token);
  await post(mica, "/caja/apertura/declarar", { importe: 3000 });
  const p = await e.producto({ nombre: "Agua", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 3, boca_stock_id: proveeduria.id });
  const vender = (actor, forma_pago) => post(actor, "/ventas", { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago });
  await vender(mica, "EFECTIVO");
  await vender(mica, "QR");
  await assert.rejects(post(mica, "/caja/cierre", { efectivo_contado: 4000 }), { status: 403, codigo: "CIERRE_GESTION" });

  // Administración puede tomar una caja en uso. No retira dinero ni vuelve a cargar el cambio.
  const sesionAdmin = await e.ingresar("admin");
  const gestor = await e.actor(sesionAdmin.token);
  await assert.rejects(post(gestor, "/sesion/puesto", puesto), { codigo: "CAJA_OCUPADA", turno_anterior_id: turno, contar: false, continua: true });
  const r = await post(gestor, "/sesion/puesto", { ...puesto, relevo: true, turno_anterior_id: turno });
  assert.deepEqual([r.relevo.continua, r.relevo.cierre_id, r.relevo.contado], [true, undefined, undefined]);
  assert.equal((await e.actor(sesionMica.token)).sesion.turno_id, null);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_cierre")).n, 0);
  const relevo = await e.actor(sesionAdmin.token);
  const estado = await get(relevo, "/caja/estado");
  assert.deepEqual([estado.puede_declarar_apertura, estado.cambio_inicial, estado.resumen.saldo_esperado], [false, 3000, 4000]);
  await vender(relevo, "QR");
  const supervisor = { ...admin, usuario: { id: 45, nombre: "Supervisión", rol: "SUPERVISOR", bocas: [proveeduria.id] } };
  const previa = await get(supervisor, "/caja/cierre/previa", puesto);
  assert.deepEqual([previa.puede_cerrar, previa.sin_arrastre, previa.resumen.ventas_cantidad, previa.resumen.ventas_total], [true, true, 3, 3000]);
  const contado = { caja_id: puesto.caja_id, efectivo_contado: 4000, revision: previa.revision };
  await assert.rejects(post(supervisor, "/caja/cierre", { ...contado, queda_en_caja: 3000 }), { codigo: "CIERRE_SIN_ARRASTRE" });
  const cierre = await post(supervisor, "/caja/cierre", contado);
  assert.deepEqual([cierre.retiro, cierre.queda, cierre.diferencia], [4000, 0, 0]);
  const hoja = await get(admin, "/caja/cierres/" + cierre.id + "/ventas");
  assert.deepEqual(hoja.por_forma, [{ forma: "EFECTIVO", total: 1000 }, { forma: "QR", total: 2000 }]);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_caja_movimiento WHERE cierre_id IS NULL")).n, 0);
  await post(await e.actor(sesionMica.token), "/sesion/puesto", puesto);
  const siguiente = await get(await e.actor(sesionMica.token), "/caja/estado");
  assert.deepEqual([siguiente.apertura, siguiente.puede_declarar_apertura, siguiente.cambio_inicial, siguiente.resumen.ventas_cantidad], [null, true, 0, 0]);
  const nuevo = (await get(admin, "/caja/estado", puesto)).resumen;
  assert.deepEqual([nuevo.saldo_esperado, nuevo.ventas_total, nuevo.ventas_por_forma], [0, 0, []]);
});

test("en el Parador declarar menos cambio del que quedó en caja avisa a Administración sin restar dinero", async (t) => {
  const e = await escenario(t, "PARADOR");
  const { db, admin, post, get } = e;
  // La caja quedó con $3.000 del cierre de ayer.
  await post(admin, "/caja/apertura", { caja_id: e.cajaRecepcion.id, importe: 3000, fecha: U.sumarDias(U.hoy(), -1) });
  await post(admin, "/caja/cierre", { caja_id: e.cajaRecepcion.id, efectivo_contado: 3000, queda_en_caja: 3000 });
  const mica = await e.turnoDe(e.cajaRecepcion, "Mica");
  assert.equal((await get(mica, "/caja/estado")).cambio_inicial, 3000);
  const declarada = await post(mica, "/caja/apertura/declarar", { importe: 1000 });
  assert.deepEqual([declarada.coincide, declarada.importe], [false, 3000]);
  const estado = await get(mica, "/caja/estado");
  assert.deepEqual([estado.apertura.verificacion, estado.cambio_inicial], ["NO_COINCIDE", 3000]);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_caja_movimiento WHERE turno_id = ?", [mica.sesion.turno_id])).n, 0, "no se asentó ningún egreso");
  const auditada = await db.get("SELECT detalle FROM predio_auditoria WHERE accion = 'Cambio inicial declarado NO coincide' ORDER BY id DESC LIMIT 1");
  assert.deepEqual([JSON.parse(auditada.detalle).declarado, JSON.parse(auditada.detalle).asentado], [1000, 3000]);

  // Horas después Administración cierra la caja y entra Beto. Si declara más, sólo se agrega
  // la diferencia. (Las aperturas y los cierres se ordenan con precisión de segundos.)
  const temprano = U.fechaHora(new Date(Date.now() - 4 * 3600 * 1000));
  await db.run("UPDATE predio_apertura SET fecha_creacion = ?, fecha_modificacion = ? WHERE caja_id = ? AND fecha = ?", [temprano, temprano, e.cajaRecepcion.id, U.hoy()]);
  await post(admin, "/caja/cierre", { caja_id: e.cajaRecepcion.id, efectivo_contado: 3000, queda_en_caja: 3000 });
  const beto = await e.turnoDe(e.cajaRecepcion, "Beto");
  const mas = await post(beto, "/caja/apertura/declarar", { importe: 4500 });
  assert.deepEqual([mas.coincide, mas.importe], [true, 4500]);
  assert.equal((await get(beto, "/caja/estado")).cambio_inicial, 4500);
  const agregado = await db.get("SELECT concepto, tipo, importe FROM predio_caja_movimiento WHERE turno_id = ?", [beto.sesion.turno_id]);
  assert.deepEqual({ ...agregado }, { concepto: "SALDO_APERTURA", tipo: "INGRESO", importe: 1500 });
});

test("despachar un material de uso interno lo deja recibido sin esperar al destino", async (t) => {
  const e = await escenario(t);
  const { db, admin, post } = e;
  const almacen = await N.bocaAlmacen(db, admin);
  const lavandina = await e.producto({ nombre: "Lavandina", destino: "USO_INTERNO", precio_venta_manual: 0, cantidad_almacen: 10 });
  const gaseosa = await e.producto({ nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 1000, cantidad_almacen: 10 });
  const pedir = (id, extra = {}) => post(admin, "/solicitudes", { boca_origen_id: almacen.id, boca_destino_id: e.recepcion.id, lineas: [{ producto_id: id, cantidad: 4 }], ...extra });

  const interno = await pedir(lavandina.id);
  const despacho = await post(admin, `/solicitudes/${interno.ids[0]}/despachar`, { cantidad: 4 });
  assert.equal(despacho.recibida, true);
  assert.match(despacho.mensaje, /uso interno, ya quedó recibido/);
  const solicitud = await db.get("SELECT estado, usuario_recepcion FROM predio_solicitud WHERE id = ?", [interno.ids[0]]);
  assert.deepEqual({ ...solicitud }, { estado: "RECIBIDA", usuario_recepcion: "Admin" });
  assert.deepEqual([await N.stockActual(db, admin, almacen.id, lavandina.id), await e.stock(e.recepcion, lavandina.id)], [6, 4]);
  await assert.rejects(post(admin, `/solicitudes/${interno.ids[0]}/recibir`), { status: 409 });

  // Con «dar de baja automáticamente», además se consume en el destino.
  const consumo = await pedir(lavandina.id, { baja_automatica: true });
  await post(admin, `/solicitudes/${consumo.ids[0]}/despachar`, { cantidad: 4 });
  assert.deepEqual([await N.stockActual(db, admin, almacen.id, lavandina.id), await e.stock(e.recepcion, lavandina.id)], [2, 4]);

  // Lo que se vende sigue esperando que el destino confirme.
  const venta = await pedir(gaseosa.id);
  const comun = await post(admin, `/solicitudes/${venta.ids[0]}/despachar`, { cantidad: 4 });
  assert.equal(comun.recibida, false);
  assert.equal((await db.get("SELECT estado FROM predio_solicitud WHERE id = ?", [venta.ids[0]])).estado, "DESPACHADA");
  assert.equal(await e.stock(e.recepcion, gaseosa.id), 0);
});

test("el stock inicial de un producto nuevo puede quedar en cualquier boca activa", async (t) => {
  const e = await escenario(t);
  const { db, admin, put } = e;
  const almacen = await N.bocaAlmacen(db, admin);
  const comun = await e.producto({ nombre: "Hielo", destino: "VENTA_DIRECTA", precio_venta_manual: 500, cantidad_almacen: 7 });
  assert.deepEqual([await N.stockActual(db, admin, almacen.id, comun.id), await e.stock(e.recepcion, comun.id)], [7, 0], "sin elegir boca, va a la proveeduría");
  const directo = await e.producto({ nombre: "Leña", destino: "VENTA_DIRECTA", precio_venta_manual: 800, cantidad_almacen: 5, boca_stock_id: e.recepcion.id });
  assert.deepEqual([await N.stockActual(db, admin, almacen.id, directo.id), await e.stock(e.recepcion, directo.id)], [0, 5]);
  const movimiento = await db.get("SELECT boca_id, tipo, cantidad FROM predio_movimiento WHERE producto_id = ?", [directo.id]);
  assert.deepEqual({ ...movimiento }, { boca_id: e.recepcion.id, tipo: "ALTA_INICIAL", cantidad: 5 });
  await put(admin, `/bocas/${e.proveeduria.id}`, { activo: false });
  await assert.rejects(e.producto({ nombre: "Carbón", destino: "VENTA_DIRECTA", precio_venta_manual: 900, cantidad_almacen: 5, boca_stock_id: e.proveeduria.id }), /boca activa/);
  await assert.rejects(e.producto({ nombre: "Carbón", destino: "VENTA_DIRECTA", precio_venta_manual: 900, cantidad_almacen: 5, boca_stock_id: 99999 }), { status: 404 });
  // Sin cantidad inicial, la boca elegida no importa.
  await e.producto({ nombre: "Carbón", destino: "VENTA_DIRECTA", precio_venta_manual: 900, boca_stock_id: 99999 });
});

test("la hoja de Confitería incluye los turnos de la jornada y respeta ambos cortes de gestión", async t => {
  const e = await escenario(t);
  const { db, admin, post, get, put } = e;
  const caja = await db.get("SELECT c.* FROM predio_caja c JOIN predio_boca b ON b.id=c.boca_id WHERE b.nombre='Confitería'");
  await put(admin, "/bocas/" + caja.boca_id, { opciones: { dividir: true } });
  const p = await e.producto({ nombre: "Café", destino: "VENTA_DIRECTA", precio_venta_manual: 500, cantidad_almacen: 8, boca_stock_id: caja.boca_id });
  const venta = { items: [{ producto_id: p.id, cantidad: 1 }], forma_pago: "QR" };
  const cerrar = efectivo_contado => post(admin, "/caja/cierre", { caja_id: caja.id, efectivo_contado });
  await post(await e.turnoDe(caja, "Luz"), "/ventas", venta);
  await cerrar(0);
  const uno = await e.turnoDe(caja, "Ana");
  const mixta = await post(uno, "/ventas", { ...venta, forma_pago: "MIXTO",
    pagos: [{ forma: "QR", importe: 365.55 }, { forma: "EFECTIVO", importe: 134.45 }] });
  const anulada = await post(uno, "/ventas", venta);
  await post(admin, "/ventas/" + anulada.id + "/anular", { motivo: "Duplicado" });
  const turno = await cerrar(134.45);
  // Simular un cierre de cajero anterior a la actualización de Miramar.
  await db.run("UPDATE predio_cierre SET autorizacion='CAJERO' WHERE id=?", [turno.id]);
  const dos = await e.turnoDe(caja, "María");
  const debito = await post(dos, "/ventas", { ...venta, forma_pago: "TARJETA_DEBITO" });
  const cierre = await cerrar(0);
  await post(await e.turnoDe(caja, "Juan"), "/ventas", venta);
  await db.run("UPDATE predio_venta SET fecha=(SELECT fecha FROM predio_cierre WHERE id=?)", [cierre.id]);

  const ruta = "/caja/cierres/" + cierre.id + "/ventas";
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [caja.boca_id] } };
  const lista = await get(supervisor, ruta);
  assert.equal(lista.cierre.boca, "Confitería");
  assert.deepEqual(lista.cierre.cierres, [turno.id, cierre.id]);
  assert.deepEqual(lista.ventas.map(v => v.id), [mixta.id, anulada.id, debito.id]);
  assert.equal(lista.ventas[1].anulada, true);
  assert.deepEqual([lista.confirmadas, lista.total], [2, 1000]);
  assert.deepEqual(Object.fromEntries(lista.por_forma.map(p => [p.forma, p.total])), { QR: 365.55, EFECTIVO: 134.45, TARJETA_DEBITO: 500 });
  assert.deepEqual(await get(admin, ruta), lista);
  await assert.rejects(get(admin, "/caja/ventas-recepcion", { cierre_id: cierre.id }), { status: 403 });
  for (const actor of [uno, { ...admin, usuario: { rol: "SUPERVISOR", bocas: [e.recepcion.id] } }, { ...admin, codigoPredio: "PARADOR" }]) {
    await assert.rejects(get(actor, ruta), { status: 403 });
  }
  await db.run("UPDATE predio_cierre SET ventas_total=ventas_total+1 WHERE id=?", [turno.id]);
  await assert.rejects(get(admin, ruta), /no coincide con los totales/);
  for (const estado of ["ANULADO", "PENDIENTE"]) {
    await db.run("UPDATE predio_cierre SET estado=? WHERE id=?", [estado, cierre.id]);
    await assert.rejects(get(admin, ruta), /anulado|completá el cierre/);
  }
});
