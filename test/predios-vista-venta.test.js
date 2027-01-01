"use strict";

// «Vender» abierto desde Mi AJB: rutas HTTP y SQL reales de la pantalla remota. Sólo se traduce
// la interfaz mysql2 a SQLite, para no depender de una base ni de una instalación productivas.
// Administración general y las cuentas del predio miran cualquier caja; nadie cobra a distancia.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const { once } = require("node:events");
const { crearSqlite, asegurarEsquema } = require("../predios/lib/db-sqlite");
const { sembrarPredio } = require("../predios/lib/semilla");
const N = require("../predios/lib/negocio");
const U = require("../predios/lib/util");
const apiPredio = require("../predios/lib/api");
const SECRET = "predios-vista-venta-fixture-sin-credenciales-reales";
const CLAVE = "clave-fixture";
process.env.JWT_SECRET = SECRET;
let poolActual;
const conexion = require.resolve("../api/connection/connection");
require.cache[conexion] = { id: conexion, filename: conexion, loaded: true, exports: { promise: () => poolActual } };
const A = require("../api/security/predios-acceso");
const { crearRouterApp } = require("../api/routes/predios");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 }); asegurarEsquema(db);
  db.exec(`CREATE TABLE rol(id INTEGER PRIMARY KEY, nombre TEXT);
    CREATE TABLE usuario(id INTEGER PRIMARY KEY, nombre TEXT, apellido TEXT, documento TEXT, habilitado TEXT, auth_revocado_desde TEXT, rol_id INTEGER);
    CREATE TABLE predio(id INTEGER PRIMARY KEY, codigo TEXT, nombre TEXT, activo INTEGER DEFAULT 1, escritor TEXT,
      ultima_conexion TEXT, ultimo_push TEXT, equipo TEXT, version_local TEXT, pendientes_local INTEGER, servicio_codigos TEXT, ultima_escritura_central TEXT);
    CREATE TABLE predio_comando(id INTEGER PRIMARY KEY AUTOINCREMENT, predio_id INTEGER, tipo TEXT, metodo TEXT, ruta TEXT,
      cuerpo TEXT, query TEXT, actor TEXT, descripcion TEXT, creado_por INTEGER, estado TEXT DEFAULT 'PENDIENTE', status INTEGER, resultado TEXT);
    CREATE TABLE predio_evento(id INTEGER PRIMARY KEY AUTOINCREMENT, predio_id INTEGER, tipo TEXT, detalle TEXT, usuario_id INTEGER);
    CREATE TABLE predio_acceso_sesion(id TEXT PRIMARY KEY, predio_id INTEGER, usuario_id INTEGER, refresh_hash TEXT, refresh_anterior_hash TEXT,
      password_version TEXT, creada_en TEXT DEFAULT (datetime('now')), ultimo_uso TEXT, gracia_hasta TEXT, vence_en TEXT, revocado_en TEXT);
    INSERT INTO rol VALUES(1,'admin'),(2,'afiliado');
    INSERT INTO usuario VALUES(7,'Marta','Admin','20111222','Y',NULL,1),(9,'Afiliada','Común','30999888','Y',NULL,2);
    INSERT INTO predio(id,codigo,nombre,escritor) VALUES(1,'MIRAMAR','Camping Miramar','LOCAL');`);
  // Los datos los carga el camping (la notebook es la dueña); el sistema general lee su réplica.
  const local = { db, pid: 1, modo: "local", origen: "LOCAL", ip: "10.0.0.1", usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx((tx) => sembrarPredio(tx, local, "MIRAMAR"));
  const bocaDe = (nombre) => db.get("SELECT * FROM predio_boca WHERE nombre = ?", [nombre]);
  const cajaDe = (boca) => db.get("SELECT * FROM predio_caja WHERE boca_id = ? ORDER BY id LIMIT 1", [boca.id]);
  const recepcion = await bocaDe("Recepción"), proveeduria = await bocaDe("Proveeduría");
  const cajaRecepcion = await cajaDe(recepcion), cajaProveeduria = await cajaDe(proveeduria);
  const crear = (datos) => apiPredio.ejecutar({ ...local, body: datos, query: {} }, "POST", "/productos");
  const gaseosa = await crear({ nombre: "Gaseosa cola", codigo: "7790001000012", destino: "VENTA_DIRECTA", precio_venta_manual: 1500, cantidad_almacen: 6, boca_stock_id: proveeduria.id });
  const cabana = await crear({ nombre: "Cabaña para 4", destino: "ALQUILER", precio_venta_manual: 30000, cantidad_almacen: 2, boca_stock_id: recepcion.id });
  await N.insertar(db, local, "predio_turno", { caja_id: cajaRecepcion.id, boca_id: recepcion.id, usuario_id: 21, usuario_nombre: "Adrián", inicio: U.fechaHora(), estado: "ABIERTO" });
  const huesped = await N.insertar(db, local, "predio_huesped", { reserva_id: 315, dni: "30111222", legajo: "L-77", nombre: "Ana Pérez", entrada: U.hoy(), saldo: 5000, afiliado: 1, titular: 1 });
  const hash = U.hashPassword(CLAVE);
  const cuenta = async (usuario, rol, bocas) => {
    const id = await N.insertar(db, local, "predio_usuario", { usuario, nombre: usuario, rol, activo: 1, es_admin_general: 0, password_hash: hash });
    for (const boca of bocas) await N.insertar(db, local, "predio_usuario_boca", { usuario_id: id, boca_id: boca.id });
    return id;
  };
  await cuenta("supervisora", "SUPERVISOR", [proveeduria]);
  await cuenta("porteria", "SEGURIDAD", []);

  function query(sql, params = []) {
    if (/CREATE TABLE IF NOT EXISTS predio_acceso_sesion/i.test(sql)) return [{ affectedRows: 0 }];
    const portable = sql.replace(/ FOR UPDATE\b/g, "").replace(/DATE_ADD\(NOW\(6\), INTERVAL (\d+) (HOUR|SECOND|DAY)\)/g, (_m, n, u) => `datetime('now','+${n} ${u.toLowerCase()}s')`)
      .replace(/NOW\(6\)|NOW\(\)/g, "datetime('now')").replace(/INSERT IGNORE/g, "INSERT OR IGNORE");
    const statement = db.conexion.prepare(portable), argumentos = params.map((p) => p === undefined ? null : p);
    if (/^\s*SELECT/i.test(sql)) return [statement.all(...argumentos).map((r) => ({ ...r }))];
    const r = statement.run(...argumentos); return [{ insertId: Number(r.lastInsertRowid), affectedRows: Number(r.changes) }];
  }
  let cola = Promise.resolve();
  poolActual = { async query(sql, params) { return query(sql, params); }, async getConnection() {
    let liberar; const anterior = cola; cola = new Promise((resolve) => { liberar = resolve; });
    return { query: async (sql, params) => query(sql, params),
      async beginTransaction() { await anterior; db.exec("BEGIN IMMEDIATE"); },
      async commit() { db.exec("COMMIT"); }, async rollback() { db.exec("ROLLBACK"); }, release() { liberar(); } };
  } };
  const app = express(); app.use("/app", crearRouterApp());
  const servidor = app.listen(0, "127.0.0.1"); await once(servidor, "listening");
  t.after(async () => { servidor.closeAllConnections?.(); await new Promise((resolve) => servidor.close(resolve)); db.cerrar(); });
  const base = `http://127.0.0.1:${servidor.address().port}/app/MIRAMAR/api`;
  const pedir = (token, ruta, cuerpo) => fetch(base + ruta, { method: cuerpo === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }) });
  const leer = async (token, ruta) => { const r = await pedir(token, ruta); assert.equal(r.status, 200, `${ruta}: ${await r.clone().text()}`); return r.json(); };
  const rechazo = async (token, ruta, status, cuerpo) => { const r = await pedir(token, ruta, cuerpo); assert.equal(r.status, status, `${ruta}: ${await r.clone().text()}`); return r.json(); };
  const adminGeneral = jwt.sign({ tipo: "predio-remoto", pcod: "MIRAMAR", uid: 7 }, SECRET, { expiresIn: "1h" });
  const ingresar = async (usuario) => (await A.ingresarPredio({ db: poolActual, identificador: usuario, predioCodigo: "MIRAMAR", password: CLAVE, jwtSecret: SECRET })).token;
  const contar = (tabla) => db.conexion.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n;
  return { db, leer, rechazo, adminGeneral, ingresar, contar, recepcion, proveeduria, cajaRecepcion, cajaProveeduria, gaseosa, cabana, huesped };
}

