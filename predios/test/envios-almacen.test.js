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
  const verEnvio = (usuario, id) => api.ejecutar({ ...ctx, usuario }, "GET", "/envios/" + id);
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
  return { db, ctx, admin, supervisor, boca, envio, post, verEnvio, lista, saldo };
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
  assert.deepEqual(await acceso(inicio.token), { id, rol: "CAJERO", bocas: [1, 2], gestionar_reservas: false, puede_anular_ticket: false, puede_enviar_mercaderia: false });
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

test("un envío sin saldo no registra la entrega ni sugiere cobrar un plato no recibido", async t => {
  const { db, ctx, supervisor, envio, post, saldo } = await escenario(t);
  const producto_id = await db.tx(tx => N.insertar(tx, ctx, "predio_producto", {
    nombre: "Ravioles", destino: "VENTA_COMPUESTA", precio_venta: 12000, activo: 1
  }));
  const pedido = { ...envio, lineas: [{ producto_id, cantidad: 1 }], confirmar_sin_stock: true };
  for (const boca_destino_id of [2, 5, 8]) {
    await assert.rejects(post(supervisor, "/envios", { ...pedido, boca_destino_id }), e => {
      assert.equal(e.codigo, "SIN_STOCK");
      assert.match(e.message, /Stock insuficiente/);
      assert.doesNotMatch(e.message, /sin enviarlo|Vender/);
      return true;
    });
  }
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud")).n, 0);
  assert.equal(await saldo(1, producto_id), 0);
  assert.equal(await saldo(2, producto_id), 0);
});

test("sólo la recepción confirmada incorpora el producto a las cajas de su destino", async t => {
  const { db, ctx, admin, boca, envio, post, saldo, verEnvio } = await escenario(t);
  const producto_id = 2;
  await db.run("UPDATE predio_producto SET precio_venta=5000, codigo='7790011' WHERE id=?", [producto_id]);
  const caja = async boca_id => {
    const { id } = await db.get("SELECT id FROM predio_caja WHERE boca_id=? LIMIT 1", [boca_id]);
    return { ...ctx, usuario: { ...boca, bocas: [2, 3] }, sesion: { boca_id, caja_id: id } };
  };
  const comedor = await caja(2), confiteria = await caja(3);
  const confirmarCatalogo = async (puesto, esperado) => {
    for (const query of [{ venta: "1" }, { contexto: "aviso" }]) {
      const lista = await api.ejecutar({ ...puesto, query: { ...query, q: "Queso" } }, "GET", "/productos/buscar");
      assert.deepEqual(lista.map(p => p.id), esperado ? [producto_id] : []);
    }
    const lectura = await api.ejecutar({ ...puesto, query: { codigo: "7790011" } }, "GET", "/productos/consultar-codigo");
    assert.equal(lectura.estado, esperado ? "DISPONIBLE" : "NO_ENCONTRADO");
    assert.equal(lectura.producto?.id ?? null, esperado ? producto_id : null);
  };
  const pedido = { ...envio, lineas: [{ producto_id, cantidad: 1 }] };
  const { ids } = await post(admin, "/solicitudes", pedido);
  await confirmarCatalogo(comedor, false);
  const ruta = "/solicitudes/" + ids[0];
  await post(admin, ruta + "/despachar", {});
  await confirmarCatalogo(comedor, false);
  const { lineas } = await verEnvio(admin, ids[0]);
  await post(admin, "/envios/" + ids[0] + "/cancelar", { confirmar: true, motivo: "Envío equivocado", lineas });
  await confirmarCatalogo(comedor, false);
  const envioReal = await post(admin, "/envios", { ...pedido, baja_automatica: true });
  await confirmarCatalogo(comedor, false);
  await post(boca, "/solicitudes/" + envioReal.ids[0] + "/recibir", {});
  assert.equal(await saldo(2, producto_id), 0);
  await confirmarCatalogo(comedor, true);
  await confirmarCatalogo(confiteria, false);
  await post(admin, "/traspasos", { ...pedido, boca_destino_id: 3 });
  await confirmarCatalogo(confiteria, true);
});

