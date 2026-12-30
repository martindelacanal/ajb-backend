"use strict";

// Cierre de caja: es uno solo y definitivo. El cajero cuenta a ciegas, dice cuánto queda
// para el próximo turno y la caja queda libre. Administración y Supervisión cierran
// cualquier caja y, si un cierre quedó mal, lo anulan para hacerlo de nuevo.

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const U = require("../lib/util");
const api = require("../lib/api");
const { separarEfectivo } = require("../lib/api/caja");

const CLAVE_ADMIN = "Admin-del-camping1";

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, modo: "local", origen: "LOCAL", ip: "10.0.0.1", usuario: { id: 1, rol: "ADMIN", nombre: "Admin" }, sesion: {} };
  await db.tx(async (tx) => {
    await sembrarPredio(tx, admin, "MIRAMAR");
    await N.insertar(tx, admin, "predio_usuario", { usuario: "admin", nombre: "Admin", rol: "ADMIN", activo: 1, password_hash: U.hashPassword(CLAVE_ADMIN) });
    await N.insertar(tx, admin, "predio_usuario", { usuario: "ana", nombre: "Ana", rol: "CAJERO", activo: 1, password_hash: U.hashPassword("Ana-cajera1") });
    await N.insertar(tx, admin, "predio_usuario", { usuario: "beto", nombre: "Beto", rol: "CAJERO", activo: 1, password_hash: U.hashPassword("Beto-cajero1") });
    await N.insertar(tx, admin, "predio_usuario", { usuario: "supervisor", nombre: "Supervisión", rol: "SUPERVISOR", activo: 1 });
  });
  const [caja] = await db.all("SELECT * FROM predio_caja ORDER BY id LIMIT 1");
  const post = (actor, ruta, body = {}) => api.ejecutar({ ...actor, body, query: {} }, "POST", ruta);
  const get = (actor, ruta, query = {}) => api.ejecutar({ ...actor, body: {}, query }, "GET", ruta);
  async function turnoDe(id, nombre, rol = "CAJERO") {
    const turno = await N.insertar(db, admin, "predio_turno", { caja_id: caja.id, boca_id: caja.boca_id, usuario_id: id, usuario_nombre: nombre, inicio: U.fechaHora(), estado: "ABIERTO" });
    return { ...admin, ip: "10.0.0.2", usuario: { id, rol, nombre, bocas: [caja.boca_id] }, sesion: { boca_id: caja.boca_id, caja_id: caja.id, turno_id: turno } };
  }
  const producto = await post(admin, "/productos", { nombre: "Gaseosa", destino: "VENTA_DIRECTA", precio_venta_manual: 100 });
  await db.tx((tx) => N.moverStock(tx, admin, { productoId: producto.id, bocaId: caja.boca_id, cantidad: 50, tipo: "AJUSTE" }));
  const vender = (actor, cantidad, forma) => post(actor, "/ventas", { items: [{ producto_id: producto.id, cantidad }], forma_pago: forma });
  const saldo = async () => (await get(admin, "/caja/estado", { caja_id: caja.id })).resumen.saldo_esperado;
  return { db, admin, caja, post, get, turnoDe, vender, saldo };
}

// Un cierre temporal como los que se hacían antes: el efectivo salió de la caja y falta completarlo.
async function temporalAnterior(e, actor, { ventas, cambio, esperado }) {
  const fecha = U.fechaHora();
  const total = ventas + cambio;
  const abierto = await e.db.get(`SELECT SUM(CASE WHEN tipo='INGRESO' THEN importe ELSE 0 END) AS ingresos, SUM(CASE WHEN tipo='EGRESO' THEN importe ELSE 0 END) AS egresos
    FROM predio_caja_movimiento WHERE caja_id=? AND cierre_id IS NULL`, [e.caja.id]);
  const id = await N.insertar(e.db, actor, "predio_cierre", {
    caja_id: e.caja.id, boca_id: e.caja.boca_id, fecha, usuario_id: actor.usuario.id, usuario_nombre: actor.usuario.nombre,
    saldo_inicial: 0, ...abierto, ventas_cantidad: 1, ventas_total: esperado, ventas_efectivo: esperado, ventas_detalle: "[]",
    saldo_esperado: esperado, efectivo_contado: total, diferencia: total - esperado, retiro: total, queda_en_caja: 0,
    tipo: "TEMPORAL", estado: "PENDIENTE", turno_id: actor.sesion.turno_id, turno_usuario_nombre: actor.usuario.nombre,
    esperado_ventas: esperado - cambio, esperado_cambio: cambio, efectivo_ventas: ventas, efectivo_cambio: cambio, efectivo_detalle: "{}",
  });
  if (total !== esperado) {
    await N.insertar(e.db, actor, "predio_caja_movimiento", { caja_id: e.caja.id, boca_id: e.caja.boca_id, fecha, concepto: "OTROS",
      tipo: total > esperado ? "INGRESO" : "EGRESO", importe: Math.abs(total - esperado), observaciones: `Faltante en el cierre temporal N° ${id}`, cierre_id: id });
  }
  await N.insertar(e.db, actor, "predio_caja_movimiento", { caja_id: e.caja.id, boca_id: e.caja.boca_id, fecha, concepto: "CIERRE_TEMPORAL", tipo: "EGRESO",
    importe: total, observaciones: `Bolsas en custodia · cierre temporal N° ${id}`, cierre_id: id });
  await e.db.run("UPDATE predio_caja_movimiento SET cierre_id=? WHERE caja_id=? AND cierre_id IS NULL", [id, e.caja.id]);
  await e.db.run("UPDATE predio_turno SET estado='CERRADO', fin=? WHERE id=?", [fecha, actor.sesion.turno_id]);
  const { ultima } = await e.db.get("SELECT COALESCE(MAX(id),0) AS ultima FROM predio_venta WHERE caja_id=?", [e.caja.id]);
  await N.auditar(e.db, actor, "Cierre temporal de caja", "caja", e.caja.id, { cierre_id: id, ultima_venta_id: Number(ultima) });
  return id;
}

