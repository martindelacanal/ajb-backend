"use strict";

// Rutas HTTP y SQL reales; sólo se traduce la interfaz mysql2 a SQLite para que
// las pruebas nunca dependan de una base ni una instalación productivas.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const { once } = require("node:events");
const { crearSqlite, asegurarEsquema } = require("../predios/lib/db-sqlite");
const U = require("../predios/lib/util");
const { emitirAviso } = require("../predios/lib/avisos");
const SECRET = "predios-scope-remoto-fixture-sin-credenciales-reales";
process.env.JWT_SECRET = SECRET;
let poolActual;
const conexion = require.resolve("../api/connection/connection");
require.cache[conexion] = { id: conexion, filename: conexion, loaded: true, exports: { promise: () => poolActual } };
const A = require("../api/security/predios-acceso");
const { crearRouterCuenta, crearRouterApp, crearRouterAdmin } = require("../api/routes/predios");

async function escenario(t, { escritor = "LOCAL" } = {}) {
  const db = crearSqlite(":memory:", { predioId: 1 }); asegurarEsquema(db);
  db.exec(`CREATE TABLE predio(id INTEGER PRIMARY KEY, codigo TEXT, nombre TEXT, activo INTEGER DEFAULT 1, escritor TEXT,
    ultima_conexion TEXT, ultimo_push TEXT, equipo TEXT, version_local TEXT, pendientes_local INTEGER, servicio_codigos TEXT, ultima_escritura_central TEXT);
    CREATE TABLE usuario(id INTEGER PRIMARY KEY, nombre TEXT, rol_id INTEGER);
    CREATE TABLE predio_comando(id INTEGER PRIMARY KEY AUTOINCREMENT, predio_id INTEGER, tipo TEXT, metodo TEXT, ruta TEXT,
      cuerpo TEXT, query TEXT, actor TEXT, descripcion TEXT, creado_por INTEGER, estado TEXT DEFAULT 'PENDIENTE', status INTEGER, resultado TEXT);
    CREATE TABLE predio_evento(id INTEGER PRIMARY KEY AUTOINCREMENT, predio_id INTEGER, tipo TEXT, detalle TEXT, usuario_id INTEGER);
    CREATE TABLE predio_acceso_sesion(id TEXT PRIMARY KEY, predio_id INTEGER, usuario_id INTEGER, refresh_hash TEXT, refresh_anterior_hash TEXT,
      password_version TEXT, creada_en TEXT DEFAULT (datetime('now')), ultimo_uso TEXT, gracia_hasta TEXT, vence_en TEXT, revocado_en TEXT);
    INSERT INTO predio(id,codigo,nombre,escritor) VALUES(1,'MIRAMAR','Camping Miramar','${escritor}'),(2,'PARADOR','Parador','LOCAL');
    INSERT INTO usuario VALUES(7,'Administrador general con mismo ID',1);
    INSERT INTO predio_boca(predio_id,id,nombre,activo) VALUES(1,1,'Boca propia',1),(2,1,'Boca ajena',1);`);
  const hash = U.hashPassword("clave-fixture");
  db.conexion.prepare("INSERT INTO predio_usuario(predio_id,id,usuario,nombre,rol,activo,es_admin_general,password_hash) VALUES(1,7,'adminlocal','Admin propio', 'ADMIN',1,0,?),(1,8,'otroadmin','Otro local','ADMIN',1,0,?),(2,7,'adminlocal','Admin ajeno','ADMIN',1,0,?)").run(hash, hash, hash);
  await emitirAviso(db, { pid: 1 }, { tipo: "ACCESO_FALLIDO", usuarioId: 7, titulo: "Propio", mensaje: "Privado del administrador local" });
  await emitirAviso(db, { pid: 1 }, { tipo: "ACCESO_FALLIDO", usuarioId: 8, titulo: "De otro", mensaje: "No pertenece al que ingresó" });
  await emitirAviso(db, { pid: 2 }, { tipo: "ACCESO_FALLIDO", usuarioId: 7, titulo: "Otro predio", mensaje: "Mismo ID, diferente predio" });
  let antesTransaccion = null;
  const consultas = [];
  function query(sql, params = []) {
    consultas.push(sql);
    if (/CREATE TABLE IF NOT EXISTS predio_acceso_sesion/i.test(sql)) return [{ affectedRows: 0 }];
    const portable = sql.replace(/ FOR UPDATE\b/g, "").replace(/DATE_ADD\(NOW\(6\), INTERVAL (\d+) (HOUR|SECOND|DAY)\)/g, (_m, n, u) => `datetime('now','+${n} ${u.toLowerCase()}s')`)
      .replace(/NOW\(6\)|NOW\(\)/g, "datetime('now')").replace(/INSERT IGNORE/g, "INSERT OR IGNORE");
    const statement = db.conexion.prepare(portable), argumentos = params.map(p => p === undefined ? null : p);
    if (/^\s*SELECT/i.test(sql)) return [statement.all(...argumentos).map(r => ({ ...r }))];
    const r = statement.run(...argumentos); return [{ insertId: Number(r.lastInsertRowid), affectedRows: Number(r.changes) }];
  }
  let cola = Promise.resolve();
  poolActual = { async query(sql, params) { return query(sql, params); }, async getConnection() {
    let liberar; const anterior = cola; cola = new Promise(resolve => { liberar = resolve; });
    return { query: async (sql, params) => query(sql, params),
      async beginTransaction() { await anterior; if (antesTransaccion) { const fn = antesTransaccion; antesTransaccion = null; await fn(); } db.exec("BEGIN IMMEDIATE"); },
      async commit() { db.exec("COMMIT"); }, async rollback() { db.exec("ROLLBACK"); }, release() { liberar(); } };
  } };
  const app = express(); app.use(express.json()); app.use("/api", crearRouterCuenta()); app.use("/app", crearRouterApp()); app.use("/api", crearRouterAdmin());
  const servidor = app.listen(0, "127.0.0.1"); await once(servidor, "listening");
  t.after(async () => { servidor.closeAllConnections?.(); await new Promise(resolve => servidor.close(resolve)); db.cerrar(); });
  const url = `http://127.0.0.1:${servidor.address().port}`;
  return { db, hash, url, consultas, pool: poolActual, antesTx: fn => { antesTransaccion = fn; } };
}