test("un envío descuenta sólo Almacén y cada renglón lo recibe una sola vez el destino", async t => {
  const { db, supervisor, boca, envio, post, lista, saldo } = await escenario(t);
  const r = await post(supervisor, "/envios", { ...envio, directo: true });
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

test("el origen cancela todo el envío una sola vez, repone stock y deja motivo, movimientos y auditoría", async t => {
  const { db, admin, supervisor, boca, envio, post, verEnvio, lista, saldo } = await escenario(t);
  const { ids, lote } = await post(admin, "/envios", { ...envio, baja_automatica: true });
  const { lineas } = await verEnvio(supervisor, ids[1]);
  assert.deepEqual(lineas.map(l => [l.id, l.lote, l.baja_automatica]), ids.map(id => [id, lote, 1]));
  const motivo = "Se eligió otra boca";
  const cancelar = (usuario, extra) => post(usuario, "/envios/" + ids[1] + "/cancelar", { lineas, confirmar: true, motivo, ...extra });
  await assert.rejects(cancelar({ ...supervisor, bocas: [2] }), { status: 403 });
  await assert.rejects(cancelar({ ...boca, bocas: [1, 2] }), { status: 403 });
  await assert.rejects(cancelar(supervisor, { motivo: "  " }), { status: 400 });
  await assert.rejects(cancelar(supervisor, { confirmar: false }), { status: 400 });
  await assert.rejects(cancelar(supervisor, { lineas: lineas.slice(0, 1) }), { status: 409 });
  await db.run(`CREATE TRIGGER error_reintegro BEFORE INSERT ON predio_movimiento
    WHEN NEW.tipo='ANULACION_ENVIO' AND NEW.producto_id=2 BEGIN SELECT RAISE(ABORT,'Fallo al devolver'); END`);
  await assert.rejects(cancelar(supervisor), /Fallo al devolver/);
  assert.equal((await verEnvio(admin, lote)).lineas.length, 2);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2)]), [7, 9.675]);
  await db.run("DROP TRIGGER error_reintegro");
  assert.deepEqual((await cancelar(supervisor)).ids, ids);
  await assert.rejects(cancelar(admin), { status: 409 });
  await assert.rejects(post(admin, "/envios/" + lote + "/recibir", { confirmar: true, lineas }), { status: 409 });
  await assert.rejects(post(boca, "/solicitudes/" + ids[1] + "/recibir", {}), { status: 409 });
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2), saldo(2, 1), saldo(2, 2)]), [10, 10, 0, 0]);
  const anuladas = await lista(supervisor, { f_estado: "ANULADA" });
  assert.equal(anuladas.total, 2);
  assert.ok(anuladas.filas.every(f => f.fecha_anulacion && f.usuario_anulacion === supervisor.nombre && f.motivo_anulacion === motivo && !f.fecha_recepcion));
  const reintegros = await db.all("SELECT * FROM predio_movimiento WHERE tipo='ANULACION_ENVIO' ORDER BY id");
  assert.deepEqual(reintegros.map(m => [m.boca_id, m.referencia_id, m.cantidad, m.usuario_id]), [[1, ids[0], 3, supervisor.id], [1, ids[1], 0.325, supervisor.id]]);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja")).n, 0);
  const auditoria = await db.all("SELECT * FROM predio_auditoria WHERE accion='Envío cancelado' ORDER BY id");
  assert.deepEqual(auditoria.map(a => [a.entidad_id, a.usuario_id, JSON.parse(a.detalle).motivo]), ids.map(id => [id, supervisor.id, motivo]));
});

test("recibir envío usa todos los renglones revisados de ese lote y consume sólo los marcados al llegar", async t => {
  const { db, ctx, admin, supervisor, boca, envio, post, verEnvio, saldo } = await escenario(t);
  const destino = { ...supervisor, id: 93, bocas: [2] };
  await db.tx(tx => N.moverStock(tx, ctx, { bocaId: 2, productoId: 2, cantidad: -0.125, tipo: "VENTA" }));
  const { ids, lote } = await post(supervisor, "/envios", { ...envio, lineas: [
    { producto_id: 1, cantidad: 2 }, { producto_id: 2, cantidad: 0.325, baja_automatica: true },
  ] });
  const otro = await post(supervisor, "/envios", envio);
  const { lineas } = await verEnvio(destino, ids[1]);
  assert.deepEqual(lineas.map(f => [f.id, f.producto, f.cantidad, f.baja_automatica]), [[ids[0], "Agua", 2, 0], [ids[1], "Queso", 0.325, 1]]);
  assert.deepEqual(await Promise.all([saldo(2, 1), saldo(2, 2)]), [0, -0.125]);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja")).n, 0);
  const recibir = (usuario, extra) => post(usuario, "/envios/" + lote + "/recibir", { lineas, confirmar: true, ...extra });
  await assert.rejects(verEnvio({ ...supervisor, bocas: [3] }, ids[0]), { status: 403 });
  await assert.rejects(verEnvio(boca, lote), { status: 403 });
  await assert.rejects(api.ejecutar({ ...ctx, usuario: destino, codigoPredio: "PARADOR" }, "GET", "/envios/" + lote), { status: 403 });
  await assert.rejects(recibir(boca), { status: 403 });
  await assert.rejects(recibir(supervisor), { status: 403 });
  await assert.rejects(recibir(destino, { confirmar: false }), { status: 400 });
  await assert.rejects(recibir(destino, { lineas: [lineas[1], lineas[1]] }), { status: 400 });
  for (const cambio of [{ id: otro.ids[1] }, { cantidad: 2 }, { producto: "Otro" }, { unidad: "U" }, { boca_destino_id: 3 }, { baja_automatica: 0 }]) {
    await assert.rejects(recibir(destino, { lineas: [lineas[0], { ...lineas[1], ...cambio }] }), { status: 409 });
  }
  assert.deepEqual((await recibir(destino)).ids, ids);
  await assert.rejects(recibir(admin), { status: 409 });
  assert.deepEqual(await Promise.all([saldo(2, 1), saldo(2, 2)]), [2, -0.125]);
  const bajas = await db.all("SELECT * FROM predio_baja");
  assert.deepEqual(bajas.map(b => [b.solicitud_id, b.cantidad, b.motivo, b.usuario_id]), [[ids[1], 0.325, "CONSUMO_DESTINO", destino.id]]);
  assert.deepEqual((await verEnvio(admin, otro.lote)).lineas.map(f => f.id), otro.ids);
});