test("rehacer un temporal corregido conserva la venta por QR y la anulación del efectivo sin tocar cierres posteriores", async t => {
  const e = await escenario(t);
  const { db, admin, caja, post, get, turnoDe, vender } = e;
  const caja_id = caja.id;
  await post(admin, "/caja/apertura", { caja_id, importe: 1000 });
  const ana = await turnoDe(2, "Ana");
  const efectivo = await vender(ana, 5, "EFECTIVO");
  await post(admin, `/ventas/${efectivo.id}/anular`, { motivo: "Cambio de medio de pago" });
  const qr = await vender(ana, 5, "QR");
  const resumen = (await get(admin, "/caja/estado", { caja_id })).resumen;
  const id = await temporalAnterior(e, ana, { ventas: 1000, cambio: 1000, esperado: 1000 });
  await post(admin, `/caja/cierres/${id}/definitivo`, { recibido_ventas: 0, recibido_cambio: 1000 });
  // La versión anterior corregía lo recibido sin modificar lo que declaró quien cerró.
  await N.actualizar(db, admin, "predio_cierre", id, {
    ventas_total: resumen.ventas_total, ventas_efectivo: resumen.ventas_efectivo, ventas_detalle: JSON.stringify(resumen.ventas_por_forma),
    efectivo_detalle: JSON.stringify({ ...resumen.efectivo, correcciones: [{ contado: 1000 }, { contado: 2000 }] }),
  });
  const posteriores = [];
  for (let n = 0; n < 2; n++) {
    await post(admin, "/caja/apertura", { caja_id, importe: 1000 });
    posteriores.push((await post(admin, "/caja/cierre", { caja_id, efectivo_contado: 1000, queda_en_caja: 0 })).id);
  }
  const foto = () => db.all("SELECT * FROM predio_cierre WHERE id IN (?, ?) ORDER BY id", posteriores);
  const antes = await foto();
  const detalle = await get(admin, `/caja/cierres/${id}`);
  const par = await db.all("SELECT id FROM predio_caja_movimiento WHERE venta_id=? ORDER BY id", [efectivo.id]);
  assert.deepEqual(detalle.anulaciones_efectivo, [{ venta_id: efectivo.id, numero_ticket: efectivo.numero_ticket, ingreso_id: par[0].id, egreso_id: par[1].id, importe: 500 }]);
  assert.deepEqual([detalle.anulacion.contar, detalle.anulacion.queda_fija, detalle.anulacion.reabrir], [true, true, false]);
  const fila = (await get(admin, "/listados/cierres", { q: String(id) })).filas[0];
  assert.deepEqual([fila.estado, fila.efectivo_contado, fila.recibido, fila.diferencia], ["CORREGIDO", 2000, 1000, 1000]);
  const propio = await get(ana, `/caja/cierres/${id}`);
  assert.equal(propio.cierre.efectivo_contado, 2000);
  assert.equal(propio.cierre.recibido_cambio, undefined);
  assert.equal(propio.anulaciones_efectivo, undefined);
  const resultado = await post(admin, `/caja/cierres/${id}/anular`, {
    modo: "CONTAR", motivo: "Se sumó dos veces el cambio", efectivo_contado: 1000, queda_en_caja: 0, revision: detalle.anulacion.revision,
  });
  assert.deepEqual([resultado.anulado, resultado.diferencia, resultado.retiro, resultado.queda], [id, 0, 1000, 0]);
  const nuevo = await get(admin, `/caja/cierres/${resultado.id}`);
  assert.deepEqual(nuevo.anulaciones_efectivo, detalle.anulaciones_efectivo);
  assert.deepEqual([nuevo.cierre.ventas_cantidad, nuevo.cierre.ventas_total, nuevo.cierre.ventas_efectivo], [1, 500, 0]);
  assert.deepEqual((await db.all("SELECT id, estado FROM predio_venta ORDER BY id")).map(v => [v.id, v.estado]), [[efectivo.id, "ANULADA"], [qr.id, "CONFIRMADA"]]);
  assert.deepEqual(await foto(), antes);
  assert.equal(await e.saldo(), 0);
});