async function ingresar(s) {
  return A.ingresarPredio({ db: s.pool, identificador: "adminlocal", predioCodigo: "MIRAMAR", password: "clave-fixture", jwtSecret: SECRET });
}
function pedir(s, token, ruta, cuerpo, metodo = "POST") {
  return fetch(s.url + ruta, { method: cuerpo === undefined ? "GET" : metodo, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }) });
}

test("Seguridad inicia sesión con alcance de predio y no puede ejecutar ni encolar operaciones administrativas", async t => {
  for (const escritor of ["CENTRAL", "LOCAL"]) {
    const s = await escenario(t, { escritor });
    await s.db.run("UPDATE predio_usuario SET rol='SEGURIDAD', gestionar_reservas=1 WHERE predio_id=1 AND id=7");
    const { token, data } = await ingresar(s);
    assert.equal(data.rol, "predio_seguridad");
    const prefijo = "/app/MIRAMAR/api/";
    const sesion = await (await pedir(s, token, prefijo + "sesion")).json();
    assert.equal(sesion.usuario.rol, "SEGURIDAD");
    assert.deepEqual(sesion.usuario.bocas, []);
    assert.equal(sesion.remoto, undefined);
    for (const ruta of ["recepcion/detalle?id=42", "estado-remoto", "listados/ventas", "avisos", "listados/comprobantes", "contable/comprobantes/1"]) {
      assert.equal((await pedir(s, token, prefijo + ruta)).status, 403, ruta);
    }
    for (const ruta of ["usuarios", "recepcion/guardar", "recepcion/vehiculos/42/salida"]) {
      assert.equal((await pedir(s, token, prefijo + ruta, {})).status, 403, ruta);
    }
    assert.equal((await pedir(s, token, "/app/PARADOR/api/sesion")).status, 403);
    assert.equal(s.db.conexion.prepare("SELECT COUNT(*) n FROM predio_comando").get().n, 0);
    const cambio = await pedir(s, token, prefijo + "sesion/clave", { actual: "clave-fixture", nueva: "Seguridad-z9" });
    assert.equal(cambio.status, escritor === "CENTRAL" ? 200 : 202, await cambio.text());
  }
});

test("los ajustes remotos de Supervisión validan la boca al encolar y al aplicar, incluso si se revoca la asignación", async t => {
  for (const escritor of ["LOCAL", "CENTRAL"]) {
    const s = await escenario(t, { escritor });
    s.db.exec(`UPDATE predio_usuario SET rol='SUPERVISOR' WHERE predio_id=1 AND id=7;
      INSERT INTO predio_usuario_boca(predio_id,id,usuario_id,boca_id) VALUES(1,1,7,1);
      INSERT INTO predio_boca(predio_id,id,nombre,activo) VALUES(1,2,'Otra boca',1);
      INSERT INTO predio_producto(predio_id,id,nombre,destino,activo) VALUES(1,1,'Agua','VENTA_DIRECTA',1);
      INSERT INTO predio_stock(predio_id,id,boca_id,producto_id,cantidad) VALUES(1,1,1,1,6);`);
    const { token } = await ingresar(s);
    const base = "/app/MIRAMAR/api/";
    const ajustes = [
      ["altas", { boca_id: 1, producto_id: 1, cantidad: 3, motivo: "RECUENTO" }],
      ["bajas", { boca_id: 1, producto_id: 1, cantidad: 2, motivo: "ROTURA" }],
    ];
    const saldo = async () => (await s.db.get("SELECT cantidad FROM predio_stock WHERE predio_id=1 AND id=1")).cantidad;
    for (const [ruta, datos] of ajustes) {
      assert.equal((await pedir(s, token, base + ruta + "/", { ...datos, boca_id: 2, bocas: [2] })).status, 403);
      const r = await pedir(s, token, base + ruta, datos);
      assert.equal(r.status, escritor === "LOCAL" ? 202 : 200);
    }
    await s.db.run("DELETE FROM predio_usuario_boca WHERE predio_id=1 AND usuario_id=7");
    for (const [ruta, datos] of ajustes) assert.equal((await pedir(s, token, base + ruta, datos)).status, 403);
    const ordenes = await s.db.all("SELECT ruta,actor,cuerpo FROM predio_comando ORDER BY id");
    if (escritor === "LOCAL") {
      assert.deepEqual(ordenes.map(o => o.ruta), ["/altas", "/bajas"]);
      for (const orden of ordenes) {
        const actor = JSON.parse(orden.actor);
        assert.equal(actor.predio_usuario_id, 7);
        const usuario = await require("../predios/lib/actor-remoto").resolverActorRemoto({ db: s.db, pid: 1, actor });
        await assert.rejects(require("../predios/lib/api").ejecutar({ db: s.db, pid: 1, codigoPredio: "MIRAMAR", modo: "local",
          origen: "REMOTO", usuario, body: JSON.parse(orden.cuerpo) }, "POST", orden.ruta), { status: 403 });
      }
      assert.equal(await saldo(), 6);
    } else {
      assert.equal(ordenes.length, 0);
      assert.equal(await saldo(), 7);
      const movimientos = await s.db.all("SELECT tipo, cantidad, saldo, usuario_id FROM predio_movimiento ORDER BY id");
      assert.deepEqual(movimientos.map(m => [m.tipo, m.cantidad, m.saldo, m.usuario_id]), [["ALTA", 3, 9, 7], ["BAJA", -2, 7, 7]]);
      assert.equal((await s.db.get("SELECT usuario_id FROM predio_baja")).usuario_id, 7);
    }
  }
});

