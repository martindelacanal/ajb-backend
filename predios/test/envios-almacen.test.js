"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../lib/api");
const N = require("../lib/negocio");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { autenticar } = require("../lib/api/sesion");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { id: 90, rol: "ADMIN", nombre: "Administración" };
  const ctx = { db, pid: 1, modo: "local", codigoPredio: "MIRAMAR", usuario: admin, sesion: {} };
  const supervisor = { id: 91, rol: "SUPERVISOR", nombre: "Depósito", bocas: [1] };
  const boca = { id: 92, rol: "CAJERO", nombre: "Comedor", bocas: [2] };
  const post = (usuario, ruta, body) => api.ejecutar({ ...ctx, usuario, body }, "POST", ruta);
  const lista = (usuario, query) => api.ejecutar({ ...ctx, usuario, query }, "GET", "/listados/solicitudes");
  const saldo = (b, p) => N.stockActual(db, ctx, b, p);
  await db.tx(async tx => {
    await sembrarPredio(tx, ctx, "MIRAMAR");
    for (const p of [{ nombre: "Agua", destino: "VENTA_DIRECTA" }, { nombre: "Queso", destino: "VENTA_COMPUESTA", unidad: "KG" }]) {
      const productoId = await N.insertar(tx, ctx, "predio_producto", { ...p, activo: 1 });
      await N.moverStock(tx, ctx, { bocaId: 1, productoId, cantidad: 10, tipo: "ALTA_INICIAL" });
    }
  });
  const envio = { boca_origen_id: 1, boca_destino_id: 2, observaciones: "Pedido N° 7342",
    lineas: [{ producto_id: 1, cantidad: 2 }, { producto_id: 1, cantidad: 1 }, { producto_id: 2, cantidad: 0.325 }] };
  return { db, ctx, admin, supervisor, boca, envio, post, lista, saldo };
}

test("Administración edita la cuenta existente y al ingresar conserva la contraseña y accede a envíos", async t => {
  const { ctx, admin, post, envio } = await escenario(t);
  const datos = { nombre: "Encargado", usuario: "encargado", rol: "CAJERO", bocas: [1, 2] };
  const { id } = await post(admin, "/usuarios", { ...datos, password: "Acceso-prueba-77" });
  const login = password => post(null, "/login", { usuario: datos.usuario, password });
  const inicio = await login("Acceso-prueba-77");
  const usuario = async token => ({ ...ctx, ...await autenticar(ctx, token) });
  await api.ejecutar({ ...await usuario(inicio.token), body: { actual: "Acceso-prueba-77", nueva: "Otra-prueba-881" } }, "POST", "/sesion/clave");
  const guardar = (rol, bocas) => api.ejecutar({ ...ctx, body: { ...datos, rol, bocas, activo: true } }, "PUT", "/usuarios/" + id);
  const acceso = async token => (await api.ejecutar(await usuario(token), "GET", "/avisos")).acceso;
  assert.deepEqual(await acceso(inicio.token), { id, rol: "CAJERO", bocas: [1, 2], gestionar_reservas: false, puede_anular_ticket: false });
  await guardar("SUPERVISOR", [1, 2]);
  assert.equal((await acceso(inicio.token)).rol, "SUPERVISOR");
  const r = await login("Otra-prueba-881");
  assert.equal(r.usuario.id, id);
  assert.equal(r.usuario.rol, "SUPERVISOR");
  assert.deepEqual(r.usuario.bocas, [1, 2]);
  assert.ok(r.puestos.some(p => p.es_almacen && p.es_origen));
  const enviar = async () => api.ejecutar({ ...await usuario(r.token), body: envio }, "POST", "/envios");
  assert.equal((await enviar()).ids.length, 2);
  await guardar("SUPERVISOR", [2]);
  assert.deepEqual((await acceso(r.token)).bocas, [2]);
  await assert.rejects(enviar(), { status: 403 });
  await guardar("CAJERO", [1, 2]);
  assert.equal((await acceso(r.token)).rol, "CAJERO");
  await assert.rejects(enviar(), { status: 403 });
});