test("una recepción parcial invalida la revisión previa y sólo se puede cancelar lo que sigue en camino", async t => {
  const { admin, supervisor, boca, envio, post, verEnvio, saldo } = await escenario(t);
  const { ids, lote } = await post(supervisor, "/envios", envio);
  const ruta = "/envios/" + lote;
  const previa = await verEnvio(admin, lote);
  const cancelar = ({ lineas }) => post(admin, ruta + "/cancelar", { confirmar: true, motivo: "Sobrante", lineas });
  await post(boca, "/solicitudes/" + ids[0] + "/recibir", {});
  await assert.rejects(cancelar(previa), { status: 409 });
  await assert.rejects(post(admin, ruta + "/recibir", { confirmar: true, lineas: previa.lineas }), { status: 409 });
  assert.deepEqual((await cancelar(await verEnvio(admin, ids[1]))).ids, [ids[1]]);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2), saldo(2, 1), saldo(2, 2)]), [7, 10, 3, 0]);
});

test("recibir por lote no adelanta pedidos sin despachar ni mezcla solicitudes antiguas sin lote", async t => {
  const { db, admin, envio, post, verEnvio, saldo } = await escenario(t);
  const { ids, lote } = await post(admin, "/solicitudes", envio);
  await assert.rejects(verEnvio(admin, lote), { status: 409 });
  await post(admin, "/solicitudes/" + ids[0] + "/despachar", {});
  const previa = await verEnvio(admin, lote);
  assert.deepEqual(previa.lineas.map(f => f.id), [ids[0]]);
  await post(admin, "/solicitudes/" + ids[1] + "/despachar", {});
  const recibir = ({ lineas }) => post(admin, "/envios/" + lote + "/recibir", { confirmar: true, lineas });
  await assert.rejects(recibir(previa), { status: 409 });
  await db.run("UPDATE predio_solicitud SET lote=NULL");
  assert.deepEqual((await recibir(await verEnvio(admin, lote))).ids, [ids[0]]);
  assert.deepEqual(await Promise.all([saldo(2, 1), saldo(2, 2)]), [3, 0]);
  assert.equal((await verEnvio(admin, ids[1])).lote, ids[1]);
});

test("el mismo insumo para stock y para consumo se controla junto al salir y separado al llegar", async t => {
  const { db, ctx, admin, supervisor, envio, post, saldo } = await escenario(t);
  const responsable = { ...supervisor, bocas: [1, 2] };
  const porcion = await post(admin, "/productos", { nombre: "Vaso de agua", destino: "VENTA_COMPUESTA",
    precio_venta_manual: 1500, receta: { insumo_id: 1, rendimiento: 10 } });
  const pedido = { ...envio, baja_automatica: true, lineas: [
    { producto_id: porcion.id, cantidad: 5, porciones: true },
    { producto_id: 1, cantidad: 10, baja_automatica: false },
  ] };
  await assert.rejects(post(supervisor, "/envios", pedido), { codigo: "SIN_STOCK" });
  await assert.rejects(post(responsable, "/traspasos", pedido), { codigo: "STOCK_INSUFICIENTE" });
  assert.equal(await saldo(1, 1), 10);
  await db.tx(tx => N.moverStock(tx, ctx, { bocaId: 2, productoId: 1, cantidad: -0.125, tipo: "VENTA" }));
  pedido.lineas[1].cantidad = 3;
  const { ids } = await post(responsable, "/traspasos", pedido);
  const filas = await db.all("SELECT * FROM predio_solicitud ORDER BY id");
  assert.deepEqual(filas.map(s => [s.id, s.producto_id, s.cantidad, s.baja_automatica, s.estado]),
    [[ids[0], 1, 0.5, 1, "RECIBIDA"], [ids[1], 1, 3, 0, "RECIBIDA"]]);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1)]), [6.5, 2.875]);
});