test("Supervisión de Miramar sólo puede encolar traspasos entre bocas asignadas, también con baja automática", async t => {
  const s = await escenario(t);
  await s.db.run("UPDATE predio_usuario SET rol='SUPERVISOR' WHERE predio_id=1 AND id=7");
  await s.db.run("INSERT INTO predio_boca(predio_id,id,nombre,activo,es_destino) VALUES(1,2,'Destino',1,1)");
  await s.db.run("INSERT INTO predio_usuario_boca(predio_id,id,usuario_id,boca_id) VALUES(1,1,7,1)");
  const { token } = await ingresar(s);
  const enviar = (datos = {}) => pedir(s, token, "/app/MIRAMAR/api/traspasos", {
    boca_origen_id: 1, boca_destino_id: 2, lineas: [{ producto_id: 1, cantidad: 2 }], ...datos,
  });
  assert.equal((await enviar()).status, 403);
  assert.equal((await enviar({ boca_origen_id: 2, boca_destino_id: 1 })).status, 403);
  assert.equal((await enviar({ baja_automatica: true })).status, 403);
  assert.equal((await s.db.get("SELECT COUNT(*) n FROM predio_comando")).n, 0);
  await s.db.run("INSERT INTO predio_usuario_boca(predio_id,id,usuario_id,boca_id) VALUES(1,2,7,2)");
  assert.equal((await enviar()).status, 202);
  const orden = await s.db.get("SELECT ruta, actor FROM predio_comando");
  assert.equal(orden.ruta, "/traspasos");
  assert.equal(JSON.parse(orden.actor).predio_usuario_id, 7);
  assert.equal((await enviar({ baja_automatica: true })).status, 202);
  const baja = await s.db.get("SELECT actor, cuerpo FROM predio_comando ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(baja.actor).capacidad, "envios-lote-v1");
  assert.equal(JSON.parse(baja.cuerpo).baja_automatica, true);
  await s.db.run("DELETE FROM predio_usuario_boca WHERE predio_id=1 AND usuario_id=7 AND boca_id=1");
  assert.equal((await enviar()).status, 403);
  assert.equal((await s.db.get("SELECT COUNT(*) n FROM predio_comando")).n, 2);
});

test("el origen cancela y el destino recibe según las bocas de la réplica, aunque se altere el cuerpo", async t => {
  const s = await escenario(t);
  s.db.exec(`UPDATE predio_usuario SET rol='SUPERVISOR' WHERE predio_id=1 AND id=7;
    INSERT INTO predio_boca(predio_id,id,nombre,activo,es_destino) VALUES(1,2,'Destino',1,1);
    INSERT INTO predio_usuario_boca(predio_id,id,usuario_id,boca_id) VALUES(1,1,7,1);
    INSERT INTO predio_solicitud(predio_id,id,lote,producto_id,cantidad,boca_origen_id,boca_destino_id,estado,fecha_solicitud)
      VALUES(1,10,10,3,1,1,2,'DESPACHADA','2026-12-20 12:00:00')`);
  const { token } = await ingresar(s);
  const enviar = accion => pedir(s, token, "/app/MIRAMAR/api/envios/10/" + accion, {
    confirmar: true, motivo: "Revisión", lineas: [{ id: 10, boca_origen_id: 2, boca_destino_id: 1 }],
  });
  assert.equal((await enviar("recibir")).status, 403);
  assert.equal((await enviar("cancelar")).status, 202);
  await s.db.run("UPDATE predio_usuario_boca SET boca_id=2 WHERE predio_id=1 AND usuario_id=7");
  assert.equal((await enviar("cancelar")).status, 403);
  assert.equal((await enviar("recibir")).status, 202);
  const ordenes = await s.db.all("SELECT ruta, actor FROM predio_comando ORDER BY id");
  assert.deepEqual(ordenes.map(o => o.ruta), ["/envios/10/cancelar", "/envios/10/recibir"]);
  assert.ok(ordenes.every(o => JSON.parse(o.actor).capacidad === "envios-lote-v1"));
});

test("Supervisión remota conserva su rol y las órdenes esperan un agente compatible", async t => {
  const s = await escenario(t);
  await s.db.run("UPDATE predio_usuario SET rol='SUPERVISOR', gestionar_reservas=1, puede_anular_ticket=1 WHERE predio_id=1 AND id=7");
  await s.db.run("INSERT INTO predio_usuario_boca(predio_id,id,usuario_id,boca_id) VALUES(1,1,7,1)");
  const { token, data } = await ingresar(s);
  assert.equal(data.rol, "predio_supervisor");
  const prefijo = "/app/MIRAMAR/api/";
  const sesion = await (await pedir(s, token, prefijo + "sesion")).json();
  assert.equal(sesion.usuario.rol, "SUPERVISOR");
  assert.equal(sesion.usuario.gestionar_reservas, true);
  assert.equal(sesion.usuario.puede_anular_ticket, true);
  assert.deepEqual(sesion.usuario.bocas, [1]);
  assert.equal((await pedir(s, token, "/app/PARADOR/api/sesion")).status, 403);
  for (const ruta of ["usuarios", "contable/comprobantes/1/anular", "recepcion/catalogo/guardar"]) {
    assert.equal((await pedir(s, token, prefijo + ruta, {})).status, 403, ruta);
  }
  await s.db.run("UPDATE predio_usuario SET gestionar_reservas=0 WHERE predio_id=1 AND id=7");
  assert.equal((await pedir(s, token, prefijo + "recepcion/guardar", {})).status, 403);
  assert.equal((await s.db.get("SELECT COUNT(*) n FROM predio_comando")).n, 0);
  const cambio = await pedir(s, token, prefijo + "sesion/clave", { actual: "clave-fixture", nueva: "Supervisor-z9" });
  assert.equal(cambio.status, 202, await cambio.text());
  const orden = await s.db.get("SELECT actor FROM predio_comando WHERE ruta='/sesion/clave'");
  assert.equal(JSON.parse(orden.actor).capacidad, "supervisor-predio-v1");
});

test("la clave temporal remota sólo habilita su cambio, directo o por orden sin secretos en claro", async t => {
  for (const escritor of ["CENTRAL", "LOCAL"]) {
    const s = await escenario(t, { escritor });
    await s.db.run("UPDATE predio_usuario SET debe_cambiar_clave=1 WHERE predio_id=1 AND id=7");
    const { token } = await ingresar(s);
    const prefijo = "/app/MIRAMAR/api/";
    assert.equal((await (await pedir(s, token, prefijo + "sesion")).json()).usuario.debe_cambiar_clave, true);
    assert.equal((await pedir(s, token, prefijo + "avisos")).status, 403);
    assert.equal((await pedir(s, token, prefijo + "productos", { nombre: "Producto bloqueado" })).status, 403);
    assert.equal((await pedir(s, token, prefijo + "sesion/clave", { actual: "otra", nueva: "Personal-z9" })).status, 403);
    const cambio = await pedir(s, token, prefijo + "sesion/clave", { actual: "clave-fixture", nueva: "Personal-z9" });
    if (escritor === "CENTRAL") {
      assert.equal(cambio.status, 200, await cambio.text());
      assert.equal((await pedir(s, token, prefijo + "sesion")).status, 401);
      const acceso = await A.ingresarPredio({ db: s.pool, identificador: "adminlocal", predioCodigo: "MIRAMAR", password: "Personal-z9", jwtSecret: SECRET });
      assert.equal(acceso.data.debe_cambiar_clave, false);
    } else {
      assert.equal(cambio.status, 202, await cambio.text());
      const orden = await s.db.get("SELECT actor, cuerpo FROM predio_comando WHERE ruta='/sesion/clave'");
      assert.equal(orden.cuerpo, "{}");
      assert.doesNotMatch(orden.actor, /Personal-z9|clave-fixture/);
      const actor = JSON.parse(orden.actor);
      assert.equal(actor.capacidad, "operacion-predio-v2");
      assert.ok(U.verificarPassword("Personal-z9", actor.hash_clave_validada));
    }
  }
});

test("la cuenta propia abre exclusivamente su predio y conserva su identidad local aunque colisione con un admin general", async t => {
  const s = await escenario(t), { token } = await ingresar(s);
  const permisos = await pedir(s, token, "/api/predios-cuenta/permisos"); assert.equal(permisos.status, 200);
  const datos = await permisos.json(); assert.equal(datos.id, 7); assert.equal(datos.predio_id, 1); assert.equal(datos.rol, "predio_admin");
  assert.equal(JSON.stringify(datos).includes("password"), false);
  const acceso = await pedir(s, token, "/api/predios-cuenta/acceso", {}); assert.equal(acceso.status, 200);
  assert.deepEqual(await acceso.json(), { token, ruta: "/predios-app/MIRAMAR/" });
  assert.equal((await pedir(s, token, "/api/predios-cuenta/acceso", { codigo: "PARADOR" })).status, 403);
  assert.equal((await pedir(s, token, "/app/PARADOR/api/sesion")).status, 403);
  const sesion = await pedir(s, token, "/app/MIRAMAR/api/sesion"); assert.equal(sesion.status, 200);
  const contexto = (await sesion.json()).usuario;
  assert.equal(contexto.id, 7); assert.equal(contexto.es_admin_general, false); assert.equal(contexto.nombre, "Admin propio");
  assert.deepEqual(contexto.bocas, [1]);
  assert.equal((await pedir(s, token, "/api/predios")).status, 401, "la clave derivada no concede administración general");
  assert.throws(() => jwt.verify(token, SECRET));
});

test("la campana remota usa predio e identidad local y no confunde avisos de otro usuario o predio", async t => {
  const s = await escenario(t), { token } = await ingresar(s);
  const r = await pedir(s, token, "/app/MIRAMAR/api/avisos/historial"); assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).filas.map(a => a.titulo), ["Propio"]);
});