test("Usuario de boca con solo Almacén carga compras y despacha pedidos autorizados sin acceder a Gestión", async t => {
  const { admin, boca, envio, post, lista, saldo } = await escenario(t);
  const almacen = { id: 93, nombre: "Compras", rol: "CAJERO", bocas: [1] };
  const proveedor = await post(admin, "/proveedores", { razon_social: "Distribuidora" });
  const compra = { proveedor_id: proveedor.id, factura: "0001-00000042", fecha_factura: require("../lib/util").hoy(),
    total_factura: 20, items: [{ producto_id: 1, cantidad: 2, precio_unitario: 10 }] };
  await assert.rejects(post(boca, "/compras", compra), { status: 403 });
  await post(almacen, "/compras", compra);
  assert.equal(await saldo(1, 1), 12);
  await assert.rejects(post(almacen, "/envios", envio), { status: 403 });
  const pedido = { ...envio, lineas: [{ producto_id: 1, cantidad: 3 }] };
  await assert.rejects(post(almacen, "/solicitudes", pedido), { codigo: "SIN_AUTORIZACION" });
  const permiso = await post(almacen, "/permisos", { tipo: "SOLICITUD_PRODUCTO" });
  await post(admin, "/permisos/" + permiso.id + "/resolver", { aprobar: true });
  const { ids } = await post(almacen, "/solicitudes", { ...pedido, permiso_id: permiso.id });
  const ruta = "/solicitudes/" + ids[0];
  assert.equal((await lista(almacen, { tarea: "despachar", f_estado: "PENDIENTE" })).total, 1);
  await assert.rejects(post(boca, ruta + "/despachar", {}), { status: 403 });
  await post(almacen, ruta + "/despachar", {});
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1)]), [9, 0]);
  await assert.rejects(post(almacen, ruta + "/recibir", {}), { status: 403 });
  await post(boca, ruta + "/recibir", {});
  assert.equal(await saldo(2, 1), 3);
});

test("un envío descuenta sólo Almacén y cada renglón lo recibe una sola vez el destino", async t => {
  const { db, supervisor, boca, envio, post, lista, saldo } = await escenario(t);
  const r = await post(supervisor, "/envios", { ...envio, baja_automatica: true, directo: true });
  assert.equal(r.ids.length, 2);
  const pendientes = await db.all("SELECT * FROM predio_solicitud ORDER BY id");
  assert.ok(pendientes.every(f => f.estado === "DESPACHADA" && f.lote === r.lote && !f.baja_automatica &&
    f.autorizacion === "SUPERVISOR" && f.usuario_despacho_id === supervisor.id && !f.fecha_recepcion));
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2), saldo(2, 1), saldo(2, 2)]), [7, 9.675, 0, 0]);
  const tarea = { tarea: "recibir", f_estado: "DESPACHADA", q: "7342" };
  assert.equal((await lista(supervisor, tarea)).total, 0);
  assert.equal((await lista(supervisor, {})).total, 2);
  const receptor = await lista(boca, tarea);
  assert.equal(receptor.total, 2);
  assert.ok(receptor.filas.every(f => f.observaciones === envio.observaciones && f.lote === r.lote));
  const ruta = "/solicitudes/" + r.ids[0] + "/recibir";
  await assert.rejects(post(supervisor, ruta, {}), { status: 403 });
  await post(boca, ruta, {});
  await assert.rejects(post(boca, ruta, {}), { status: 409 });
  assert.equal((await lista(boca, tarea)).total, 1);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1), saldo(2, 2)]), [7, 3, 0]);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento WHERE tipo='TRASPASO_ENTRADA'")).n, 1);
});

test("enviar exige supervisión del origen, boca habilitada y stock para el lote completo", async t => {
  const { db, admin, supervisor, boca, envio, post, saldo } = await escenario(t);
  for (const u of [{ ...boca, bocas: [1] }, { ...supervisor, bocas: [2] }, { ...supervisor, rol: "SEGURIDAD" }]) {
    await assert.rejects(post(u, "/envios", envio), { status: 403 });
  }
  await assert.rejects(post(supervisor, "/traspasos", envio), { status: 403 });
  await assert.rejects(post(supervisor, "/solicitudes", envio), { status: 403 });
  await assert.rejects(post({ ...supervisor, bocas: [2, 5] }, "/envios", { ...envio, boca_origen_id: 5 }), { status: 403 });
  await assert.rejects(post(supervisor, "/envios", { ...envio, boca_destino_id: 1 }), /misma/);
  await assert.rejects(post(supervisor, "/envios", { ...envio, confirmar_fraccionado: true,
    lineas: [...envio.lineas, { producto_id: 2, cantidad: 10 }] }), /insuficiente/);
  await db.run("UPDATE predio_producto SET activo=0 WHERE id=2");
  await assert.rejects(post(supervisor, "/envios", envio), /dado de baja/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud")).n, 0);
  assert.equal(await saldo(1, 1), 10);
  await db.run("UPDATE predio_producto SET activo=1 WHERE id=2");
  await post(admin, "/traspasos", envio);
  assert.equal(await saldo(2, 1), 3);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud WHERE estado='RECIBIDA'")).n, 2);
});