test("la boca recibe juntos los renglones revisados, con una entrada y una auditoría por solicitud", async t => {
  const { db, supervisor, boca, envio, post, lista, saldo } = await escenario(t);
  const primero = await post(supervisor, "/envios", envio);
  const despues = await post(supervisor, "/envios", { ...envio, lineas: [{ producto_id: 1, cantidad: 1 }] });
  const pendientes = async () => (await lista(boca, { tarea: "recibir", f_estado: "DESPACHADA" })).filas;
  const lineas = (await pendientes()).filter(f => primero.ids.includes(f.id));
  const cuerpo = { boca_destino_id: 2, confirmar: true, lineas };
  const recibir = () => post(boca, "/solicitudes/recibir", cuerpo);
  assert.deepEqual((await recibir()).ids, primero.ids);
  await assert.rejects(recibir(), { status: 409 });
  await assert.rejects(post(boca, "/solicitudes/" + primero.ids[0] + "/recibir", {}), { status: 409 });
  assert.deepEqual((await pendientes()).map(f => f.id), despues.ids);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2), saldo(2, 1), saldo(2, 2)]), [6, 9.675, 3, 0.325]);
  const entradas = await db.all("SELECT referencia_id, usuario_id FROM predio_movimiento WHERE tipo='TRASPASO_ENTRADA' ORDER BY id");
  assert.deepEqual(entradas.map(f => [f.referencia_id, f.usuario_id]), primero.ids.map(id => [id, boca.id]));
  const auditoria = await db.all("SELECT entidad_id, usuario_id FROM predio_auditoria WHERE accion='Recepción de solicitud' ORDER BY id");
  assert.deepEqual(auditoria.map(f => [f.entidad_id, f.usuario_id]), primero.ids.map(id => [id, boca.id]));
});

test("no se mezclan destinos ni se reciben filas duplicadas, distintas o ya recibidas por otra caja", async t => {
  const { admin, supervisor, boca, envio, post, lista, saldo } = await escenario(t);
  const r = await post(supervisor, "/envios", envio);
  await post(supervisor, "/envios", { ...envio, boca_destino_id: 3 });
  const { filas } = await lista(admin, { tarea: "recibir", f_estado: "DESPACHADA" });
  const propias = filas.filter(f => f.boca_destino_id === 2);
  const confirmar = (usuario, lineas, extra = {}) => post(usuario, "/solicitudes/recibir", { boca_destino_id: 2, confirmar: true, lineas, ...extra });
  await assert.rejects(confirmar(supervisor, propias), { status: 403 });
  await assert.rejects(confirmar(boca, filas), { status: 403 });
  await assert.rejects(confirmar(admin, filas), { status: 400 });
  await assert.rejects(confirmar(boca, propias, { confirmar: false }), { status: 400 });
  await assert.rejects(confirmar(boca, []), { status: 400 });
  await assert.rejects(confirmar(boca, propias.concat(propias)), { status: 400 });
  for (const cambio of [{ cantidad: 0.32 }, { producto_id: 1 }, { unidad: null }, { baja_automatica: 1 }]) {
    await assert.rejects(confirmar(boca, [{ ...propias[0], ...cambio }, propias[1]]), { status: 409 });
  }
  assert.deepEqual(await Promise.all([saldo(2, 1), saldo(2, 2), saldo(3, 1)]), [0, 0, 0]);
  await post(boca, "/solicitudes/" + r.ids[1] + "/recibir", {});
  await assert.rejects(confirmar(boca, propias), { status: 409 });
  assert.deepEqual(await Promise.all([saldo(2, 1), saldo(2, 2)]), [0, 0.325]);
});