test("el cajero cierra la caja en forma definitiva, sin ver la diferencia, y el que sigue arranca con lo que quedó", async (t) => {
  const { db, admin, caja, post, get, turnoDe, vender, saldo } = await escenario(t);
  assert.equal((await get(admin, "/config")).clave_del_dia, undefined, "ya no existe la clave del día");

  // Jornada de Ana: apertura de $1.000, $200 de cambio agregado, ventas y un retiro.
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 1000 });
  const ana = await turnoDe(2, "Ana");
  const apertura = (await get(ana, "/caja/estado")).apertura;
  await post(ana, `/caja/apertura/${apertura.id}/verificar`, { correcto: true });
  await post(admin, "/caja/ajuste", { caja_id: caja.id, concepto: "INGRESO_DINERO", tipo: "INGRESO", importe: 200 });
  const ventaAna = await vender(ana, 3, "EFECTIVO");
  await vender(ana, 1, "QR");
  await post(admin, "/caja/ajuste", { caja_id: caja.id, concepto: "RETIRO_DINERO", tipo: "EGRESO", importe: 50 });

  const previa = await get(ana, "/caja/cierre/previa");
  assert.equal(previa.puede_cerrar, true);
  assert.equal(previa.puede_temporal, undefined, "ya no hay cierre temporal");
  assert.equal(previa.cambio, 1200, "el cambio lo cargaron o lo contó quien atiende: no revela lo vendido");
  assert.deepEqual(previa.resumen, {
    ultimo_cierre: null, ventas_cantidad: 2, ventas_anuladas: 0, ventas_por_forma: [{ forma_pago: "QR", cantidad: 1, total: 100 }],
  });
  const estadoAna = await get(ana, "/caja/estado");
  assert.deepEqual(estadoAna.resumen, previa.resumen);
  assert.deepEqual(estadoAna.turno, { cantidad: 2 });
  assert.deepEqual((await get(ana, "/inicio")).turno, { ventas: 2 });
  const arqueo = await get(admin, "/caja/cierre/previa", { caja_id: caja.id });
  assert.equal(arqueo.resumen.saldo_esperado, 1450);
  assert.deepEqual(arqueo.resumen.efectivo, {
    saldo_inicial: 1000, agregados: 200, cambio: 1200, ventas: 300, anulaciones: 0, otros_cobros: 0, cobros: 300, retiros: 50,
    esperado_ventas: 250, esperado_cambio: 1200,
  });

  // Una página abierta desde antes de la actualización avisa que hay que recargarla.
  await assert.rejects(post(ana, "/caja/cierre/temporal", { efectivo_ventas: 240, efectivo_cambio: 1200 }), { codigo: "PAGINA_ANTERIOR" });
  await assert.rejects(post(ana, "/caja/cierre", { queda_en_caja: 0 }), { status: 400 }, "sin contar no se cierra");
  await assert.rejects(post(ana, "/caja/cierre", { efectivo_contado: 100, queda_en_caja: 101 }), /no puede ser más que lo contado/);

  const cierre = await post(ana, "/caja/cierre", {
    efectivo_contado: 1440, queda_en_caja: 1000, observaciones: "Faltan $10", revision: previa.revision,
    turno_id: previa.turno.id, ultimo_cierre_id: null,
  });
  assert.deepEqual(cierre, { id: cierre.id, tipo: "DEFINITIVO", retiro: 440, queda: 1000, mensaje: `Caja cerrada. Quedó registrado el cierre N° ${cierre.id}.` });
  const fila = await db.get("SELECT * FROM predio_cierre WHERE id = ?", [cierre.id]);
  assert.deepEqual([fila.tipo, fila.estado, fila.autorizacion, fila.usuario_nombre, fila.turno_usuario_nombre, fila.definitivo_usuario_nombre],
    ["DEFINITIVO", "CERRADO", "CAJERO", "Ana", "Ana", "Ana"]);
  assert.equal(fila.turno_inicio !== null, true);
  assert.deepEqual([fila.saldo_esperado, fila.efectivo_contado, fila.diferencia, fila.retiro, fila.queda_en_caja, fila.esperado_ventas, fila.esperado_cambio].map(Number),
    [1450, 1440, -10, 440, 1000, 250, 1200]);
  assert.deepEqual([fila.efectivo_ventas, fila.efectivo_cambio], [null, null], "no hay bolsas");
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [ana.sesion.turno_id])).estado, "CERRADO");
  const generados = await db.all("SELECT concepto, tipo, importe, observaciones FROM predio_caja_movimiento WHERE cierre_id = ? AND concepto IN ('OTROS','CIERRE_CAJA') ORDER BY id", [cierre.id]);
  assert.deepEqual(generados.map((m) => ({ ...m })), [
    { concepto: "OTROS", tipo: "EGRESO", importe: 10, observaciones: `Faltante en el cierre N° ${cierre.id}` },
    { concepto: "CIERRE_CAJA", tipo: "EGRESO", importe: 440, observaciones: `Retiro de la recaudación · cierre N° ${cierre.id}` },
  ]);
  assert.equal(await saldo(), 1000, "en la caja queda lo que dejó para el próximo turno");
  await assert.rejects(post(ana, "/caja/cierre", { efectivo_contado: 1000 }), { codigo: "SIN_TURNO" }, "no se cierra dos veces");

  // El administrador se entera, con la diferencia, y no le queda nada por completar.
  const avisosAdmin = await get(admin, "/avisos");
  assert.equal(avisosAdmin.cierres_temporales, 0);
  const aviso = avisosAdmin.notificaciones.find((n) => n.tipo === "CIERRE_CAJA");
  assert.match(aviso.mensaje, /^Ana cerró la caja con faltante de \$\s?10,00\. Contó \$\s?1\.440,00: se retiraron \$\s?440,00 y quedaron \$\s?1\.000,00/);
  assert.equal((await get(ana, "/avisos")).notificaciones.some((n) => n.tipo === "CIERRE_CAJA"), false, "al cajero no le avisa la diferencia");
  const panel = await get(admin, "/caja/panel");
  assert.deepEqual(panel.temporales, []);
  assert.equal(panel.cajas.find((c) => c.id === caja.id).temporales_pendientes, 0);

  // Ana puede volver a ver lo que contó, sin lo que esperaba el sistema.
  const detalle = await get(ana, `/caja/cierres/${cierre.id}`);
  assert.deepEqual([detalle.cierre.tipo, detalle.cierre.efectivo_contado, detalle.cierre.queda_en_caja, detalle.cierre.retiro], ["DEFINITIVO", 1440, 1000, 440]);
  assert.deepEqual(detalle.ventas_por_forma, previa.resumen.ventas_por_forma);
  assert.doesNotMatch(JSON.stringify(detalle), /esperado|ventas_efectivo|efectivo_detalle|ventas_detalle|ventas_total|diferencia|ingresos|egresos|anulacion|1450/);
  const gestion = await get(admin, `/caja/cierres/${cierre.id}`);
  assert.equal(gestion.efectivo.esperado_ventas, 250);
  assert.equal(gestion.cierre.diferencia, -10);
  assert.deepEqual(gestion.correcciones, []);

  // Lo vendido antes del cierre ya no se anula.
  await assert.rejects(post(admin, `/ventas/${ventaAna.id}/anular`, { motivo: "Error" }), /caja se cerró/);

  // Beto toma la misma caja: arranca con lo que quedó y no ve los números de Ana.
  const beto = await turnoDe(3, "Beto");
  const estadoBeto = await get(beto, "/caja/estado");
  assert.equal(estadoBeto.apertura, null);
  assert.equal(estadoBeto.resumen.saldo_esperado, undefined);
  assert.equal(estadoBeto.resumen.ventas_cantidad, 0);
  assert.equal(estadoBeto.cambio_inicial, 1000);
  assert.equal((await get(beto, "/avisos")).apertura, null);
  assert.equal((await get(beto, `/caja/cierres/${cierre.id}`)).cierre.efectivo_contado, undefined, "lo que contó Ana lo ve Ana");
  await post(beto, "/caja/apertura/declarar", { importe: 1000 });
  await vender(beto, 1, "EFECTIVO");
  assert.equal(await saldo(), 1100);

  const lista = await get(admin, "/listados/cierres");
  assert.equal(lista.filas.find((f) => f.id === cierre.id).estado, "DEFINITIVO");
  assert.equal((await get(admin, "/listados/cierres", { f_estado: "PENDIENTE" })).total, 0);
});