test("cerrar desde el iframe revoca sólo su sesión propia y el token deja de acreditar permisos", async t => {
  const s = await escenario(t), { token } = await ingresar(s), otra = await ingresar(s);
  s.db.exec("CREATE TABLE auth_sesion(id TEXT PRIMARY KEY,usuario_id INTEGER,revocado_en TEXT); INSERT INTO auth_sesion VALUES('general-vigente',7,NULL)");
  const r = await pedir(s, token, "/app/MIRAMAR/api/logout", {});
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
  assert.equal((await pedir(s, token, "/api/predios-cuenta/permisos")).status, 401);
  assert.equal((await pedir(s, otra.token, "/api/predios-cuenta/permisos")).status, 200);
  assert.equal(s.db.conexion.prepare("SELECT COUNT(*) n FROM predio_acceso_sesion WHERE revocado_en IS NOT NULL").get().n, 1);
  assert.equal(s.db.conexion.prepare("SELECT revocado_en FROM auth_sesion WHERE id='general-vigente'").get().revocado_en, null);
});

test("los comandos de anulación, caja y liquidación esperan una notebook con los controles nuevos", async t => {
  const s = await escenario(t), { token } = await ingresar(s);
  for (const ruta of ["/permisos/1/resolver", "/ventas/1/anular", "/recepcion/1/cuenta", "/afiliados/1/liquidaciones", "/caja/apertura"]) {
    const r = await pedir(s, token, "/app/MIRAMAR/api" + ruta, {});
    assert.equal(r.status, 202);
    const orden = await s.db.get("SELECT actor FROM predio_comando WHERE ruta=?", [ruta]);
    assert.equal(JSON.parse(orden.actor).capacidad, "operacion-predio-v2", ruta);
  }
  for (const [ruta, datos, capacidad] of [
    ["/recepcion/adicionales", {}, "recepcion-alquileres-v1"],
    ["/recepcion/guardar", { cuenta_esperada: { pendiente: 10, neto_consumos: 0 } }, "recepcion-salidas-v1"],
    ["/recepcion/vehiculos/1/salida", { patente: "AB012CD" }, "recepcion-salidas-v1"],
    ["/recepcion/1/vehiculo/qr", { patente: "AB012CD" }, "recepcion-salidas-v1"],
    // Recepción como boca de venta: una notebook sin actualizar ignoraría estos datos o no conoce la ruta.
    ["/productos", { nombre: "Leña", cantidad_almacen: 5, boca_stock_id: 6 }, "recepcion-boca-v1"],
    ["/bocas", { nombre: "Kiosco", sentido: "AMBOS", opciones: { dividir: true } }, "recepcion-boca-v1"],
    ["/ventas/1/nota", { nota: "Cabaña 3" }, "recepcion-boca-v1"],
    // Anular un cierre para hacerlo de nuevo; completar uno temporal ya lo sabían hacer.
    ["/caja/cierres/12/anular", { modo: "CONTAR", motivo: "Contó mal", efectivo_contado: 100, revision: "abc" }, "cierre-anular-v1"],
    ["/caja/cierres/12/definitivo", { recibido_ventas: 100 }, "caja-temporal-v1"],
    ["/envios", {}, "envios-almacen-v1"],
    ["/config", { reservas_horarios: "{}" }, "miramar-reservas-v1"],
    ["/config", { reservas_boca_id: "4" }, "miramar-reservas-v1"],
    ["/productos/categoria/lote", {}, "miramar-reservas-v1"],
    ["/envios", { baja_automatica: true }, "envios-lote-v1"],
    ["/traspasos", { lineas: [{ baja_automatica: false }] }, "envios-lote-v1"],
    ["/envios/10/recibir", {}, "envios-lote-v1"],
    ["/envios/10/cancelar", {}, "envios-lote-v1"],
    ["/usuarios", { rol: "CAJERO", puede_enviar_mercaderia: true }, "envios-almacen-v1"],
    ["/usuarios", { rol: "CAJERO", puede_enviar_mercaderia: false }, "envios-almacen-v1"],
    // Sin esos datos, la misma pantalla no espera a la versión nueva.
    ["/bocas", { nombre: "Depósito", sentido: "AMBOS" }, "precios-boca-v1"]
  ]) {
    const r = await pedir(s, token, "/app/MIRAMAR/api" + ruta, datos, capacidad === "miramar-reservas-v1" ? "PUT" : "POST");
    assert.equal(r.status, 202, ruta);
    const orden = await s.db.get("SELECT actor FROM predio_comando WHERE ruta=? ORDER BY id DESC LIMIT 1", [ruta]);
    assert.equal(JSON.parse(orden.actor).capacidad, capacidad, ruta);
  }
});