test("si falla una baja automática se revierte la recepción entera y se puede volver a intentar", async t => {
  const { db, ctx, admin, supervisor, boca, envio, post, lista, saldo } = await escenario(t);
  // El saldo negativo sólo está habilitado para compuestos y sus insumos.
  await db.run("UPDATE predio_producto SET destino='VENTA_DIRECTA' WHERE id=2");
  const pedido = await post(admin, "/solicitudes", { ...envio, baja_automatica: true });
  for (const id of pedido.ids) await post(supervisor, "/solicitudes/" + id + "/despachar", {});
  const pendientes = () => lista(boca, { tarea: "recibir", f_estado: "DESPACHADA" });
  const lineas = (await pendientes()).filas;
  const recibir = () => post(boca, "/solicitudes/recibir", { boca_destino_id: 2, confirmar: true, lineas });
  const ajustar = cantidad => db.tx(tx => N.moverStock(tx, ctx, { bocaId: 2, productoId: 2, cantidad, tipo: "AJUSTE" }));
  await ajustar(-1);
  await assert.rejects(recibir(), { codigo: "SIN_STOCK" });
  assert.equal((await pendientes()).total, 2);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento WHERE tipo='TRASPASO_ENTRADA'")).n, 0);
  await ajustar(1);
  await recibir();
  assert.equal((await pendientes()).total, 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja")).n, 2);
  assert.deepEqual(await Promise.all([saldo(2, 1), saldo(2, 2)]), [0, 0]);
});

test("el permiso de envío es individual, se revoca en la misma sesión y no habilita caja ni traspasos", async t => {
  const { admin, ctx, post, envio, saldo, boca } = await escenario(t);
  const base = { rol: "CAJERO", nombre: "Encargado de compras", bocas: [1] };
  const datos = { ...base, usuario: "deposito" };
  const { id } = await post(admin, "/usuarios", { ...datos, password: "Ensayo-34-deposito" });
  const { id: otra } = await post(admin, "/usuarios", { ...base, usuario: "otra", password: "Ensayo-34-otra" });
  const { token } = await post(null, "/login", { usuario: datos.usuario, password: "Ensayo-34-deposito" });
  const operar = async (metodo, ruta, body) => api.ejecutar({ ...ctx, ...await autenticar(ctx, token), body }, metodo, ruta);
  await operar("POST", "/sesion/clave", { actual: "Ensayo-34-deposito", nueva: "Cambiada-56-asd" });
  const guardar = cambios => api.ejecutar({ ...ctx, body: { ...datos, ...cambios } }, "PUT", "/usuarios/" + id);
  const acceso = async () => (await operar("GET", "/avisos")).acceso;
  await api.ejecutar({ ...ctx, body: { ...base, usuario: "otra", rol: "SUPERVISOR" } }, "PUT", "/usuarios/" + otra);
  assert.equal((await acceso()).puede_enviar_mercaderia, false);
  await assert.rejects(operar("POST", "/envios", { ...envio, puede_enviar_mercaderia: true }), { status: 403 });
  await assert.rejects(operar("PUT", "/usuarios/" + id, { ...datos, puede_enviar_mercaderia: true }), { status: 403 });
  await assert.rejects(guardar({ bocas: [2], puede_enviar_mercaderia: true }), /Almacén/);
  await guardar({ puede_enviar_mercaderia: true });
  const verFicha = async () => (await api.ejecutar(ctx, "GET", "/usuarios/" + id)).usuario.puede_enviar_mercaderia;
  assert.equal(await verFicha(), true);
  assert.equal((await N.leerConfig(ctx.db, ctx))["usuario.envio." + id], undefined);
  assert.deepEqual(await acceso(), { id, rol: "CAJERO", bocas: [1], gestionar_reservas: false, puede_anular_ticket: false, puede_enviar_mercaderia: true });
  assert.equal((await operar("GET", "/sesion")).usuario.puede_enviar_mercaderia, true);
  await assert.rejects(operar("POST", "/caja/cierre", { caja_id: 1, efectivo_contado: 0 }), { status: 403 });
  for (const ruta of ["/traspasos", "/caja/cierres/1/anular", "/altas", "/bajas", "/solicitudes"]) {
    await assert.rejects(operar("POST", ruta, envio), { status: 403 }, ruta);
  }
  await assert.rejects(operar("GET", "/listados/usuarios"), { status: 403 });
  await assert.rejects(operar("POST", "/envios", { ...envio, boca_origen_id: 5 }), { status: 403 });
  await assert.rejects(operar("POST", "/envios", { ...envio, lineas: [{ producto_id: 1, cantidad: 20 }] }), /insuficiente/);
  const { ids } = await operar("POST", "/envios", { ...envio, directo: true, baja_automatica: true });
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1)]), [7, 0]);
  const recibir = "/solicitudes/" + ids[0] + "/recibir";
  await assert.rejects(operar("POST", recibir, {}), { status: 403 });
  await post(boca, recibir, {});
  assert.equal(await saldo(2, 1), 3);
  await guardar({});
  assert.equal((await acceso()).puede_enviar_mercaderia, true);
  await guardar({ puede_enviar_mercaderia: false });
  assert.equal(await verFicha(), false);
  await api.ejecutar({ ...ctx, body: { ["usuario.envio." + id]: "1" } }, "PUT", "/config");
  await assert.rejects(post({ id, rol: "CAJERO", bocas: [1], puede_enviar_mercaderia: true }, "/envios", envio), { status: 403 });
  await assert.rejects(operar("POST", "/envios", envio), { status: 403 });
  await guardar({ puede_enviar_mercaderia: true });
  await guardar({ bocas: [2] });
  await guardar({});
  assert.equal((await acceso()).puede_enviar_mercaderia, false);
  await guardar({ puede_enviar_mercaderia: true });
  await guardar({ rol: "SUPERVISOR" });
  await guardar({});
  assert.equal((await acceso()).puede_enviar_mercaderia, false);
});

