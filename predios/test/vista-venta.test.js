"use strict";

// «Vender» abierto desde el sistema general: Administración y Supervisión ven cualquier caja
// tal como la ve quien cobra (productos, precios, stock, alquileres y saldos), sin trabajar en
// ella. Las consultas reciben un puesto de sólo lectura; ninguna escritura lo recibe.

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", ip: "10.0.0.1", usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx((tx) => sembrarPredio(tx, admin, "MIRAMAR"));
  const bocaDe = (nombre) => db.get("SELECT * FROM predio_boca WHERE nombre = ?", [nombre]);
  const cajasDe = (boca) => db.all("SELECT * FROM predio_caja WHERE boca_id = ? ORDER BY id", [boca.id]);
  const recepcion = await bocaDe("Recepción");
  const proveeduria = await bocaDe("Proveeduría");
  const comedor = await bocaDe("Comedor");
  const [cajaRecepcion] = await cajasDe(recepcion);
  // El escenario de vista entre dos cajas necesita habilitar la segunda explícitamente.
  assert.equal((await cajasDe(proveeduria)).length, 1);
  await N.insertar(db, admin, "predio_caja", { boca_id: proveeduria.id, nombre: "Caja 2", activo: 1 });
  const [cajaProveeduria, cajaProveeduria2] = await cajasDe(proveeduria);
  const [cajaComedor] = await cajasDe(comedor);
  const pedir = (actor, metodo, ruta, query = {}, body = {}) => api.ejecutar({ ...actor, body, query }, metodo, ruta);
  // Así llega una consulta desde el sistema general: sin puesto y sobre la réplica.
  const central = (usuario) => ({ db, pid: 1, codigoPredio: "MIRAMAR", modo: "central", origen: "REMOTO", ip: "200.0.0.1", servicios: {}, usuario, sesion: {} });
  const adminGeneral = central({ id: null, usuario: "dni20111222", nombre: "Marta (sistema general)", rol: "ADMIN", bocas: [], es_admin_general: true });
  const supervisor = central({ id: 40, usuario: "supervisor", nombre: "Supervisión", rol: "SUPERVISOR", bocas: [proveeduria.id] });
  // Quien cobra en el camping, con su turno abierto.
  async function cajero(caja, nombre, id) {
    const turno = await N.insertar(db, admin, "predio_turno", { caja_id: caja.id, boca_id: caja.boca_id, usuario_id: id, usuario_nombre: nombre, inicio: U.fechaHora(), estado: "ABIERTO" });
    return { ...admin, ip: "10.0.0.2", usuario: { id, rol: "CAJERO", nombre, bocas: [caja.boca_id] }, sesion: { boca_id: caja.boca_id, caja_id: caja.id, turno_id: turno } };
  }
  const producto = (datos) => pedir(admin, "POST", "/productos", {}, datos);
  return { db, admin, adminGeneral, supervisor, central, pedir, cajero, producto, recepcion, proveeduria, comedor,
    cajaRecepcion, cajaProveeduria, cajaProveeduria2, cajaComedor };
}