test("el arqueo no se expone por movimientos, listados ni exportaciones del cajero", async (t) => {
  const { admin, caja, post, get, turnoDe, vender } = await escenario(t);
  const ana = await turnoDe(2, "Ana");
  const antigua = await get(ana, "/caja/cierre/previa");
  await vender(ana, 2, "EFECTIVO");
  await vender(ana, 3, "QR");
  const ingreso = await post(ana, "/caja/ingreso", { importe: 50, observaciones: "Cambio" });
  assert.equal(ingreso.saldo, undefined);
  const conteo = { efectivo_contado: 240, queda_en_caja: 50 };
  await assert.rejects(post(ana, "/caja/cierre", { ...conteo, revision: antigua.revision }), /cambiaron/);
  const movimientos = await get(ana, "/listados/caja", { f_vista: "abiertos" });
  assert.equal(movimientos.totales, null);
  assert.ok(movimientos.filas.length && movimientos.filas.every(m => m.saldo === undefined));
  const enEfectivo = await get(ana, "/listados/ventas", { f_forma_pago: "EFECTIVO" });
  assert.equal(enEfectivo.filas[0].total, 200, "se conserva el ticket individual");
  assert.equal(enEfectivo.totales.total, undefined);
  for (const lista of ["caja", "ventas"]) {
    assert.deepEqual((await get(ana, "/listados/" + lista + "/meta")).resumen, []);
    await assert.rejects(get(ana, "/listados/" + lista, { formato: "csv", modo: "resumen" }), /no tiene resumen/);
  }
  const cierre = await post(ana, "/caja/cierre", conteo);
  const beto = await turnoDe(3, "Beto");
  await assert.rejects(get(beto, "/listados/cierres", { formato: "csv" }), { status: 403 });
  assert.doesNotMatch((await get(beto, "/listados/caja", { formato: "csv" })).csv, /Saldo|Faltante|Sobrante/);
  const movimientosGestion = await get(admin, "/listados/caja", { f_caja: caja.id });
  assert.ok(movimientosGestion.filas.some(m => m.saldo === 250));
  assert.ok(movimientosGestion.filas.some(m => /Faltante/.test(m.observaciones)));
  // Hacerlo de nuevo tampoco le revela a nadie cuánto era la diferencia ni lo que contó Administración.
  const nuevo = await post(admin, `/caja/cierres/${cierre.id}/anular`, { modo: "CONTAR", motivo: "Contó mal", efectivo_contado: 245, queda_en_caja: 50 });
  for (const quien of [ana, beto]) {
    for (const vista of [{}, { f_vista: "anulados" }]) {
      const visto = await get(quien, "/listados/caja", { formato: "csv", ...vista });
      assert.doesNotMatch(visto.csv, /Saldo|Faltante|Sobrante|Anulaci|Retiro/);
      assert.match(visto.csv, /Venta en efectivo/, "sus ventas siguen en la lista");
    }
    assert.ok((await get(quien, "/listados/caja/meta")).filtros.find((f) => f.clave === "vista").opciones.every((o) => o.valor !== "anulados"));
    for (const [id, estado] of [[cierre.id, "ANULADO"], [nuevo.id, "CERRADO"]]) {
      const copia = await get(quien, `/caja/cierres/${id}`);
      assert.equal(copia.cierre.estado, estado);
      assert.doesNotMatch(JSON.stringify(copia), /esperado|diferencia|ventas_total|ventas_detalle|efectivo_detalle|correcci|Contó mal/);
    }
    assert.equal((await get(quien, `/caja/cierres/${nuevo.id}`)).cierre.efectivo_contado, undefined);
  }
  assert.equal((await get(ana, `/caja/cierres/${cierre.id}`)).cierre.efectivo_contado, 240, "ella ve lo que contó");
});