test("la habilitación de mantenimiento requiere firma, equipo, revisión y solo cambia el permiso", async t => {
  const { db, admin, post } = await escenario(t);
  const firma = require("../lib/firma"), { habilitarEnvioFirmado } = require("../lib/permiso-envio");
  const { id } = await post(admin, "/usuarios", { usuario: "depo", nombre: "Depósito", rol: "CAJERO", bocas: [1], password: "Prueba-depo-65" });
  const claves = firma.generarPar();
  const equipo = { config: { predio_id: 1, clave_publica: claves.publica }, equipoId: "notebook", instancia: "local",
    grupo: { habilitado: true, nodoId: "notebook", escritor: true, miembros: [{ id: "notebook", preferido: true }] },
    consultarQuorum: async () => ({ solo_principal: true, regreso_automatico: false, escritor: "notebook", votantes: ["notebook"] }) };
  const { revision } = await db.get("SELECT MAX(id) revision FROM predio_auditoria WHERE entidad='usuario' AND entidad_id=?", [id]);
  const aplicar = (cambios, contexto = equipo, firmar = true) => db.tx(tx => {
    const contenido = JSON.stringify({ accion: "HABILITAR_ENVIO_ALMACEN", equipo: "notebook", predio_id: 1,
      instancia: "local", comando: 6, usuario_id: id, vence: Date.now() + 30000, revision, ...cambios });
    return habilitarEnvioFirmado(tx, { id: 6, cuerpo: { contenido, firma: firmar && firma.firmar(contenido, claves.privada) } }, contexto);
  });
  await assert.rejects(aplicar({}, equipo, false), { status: 403 });
  for (const cambio of [{ comando: 8 }, { equipo: "otro" }, { instancia: "otra" }, { predio_id: 2 }, { vence: Date.now() - 5 }]) {
    await assert.rejects(aplicar(cambio), { status: 403 });
  }
  await assert.rejects(aplicar({}, { ...equipo, consultarQuorum: async () => ({ solo_principal: false }) }), { status: 409 });
  await assert.rejects(aplicar({ revision: revision + 1 }), { status: 409 });
  const leer = () => db.get("SELECT id,rol,activo,gestionar_reservas,puede_anular_ticket,fecha_modificacion FROM predio_usuario WHERE id=?", [id]);
  const envio = () => require("../lib/permiso-envio").puedeEnviar(db, { pid: 1 }, { id, rol: "CAJERO" });
  const antes = await leer();
  assert.equal(await envio(), false);
  await aplicar({});
  assert.deepEqual(await leer(), antes);
  assert.equal(await envio(), true);
  const fila = await db.get("SELECT id FROM predio_config WHERE predio_id=1 AND clave=?", ["usuario.envio." + id]);
  assert.ok(await db.get("SELECT seq FROM predio_outbox WHERE tabla='predio_config' AND fila_id=?", [fila.id]));
  await assert.rejects(aplicar({}), { status: 409 });
  const ultima = await db.get("SELECT origen,detalle FROM predio_auditoria WHERE entidad='usuario' AND entidad_id=? ORDER BY id DESC LIMIT 1", [id]);
  assert.equal(ultima.origen, "SISTEMA");
  assert.equal(JSON.parse(ultima.detalle).comando, 6);
});

test("Supervisión de Miramar registra bajas en Almacén y en otra boca propia, con saldo, responsable y motivo", async t => {
  const { db, ctx, supervisor, post, saldo } = await escenario(t);
  const responsable = { ...supervisor, bocas: [1, 2] };
  await db.tx(tx => N.moverStock(tx, ctx, { bocaId: 2, productoId: 2, cantidad: 1, tipo: "ALTA_INICIAL" }));
  const { ids } = await post(responsable, "/bajas", { boca_id: 1, producto_id: 1, cantidad: 3, motivo: "ROTURA" });
  const otra = await post(responsable, "/bajas", { boca_id: 2, producto_id: 2, cantidad: 0.325, motivo: "OTROS", observaciones: "Muestra" });
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2), saldo(2, 2)]), [7, 10, 0.675]);
  const bajas = await db.all("SELECT * FROM predio_baja ORDER BY id");
  assert.deepEqual(bajas.map(b => [b.id, b.boca_id, b.producto_id, b.cantidad, b.motivo, b.usuario_id]), [
    [ids[0], 1, 1, 3, "ROTURA", responsable.id], [otra.ids[0], 2, 2, 0.325, "OTROS", responsable.id],
  ]);
  assert.equal(bajas[1].observaciones, "Muestra");
  const movimientos = await db.all("SELECT * FROM predio_movimiento WHERE tipo='BAJA' ORDER BY id");
  assert.deepEqual(movimientos.map(m => [m.referencia_id, m.cantidad, m.saldo, m.usuario_id]), [
    [ids[0], -3, 7, responsable.id], [otra.ids[0], -0.325, 0.675, responsable.id],
  ]);
  const auditorias = await db.all("SELECT usuario_id,detalle FROM predio_auditoria WHERE accion='Baja de stock' ORDER BY id");
  assert.deepEqual(auditorias.map(a => [a.usuario_id, JSON.parse(a.detalle).boca]), [[responsable.id, 1], [responsable.id, 2]]);
  const historial = await api.ejecutar({ ...ctx, usuario: supervisor }, "GET", "/listados/bajas");
  assert.deepEqual(historial.filas.map(f => f.id), ids);
});