test("la lista de cajas para mirar trae las bocas con caja, lo que cobra cada una y quién la atiende", async (t) => {
  const e = await escenario(t);
  await e.cajero(e.cajaRecepcion, "Adrián", 21);
  await N.actualizar(e.db, e.admin, "predio_caja", e.cajaComedor.id, { imprimir_comanda: 1 });
  // Un turno que ya cerró no cuenta como alguien atendiendo la caja.
  await N.insertar(e.db, e.admin, "predio_turno", { caja_id: e.cajaComedor.id, boca_id: e.comedor.id, usuario_id: 23, usuario_nombre: "Federico",
    inicio: "2026-12-09 08:00:00", fin: "2026-12-09 16:00:00", estado: "CERRADO" });

  const bocas = await e.pedir(e.adminGeneral, "GET", "/ventas/puestos");
  assert.deepEqual(bocas.map((b) => b.boca), ["Comedor", "Confitería", "Eventos", "Proveeduría", "Recepción"], "sólo las bocas que tienen cajas");
  const porNombre = Object.fromEntries(bocas.map((b) => [b.boca, b]));
  assert.deepEqual(porNombre["Recepción"].opciones, { transferencia: true, dividir: true, alquileres: true, recepcion: true, compuestos_sin_stock: true });
  assert.deepEqual(porNombre["Proveeduría"].opciones, { transferencia: false, dividir: false, alquileres: false, orden_compra: true, compuestos_sin_stock: true });
  assert.equal(porNombre["Comedor"].opciones.orden_compra, true);
  assert.deepEqual(porNombre["Proveeduría"].cajas.map((c) => c.caja), ["Caja 1", "Caja 2"]);
  const recepcion = porNombre["Recepción"].cajas[0];
  assert.equal(recepcion.caja_id, e.cajaRecepcion.id);
  assert.equal(recepcion.ocupante, "Adrián");
  assert.ok(recepcion.ocupada_desde);
  assert.deepEqual(porNombre["Comedor"].cajas[0], { caja_id: e.cajaComedor.id, caja: "Caja 1", imprimir_comanda: true, ocupante: null, ocupada_desde: null });

  // Una caja o una boca dadas de baja no se ofrecen.
  await N.actualizar(e.db, e.admin, "predio_caja", e.cajaProveeduria2.id, { activo: 0 });
  await N.actualizar(e.db, e.admin, "predio_boca", e.comedor.id, { activo: 0 });
  const vigentes = await e.pedir(e.adminGeneral, "GET", "/ventas/puestos");
  assert.deepEqual(vigentes.map((b) => [b.boca, b.cajas.length]), [["Confitería", 1], ["Eventos", 1], ["Proveeduría", 1], ["Recepción", 1]]);

  // Supervisión ve sólo sus bocas; quien cobra no usa esta lista.
  assert.deepEqual((await e.pedir(e.supervisor, "GET", "/ventas/puestos")).map((b) => b.boca), ["Proveeduría"]);
  assert.deepEqual(await e.pedir(e.central({ id: 41, rol: "SUPERVISOR", nombre: "Sin bocas", bocas: [] }), "GET", "/ventas/puestos"), []);
  await assert.rejects(e.pedir(await e.cajero(e.cajaProveeduria, "Nacho", 22), "GET", "/ventas/puestos"), { status: 403 });
  await assert.rejects(e.pedir(e.central({ id: 42, rol: "SEGURIDAD", nombre: "Portería", bocas: [] }), "GET", "/ventas/puestos"), { status: 403 });
});