test("un supervisor opera y cierra su caja sin reingresar la contraseña, dentro de sus bocas", async (t) => {
  const { db, caja, post, get, turnoDe, vender } = await escenario(t);
  const otra = await db.get("SELECT * FROM predio_caja WHERE boca_id<>? ORDER BY id LIMIT 1", [caja.boca_id]);
  const supervisor = await turnoDe(4, "Supervisión", "SUPERVISOR");
  const panel = await get(supervisor, "/caja/panel");
  assert.ok(panel.cajas.some(c => c.id === caja.id));
  assert.ok(panel.cajas.every(c => c.boca_id === caja.boca_id));
  await assert.rejects(get(supervisor, "/caja/estado", { caja_id: otra.id }), { status: 403 });
  await assert.rejects(post(supervisor, "/caja/apertura", { caja_id: otra.id, importe: 150 }), { status: 403 });
  await assert.rejects(post(supervisor, "/caja/cierre", { caja_id: otra.id, efectivo_contado: 0 }), { status: 403 });

  const { id: apertura } = await post(supervisor, "/caja/apertura", { caja_id: caja.id, importe: 150 });
  await post(supervisor, `/caja/apertura/${apertura}/verificar`, { correcto: true });
  await post(supervisor, "/caja/ajuste", { caja_id: caja.id, concepto: "INGRESO_DINERO", tipo: "INGRESO", importe: 20 });
  await vender(supervisor, 2, "EFECTIVO");
  const previa = await get(supervisor, "/caja/cierre/previa");
  const arqueo = { efectivo_contado: 370, queda_en_caja: 100, revision: previa.revision, turno_id: previa.turno.id, ultimo_cierre_id: null };
  const sinBoca = { ...supervisor, usuario: { ...supervisor.usuario, bocas: [] } };
  assert.deepEqual((await get(sinBoca, "/caja/panel")).cajas, []);
  await assert.rejects(post(sinBoca, "/caja/cierre", arqueo), { status: 403 });

  const cierre = await post(supervisor, "/caja/cierre", arqueo);
  assert.equal(cierre.tipo, "DEFINITIVO");
  assert.equal(cierre.diferencia, 0);
  assert.equal(cierre.retiro, 270);
  const { cierre: detalle } = await get(supervisor, `/caja/cierres/${cierre.id}`);
  assert.equal(detalle.estado, "CERRADO");
  assert.equal(detalle.autorizacion, "SUPERVISOR");
  assert.equal(detalle.definitivo_usuario_id, supervisor.usuario.id);
  assert.equal((await db.get("SELECT estado FROM predio_turno WHERE id = ?", [previa.turno.id])).estado, "CERRADO");
  await assert.rejects(post(supervisor, "/caja/cierre", arqueo), { status: 409 });
});