test("una escritura propia crea orden con actor local, credencial y revisión, sin creado_por general ni usuario artificial", async t => {
  const s = await escenario(t), { token } = await ingresar(s);
  const r = await pedir(s, token, "/app/MIRAMAR/api/proveedores", { razon_social: "Proveedor remoto" });
  assert.equal(r.status, 202);
  const fila = s.db.conexion.prepare("SELECT * FROM predio_comando").get(), actor = JSON.parse(fila.actor);
  assert.deepEqual(actor, { tipo: "PREDIO", predio_id: 1, predio_usuario_id: 7, credencial_sha256: U.sha256(s.hash), cuenta_revision: 0 });
  assert.equal(fila.creado_por, null); assert.equal(fila.predio_id, 1);
  assert.equal(s.db.conexion.prepare("SELECT COUNT(*) n FROM predio_usuario WHERE es_admin_general=1").get().n, 0);
  assert.equal(s.db.conexion.prepare("SELECT COUNT(*) n FROM usuario").get().n, 1);
});

test("si la clave cambia entre autenticar y encolar, la revalidación transaccional no atribuye la clave nueva al token viejo", async t => {
  const s = await escenario(t), { token } = await ingresar(s);
  s.antesTx(() => s.db.conexion.prepare("UPDATE predio_usuario SET password_hash=? WHERE predio_id=1 AND id=7").run(U.hashPassword("clave-nueva")));
  const r = await pedir(s, token, "/app/MIRAMAR/api/proveedores", { razon_social: "No debe encolarse" });
  assert.equal(r.status, 401);
  assert.equal(s.db.conexion.prepare("SELECT COUNT(*) n FROM predio_comando").get().n, 0);
});

