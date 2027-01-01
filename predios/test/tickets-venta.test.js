"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");

const medianoche = Date.parse("2027-01-01T00:00:00-03:00");
const get = (actor, ruta, query = {}) => api.ejecutar({ ...actor, query }, "GET", ruta);
const post = (actor, ruta, body = {}) => api.ejecutar({ ...actor, body }, "POST", ruta);

async function escenario(t) {
  t.mock.timers.enable({ apis: ["Date"], now: medianoche - 1000 });
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL",
    usuario: { id: 1, rol: "ADMIN", nombre: "Admin" }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, admin, "MIRAMAR"));
  const prov = await db.get("SELECT id FROM predio_boca WHERE nombre = ?", ["Proveeduría"]);
  await N.insertar(db, admin, "predio_caja", { boca_id: prov.id, nombre: "Otra caja", activo: 1 });
  const producto = await post(admin, "/productos", { nombre: "Agua", destino: "VENTA_DIRECTA", precio_venta_manual: 100 });
  const cajas = await db.all(`SELECT c.id, c.boca_id, b.nombre FROM predio_caja c
    JOIN predio_boca b ON b.predio_id=c.predio_id AND b.id=c.boca_id ORDER BY c.id`);
  const puestos = {};
  for (const c of cajas) {
    const usuario = { id: c.id + 10, rol: "CAJERO", nombre: "Cajero " + c.id, bocas: [c.boca_id] };
    const sesion = { boca_id: c.boca_id, caja_id: c.id };
    sesion.turno_id = await N.insertar(db, admin, "predio_turno", {
      ...sesion, usuario_id: usuario.id, usuario_nombre: usuario.nombre, estado: "ABIERTO", inicio: U.fechaHora(),
    });
    await N.moverStock(db, admin, { productoId: producto.id, bocaId: c.boca_id, cantidad: 60, tipo: "AJUSTE" });
    (puestos[c.nombre] ||= []).push({ ...admin, usuario, sesion });
  }
  const vender = (actor, datos) => post(actor, "/ventas", { forma_pago: "EFECTIVO",
    items: [{ producto_id: producto.id, cantidad: 1 }], ...datos });
  return { db, admin, vender, producto, comedor: puestos.Comedor[0], confiteria: puestos["Confitería"][0],
    proveeduria: puestos["Proveeduría"], recepcion: puestos["Recepción"][0] };
}

test("a medianoche argentina cada boca de Miramar empieza en 1, sin renumerar lo impreso ni reiniciar cada año", async t => {
  const { admin, db, vender, comedor, confiteria, proveeduria, recepcion } = await escenario(t);
  const viejo = await vender(comedor);
  const antes = await vender(confiteria, { operacion: "antes-del-cambio-1" });
  assert.equal(antes.numero_ticket, 2);
  assert.equal(antes.ticket.venta.fecha, "2026-12-31 23:59:59");
  t.mock.timers.setTime(medianoche);
  const cliente = { nombre: "Ana Pérez", dni: "30111222" };
  const ventas = [
    await vender(confiteria), await vender(proveeduria[0]), await vender(comedor),
    await vender(recepcion, { cliente }), await vender(proveeduria[1]), await vender(confiteria),
  ];
  assert.equal(ventas[0].ticket.venta.fecha, "2027-01-01 00:00:00");
  assert.deepEqual(ventas.map(r => r.id), [3, 4, 5, 6, 7, 8]);
  assert.deepEqual(ventas.map(r => r.numero_ticket), [1, 1, 1, 1, 2, 2]);
  for (const r of [viejo, antes, ...ventas]) {
    assert.equal(r.ticket.venta.id, r.id);
    assert.equal(r.ticket.venta.numero_ticket, r.numero_ticket);
    assert.equal((await get(admin, "/ventas/" + r.id)).venta.numero_ticket, r.numero_ticket);
    const copia = await post(admin, "/ventas/" + r.id + "/impresion");
    assert.equal(copia.venta.numero_ticket, r.numero_ticket);
    assert.equal(copia.venta.boca, r.ticket.venta.boca);
  }
  // Una operación de la versión anterior no incluía numero_ticket en su respuesta.
  await db.run("UPDATE predio_recepcion_recibo SET respuesta=json_remove(respuesta,'$.numero_ticket') WHERE clave LIKE 'venta:%'");
  const repetida = await vender(confiteria, { operacion: "antes-del-cambio-1" });
  assert.deepEqual([repetida.id, repetida.numero_ticket], [antes.id, 2]);
  const hoja = await get(admin, "/caja/ventas-recepcion", { caja_id: recepcion.sesion.caja_id });
  assert.deepEqual(hoja.ventas.map(v => [v.id, v.numero_ticket]), [[6, 1]]);
  const otro = await vender({ ...comedor, codigoPredio: "PARADOR" });
  assert.equal(otro.numero_ticket, otro.id);
  t.mock.timers.setTime(Date.parse("2028-01-01T00:00:00-03:00"));
  assert.equal((await vender(comedor)).numero_ticket, 2);
});