test("un supervisor completa a distancia un cierre temporal de los que se hacían antes, en una boca asignada", async (t) => {
  const e = await escenario(t);
  const { admin, caja, post, get, turnoDe, vender } = e;
  const cajero = await turnoDe(2, "Ana");
  const { id: venta } = await vender(cajero, 1, "EFECTIVO");
  const supervisor = { ...admin, origen: "REMOTO", usuario: { id: 4, rol: "SUPERVISOR", nombre: "Supervisión", bocas: [caja.boca_id], puede_anular_ticket: 1 } };
  const sinAnulacion = { ...supervisor, usuario: { ...supervisor.usuario, puede_anular_ticket: 0 } };
  const sinBoca = { ...supervisor, usuario: { ...supervisor.usuario, bocas: [] } };
  const anular = `/ventas/${venta}/anular`;
  const motivo = { motivo: "Ticket duplicado" };
  await assert.rejects(post(sinAnulacion, anular, motivo), { status: 403 });
  await assert.rejects(post(sinBoca, anular, motivo), { status: 403 });
  assert.equal((await post(supervisor, anular, motivo)).devolver_efectivo, 100);

  await vender(cajero, 3, "EFECTIVO");
  const id = await temporalAnterior(e, cajero, { ventas: 290, cambio: 0, esperado: 300 });
  const ruta = `/caja/cierres/${id}/definitivo`;
  const recibido = { recibido_ventas: 280 };
  assert.deepEqual((await get(sinBoca, "/caja/temporales")).cierres, []);
  await assert.rejects(post(sinBoca, ruta, recibido), { status: 403 });
  await assert.rejects(post(cajero, ruta, recibido), { status: 403 });
  assert.deepEqual((await get(supervisor, "/caja/temporales")).cierres.map(c => c.id), [id]);
  assert.equal((await get(admin, "/avisos")).cierres_temporales, 1);
  assert.equal((await get(admin, "/listados/cierres")).filas.find((f) => f.id === id).estado, "PENDIENTE");
  // Sin completar no se vuelve a contar; se completa con un único importe.
  await assert.rejects(post(admin, `/caja/cierres/${id}/anular`, { modo: "CONTAR", motivo: "Error", efectivo_contado: 1 }), /todavía no está completo/);
  const completo = await post(supervisor, ruta, recibido);
  assert.equal(completo.diferencia_recepcion, -10);
  assert.match(completo.mensaje, new RegExp(`^Cierre N° ${id} completo, con faltante de`));
  await assert.rejects(post(admin, ruta, recibido), { codigo: "CIERRE_YA_DEFINITIVO" });
  const { cierre: detalle } = await get(supervisor, `/caja/cierres/${id}`);
  assert.equal(detalle.estado, "CERRADO");
  assert.equal(detalle.definitivo_usuario_id, supervisor.usuario.id);
  assert.deepEqual((await get(supervisor, "/caja/temporales")).cierres, []);
  assert.equal((await get(admin, "/avisos")).cierres_temporales, 0);
  assert.equal(await e.saldo(), 0, "completarlo no toca la caja: el efectivo ya había salido");
  // Si quedó mal se hace de nuevo igual que cualquier cierre, y el nuevo ya es un cierre común.
  const nuevo = await post(admin, `/caja/cierres/${id}/anular`, { modo: "CONTAR", motivo: "Anoté mal", efectivo_contado: 295, queda_en_caja: 100 });
  assert.deepEqual([nuevo.anulado, nuevo.diferencia, nuevo.retiro], [id, -5, 195]);
  assert.equal(await e.saldo(), 100);
  const despues = await get(admin, `/caja/cierres/${nuevo.id}`);
  assert.deepEqual([despues.reemplaza, despues.cierre.tipo, despues.cierre.estado, despues.cierre.recibido_ventas, despues.cierre.efectivo_ventas], [id, "DEFINITIVO", "CERRADO", null, null]);
  assert.deepEqual([(await get(admin, `/caja/cierres/${id}`)).cierre.estado, (await get(admin, "/avisos")).cierres_temporales], ["ANULADO", 0]);
});