test("cuando CENTRAL es dueño ejecuta con el usuario local real y audita sin convertirlo en administrador general", async t => {
  const s = await escenario(t, { escritor: "CENTRAL" }), { token } = await ingresar(s);
  const r = await pedir(s, token, "/app/MIRAMAR/api/proveedores", { razon_social: "Proveedor central propio" });
  assert.equal(r.status, 200);
  assert.equal(s.db.conexion.prepare("SELECT razon_social FROM predio_proveedor WHERE predio_id=1").get().razon_social, "Proveedor central propio");
  const auditoria = s.db.conexion.prepare("SELECT usuario_id,usuario_nombre,origen FROM predio_auditoria WHERE entidad='proveedor'").get();
  assert.equal(auditoria.usuario_id, 7); assert.equal(auditoria.usuario_nombre, "Admin propio"); assert.equal(auditoria.origen, "REMOTO");
  assert.equal(s.db.conexion.prepare("SELECT COUNT(*) n FROM predio_usuario WHERE es_admin_general=1").get().n, 0);
});

test("cuando CENTRAL es dueño, cerrar una caja y anular ese cierre la bloquean antes de la primera lectura", async t => {
  const s = await escenario(t, { escritor: "CENTRAL" }), { token } = await ingresar(s), base = "/app/MIRAMAR/api/caja/";
  s.db.exec(`INSERT INTO predio_caja(predio_id,id,boca_id,nombre,activo) VALUES(1,4,1,'Caja 1',1);
    INSERT INTO predio_caja_movimiento(predio_id,id,caja_id,boca_id,fecha,concepto,tipo,importe) VALUES(1,1,4,1,'2026-12-23 10:00:00','INGRESO_DINERO','INGRESO',500);`);
  // Con una lectura común antes del bloqueo, InnoDB seguiría mostrando la caja de ese momento.
  const pedirConLaCajaTomada = async (ruta, cuerpo) => {
    s.consultas.length = 0;
    const r = await pedir(s, token, base + ruta, cuerpo), datos = await r.json();
    assert.equal(r.status, 200, JSON.stringify(datos));
    const pedido = s.consultas.slice(s.consultas.findIndex(q => /SELECT \* FROM predio WHERE id = \? FOR UPDATE/.test(q)) + 1).filter(q => /^\s*SELECT/i.test(q));
    const bloqueo = pedido.findIndex(q => /predio_caja\b[\s\S]*FOR UPDATE/.test(q)), lectura = pedido.findIndex(q => !/FOR UPDATE/.test(q));
    assert.ok(bloqueo >= 0 && bloqueo < lectura, `${ruta}: la caja se bloquea en ${bloqueo} y la primera lectura es ${lectura}`);
    return datos;
  };
  const previa = await (await pedir(s, token, base + "cierre/previa?caja_id=4")).json();
  const cierre = await pedirConLaCajaTomada("cierre", { caja_id: 4, revision: previa.revision, turno_id: null, ultimo_cierre_id: null, efectivo_contado: 50, queda_en_caja: 0 });
  const revisionDe = async id => (await (await pedir(s, token, base + "cierres/" + id)).json()).anulacion.revision;
  const nuevo = await pedirConLaCajaTomada(`cierres/${cierre.id}/anular`, { modo: "CONTAR", motivo: "Faltaba un cero", efectivo_contado: 500, revision: await revisionDe(cierre.id) });
  assert.deepEqual([nuevo.anulado, nuevo.diferencia], [cierre.id, 0]);
  await pedirConLaCajaTomada(`cierres/${nuevo.id}/anular`, { modo: "REABRIR", motivo: "Se cerró antes de tiempo", revision: await revisionDe(nuevo.id) });
  assert.deepEqual(s.db.conexion.prepare("SELECT estado FROM predio_cierre ORDER BY id").all().map(c => c.estado), ["ANULADO", "ANULADO"]);
  assert.equal((await (await pedir(s, token, base + "cierre/previa?caja_id=4")).json()).resumen.saldo_esperado, 500);
});