const DEL_CAMPING = "Esta operación se hace desde las PCs del camping";

test("el administrador general mira cualquier caja desde Mi AJB sin trabajar en ella", async (t) => {
  const s = await escenario(t), token = s.adminGeneral;
  const cuentas = s.contar("predio_usuario");

  // La sesión remota no cambia: sigue sin puesto. Las cajas para mirar salen de una lista aparte.
  const sesion = await s.leer(token, "/sesion");
  assert.equal(sesion.puesto, null);
  assert.deepEqual(sesion.puestos, []);
  const bocas = await s.leer(token, "/ventas/puestos");
  assert.deepEqual(bocas.map((b) => b.boca), ["Comedor", "Confitería", "Eventos", "Proveeduría", "Recepción"]);
  const recepcion = bocas.find((b) => b.boca === "Recepción");
  assert.deepEqual(recepcion.opciones, { transferencia: true, dividir: true, alquileres: true, recepcion: true, compuestos_sin_stock: true });
  assert.deepEqual(recepcion.cajas.map((c) => [c.caja_id, c.ocupante]), [[s.cajaRecepcion.id, "Adrián"]]);

  // Lo mismo que ve quien cobra: productos con precio y stock de la boca, alquileres y saldos.
  const productos = await s.leer(token, `/productos/buscar?venta=1&q=gaseosa&boca_id=${s.proveeduria.id}&vista_caja=${s.cajaProveeduria.id}`);
  assert.deepEqual(productos.map((p) => [p.id, p.precio_venta, p.stock_boca]), [[s.gaseosa.id, 1500, 6]]);
  const escaneado = await s.leer(token, `/productos/buscar?venta=1&q=7790001000012&vista_caja=${s.cajaProveeduria.id}`);
  assert.deepEqual(escaneado.map((p) => [p.id, p.exacto]), [[s.gaseosa.id, true]]);
  assert.deepEqual(await s.leer(token, `/productos/buscar?venta=1&q=gaseosa&vista_caja=${s.cajaRecepcion.id}`), [], "en Recepción no hay gaseosas");
  const alquileres = await s.leer(token, `/ventas/alquileres?vista_caja=${s.cajaRecepcion.id}`);
  assert.equal(alquileres.habilitado, true);
  assert.deepEqual(alquileres.productos.map((p) => [p.id, p.precio_venta, p.existentes, p.libres]), [[s.cabana.id, 30000, 2, 2]]);
  const saldos = await s.leer(token, `/saldos/presentes?q=30111222&vista_caja=${s.cajaRecepcion.id}`);
  assert.deepEqual(saldos.map((h) => [h.id, h.nombre, h.saldo]), [[s.huesped, "Ana Pérez", 5000]]);

  // Sin indicar la caja, todo sigue cerrado como antes.
  assert.equal((await s.rechazo(token, "/productos/buscar?venta=1", 409)).codigo, "SIN_PUESTO");
  assert.equal((await s.rechazo(token, "/ventas/alquileres", 409)).mensaje, DEL_CAMPING);
  assert.equal((await s.rechazo(token, "/saldos/presentes?q=30111222", 409)).mensaje, DEL_CAMPING);
  assert.equal((await s.rechazo(token, `/productos/consultar-codigo?codigo=7790001000012&vista_caja=${s.cajaProveeduria.id}`, 409)).mensaje, DEL_CAMPING);
  assert.equal((await s.rechazo(token, "/productos/buscar?venta=1&vista_caja=99999", 409)).codigo, "CAJA_NO_DISPONIBLE");
  await s.rechazo(token, "/productos/buscar?venta=1&vista_caja=abc", 400);
  await s.rechazo(token, `/productos/buscar?venta=1&vista_caja=${s.cajaProveeduria.id}&vista_caja=${s.cajaRecepcion.id}`, 400);

  // Cobrar sigue siendo del camping: ni se ejecuta acá ni queda como orden para la notebook.
  const venta = { items: [{ producto_id: s.gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" };
  for (const [ruta, cuerpo] of [["/ventas", venta], [`/ventas?vista_caja=${s.cajaProveeduria.id}`, venta],
    [`/ventas/avisar-sin-stock?vista_caja=${s.cajaProveeduria.id}`, { producto_id: s.gaseosa.id, cantidad: 9, confirmar: true }],
    [`/sesion/puesto?vista_caja=${s.cajaProveeduria.id}`, { boca_id: s.proveeduria.id, caja_id: s.cajaProveeduria.id }]]) {
    assert.equal((await s.rechazo(token, ruta, 409, cuerpo)).mensaje, DEL_CAMPING, ruta);
  }
  assert.equal(s.contar("predio_comando"), 0);
  assert.equal(s.contar("predio_venta"), 0);
  assert.equal(s.contar("predio_turno"), 1);
  assert.equal(s.contar("predio_usuario"), cuentas, "mirar no crea cuentas en la réplica que controla la notebook");
});

test("Supervisión mira sólo las cajas de sus bocas y Seguridad ninguna", async (t) => {
  const s = await escenario(t);
  const supervisora = await s.ingresar("supervisora");
  assert.deepEqual((await s.leer(supervisora, "/ventas/puestos")).map((b) => [b.boca, b.cajas.length]), [["Proveeduría", 1]]);
  const productos = await s.leer(supervisora, `/productos/buscar?venta=1&q=gaseosa&vista_caja=${s.cajaProveeduria.id}`);
  assert.deepEqual(productos.map((p) => p.id), [s.gaseosa.id]);
  // El saldo de los huéspedes, a distancia, es de quien gestiona reservas y estadías.
  const SIN_PERMISO = "Para ver el saldo de un huésped desde Mi AJB hace falta el permiso de reservas y estadías.";
  for (const q of ["30111222", "3"]) {
    assert.equal((await s.rechazo(supervisora, `/saldos/presentes?q=${q}&vista_caja=${s.cajaProveeduria.id}`, 403)).mensaje, SIN_PERMISO);
  }
  s.db.conexion.prepare("UPDATE predio_usuario SET gestionar_reservas = 1 WHERE usuario = 'supervisora'").run();
  assert.deepEqual((await s.leer(supervisora, `/saldos/presentes?q=30111222&vista_caja=${s.cajaProveeduria.id}`)).map((h) => h.id), [s.huesped]);
  for (const ruta of ["/productos/buscar?venta=1", "/ventas/alquileres?x=1", "/saldos/presentes?q=30111222"]) {
    const r = await s.rechazo(supervisora, `${ruta}&vista_caja=${s.cajaRecepcion.id}`, 403);
    assert.equal(r.mensaje, "No tenés asignada la boca de esa caja", ruta);
  }
  assert.equal((await s.rechazo(supervisora, "/ventas/alquileres", 409)).mensaje, DEL_CAMPING);
  const venta = { items: [{ producto_id: s.gaseosa.id, cantidad: 1 }], forma_pago: "EFECTIVO" };
  assert.equal((await s.rechazo(supervisora, `/ventas?vista_caja=${s.cajaProveeduria.id}`, 409, venta)).mensaje, DEL_CAMPING);

  const porteria = await s.ingresar("porteria");
  for (const ruta of ["/ventas/puestos", `/productos/buscar?venta=1&vista_caja=${s.cajaProveeduria.id}`,
    `/ventas/alquileres?vista_caja=${s.cajaRecepcion.id}`, `/saldos/presentes?q=30111222&vista_caja=${s.cajaRecepcion.id}`]) {
    await s.rechazo(porteria, ruta, 403);
  }
  assert.equal(s.contar("predio_comando"), 0);
  assert.equal(s.contar("predio_venta"), 0);
});