test("el supervisor resuelve sólo las anulaciones de sus bocas cuando tiene permiso", async (t) => {
  const { db, admin, caja, post, get, turnoDe, vender } = await escenario(t);
  const cajero = await turnoDe(2, "Ana");
  const supervisor = { ...admin, usuario: { id: 4, rol: "SUPERVISOR", nombre: "Supervisión", bocas: [caja.boca_id], puede_anular_ticket: 1 } };
  const sinPermiso = { ...supervisor, usuario: { ...supervisor.usuario, puede_anular_ticket: 0 } };
  const otra = await db.get("SELECT * FROM predio_caja WHERE boca_id<>? ORDER BY id LIMIT 1", [caja.boca_id]);
  const ajena = await N.insertar(db, cajero, "predio_venta", {
    caja_id: otra.id, boca_id: otra.boca_id, estado: "CONFIRMADA", forma_pago: "QR", total: 500, fecha: U.fechaHora(),
  });
  const pedidoAjeno = await N.insertar(db, cajero, "predio_permiso", {
    tipo: "ANULAR_VENTA", estado: "PENDIENTE", referencia_id: ajena, boca_id: otra.boca_id, caja_id: otra.id, usuario_id: cajero.usuario.id,
    fecha_solicitud: U.fechaHora(),
  });
  const { id: venta } = await vender(cajero, 1, "EFECTIVO");
  const { id: segunda } = await vender(cajero, 1, "QR");
  const pedir = id => post(cajero, "/permisos", { tipo: "ANULAR_VENTA", referencia_id: id, detalle: "Ticket duplicado" });
  const { id: anular } = await pedir(venta);
  const { id: conservar } = await pedir(segunda);
  const { id: permisoCaja } = await post(cajero, "/permisos", { tipo: "VER_VENTAS_CAJA" });
  const resolver = (actor, id, aprobar) => post(actor, `/permisos/${id}/resolver`, { aprobar });
  const avisos = await get(supervisor, "/avisos");
  assert.deepEqual(avisos.permisos.map(p => p.id), [conservar, anular]);
  assert.deepEqual((await get(sinPermiso, "/avisos")).permisos, []);
  assert.equal((await get(supervisor, `/permisos/${anular}`)).permiso.referencia_id, venta);
  await assert.rejects(get(supervisor, `/permisos/${pedidoAjeno}`), { status: 403 });
  await assert.rejects(resolver(supervisor, pedidoAjeno, false), { status: 403 });
  await assert.rejects(resolver(supervisor, permisoCaja, true), { status: 403 });
  await assert.rejects(resolver(sinPermiso, anular, true), { status: 403 });
  await assert.rejects(post(supervisor, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 100 }), { codigo: "ANULACIONES_PENDIENTES" });
  assert.equal((await resolver(supervisor, anular, true)).devolver_efectivo, 100);
  assert.equal((await resolver(supervisor, conservar, false)).mensaje, "Pedido rechazado");
  assert.deepEqual((await get(supervisor, "/avisos")).permisos, []);
  const inicio = await get(supervisor, "/inicio");
  assert.deepEqual(inicio.ultimas_ventas.map(v => v.id), [segunda]);
  assert.equal(inicio.hoy.total, 100);
  assert.equal(inicio.efectivo_en_cajas, 0);
  assert.equal(inicio.afiliados_en_predio, null);
  assert.equal((await post(supervisor, "/caja/cierre", { caja_id: caja.id, efectivo_contado: 0 })).tipo, "DEFINITIVO");
});