test("si el último comprobante no es íntegro se frena sólo su boca antes de cobrar", async t => {
  const { db, vender, comedor, confiteria } = await escenario(t);
  t.mock.timers.setTime(medianoche);
  await vender(comedor);
  await vender(comedor);
  await db.run("UPDATE predio_recepcion_recibo SET respuesta='1' WHERE clave LIKE 'ticket.%' AND respuesta='2'");
  await assert.rejects(vender(comedor), { status: 409, message: /numeración de tickets/ });
  assert.deepEqual(await db.get("SELECT COUNT(*) AS n FROM predio_venta"), { n: 2 });
  const otra = await vender(confiteria);
  assert.deepEqual([otra.id, otra.numero_ticket], [3, 1]);
});

test("dos cajas comparten serie sin duplicados, aun con reintentos, fallos después de numerar y recuperación de secuencias", async t => {
  const { db, vender, proveeduria: [a, b], comedor } = await escenario(t);
  t.mock.timers.setTime(medianoche);
  const operacion = "cobro-simultaneo-001";
  const [primera, otra, repetida] = await Promise.all([vender(a, { operacion }), vender(b), vender(a, { operacion })]);
  assert.deepEqual(repetida, primera);
  assert.deepEqual([primera.numero_ticket, otra.numero_ticket], [1, 2]);
  await assert.rejects(vender(a, { operacion, forma_pago: "QR" }), { status: 409 });
  // El fallo se produce después de insertar comprobante y venta.
  db.exec("CREATE TRIGGER falla_pago BEFORE INSERT ON predio_venta_pago BEGIN SELECT RAISE(ABORT,'falló el pago'); END");
  await assert.rejects(vender(b), /falló el pago/);
  db.exec("DROP TRIGGER falla_pago");
  const ventas = await Promise.all(Array.from({ length: 14 }, (_, i) => vender(i % 2 ? b : a)));
  assert.deepEqual(ventas.map(v => v.numero_ticket), Array.from({ length: 14 }, (_, i) => i + 3));
  assert.equal((await vender(comedor)).numero_ticket, 1);
  // Al reponer una instantánea desde Mi AJB no se conserva predio_secuencia.
  db.exec("DELETE FROM predio_secuencia");
  assert.equal((await vender(a)).numero_ticket, 17);
  const lote = await db.all(`SELECT r.seq AS recibo, v.seq AS venta FROM predio_outbox r
    JOIN predio_recepcion_recibo tk ON r.tabla='predio_recepcion_recibo' AND r.fila_id=tk.id
    JOIN predio_outbox v ON v.tabla='predio_venta' AND v.fila_id=CAST(SUBSTR(tk.clave,-10) AS INTEGER)
    WHERE tk.clave LIKE 'ticket.%'`);
  assert.equal(lote.length, 18);
  assert.ok(lote.every(f => f.recibo < f.venta));
});