test("Supervisión de Miramar suma en Almacén y en otra boca asignada con motivo y responsable", async t => {
  const { db, ctx, supervisor, post, saldo } = await escenario(t);
  const asignado = { ...supervisor, bocas: [2] };
  await post(supervisor, "/altas", { boca_id: 1, producto_id: 1, cantidad: 2, motivo: "RECUENTO" });
  await post(asignado, "/altas", { boca_id: 2, producto_id: 2, cantidad: 0.325, motivo: "OTROS", observaciones: "Devolución" });
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(1, 2), saldo(2, 2)]), [12, 10, 0.325]);
  const movimientos = await db.all("SELECT * FROM predio_movimiento WHERE tipo='ALTA' ORDER BY id");
  assert.deepEqual(movimientos.map(m => [m.boca_id, m.producto_id, m.cantidad, m.saldo, m.motivo, m.usuario_id]), [
    [1, 1, 2, 12, "RECUENTO", supervisor.id], [2, 2, 0.325, 0.325, "OTROS", supervisor.id],
  ]);
  const auditorias = await db.all("SELECT usuario_id,detalle FROM predio_auditoria WHERE accion='Alta de stock' ORDER BY id");
  assert.deepEqual(auditorias.map(a => [a.usuario_id, JSON.parse(a.detalle).boca]), [[supervisor.id, 1], [supervisor.id, 2]]);
  const historial = await api.ejecutar({ ...ctx, usuario: asignado }, "GET", "/listados/altas");
  assert.deepEqual(historial.filas.map(f => f.id), [movimientos[1].id]);
  assert.equal(historial.filas[0].detalle, "Otro ingreso · Devolución");
});

test("los ajustes de Supervisión exigen Miramar, boca asignada y producto activo y la baja exige saldo", async t => {
  const { db, ctx, admin, supervisor, boca, post, saldo } = await escenario(t);
  const baja = { boca_id: 1, producto_id: 1, cantidad: 1, motivo: "ROTURA" };
  const alta = { ...baja, motivo: "DONACION" };
  for (const usuario of [{ ...supervisor, bocas: [2] }, { ...supervisor, bocas: [] },
    { ...boca, bocas: [1], puede_enviar_mercaderia: true }, { rol: "SEGURIDAD", bocas: [1] }]) {
    await assert.rejects(post(usuario, "/bajas", { ...baja, bocas: [1] }), { status: 403 });
    await assert.rejects(post(usuario, "/altas", { ...alta, bocas: [1] }), { status: 403 });
  }
  const parador = (usuario, ruta, body) => api.ejecutar({ ...ctx, codigoPredio: "PARADOR", usuario, body }, "POST", ruta);
  await assert.rejects(parador(supervisor, "/bajas", baja), { status: 403 });
  await assert.rejects(parador(supervisor, "/altas", alta), { status: 403 });
  await assert.rejects(post(supervisor, "/altas", { ...alta, motivo: "OTROS" }), /observación/);
  await assert.rejects(post(supervisor, "/altas", { ...alta, cantidad: -1 }), /cantidad/i);
  await assert.rejects(post(supervisor, "/bajas", { ...baja, motivo: "OTROS" }), /observaciones/);
  await assert.rejects(post(supervisor, "/bajas", { ...baja, cantidad: 11, confirmar_sin_stock: true }), { codigo: "SIN_STOCK" });
  await db.run("UPDATE predio_boca SET activo=0 WHERE id=1");
  await assert.rejects(post(supervisor, "/bajas", baja), { status: 409 });
  await assert.rejects(post(supervisor, "/altas", alta), /boca activa/);
  await db.run("UPDATE predio_boca SET activo=1 WHERE id=1");
  await db.run("UPDATE predio_producto SET activo=0 WHERE id=2");
  await assert.rejects(post(supervisor, "/bajas", { ...baja, lineas: [baja, { producto_id: 2, cantidad: 0.5 }] }), /dado de baja/);
  await assert.rejects(post(supervisor, "/altas", { ...alta, lineas: [alta, { producto_id: 2, cantidad: 0.5 }] }), /producto activo/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento WHERE tipo='ALTA'")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja")).n, 0);
  assert.equal(await saldo(1, 1), 10);
  await parador(admin, "/bajas", baja);
  assert.equal(await saldo(1, 1), 9);
  await parador(admin, "/altas", alta);
  assert.equal(await saldo(1, 1), 10);
});