test("desde el sistema general se ve en cada caja lo mismo que ve quien cobra", async (t) => {
  const e = await escenario(t);
  const gaseosa = await e.producto({ nombre: "Gaseosa cola", codigo: "7790001000012", destino: "VENTA_DIRECTA", precio_venta_manual: 1500, cantidad_almacen: 6, boca_stock_id: e.proveeduria.id });
  const hielo = await e.producto({ nombre: "Hielo", destino: "VENTA_DIRECTA", precio_venta_manual: 900, cantidad_almacen: 3, boca_stock_id: e.recepcion.id });
  const cabana = await e.producto({ nombre: "Cabaña para 4", destino: "ALQUILER", precio_venta_manual: 30000, cantidad_almacen: 2, boca_stock_id: e.recepcion.id });
  await e.producto({ nombre: "Gaseosa sin precio", destino: "VENTA_DIRECTA", cantidad_almacen: 4, boca_stock_id: e.proveeduria.id });
  const nacho = await e.cajero(e.cajaProveeduria, "Nacho", 22);
  const mica = await e.cajero(e.cajaRecepcion, "Mica", 23);
  await e.pedir(mica, "POST", "/ventas", {}, { cliente: { dni: "30111222", nombre: "Ana Pérez" }, items: [{ producto_id: cabana.id, cantidad: 1, dias: 2 }], forma_pago: "EFECTIVO" });
  const huesped = await N.insertar(e.db, e.admin, "predio_huesped", { reserva_id: 315, dni: "30111222", legajo: "L-77", nombre: "Ana Pérez", entrada: U.hoy(), saldo: 5000, afiliado: 1, titular: 1 });

  const vista = (actor, caja, ruta, query = {}) => e.pedir(actor, "GET", ruta, { ...query, vista_caja: String(caja.id) });
  const sinCostos = (filas) => filas.map(({ ultimo_costo, precio_compra, margen, ...resto }) => resto);

  // Buscador de la venta: mismos productos, precios y stock que en la caja.
  const enProveeduria = await vista(e.adminGeneral, e.cajaProveeduria, "/productos/buscar", { venta: "1", q: "gaseosa", boca_id: String(e.proveeduria.id) });
  assert.deepEqual(enProveeduria.map((p) => [p.id, p.precio_venta, p.stock_boca]), [[gaseosa.id, 1500, 6]], "sólo lo que tiene precio y stock en esa boca");
  assert.deepEqual(sinCostos(enProveeduria), sinCostos(await e.pedir(nacho, "GET", "/productos/buscar", { venta: "1", q: "gaseosa" })));
  const enRecepcion = await vista(e.adminGeneral, e.cajaRecepcion, "/productos/buscar", { venta: "1" });
  assert.deepEqual(enRecepcion.map((p) => [p.nombre, p.por_dia || false]), [["Cabaña para 4", true], ["Hielo", false]]);
  assert.deepEqual(sinCostos(enRecepcion), sinCostos(await e.pedir(mica, "GET", "/productos/buscar", { venta: "1" })));
  // El código de barras leído trae el producto exacto, como en el mostrador.
  const escaneado = await vista(e.adminGeneral, e.cajaProveeduria, "/productos/buscar", { venta: "1", q: "7790001000012" });
  assert.deepEqual(escaneado.map((p) => [p.id, p.exacto]), [[gaseosa.id, true]]);
  // La segunda caja de la boca muestra lo mismo: el stock es de la boca.
  assert.deepEqual(await vista(e.adminGeneral, e.cajaProveeduria2, "/productos/buscar", { venta: "1", q: "gaseosa" }), enProveeduria);

  const plato = await e.producto({ nombre: "Milanesa con papas", destino: "VENTA_COMPUESTA", precio_venta_manual: 10000, cantidad_almacen: 1, boca_stock_id: e.comedor.id });
  await e.producto({ nombre: "Milanesa de nalga", destino: "VENTA_COMPUESTA", precio_venta_manual: 12000, cantidad_almacen: 1 });
  const buscarPlato = caja => vista(e.adminGeneral, caja, "/productos/buscar", { venta: "1", q: "milanesa" });
  assert.deepEqual((await buscarPlato(e.cajaComedor)).map(p => p.id), [plato.id]);
  assert.deepEqual(await buscarPlato(e.cajaProveeduria), []);
  assert.deepEqual(await buscarPlato(e.cajaRecepcion), []);

  // Panel de alquileres por día de Recepción, con lo que queda libre hoy.
  const alquileres = await vista(e.adminGeneral, e.cajaRecepcion, "/ventas/alquileres");
  assert.deepEqual(alquileres, await e.pedir(mica, "GET", "/ventas/alquileres"));
  assert.deepEqual(alquileres.productos.map((p) => [p.id, p.existentes, p.ocupados, p.libres]), [[cabana.id, 2, 1, 1]]);
  assert.deepEqual(await vista(e.adminGeneral, e.cajaProveeduria, "/ventas/alquileres"), { habilitado: false, fecha: U.hoy(), productos: [] });

  // Huéspedes presentes para cobrar con saldo.
  const saldos = await vista(e.adminGeneral, e.cajaRecepcion, "/saldos/presentes", { q: "30.111.222" });
  assert.deepEqual(saldos.map((h) => [h.id, h.nombre, h.saldo, h.exacto]), [[huesped, "Ana Pérez", 5000, true]]);
  assert.deepEqual(saldos, await e.pedir(mica, "GET", "/saldos/presentes", { q: "30.111.222" }));

  // Mirar no deja rastro: ni ventas, ni turnos, ni movimientos nuevos.
  assert.equal((await e.db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 1);
  assert.equal((await e.db.get("SELECT COUNT(*) AS n FROM predio_turno")).n, 2);
  assert.equal(hielo.id > 0, true);
});

test("sin elegir caja, a distancia, esas consultas siguen cerradas como antes", async (t) => {
  const e = await escenario(t);
  for (const actor of [e.adminGeneral, e.supervisor]) {
    await assert.rejects(e.pedir(actor, "GET", "/productos/buscar", { venta: "1" }), { status: 409, codigo: "SIN_PUESTO" });
    await assert.rejects(e.pedir(actor, "GET", "/ventas/alquileres"), { status: 409, message: "Esta operación se hace desde el camping" });
    await assert.rejects(e.pedir(actor, "GET", "/saldos/presentes", { q: "30111222" }), { status: 409, message: "Esta operación se hace desde el camping" });
  }
  // El buscador general (stock, compras) no cambia: sin `venta` no necesita caja.
  assert.deepEqual(await e.pedir(e.adminGeneral, "GET", "/productos/buscar", { q: "nada" }), []);
});

test("la vista respeta las bocas de Supervisión y sólo acepta cajas vigentes", async (t) => {
  const e = await escenario(t);
  await e.producto({ nombre: "Gaseosa cola", destino: "VENTA_DIRECTA", precio_venta_manual: 1500, cantidad_almacen: 6, boca_stock_id: e.proveeduria.id });
  const vista = (actor, cajaId, ruta = "/productos/buscar", query = { venta: "1" }) => e.pedir(actor, "GET", ruta, { ...query, vista_caja: String(cajaId) });

  assert.equal((await vista(e.supervisor, e.cajaProveeduria.id)).length, 1, "su boca");
  await assert.rejects(vista(e.supervisor, e.cajaRecepcion.id), { status: 403, message: "No tenés asignada la boca de esa caja" });
  await assert.rejects(vista(e.supervisor, e.cajaRecepcion.id, "/saldos/presentes", { q: "30111222" }), { status: 403 });
  await assert.rejects(vista(e.supervisor, e.cajaRecepcion.id, "/ventas/alquileres", {}), { status: 403 });
  // La boca pedida tiene que ser la de la caja que se mira.
  await assert.rejects(vista(e.adminGeneral, e.cajaProveeduria.id, "/productos/buscar", { venta: "1", boca_id: String(e.recepcion.id) }), { status: 403 });

  for (const invalida of ["0", "-3", "abc", "1.5", ""]) {
    await assert.rejects(vista(e.adminGeneral, invalida), { status: 400 }, `caja «${invalida}»`);
  }
  await assert.rejects(vista(e.adminGeneral, 99999), { status: 409, codigo: "CAJA_NO_DISPONIBLE" });
  await N.actualizar(e.db, e.admin, "predio_caja", e.cajaProveeduria2.id, { activo: 0 });
  await assert.rejects(vista(e.adminGeneral, e.cajaProveeduria2.id), { status: 409, codigo: "CAJA_NO_DISPONIBLE" });
  await N.actualizar(e.db, e.admin, "predio_boca", e.proveeduria.id, { activo: 0 });
  await assert.rejects(vista(e.adminGeneral, e.cajaProveeduria.id), { status: 409, codigo: "CAJA_NO_DISPONIBLE" });

  // Sólo Administración y Supervisión miran cajas a distancia.
  for (const rol of ["CAJERO", "SEGURIDAD"]) {
    await assert.rejects(vista(e.central({ id: 50, rol, nombre: rol, bocas: [e.recepcion.id] }), e.cajaRecepcion.id), { status: 403 }, rol);
  }
});

test("a distancia, el saldo de los huéspedes lo ve sólo quien gestiona reservas y estadías", async (t) => {
  const e = await escenario(t);
  const huesped = await N.insertar(e.db, e.admin, "predio_huesped", { reserva_id: 315, dni: "30111222", legajo: "L-77", nombre: "Ana Pérez", entrada: U.hoy(), saldo: 5000, afiliado: 1, titular: 1 });
  const caja = { vista_caja: String(e.cajaProveeduria.id) };
  const saldos = (actor, q = "30111222") => e.pedir(actor, "GET", "/saldos/presentes", { q, ...caja });
  const SIN_PERMISO = { status: 403, message: "Para ver el saldo de un huésped desde Mi AJB hace falta el permiso de reservas y estadías." };

  // Supervisión de la boca, sin ese permiso: ni con el DNI completo ni tanteando por el comienzo.
  for (const q of ["30111222", "3", "L"]) await assert.rejects(saldos(e.supervisor, q), SIN_PERMISO, q);
  // Con el permiso ya ve a los huéspedes en «Reservas y estadías»: acá también. Y Administración.
  for (const permiso of [true, 1]) {
    const conReservas = e.central({ ...e.supervisor.usuario, gestionar_reservas: permiso });
    assert.deepEqual((await saldos(conReservas)).map((h) => [h.id, h.saldo]), [[huesped, 5000]]);
  }
  assert.deepEqual((await saldos(e.adminGeneral)).map((h) => h.id), [huesped]);
  // El resto de la vista no depende de ese permiso.
  assert.deepEqual(await e.pedir(e.supervisor, "GET", "/ventas/alquileres", caja), { habilitado: false, fecha: U.hoy(), productos: [] });
  assert.deepEqual(await e.pedir(e.supervisor, "GET", "/productos/buscar", { venta: "1", ...caja }), []);
  // En el camping, quien cobra sigue buscando al huésped para cobrarle con su saldo.
  const nacho = await e.cajero(e.cajaProveeduria, "Nacho", 22);
  assert.deepEqual((await e.pedir(nacho, "GET", "/saldos/presentes", { q: "30111222" })).map((h) => h.id), [huesped]);
  assert.deepEqual((await e.pedir(nacho, "GET", "/saldos/presentes", { q: "30111222", ...caja })).map((h) => h.id), [huesped]);
});

test("mirar una caja nunca habilita cobrar ni escribir a distancia", async (t) => {
  const e = await escenario(t);
  const gaseosa = await e.producto({ nombre: "Gaseosa cola", codigo: "7790001000012", destino: "VENTA_DIRECTA", precio_venta_manual: 1500, cantidad_almacen: 6, boca_stock_id: e.proveeduria.id });
  const vista = { vista_caja: String(e.cajaProveeduria.id) };
  const venta = { items: [{ producto_id: gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" };
  for (const actor of [e.adminGeneral, e.supervisor]) {
    for (const [ruta, cuerpo] of [["/ventas", venta], ["/ventas/avisar-sin-stock", { producto_id: gaseosa.id, cantidad: 9, confirmar: true }],
      ["/ventas/ver-caja", {}], ["/caja/ingreso", { importe: 1000 }], ["/conteos/cierre", {}], ["/sesion/puesto", { boca_id: e.proveeduria.id, caja_id: e.cajaProveeduria.id }]]) {
      await assert.rejects(e.pedir(actor, "POST", ruta, vista, cuerpo), { status: 409, message: "Esta operación se hace desde el camping" }, ruta);
    }
    // Las consultas que no son de la vista tampoco se abren con el parámetro.
    await assert.rejects(e.pedir(actor, "GET", "/productos/consultar-codigo", { ...vista, codigo: "7790001000012" }), { status: 409, message: "Esta operación se hace desde el camping" });
    await assert.rejects(e.pedir(actor, "GET", "/sesion", vista), { status: 409 });
  }
  assert.equal((await e.db.get("SELECT COUNT(*) AS n FROM predio_venta")).n, 0);
  assert.equal(await N.stockActual(e.db, e.admin, e.proveeduria.id, gaseosa.id), 6);
  assert.equal((await e.db.get("SELECT COUNT(*) AS n FROM predio_turno")).n, 0);

  // Las rutas marcadas para la vista son consultas, nunca escrituras.
  const marcadas = api.RUTAS.filter((r) => r.vistaRemota);
  assert.deepEqual(marcadas.map((r) => `${r.m} ${r.p}`).sort(), ["GET /productos/buscar", "GET /saldos/presentes", "GET /ventas/alquileres"]);
  assert.ok(marcadas.every((r) => !r.escritura));
  assert.equal(api.pideVista({ m: "POST", p: "/ventas", vistaRemota: true }, vista), false);
  assert.equal(api.pideVista({ m: "GET", p: "/x", vistaRemota: true, escritura: true }, vista), false);
  assert.equal(api.pideVista({ m: "GET", p: "/x" }, vista), false);
  assert.equal(api.pideVista({ m: "GET", p: "/x", vistaRemota: true }, {}), false);
});

test("en el camping el parámetro de la vista no cambia nada: manda la caja en la que se trabaja", async (t) => {
  const e = await escenario(t);
  const gaseosa = await e.producto({ nombre: "Gaseosa cola", destino: "VENTA_DIRECTA", precio_venta_manual: 1500, cantidad_almacen: 6, boca_stock_id: e.proveeduria.id });
  const hielo = await e.producto({ nombre: "Hielo", destino: "VENTA_DIRECTA", precio_venta_manual: 900, cantidad_almacen: 3, boca_stock_id: e.recepcion.id });
  const nacho = await e.cajero(e.cajaProveeduria, "Nacho", 22);
  const otraCaja = { vista_caja: String(e.cajaRecepcion.id) };

  // Quien cobra en Proveeduría no pasa a ver Recepción por pedirlo.
  assert.deepEqual((await e.pedir(nacho, "GET", "/productos/buscar", { venta: "1", ...otraCaja })).map((p) => p.id), [gaseosa.id]);
  assert.deepEqual(await e.pedir(nacho, "GET", "/ventas/alquileres", otraCaja), { habilitado: false, fecha: U.hoy(), productos: [] });
  // Sin caja elegida sigue pidiendo elegirla, también a Administración.
  for (const ruta of ["/ventas/alquileres", "/saldos/presentes"]) {
    await assert.rejects(e.pedir(e.admin, "GET", ruta, { q: "30111222", ...otraCaja }), { status: 409, codigo: "SIN_PUESTO" }, ruta);
  }
  await assert.rejects(e.pedir(e.admin, "GET", "/productos/buscar", { venta: "1", ...otraCaja }), { status: 409, codigo: "SIN_PUESTO" });
  // Y la venta del mostrador sigue igual.
  const venta = await e.pedir(nacho, "POST", "/ventas", otraCaja, { items: [{ producto_id: gaseosa.id, cantidad: 2 }], forma_pago: "EFECTIVO" });
  assert.equal(venta.total, 3000);
  assert.equal((await e.db.get("SELECT caja_id FROM predio_venta WHERE id = ?", [venta.id])).caja_id, e.cajaProveeduria.id);
  assert.equal(await N.stockActual(e.db, e.admin, e.proveeduria.id, gaseosa.id), 4);
  assert.equal(await N.stockActual(e.db, e.admin, e.recepcion.id, hielo.id), 3);
});