test("el administrador presente aprueba en la PC del cajero y los intentos fallidos se bloquean", async (t) => {
  const { admin, post, get, turnoDe } = await escenario(t);
  const beto = { ...(await turnoDe(3, "Beto")), ip: "10.0.0.77" };
  await assert.rejects(post(beto, "/ventas/ver-caja", {}), { codigo: "SIN_AUTORIZACION" });
  const aprobado = await post(beto, "/permisos/presencial", { tipo: "VER_VENTAS_CAJA", admin_usuario: "admin", admin_password: CLAVE_ADMIN });
  const permiso = await get(beto, `/permisos/${aprobado.permiso_id}`);
  assert.equal(permiso.permiso.estado, "APROBADO");
  assert.equal(permiso.permiso.metodo, "PRESENCIAL");
  assert.equal(permiso.permiso.resuelto_por, "Admin");
  assert.equal((await post(beto, "/ventas/ver-caja", { permiso_id: aprobado.permiso_id })).ok, true);
  await assert.rejects(post(admin, "/permisos/presencial", { tipo: "VER_VENTAS_CAJA", admin_usuario: "admin", admin_password: CLAVE_ADMIN }), { status: 400 });

  for (let i = 0; i < 5; i++) {
    await assert.rejects(post(beto, "/permisos/presencial", { tipo: "SOLICITUD_PRODUCTO", admin_usuario: "admin", admin_password: "probando" + i }), { codigo: "ADMIN_INCORRECTO" });
  }
  // Bloqueado aunque ahora la contraseña sea la correcta.
  await assert.rejects(post(beto, "/permisos/presencial", { tipo: "SOLICITUD_PRODUCTO", admin_usuario: "admin", admin_password: CLAVE_ADMIN }), { codigo: "ADMIN_BLOQUEADO" });
});

test("los retiros salen primero de la recaudación y el resto del cambio", () => {
  const conceptos = [
    { concepto: "SALDO_APERTURA", tipo: "INGRESO", total: 500 },
    { concepto: "VENTA", tipo: "INGRESO", total: 100 },
    { concepto: "ANULACION_VENTA", tipo: "EGRESO", total: 20 },
    { concepto: "SALDO_ESTADIA", tipo: "INGRESO", total: 30 },
    { concepto: "RETIRO_DINERO", tipo: "EGRESO", total: 160 },
  ];
  const ef = separarEfectivo(0, 450, conceptos);
  assert.equal(ef.cambio, 500);
  assert.equal(ef.cobros, 110);
  assert.equal(ef.otros_cobros, 30);
  assert.equal(ef.esperado_ventas, 0);
  assert.equal(ef.esperado_cambio, 450);
});

test("después de un cierre, el administrador carga el cambio a distancia sin absorber lo que ya se cobró", async (t) => {
  const { db, admin, caja, post, get, turnoDe, vender } = await escenario(t);
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 1000 });
  const ana = await turnoDe(2, "Ana");
  await vender(ana, 2, "EFECTIVO");
  const previa = await get(ana, "/caja/cierre/previa");
  await post(ana, "/caja/cierre", { efectivo_contado: 1200, queda_en_caja: 0, revision: previa.revision, turno_id: previa.turno.id, ultimo_cierre_id: null });

  // Beto arranca en cero y vende antes de que llegue el cambio.
  const beto = await turnoDe(3, "Beto");
  assert.equal((await get(beto, "/caja/estado")).apertura, null);
  await vender(beto, 1, "EFECTIVO");
  const carga = await post({ ...admin, origen: "REMOTO" }, "/caja/apertura", { caja_id: caja.id, importe: 500 });
  assert.match(carga.mensaje, /Beto lo confirma/);
  const estado = await get(beto, "/caja/estado");
  assert.equal(estado.apertura.importe, 500);
  assert.equal(estado.apertura.verificacion, "PENDIENTE");
  assert.equal(estado.cambio_inicial, 500);
  const resumen = (await get(admin, "/caja/estado", { caja_id: caja.id })).resumen;
  assert.equal(resumen.saldo_esperado, 600, "los $100 de la venta siguen en la caja");
  assert.equal(resumen.efectivo.saldo_inicial, 500);
  assert.equal(resumen.efectivo.ventas, 100);
  assert.equal((await get(beto, "/avisos")).apertura.verificacion, "PENDIENTE");
  const auditoria = await db.all("SELECT accion FROM predio_auditoria WHERE accion LIKE '%saldo de apertura%' OR accion = 'Saldo de apertura' ORDER BY id");
  assert.deepEqual(auditoria.map((a) => a.accion), ["Saldo de apertura", "Saldo de apertura"], "la del turno siguiente es una apertura nueva, no una corrección");
  // Si la corrige mientras sigue el turno, sí es una corrección y ajusta sólo el cambio.
  await post(admin, "/caja/apertura", { caja_id: caja.id, importe: 800 });
  assert.equal((await get(admin, "/caja/estado", { caja_id: caja.id })).resumen.saldo_esperado, 900);
  assert.equal((await db.get("SELECT accion FROM predio_auditoria WHERE accion LIKE 'Corrección%' ORDER BY id DESC LIMIT 1")).accion, "Corrección del saldo de apertura");
});