test("Supervisión de Miramar traspasa entre dos bocas propias y deja la recepción y los movimientos registrados en el acto", async t => {
  const { db, ctx, supervisor, post, saldo } = await escenario(t);
  const responsable = { ...supervisor, bocas: [2, 3] };
  await db.tx(tx => N.moverStock(tx, ctx, { bocaId: 2, productoId: 2, cantidad: 1, tipo: "ALTA_INICIAL" }));
  const pedido = { boca_origen_id: 2, boca_destino_id: 3, lineas: [{ producto_id: 2, cantidad: 0.325 }] };
  const { ids, lote } = await post(responsable, "/traspasos", pedido);
  assert.deepEqual(ids, [lote]);
  const s = await db.get("SELECT * FROM predio_solicitud WHERE id=?", [lote]);
  assert.equal(s.estado, "RECIBIDA");
  assert.ok(s.fecha_despacho && s.fecha_recepcion);
  assert.equal(s.autorizacion, "SUPERVISOR");
  assert.deepEqual([s.usuario_solicitud_id, s.usuario_despacho_id, s.usuario_recepcion_id], Array(3).fill(responsable.id));
  assert.equal(s.baja_automatica, 0);
  await assert.rejects(post(responsable, "/solicitudes/" + lote + "/recibir", {}), { status: 409 });
  assert.deepEqual(await Promise.all([saldo(1, 2), saldo(2, 2), saldo(3, 2)]), [10, 0.675, 0.325]);
  const movimientos = await db.all("SELECT * FROM predio_movimiento WHERE referencia_tipo='solicitud' AND referencia_id=? ORDER BY id", [lote]);
  assert.deepEqual(movimientos.map(m => [m.tipo, m.boca_id, m.cantidad, m.usuario_id]), [
    ["TRASPASO_SALIDA", 2, -0.325, responsable.id],
    ["TRASPASO_ENTRADA", 3, 0.325, responsable.id],
  ]);
  const auditoria = await db.get("SELECT usuario_id, detalle FROM predio_auditoria WHERE accion='Traspaso directo entre bocas' AND entidad_id=?", [lote]);
  assert.equal(auditoria.usuario_id, responsable.id);
  const detalle = JSON.parse(auditoria.detalle);
  assert.deepEqual([detalle.origen, detalle.destino], [2, 3]);
});

test("el traspaso de Supervisión, aun con baja automática, exige Miramar y ambas bocas asignadas", async t => {
  const { db, ctx, admin, supervisor, boca, envio, post, saldo } = await escenario(t);
  const responsable = { ...supervisor, bocas: [1, 2] };
  const conBaja = { ...envio, baja_automatica: true };
  for (const usuario of [supervisor, { ...supervisor, bocas: [2] }, { ...boca, bocas: [1, 2], puede_enviar_mercaderia: true }]) {
    await assert.rejects(post(usuario, "/traspasos", envio), { status: 403 });
  }
  await assert.rejects(api.ejecutar({ ...ctx, codigoPredio: "PARADOR", usuario: responsable, body: envio }, "POST", "/traspasos"), { status: 403 });
  await assert.rejects(post(supervisor, "/traspasos", conBaja), { status: 403 });
  await db.run("UPDATE predio_boca SET activo=0 WHERE id=2");
  await assert.rejects(post(responsable, "/traspasos", envio), /inactiva/);
  await db.run("UPDATE predio_boca SET activo=1 WHERE id=2");
  await db.run("UPDATE predio_producto SET activo=0 WHERE id=2");
  await assert.rejects(post(responsable, "/traspasos", { ...envio, confirmar_fraccionado: true }), /dado de baja/);
  await db.run("UPDATE predio_producto SET activo=1 WHERE id=2");
  const porcion = await post(admin, "/productos", { nombre: "Porción de queso", destino: "VENTA_COMPUESTA",
    precio_venta_manual: 1500, receta: { insumo_id: 2, rendimiento: 10 } });
  await db.run("UPDATE predio_producto SET activo=0 WHERE id=?", [porcion.id]);
  await assert.rejects(post(responsable, "/traspasos", { ...envio, lineas: [
    { producto_id: porcion.id, cantidad: 1, porciones: true },
  ] }), /dado de baja/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento WHERE referencia_tipo='solicitud'")).n, 0);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1)]), [10, 0]);
  await post(admin, "/traspasos", conBaja);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja")).n, 2);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1)]), [7, 0]);
  await post(responsable, "/traspasos", conBaja);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_baja WHERE usuario_id=?", [responsable.id])).n, 2);
  assert.deepEqual(await Promise.all([saldo(1, 1), saldo(2, 1)]), [4, 0]);
});

test("enviar exige autorización del origen, boca habilitada y stock para el lote completo", async t => {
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