test("el paquete de pendrive nunca lleva actores PREDIO, incluso si incluye una actualización de código", async t => {
  const s = await escenario(t), C = require("../api/services/predios-central");
  s.db.exec("CREATE TABLE rol(id INTEGER PRIMARY KEY,nombre TEXT); INSERT INTO rol VALUES(1,'admin')");
  for (const columna of ["apellido TEXT", "documento TEXT", "departamental_id INTEGER", "habilitado TEXT DEFAULT 'S'", "password TEXT", "auth_revocado_desde TEXT",
    "area_turismo INTEGER", "area_coseguro INTEGER", "modulo_turismo INTEGER", "modulo_coseguro INTEGER", "modulo_olimpiadas INTEGER", "bloqueo_tipo TEXT", "bloqueo_modulos TEXT", "bloqueo_mensaje TEXT", "requiere_cambio_clave INTEGER", "es_familiar TEXT", "usuario_familiar_id INTEGER"]) s.db.exec("ALTER TABLE usuario ADD COLUMN " + columna);
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/proveedores',?),(1,'API','POST','/proveedores',?)")
    .run(JSON.stringify({ tipo: "PREDIO", predio_id: 1, predio_usuario_id: 7 }), JSON.stringify({ general_id: 7, nombre: "General" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/compras',?)").run(JSON.stringify({ general_id: 7, capacidad: "precios-boca-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/compras',?)").run(JSON.stringify({ general_id: 7, capacidad: "stock-predio-v2" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/usuarios',?)").run(JSON.stringify({ general_id: 7, capacidad: "operacion-predio-v2" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/recepcion/adicionales',?)").run(JSON.stringify({ general_id: 7, capacidad: "recepcion-alquileres-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/caja/cierre',?)").run(JSON.stringify({ general_id: 7, capacidad: "cierre-clave-dia-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/recepcion/guardar',?)").run(JSON.stringify({ general_id: 7, capacidad: "recepcion-salidas-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/ventas/1/nota',?)").run(JSON.stringify({ general_id: 7, capacidad: "recepcion-boca-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/caja/cierres/12/anular',?)").run(JSON.stringify({ general_id: 7, capacidad: "cierre-anular-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','PUT','/usuarios/3',?)").run(JSON.stringify({ general_id: 7, capacidad: "envios-almacen-v1" }));
  s.db.conexion.prepare("INSERT INTO predio_comando(predio_id,tipo,metodo,ruta,actor) VALUES(1,'API','POST','/envios/5/recibir',?)").run(JSON.stringify({ general_id: 7, capacidad: "envios-lote-v1" }));
  t.mock.method(C, "armarMaestros", async (_db, _predio, opciones) => {
    assert.equal(opciones.admiteSalidas, false);
    return {};
  });
  t.mock.method(C, "paqueteCodigo", () => ({ buffer: Buffer.from("código firmado de fixture"), version: "fixture" }));
  t.mock.method(C, "paqueteFirmado", datos => Buffer.from(JSON.stringify(datos)));
  const token = jwt.sign({ data: JSON.stringify({ id: 7 }) }, SECRET, { expiresIn: "5m" });
  for (const conCodigo of ["0", "1"]) {
    const r = await pedir(s, token, "/api/predios/MIRAMAR/paquete?codigo=" + conCodigo); assert.equal(r.status, 200);
    const paquete = await r.json();
    assert.equal(paquete.comandos_precios.length, 1); assert.equal(paquete.comandos_precios[0].ruta, "/compras");
    assert.deepEqual(paquete.comandos_stock.map(c => c.actor.capacidad), ["stock-predio-v2"]);
    assert.deepEqual(paquete.comandos_operacion.map(c => c.ruta), ["/usuarios"]);
    assert.deepEqual(paquete.comandos_cierre.map(c => c.ruta), ["/caja/cierre"]);
    assert.deepEqual(paquete.comandos_recepcion_salidas.map(c => c.ruta), ["/recepcion/guardar"]);
    assert.deepEqual(paquete.comandos_recepcion.map(c => c.ruta), ["/recepcion/adicionales"]);
    assert.deepEqual(paquete.comandos_recepcion_boca.map(c => c.ruta), ["/ventas/1/nota"]);
    assert.deepEqual(paquete.comandos_cierre_anular.map(c => c.ruta), ["/caja/cierres/12/anular"]);
    assert.deepEqual(paquete.comandos_envios.map(c => c.ruta), ["/usuarios/3"]);
    assert.deepEqual(paquete.comandos_envios_lote.map(c => c.ruta), ["/envios/5/recibir"]);
    assert.equal(paquete.comandos.length, 1); assert.equal(paquete.comandos[0].actor.general_id, 7);
    assert.equal(paquete.comandos.some(c => c.actor.tipo === "PREDIO"), false);
    assert.equal(!!paquete.codigo, conCodigo === "1");
  }
  assert.equal(s.db.conexion.prepare("SELECT estado FROM predio_comando WHERE id=1").get().estado, "PENDIENTE", "la orden propia espera un agente actualizado");
});

test("el administrador remoto cierra con su cuenta, sin clave del día ni secretos en la cola", async t => {
  for (const escritor of ["CENTRAL", "LOCAL"]) {
    const s = await escenario(t, { escritor }), { token } = await ingresar(s);
    const base = "/app/MIRAMAR/api/caja/cierre";
    s.db.exec("INSERT INTO predio_caja(predio_id,id,boca_id,nombre,activo) VALUES(1,3,1,'Recepción',1)");
    await s.db.run("UPDATE predio SET ultima_conexion=? WHERE id=1", [U.fechaHora()]);
    if (escritor === "CENTRAL") s.db.exec("DROP TABLE predio_sesion");
    const cuerpo = { caja_id: 3, turno_id: null, ultimo_cierre_id: null };
    async function ejecutar(datos) {
      const peticion = pedir(s, token, base, datos);
      if (escritor === "LOCAL") {
        let cmd;
        for (let n = 0; n < 100 && !cmd; n++) {
          await new Promise(resolve => setTimeout(resolve, 10));
          cmd = await s.db.get("SELECT * FROM predio_comando WHERE estado='PENDIENTE' ORDER BY id LIMIT 1");
        }
        assert.ok(cmd, "se encoló el comando para la notebook");
        const actor = JSON.parse(cmd.actor);
        assert.equal(actor.capacidad, "cierre-clave-dia-v1");
        assert.equal(actor.clave_dia_cierre_validada, true);
        for (const secreto of ["clave", "admin_usuario", "admin_password"]) assert.equal(JSON.parse(cmd.cuerpo)[secreto], undefined);
        const usuario = await require("../predios/lib/actor-remoto").resolverActorRemoto({ db: s.db, pid: 1, actor });
        const respuesta = await require("../predios/lib/api").ejecutar({ db: s.db, pid: 1, origen: "REMOTO", modo: "local",
          usuario, sesion: {}, body: JSON.parse(cmd.cuerpo) }, "POST", cmd.ruta);
        assert.equal(respuesta.clave, undefined);
        await s.db.run("UPDATE predio_comando SET estado='OK', status=200, resultado=? WHERE id=?", [JSON.stringify(respuesta), cmd.id]);
      }
      const r = await peticion;
      const json = await r.json();
      assert.equal(r.status, 200, json.mensaje);
      return json;
    }
    const config = await pedir(s, token, "/app/MIRAMAR/api/config");
    assert.equal((await config.json()).clave_del_dia, undefined, "ya no existe la clave del día");
    assert.equal((await pedir(s, token, base + "/clave", cuerpo)).status, 404);
    assert.equal((await s.db.get("SELECT COUNT(*) AS n FROM predio_comando")).n, 0);
    const secreto = "secreto-que-no-viaja";
    const cierre = await ejecutar({ ...cuerpo, efectivo_contado: 0, clave: "5112026", admin_usuario: "otro", admin_password: secreto });
    assert.equal(cierre.diferencia, 0);
    const auditoria = await s.db.get("SELECT detalle FROM predio_auditoria WHERE accion='Cierre de caja'");
    const { autorizacion } = JSON.parse(auditoria.detalle);
    assert.equal(autorizacion.admin_id, 7);
    assert.equal(autorizacion.metodo, "ADMIN");
    if (escritor === "LOCAL") {
      const filas = await s.db.all("SELECT cuerpo, actor, resultado FROM predio_comando");
      assert.ok(filas.every(c => !JSON.stringify(c).includes(secreto) && !JSON.stringify(c).includes("5112026")));
    }
  }
});