test("lista, CSV y movimientos filtran el ticket exacto por boca, fecha y permisos sin confundirlo con el ID", async t => {
  const { admin, vender, comedor, confiteria } = await escenario(t);
  const historica = await vender(confiteria);
  t.mock.timers.setTime(medianoche);
  const una = await vender(comedor);
  const dos = await vender(confiteria);
  const otras = await Promise.all(Array.from({ length: 10 }, () => vender(confiteria)));
  const filtro = { f_boca: confiteria.sesion.boca_id, f_ticket: "000001", f_desde: "2027-01-01", tam: 5 };
  const lista = (actor, q) => get(actor, "/listados/ventas", q);
  const meta = await get(admin, "/listados/ventas/meta");
  assert.equal(meta.columnas[0].clave, "numero_ticket");
  assert.equal(meta.columnas.some(c => c.clave === "id"), false);
  assert.ok(meta.filtros.some(f => f.clave === "ticket"));
  assert.deepEqual((await lista(admin, { f_ticket: "1" })).filas.map(v => v.id), [dos.id, una.id, historica.id]);
  assert.equal((await lista(admin, { f_ticket: "000" })).total, 0);
  for (const q of ["#000001", "ticket 1", "Ticket N° 1", "Nº 1"]) {
    assert.deepEqual((await lista(admin, { ...filtro, f_ticket: "", q })).filas.map(f => f.id), [dos.id]);
  }
  const vista = await lista({ ...admin, modo: "central" }, filtro);
  assert.equal(vista.total, 1);
  assert.equal(vista.totales.total, 100);
  assert.deepEqual(vista.filas.map(v => [v.id, v.numero_ticket, v.boca]), [[dos.id, 1, "Confitería"]]);
  assert.equal((await lista(comedor, filtro)).total, 0);
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [comedor.sesion.boca_id] } };
  assert.equal((await lista(supervisor, filtro)).total, 0);
  assert.deepEqual((await lista(supervisor, { f_ticket: "1" })).filas.map(f => f.id), [una.id]);
  await assert.rejects(lista(admin, { f_ticket: "1e1" }), { status: 400 });
  const csv = (await lista(admin, { ...filtro, formato: "csv" })).csv;
  assert.match(csv, /Ticket;Fecha;Boca/);
  assert.match(csv, /\n1;[^;]*;Confitería;/);
  assert.doesNotMatch(csv, /Comedor|2026/);
  assert.deepEqual((await get(admin, "/listados/ventas_productos", filtro)).filas.map(f => [f.venta_id, f.numero_ticket]), [[dos.id, 1]]);
  assert.deepEqual((await get(admin, "/listados/movimientos", filtro)).filas.map(f => f.detalle), ["Venta N° 1"]);
  assert.deepEqual((await get(admin, "/listados/caja", filtro)).filas.map(f => [f.venta_id, f.numero_ticket]), [[dos.id, 1]]);
  const ultimas = (await get(admin, "/inicio")).ultimas_ventas;
  assert.equal(ultimas[0].id, otras.at(-1).id);
  assert.equal(ultimas[0].numero_ticket, 11);
});

test("anular por ID conserva el número, el stock y el arqueo de la boca correcta y no recicla el ticket", async t => {
  const { admin, db, producto, vender, comedor, confiteria } = await escenario(t);
  t.mock.timers.setTime(medianoche);
  const otra = await vender(comedor);
  const venta = await vender(confiteria);
  const pedido = await post(confiteria, "/permisos", { tipo: "ANULAR_VENTA", referencia_id: venta.id, detalle: "Prueba" });
  assert.match(pedido.mensaje, /venta N° 1\./);
  const [permiso] = (await get(admin, "/avisos")).permisos;
  assert.deepEqual([permiso.referencia_id, permiso.numero_ticket, permiso.boca], [venta.id, 1, "Confitería"]);
  const res = await post(admin, "/permisos/" + pedido.id + "/resolver", { aprobar: true });
  assert.deepEqual([res.venta_id, res.numero_ticket, res.devolver_efectivo], [venta.id, 1, 100]);
  const [aviso] = (await get(confiteria, "/avisos")).mis_permisos;
  assert.deepEqual([aviso.referencia_id, aviso.numero_ticket, aviso.boca], [venta.id, 1, "Confitería"]);
  assert.equal((await get(admin, "/ventas/" + otra.id)).venta.estado, "CONFIRMADA");
  assert.equal((await get(admin, "/ventas/" + venta.id)).venta.estado, "ANULADA");
  assert.equal(await N.stockActual(db, admin, confiteria.sesion.boca_id, producto.id), 60);
  assert.equal(await N.stockActual(db, admin, comedor.sesion.boca_id, producto.id), 59);
  const qr = await vender(confiteria, { forma_pago: "QR" });
  assert.equal(qr.numero_ticket, 2);
  const caja_id = confiteria.sesion.caja_id;
  const caja = await get(admin, "/listados/caja", { f_caja: caja_id, q: "ticket 1" });
  assert.deepEqual(caja.filas.map(m => m.numero_ticket), [1, 1]);
  const cierre = await post(admin, "/caja/cierre", { caja_id, efectivo_contado: 0, queda_en_caja: 0 });
  const ruta = "/caja/cierres/" + cierre.id;
  const detalle = await get(admin, ruta);
  assert.equal(detalle.anulaciones_efectivo[0].numero_ticket, 1);
  const hoja = await get(admin, ruta + "/ventas");
  assert.deepEqual(hoja.ventas.map(v => [v.id, v.numero_ticket, v.anulada]), [[venta.id, 1, true], [qr.id, 2, false]]);
  assert.deepEqual(hoja.arqueo.movimientos.filter(m => m.venta_id).map(m => m.numero_ticket), [1, 1]);
  assert.deepEqual([hoja.confirmadas, hoja.total], [1, 100]);
});
