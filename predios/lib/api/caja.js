"use strict";

// Caja: saldo de apertura (lo carga quien gestiona la caja y lo confirma el cajero),
// ajustes manuales, cierres de caja y estado del día. El saldo de cada caja es la suma
// de sus movimientos: ingresos menos egresos.
//
// Dos clases de cierre:
//  - Definitivo: lo hace un administrador o supervisor desde su cuenta. Cuenta el efectivo
//    y decide cuánto queda en la caja para el próximo turno.
//  - Temporal: lo hace el cajero al terminar su turno. Todo el efectivo
//    va a dos bolsas (recaudación y cambio), cada una con su ticket; la caja queda en
//    cero y libre para el próximo cajero, que empieza de cero sin heredar nada del
//    anterior. Administración o Supervisión recibe las bolsas y cierra cada cierre
//    temporal en forma definitiva, sin tocar la caja que siguió trabajando.

const U = require("../util");
const N = require("../negocio");
const { esAdmin, esSupervisor, puedeGestionarCajas, exigirBoca, bocasDe, turnoDeCaja, ROLES_GESTION_CAJA } = require("./comun");
const { emitirAviso } = require("../avisos");

const { turnoAbierto, verificarOperador, liberarTurnoVacio } = require("../turnos-caja");

const CONCEPTOS_AJUSTE = ["CIERRE_CAJA", "INGRESO_DINERO", "RETIRO_DINERO", "OTROS"];
const { ACCIONES_CIERRE, bocasPermitidas: recepciones } = require("./ventas-recepcion");

// Un saldo de apertura deja de describir la caja cuando hay un cierre posterior: el
// cajero que sigue no hereda lo que cargó o confirmó el anterior. Las fechas tienen
// precisión de segundos; si el movimiento de la apertura ya entró en un cierre, ese
// cierre la consumió aunque haya ocurrido en el mismo segundo.
const APERTURA_VIGENTE = `NOT EXISTS (SELECT 1 FROM predio_cierre ci WHERE ci.predio_id = a.predio_id AND ci.caja_id = a.caja_id
  AND ci.fecha > COALESCE(a.fecha_modificacion, a.fecha_creacion))
  AND NOT EXISTS (SELECT 1 FROM predio_caja_movimiento am JOIN predio_cierre ac ON ac.predio_id = am.predio_id AND ac.id = am.cierre_id
  WHERE am.predio_id = a.predio_id AND am.id = a.movimiento_id AND ac.fecha >= COALESCE(a.fecha_modificacion, a.fecha_creacion))`;

function aperturaVigente(db, pid, cajaId, jornada, columnas = "a.*") {
  return db.get(`SELECT ${columnas} FROM predio_apertura a WHERE a.predio_id = ? AND a.caja_id = ? AND a.fecha = ? AND ${APERTURA_VIGENTE}`,
    [pid, cajaId, jornada]);
}

async function saldoCaja(t, ctx, cajaId) {
  const f = await t.get(
    `SELECT COALESCE(SUM(CASE WHEN tipo = 'INGRESO' THEN importe ELSE -importe END), 0) AS saldo
     FROM predio_caja_movimiento WHERE predio_id = ? AND caja_id = ?`, [ctx.pid, cajaId]);
  return U.redondear(Number(f?.saldo || 0), 2);
}

function cajaDelPedido(ctx, valor) {
  if (valor) return U.id(valor, "La caja");
  if (ctx.sesion?.caja_id) return Number(ctx.sesion.caja_id);
  throw U.error("Elegí una caja");
}

async function exigirAccesoCaja(t, ctx, cajaId, bloquear = false) {
  const caja = await N.exigir(t, ctx, "predio_caja", cajaId, "No encontramos la caja", { bloquear });
  if (esSupervisor(ctx) || Number(ctx.sesion?.caja_id) !== Number(cajaId)) {
    exigirBoca(ctx, caja.boca_id, "No tenés acceso a esa caja");
  }
  return caja;
}

function alcanceCajas(ctx, columna) {
  if (esAdmin(ctx)) return { sql: "", params: [] };
  const bocas = bocasDe(ctx);
  if (!bocas.length) return { sql: " AND 1=0", params: [] };
  return { sql: ` AND ${columna} IN (${bocas.map(() => "?").join(",")})`, params: bocas };
}

async function ultimoCierre(t, pid, cajaId) {
  const cierre = await t.get(
    `SELECT id, fecha FROM predio_cierre WHERE predio_id=? AND caja_id=? ORDER BY id DESC LIMIT 1`, [pid, cajaId]);
  if (!cierre) return null;
  const auditoria = await t.get(
    `SELECT detalle FROM predio_auditoria WHERE predio_id=? AND entidad='caja' AND entidad_id=?
     AND accion IN (?, ?) ORDER BY id DESC LIMIT 1`, [pid, cajaId, ...ACCIONES_CIERRE]);
  let detalle;
  try { detalle = JSON.parse(auditoria?.detalle || "null"); } catch (_e) { /* formato histórico */ }
  if (detalle && Number(detalle.cierre_id) === Number(cierre.id) && Number.isSafeInteger(detalle.ultima_venta_id)) {
    cierre.ultima_venta_id = detalle.ultima_venta_id;
  }
  return cierre;
}

// Separa el efectivo esperado en las dos bolsas del cierre: el cambio (saldo inicial y
// el dinero que se agregó durante la jornada) y la recaudación (ventas y demás cobros
// en efectivo). Los retiros del día salen primero de la recaudación.
function separarEfectivo(arrastre, esperado, conceptos) {
  const r = (n) => U.redondear(n, 2);
  const suma = (concepto, tipo) => conceptos
    .filter((c) => c.concepto === concepto && c.tipo === tipo).reduce((s, c) => s + Number(c.total || 0), 0);
  const neto = (concepto) => suma(concepto, "INGRESO") - suma(concepto, "EGRESO");
  const saldoInicial = r(arrastre + neto("SALDO_APERTURA"));
  const agregados = r(neto("INGRESO_DINERO") + suma("OTROS", "INGRESO"));
  const ventas = r(neto("VENTA"));
  const anulaciones = r(-neto("ANULACION_VENTA"));
  const retiros = r(-neto("RETIRO_DINERO") - neto("CIERRE_CAJA") - neto("CIERRE_TEMPORAL") + suma("OTROS", "EGRESO"));
  const cambio = r(saldoInicial + agregados);
  // Lo demás (recepción, liquidaciones de afiliados, notas de crédito…) también es
  // efectivo cobrado o devuelto en el turno.
  const otrosCobros = r(esperado - cambio - (ventas - anulaciones) + retiros);
  const cobros = r(ventas - anulaciones + otrosCobros);
  let enVentas = Math.max(0, r(cobros - retiros));
  if (enVentas > esperado) enVentas = Math.max(0, esperado);
  return {
    saldo_inicial: saldoInicial, agregados, cambio, ventas, anulaciones, otros_cobros: otrosCobros, cobros, retiros,
    esperado_ventas: r(enVentas), esperado_cambio: r(esperado - enVentas),
  };
}

async function resumenAbierto(t, ctx, caja) {
  const ultimo = await ultimoCierre(t, ctx.pid, caja.id);
  const mov = await t.get(
    `SELECT COALESCE(SUM(CASE WHEN tipo = 'INGRESO' THEN importe ELSE 0 END), 0) AS ingresos,
            COALESCE(SUM(CASE WHEN tipo = 'EGRESO' THEN importe ELSE 0 END), 0) AS egresos,
            COUNT(*) AS cantidad
     FROM predio_caja_movimiento WHERE predio_id = ? AND caja_id = ? AND cierre_id IS NULL`, [ctx.pid, caja.id]);
  const conceptos = await t.all(
    `SELECT concepto, tipo, COALESCE(SUM(importe), 0) AS total FROM predio_caja_movimiento
     WHERE predio_id = ? AND caja_id = ? AND cierre_id IS NULL GROUP BY concepto, tipo`, [ctx.pid, caja.id]);
  const saldo = await saldoCaja(t, ctx, caja.id);
  const ingresos = U.redondear(Number(mov.ingresos), 2);
  const egresos = U.redondear(Number(mov.egresos), 2);
  const saldoInicial = U.redondear(saldo - ingresos + egresos, 2);
  // Las fechas del predio tienen precisión de segundos. Las ventas posteriores
  // a un cierre pueden compartir su fecha; el ID guardado sí distingue el corte.
  const corte = ultimo && ultimo.ultima_venta_id === undefined ? "v.fecha>?" : "v.id>?";
  const desde = ultimo ? ultimo.ultima_venta_id ?? ultimo.fecha : 0;
  const parametros = [ctx.pid, caja.id, desde];
  const ventas = await t.all(
    `SELECT COALESCE(p.forma,v.forma_pago) AS forma_pago, COUNT(*) AS cantidad, SUM(COALESCE(p.importe,v.total)) AS total
     FROM predio_venta v LEFT JOIN predio_venta_pago p ON p.predio_id=v.predio_id AND p.venta_id=v.id
     WHERE v.predio_id=? AND v.caja_id=? AND ${corte} AND v.estado='CONFIRMADA' GROUP BY COALESCE(p.forma,v.forma_pago)`, parametros);
  const cantidades = await t.get(
    `SELECT COUNT(CASE WHEN v.estado='CONFIRMADA' THEN 1 END) AS confirmadas, COUNT(CASE WHEN v.estado='ANULADA' THEN 1 END) AS anuladas
     FROM predio_venta v WHERE v.predio_id=? AND v.caja_id=? AND ${corte}`, parametros);
  const porForma = ventas.map((v) => ({ forma_pago: v.forma_pago, cantidad: Number(v.cantidad), total: U.redondear(Number(v.total), 2) }));
  return {
    ultimo_cierre: ultimo || null,
    saldo_inicial: saldoInicial,
    ingresos,
    egresos,
    saldo_esperado: saldo,
    efectivo: separarEfectivo(saldoInicial, saldo, conceptos),
    ventas_cantidad: Number(cantidades.confirmadas),
    ventas_total: U.redondear(porForma.reduce((s, v) => s + v.total, 0), 2),
    ventas_efectivo: U.redondear(porForma.filter((v) => v.forma_pago === "EFECTIVO").reduce((s, v) => s + v.total, 0), 2),
    ventas_anuladas: Number(cantidades.anuladas),
    ventas_por_forma: porForma,
  };
}

// Los importes se concilian al hacer el cierre definitivo. El total vendido
// también revelaría el efectivo por resta. En ventas divididas, cada parte está
// en su medio de pago. Un MIXTO histórico sin desglose no se puede separar.
function mediosSinEfectivo(ventas) {
  return ventas.filter(v => v.forma_pago !== "EFECTIVO" && v.forma_pago !== "MIXTO");
}

function resumenVisible(ctx, r) {
  if (puedeGestionarCajas(ctx)) return r;
  return {
    ultimo_cierre: r.ultimo_cierre, ventas_cantidad: r.ventas_cantidad, ventas_anuladas: r.ventas_anuladas,
    ventas_por_forma: mediosSinEfectivo(r.ventas_por_forma),
  };
}

async function estado(ctx) {
  const db = ctx.db;
  const cajaId = cajaDelPedido(ctx, ctx.query.caja_id);
  const caja = await exigirAccesoCaja(db, ctx, cajaId);
  const boca = await N.obtener(db, ctx, "predio_boca", caja.boca_id);
  const responsable = await turnoAbierto(db, ctx.pid, cajaId);
  const jornada = responsable ? responsable.inicio.slice(0, 10) : U.hoy();
  const apertura = await aperturaVigente(db, ctx.pid, cajaId, jornada);
  const resumen = await resumenAbierto(db, ctx, caja);
  let turno = null;
  const turnoId = turnoDeCaja(ctx, cajaId);
  if (turnoId) {
    turno = await db.get(
      `SELECT COUNT(*) AS cantidad, COALESCE(SUM(total), 0) AS total FROM predio_venta
       WHERE predio_id = ? AND turno_id = ? AND estado = 'CONFIRMADA'`, [ctx.pid, turnoId]);
    turno = { cantidad: Number(turno.cantidad), ...(puedeGestionarCajas(ctx) ? { total: U.redondear(Number(turno.total), 2) } : {}) };
  }
  // Quien atiende la caja puede declarar su cambio inicial mientras nadie lo haya cargado.
  const operador = esOperador(ctx, cajaId, responsable);
  return {
    caja, jornada, responsable, boca: boca ? { id: boca.id, nombre: boca.nombre } : null, apertura: apertura || null,
    resumen: resumenVisible(ctx, resumen), turno, cambio_inicial: resumen.efectivo.saldo_inicial,
    operador, puede_declarar_apertura: operador && !apertura,
  };
}

async function cargarApertura(ctx) {
  const cajaId = U.id(ctx.body.caja_id, "La caja");
  const fecha = U.fecha(ctx.body.fecha || U.hoy(), { campo: "La fecha" });
  const importe = U.numero(ctx.body.importe, { min: 0, max: 99999999, campo: "El saldo de apertura" });
  const observacion = U.texto(ctx.body.observacion, { max: 255 });
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await turnoAbierto(t, ctx.pid, cajaId);
    if (turno && turno.inicio.slice(0, 10) !== fecha) {
      throw U.error("Esta caja tiene un turno abierto del " + turno.inicio.slice(0, 10) + ". Cerralo antes de cargar la apertura de otra jornada.", 409);
    }
    const existente = await t.get("SELECT * FROM predio_apertura WHERE predio_id = ? AND caja_id = ? AND fecha = ?", [ctx.pid, cajaId, fecha]);
    // Después de un cierre (por ejemplo, uno temporal) la apertura del día ya no vale:
    // cargarla otra vez es una apertura nueva para quien sigue, no una corrección.
    const vigente = existente ? !!(await aperturaVigente(t, ctx.pid, cajaId, fecha, "a.id")) : false;
    // La apertura fija el fondo de cambio del período abierto: lo que quedó del último
    // cierre más los saldos de apertura ya cargados. No absorbe las ventas ni los ajustes
    // del turno, así el administrador puede cargarla a distancia aunque ya estén cobrando.
    const fondo = await t.get(
      `SELECT COALESCE(SUM(CASE WHEN tipo = 'INGRESO' THEN importe ELSE -importe END), 0) AS s FROM predio_caja_movimiento
       WHERE predio_id = ? AND caja_id = ? AND (cierre_id IS NOT NULL OR concepto = 'SALDO_APERTURA')`, [ctx.pid, cajaId]);
    const diferencia = U.redondear(importe - Number(fondo?.s || 0), 2);
    let movimientoId = null;
    if (diferencia !== 0) {
      movimientoId = await N.insertar(t, ctx, "predio_caja_movimiento", {
        caja_id: cajaId, boca_id: caja.boca_id, fecha: U.fechaHora(), concepto: "SALDO_APERTURA",
        tipo: diferencia > 0 ? "INGRESO" : "EGRESO", importe: Math.abs(diferencia),
        observaciones: `Saldo de apertura declarado: ${U.pesos(importe)}${observacion ? ` · ${observacion}` : ""}`,
        usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
      });
    }
    let id;
    if (existente) {
      id = existente.id;
      await N.actualizar(t, ctx, "predio_apertura", id, {
        importe, verificacion: "PENDIENTE", verificado_por: null, verificado_fecha: null, observacion,
        movimiento_id: movimientoId || (vigente ? existente.movimiento_id : null),
      });
    } else {
      id = await N.insertar(t, ctx, "predio_apertura", { caja_id: cajaId, fecha, importe, verificacion: "PENDIENTE", observacion, movimiento_id: movimientoId });
    }
    await N.auditar(t, ctx, vigente ? "Corrección del saldo de apertura" : "Saldo de apertura", "caja", cajaId, {
      fecha, importe, anterior: vigente ? Number(existente.importe) : undefined, turno_id: turno?.id || null,
    });
    const quien = turno ? `${turno.usuario_nombre} lo confirma al contar la caja` : "Quien abra la caja lo confirma al empezar";
    return { id, mensaje: `Saldo de apertura de ${caja.nombre}: ${U.pesos(importe)}. ${quien}.` };
  });
}

// Quien abre la caja declara el cambio con el que arranca («la planta»). Sólo suma: si
// declara menos de lo que el sistema tiene asentado, la caja no se toca y queda marcado
// «no coincide» para Administración, que es quien puede corregir o retirar dinero.
async function declararApertura(ctx) {
  const cajaId = cajaDelPedido(ctx, null);
  const importe = U.numero(ctx.body.importe, { min: 0, max: 99999999, campo: "El cambio inicial" });
  const observacion = U.texto(ctx.body.observacion, { max: 120 });
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await turnoAbierto(t, ctx.pid, cajaId);
    if (!esOperador(ctx, cajaId, turno)) throw U.error("El cambio inicial lo declara quien está atendiendo la caja, desde su turno.", 403, { codigo: "SIN_TURNO" });
    await verificarOperador(t, ctx, cajaId);
    const fecha = turno.inicio.slice(0, 10);
    const existente = await t.get("SELECT * FROM predio_apertura WHERE predio_id = ? AND caja_id = ? AND fecha = ?", [ctx.pid, cajaId, fecha]);
    const vigente = existente ? await aperturaVigente(t, ctx.pid, cajaId, fecha) : null;
    if (vigente) {
      throw U.error(vigente.verificacion === "PENDIENTE"
        ? "Administración ya cargó el saldo de apertura de esta caja: contá el cambio y confirmalo."
        : "Esta caja ya tiene su saldo de apertura. Si te dieron más cambio, cargalo como dinero recibido.", 409, { codigo: "APERTURA_VIGENTE" });
    }
    // Mismo fondo que usa Administración: lo que quedó del último cierre más las aperturas ya cargadas.
    const fondo = await t.get(
      `SELECT COALESCE(SUM(CASE WHEN tipo = 'INGRESO' THEN importe ELSE -importe END), 0) AS s FROM predio_caja_movimiento
       WHERE predio_id = ? AND caja_id = ? AND (cierre_id IS NOT NULL OR concepto = 'SALDO_APERTURA')`, [ctx.pid, cajaId]);
    const asentado = U.redondear(Number(fondo?.s || 0), 2);
    const diferencia = U.redondear(importe - asentado, 2);
    const coincide = diferencia >= 0;
    const quien = N.nombreActor(ctx);
    const ahora = U.fechaHora();
    let movimientoId = null;
    if (diferencia > 0) {
      movimientoId = await N.insertar(t, ctx, "predio_caja_movimiento", {
        caja_id: cajaId, boca_id: caja.boca_id, fecha: ahora, concepto: "SALDO_APERTURA", tipo: "INGRESO", importe: diferencia,
        observaciones: `Cambio inicial declarado por ${quien}: ${U.pesos(importe)}${observacion ? ` · ${observacion}` : ""}`.slice(0, 255),
        turno_id: turno.id, usuario_id: ctx.usuario.id, usuario_nombre: quien,
      });
    }
    const datos = {
      importe: coincide ? importe : asentado, verificacion: coincide ? "CORRECTO" : "NO_COINCIDE", verificado_por: quien, verificado_fecha: ahora,
      observacion: ((coincide ? "Declarado por quien abrió la caja" : `Declaró ${U.pesos(importe)} al abrir; el sistema tenía ${U.pesos(asentado)}`)
        + (observacion ? ` · ${observacion}` : "")).slice(0, 255),
      movimiento_id: movimientoId,
    };
    let id;
    if (existente) {
      id = existente.id;
      await N.actualizar(t, ctx, "predio_apertura", id, datos);
    } else {
      id = await N.insertar(t, ctx, "predio_apertura", { caja_id: cajaId, fecha, ...datos });
    }
    await N.auditar(t, ctx, coincide ? "Cambio inicial declarado al abrir la caja" : "Cambio inicial declarado NO coincide", "caja", cajaId, {
      apertura_id: id, fecha, declarado: importe, asentado, agregado: diferencia > 0 ? diferencia : 0, turno_id: turno.id,
    });
    return {
      id, coincide, importe: datos.importe,
      mensaje: coincide ? `Quedó registrado que arrancás con ${U.pesos(importe)} de cambio.`
        : "Quedó registrado lo que declaraste, pero no coincide con lo que el sistema tiene asentado para esta caja. Administración lo va a revisar: podés seguir trabajando.",
    };
  });
}

// Dinero que recibe quien atiende la caja durante su turno (más cambio, un refuerzo).
// Sólo ingresos: retirar dinero es de Administración o Supervisión (POST /caja/ajuste).
async function registrarIngreso(ctx) {
  const cajaId = cajaDelPedido(ctx, null);
  const importe = U.numero(ctx.body.importe, { min: 0.01, max: 99999999, campo: "El importe" });
  const observaciones = U.texto(ctx.body.observaciones, { max: 255, campo: "El detalle (de quién o para qué)", requerido: true });
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await turnoAbierto(t, ctx.pid, cajaId);
    if (!esOperador(ctx, cajaId, turno)) throw U.error("El dinero recibido lo carga quien está atendiendo la caja, desde su turno.", 403, { codigo: "SIN_TURNO" });
    await verificarOperador(t, ctx, cajaId);
    const saldo = await saldoCaja(t, ctx, cajaId);
    const quien = N.nombreActor(ctx);
    const id = await N.insertar(t, ctx, "predio_caja_movimiento", {
      caja_id: cajaId, boca_id: caja.boca_id, fecha: U.fechaHora(), concepto: "INGRESO_DINERO", tipo: "INGRESO", importe, observaciones,
      turno_id: turno.id, usuario_id: ctx.usuario.id, usuario_nombre: quien,
    });
    await N.auditar(t, ctx, "Dinero recibido en la caja", "caja", cajaId, { importe, observaciones, turno_id: turno.id, saldo_anterior: saldo });
    return { id, ...(puedeGestionarCajas(ctx) ? { saldo: U.redondear(saldo + importe, 2) } : {}),
      mensaje: `Quedaron registrados ${U.pesos(importe)} recibidos en ${caja.nombre}` };
  });
}

async function verificarApertura(ctx) {
  const id = U.id(ctx.params.id);
  const correcto = ctx.body.correcto === true || ctx.body.correcto === 1 || ctx.body.correcto === "1";
  const observacion = U.texto(ctx.body.observacion, { max: 255 });
  const encontrado = ctx.body.efectivo_encontrado === undefined || ctx.body.efectivo_encontrado === null || ctx.body.efectivo_encontrado === ""
    ? null : U.numero(ctx.body.efectivo_encontrado, { min: 0, campo: "El efectivo encontrado" });
  return ctx.db.tx(async (t) => {
    const a = await N.exigir(t, ctx, "predio_apertura", id, "No encontramos el saldo de apertura", { bloquear: true });
    await exigirAccesoCaja(t, ctx, a.caja_id);
    const nota = [observacion, encontrado !== null ? `Encontró ${U.pesos(encontrado)}` : null].filter(Boolean).join(" · ") || null;
    await N.actualizar(t, ctx, "predio_apertura", id, {
      verificacion: correcto ? "CORRECTO" : "NO_COINCIDE", verificado_por: N.nombreActor(ctx), verificado_fecha: U.fechaHora(),
      observacion: nota || a.observacion,
    });
    await N.auditar(t, ctx, correcto ? "Saldo de apertura confirmado" : "Saldo de apertura NO coincide", "caja", a.caja_id, {
      apertura_id: id, importe_declarado: Number(a.importe), efectivo_encontrado: encontrado, observacion,
    });
    return {
      id,
      mensaje: correcto ? "Gracias. Quedó registrado que el saldo es correcto." : "Quedó registrado que el saldo no coincide. Comunicate con el administrador antes de empezar a cobrar.",
    };
  });
}

async function ajuste(ctx) {
  const b = ctx.body;
  const cajaId = U.id(b.caja_id, "La caja");
  const concepto = U.opcion(b.concepto, CONCEPTOS_AJUSTE, "El concepto");
  const tipo = U.opcion(b.tipo, ["INGRESO", "EGRESO"], "El tipo");
  const importe = U.numero(b.importe, { min: 0.01, max: 99999999, campo: "El importe" });
  const recibo = U.texto(b.recibo, { max: 40 });
  const observaciones = U.texto(b.observaciones, { max: 255 });
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const saldo = await saldoCaja(t, ctx, cajaId);
    if (tipo === "EGRESO" && importe > saldo + 0.001 && !b.confirmar_saldo_negativo) {
      throw U.error(`La caja tiene ${U.pesos(saldo)}: si sacás ${U.pesos(importe)} queda en negativo`, 409, { codigo: "SALDO_NEGATIVO", saldo });
    }
    const id = await N.insertar(t, ctx, "predio_caja_movimiento", {
      caja_id: cajaId, boca_id: caja.boca_id, fecha: U.fechaHora(), concepto, tipo, importe, recibo, observaciones,
      turno_id: null, usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
    });
    await N.auditar(t, ctx, "Ajuste de caja", "caja", cajaId, { concepto, tipo, importe, recibo, observaciones, saldo_anterior: saldo });
    return { id, saldo: U.redondear(saldo + (tipo === "INGRESO" ? importe : -importe), 2), mensaje: "Ajuste registrado" };
  });
}

function revisionResumen(r) {
  // La vista previa remota sale de MySQL; el escritor puede verificarla en SQLite.
  const formas = r.ventas_por_forma.map(v => [v.forma_pago, v.cantidad, v.total]).sort((a, b) => a[0].localeCompare(b[0]));
  return U.sha256(JSON.stringify([r.saldo_esperado, r.ingresos, r.egresos, r.ventas_cantidad, r.ventas_anuladas, formas]));
}

function esOperador(ctx, cajaId, turno) {
  return !!turno && Number(ctx.sesion?.caja_id) === Number(cajaId) && Number(turno.id) === Number(ctx.sesion?.turno_id);
}

async function previaCierre(ctx) {
  const cajaId = cajaDelPedido(ctx, ctx.query.caja_id);
  const caja = await exigirAccesoCaja(ctx.db, ctx, cajaId);
  const turno = await turnoAbierto(ctx.db, ctx.pid, cajaId);
  const resumen = await resumenAbierto(ctx.db, ctx, caja);
  return {
    caja, turno, resumen: resumenVisible(ctx, resumen), revision: revisionResumen(resumen),
    // El cierre temporal lo hace quien atiende la caja desde su turno.
    puede_temporal: esOperador(ctx, cajaId, turno),
  };
}

function comprobarCorte(ctx, turno, ultimo) {
  const b = ctx.body;
  if ((ctx.origen === "REMOTO" && (b.turno_id === undefined || b.ultimo_cierre_id === undefined))
    || (b.turno_id !== undefined && Number(b.turno_id || 0) !== Number(turno?.id || 0))
    || (b.ultimo_cierre_id !== undefined && Number(b.ultimo_cierre_id || 0) !== Number(ultimo?.id || 0))) {
    throw U.error("El turno o el cierre cambió. Volvé a abrir el detalle de caja.", 409);
  }
}

function comprobarRevision(ctx, r) {
  if (ctx.body.revision && ctx.body.revision !== revisionResumen(r)) {
    throw U.error("Los movimientos de caja cambiaron. Revisá nuevamente el detalle antes de cerrar.", 409);
  }
}

async function exigirSinAnulacionesPendientes(t, ctx, cajaId, anterior, mensaje) {
  const corte = anterior && anterior.ultima_venta_id === undefined ? "v.fecha>?" : "v.id>?";
  const pendiente = await t.get(`SELECT p.id FROM predio_permiso p JOIN predio_venta v ON v.predio_id=p.predio_id AND v.id=p.referencia_id
    WHERE p.predio_id=? AND v.caja_id=? AND p.tipo='ANULAR_VENTA' AND p.estado='PENDIENTE' AND v.estado='CONFIRMADA' AND ${corte} LIMIT 1`,
  [ctx.pid, cajaId, anterior?.ultima_venta_id ?? anterior?.fecha ?? 0]);
  if (pendiente) {
    throw U.error(mensaje || "Hay ventas pendientes de anulación. Administración o un supervisor autorizado debe resolverlas antes de cerrar la caja.", 409, { codigo: "ANULACIONES_PENDIENTES" });
  }
}

// Asienta un cierre: lo registra, ajusta la diferencia, saca de la caja lo que se lleva,
// cierra los movimientos y el turno y libera el puesto. Con `sinContar` (relevo) el
// efectivo sale de la caja por lo esperado, pero no se asienta un conteo que nadie hizo:
// `efectivo_contado` y `diferencia` quedan vacíos hasta que se recibe la bolsa.
async function asentarCierre(t, ctx, { caja, turno, r, contado, queda, observaciones, temporal, autorizacion, datos, detalleRetiro, sinContar = false }) {
  const cajaId = Number(caja.id);
  const diferencia = U.redondear(contado - r.saldo_esperado, 2);
  const turnoId = turno?.id || null;
  const retiro = U.redondear(contado - queda, 2);
  const ahora = U.fechaHora();
  const cierreId = await N.insertar(t, ctx, "predio_cierre", {
    caja_id: cajaId, boca_id: caja.boca_id, fecha: ahora, usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
    saldo_inicial: r.saldo_inicial, ingresos: r.ingresos, egresos: r.egresos, ventas_cantidad: r.ventas_cantidad,
    ventas_total: r.ventas_total, ventas_efectivo: r.ventas_efectivo, ventas_detalle: JSON.stringify(r.ventas_por_forma),
    saldo_esperado: r.saldo_esperado, efectivo_contado: sinContar ? null : contado, diferencia: sinContar ? null : diferencia,
    retiro, queda_en_caja: queda, observaciones,
    tipo: temporal ? "TEMPORAL" : "DEFINITIVO", estado: temporal ? "PENDIENTE" : "CERRADO",
    turno_id: turnoId, turno_inicio: turno?.inicio || null, turno_usuario_nombre: turno?.usuario_nombre || null,
    esperado_ventas: r.efectivo.esperado_ventas, esperado_cambio: r.efectivo.esperado_cambio, efectivo_detalle: JSON.stringify(r.efectivo),
    autorizacion: autorizacion.metodo,
    ...datos(ahora),
  });
  if (diferencia !== 0) {
    await N.insertar(t, ctx, "predio_caja_movimiento", {
      caja_id: cajaId, boca_id: caja.boca_id, fecha: ahora, concepto: "OTROS", tipo: diferencia > 0 ? "INGRESO" : "EGRESO",
      importe: Math.abs(diferencia), observaciones: `${diferencia > 0 ? "Sobrante" : "Faltante"} en el cierre${temporal ? " temporal" : ""} N° ${cierreId}`,
      cierre_id: cierreId, turno_id: turnoId, usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
    });
  }
  if (retiro > 0) {
    await N.insertar(t, ctx, "predio_caja_movimiento", {
      caja_id: cajaId, boca_id: caja.boca_id, fecha: ahora, concepto: temporal ? "CIERRE_TEMPORAL" : "CIERRE_CAJA", tipo: "EGRESO", importe: retiro,
      observaciones: detalleRetiro ? detalleRetiro(cierreId)
        : temporal ? `Bolsas de recaudación y de cambio en custodia · cierre temporal N° ${cierreId}` : `Retiro de la recaudación · cierre N° ${cierreId}`,
      cierre_id: cierreId, turno_id: turnoId, usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
    });
  }
  await t.run("UPDATE predio_caja_movimiento SET cierre_id = ? WHERE predio_id = ? AND caja_id = ? AND cierre_id IS NULL", [cierreId, ctx.pid, cajaId]);
  const ultimaVenta = await t.get("SELECT COALESCE(MAX(id),0) AS id FROM predio_venta WHERE predio_id=? AND caja_id=?", [ctx.pid, cajaId]);
  // Un conteo de stock que quedó sin enviar ya no se puede completar después del cierre.
  await require("./conteo").anularPendientes(t, ctx, { cajaId });
  // Las instalaciones anteriores podían tener turnos superpuestos en una caja.
  // Un único cierre contable libera todos sus turnos y tokens asociados.
  await t.run("UPDATE predio_turno SET fin=?, estado='CERRADO' WHERE predio_id=? AND caja_id=? AND estado='ABIERTO'", [ahora, ctx.pid, cajaId]);
  if (t.dialecto === "sqlite") await t.run("UPDATE predio_sesion SET boca_id=NULL, caja_id=NULL, turno_id=NULL WHERE caja_id=?", [cajaId]);
  await N.auditar(t, ctx, temporal ? "Cierre temporal de caja" : "Cierre de caja", "caja", cajaId, {
    cierre_id: cierreId, turno_id: turnoId, inicio_turno: turno?.inicio || null, autorizacion, ultima_venta_id: Number(ultimaVenta.id),
    esperado: r.saldo_esperado, contado: sinContar ? null : contado, diferencia: sinContar ? null : diferencia, retiro, queda,
    ...(sinContar ? { sin_contar: true } : {}),
    ...(temporal ? { esperado_ventas: r.efectivo.esperado_ventas, esperado_cambio: r.efectivo.esperado_cambio } : {}),
  });
  return { cierreId, diferencia, retiro, ahora };
}

function textoDiferencia(diferencia) {
  return diferencia === 0 ? "sin diferencias" : `con ${diferencia > 0 ? "sobrante" : "faltante"} de ${U.pesos(Math.abs(diferencia))}`;
}

// Cierre definitivo de una caja abierta desde la sesión del responsable.
async function cerrar(ctx) {
  if (!puedeGestionarCajas(ctx)) {
    throw U.error("Hacé un cierre temporal desde tu turno. Administración o Supervisión hace el cierre definitivo desde su cuenta.", 403, { codigo: "CIERRE_SOLO_ADMIN" });
  }
  const b = ctx.body;
  const cajaId = cajaDelPedido(ctx, b.caja_id);
  const contado = U.numero(b.efectivo_contado, { min: 0, max: 99999999, campo: "El efectivo contado" });
  const queda = U.numero(b.queda_en_caja ?? 0, { min: 0, max: 99999999, campo: "Lo que queda en la caja" });
  const observaciones = U.texto(b.observaciones, { max: 255 });
  if (queda > contado) throw U.error("Lo que queda en la caja no puede ser más que lo contado");
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await turnoAbierto(t, ctx.pid, cajaId);
    const r = await resumenAbierto(t, ctx, caja);
    comprobarCorte(ctx, turno, r.ultimo_cierre);
    comprobarRevision(ctx, r);
    await exigirSinAnulacionesPendientes(t, ctx, cajaId, r.ultimo_cierre);
    const responsable = N.nombreActor(ctx);
    const autorizacion = esAdmin(ctx) ? { metodo: "ADMIN", admin_id: ctx.usuario.id, administrador: responsable }
      : { metodo: "SUPERVISOR", supervisor_id: ctx.usuario.id, supervisor: responsable };
    const c = await asentarCierre(t, ctx, {
      caja, turno, r, contado, queda, observaciones, temporal: false, autorizacion,
      datos: (ahora) => ({ definitivo_fecha: ahora, definitivo_usuario_id: ctx.usuario.id || null, definitivo_usuario_nombre: responsable }),
    });
    return {
      id: c.cierreId, tipo: "DEFINITIVO", diferencia: c.diferencia, retiro: c.retiro,
      mensaje: c.diferencia === 0 ? "Caja cerrada sin diferencias" : `Caja cerrada ${textoDiferencia(c.diferencia)}`,
    };
  });
}

// Cierre temporal: el cajero termina su turno. El efectivo queda en dos
// bolsas con su ticket hasta que Administración o Supervisión hace el cierre definitivo.
async function cerrarTemporal(ctx) {
  const b = ctx.body;
  const cajaId = cajaDelPedido(ctx, b.caja_id);
  const enVentas = U.numero(b.efectivo_ventas, { min: 0, max: 99999999, campo: "El efectivo de la bolsa de recaudación" });
  const enCambio = U.numero(b.efectivo_cambio, { min: 0, max: 99999999, campo: "El efectivo de la bolsa de cambio" });
  const observaciones = U.texto(b.observaciones, { max: 255 });
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await turnoAbierto(t, ctx.pid, cajaId);
    if (!esOperador(ctx, cajaId, turno)) throw U.error("El cierre temporal lo hace quien está atendiendo la caja, desde su turno.", 403, { codigo: "SIN_TURNO" });
    await verificarOperador(t, ctx, cajaId);
    const r = await resumenAbierto(t, ctx, caja);
    comprobarCorte(ctx, turno, r.ultimo_cierre);
    comprobarRevision(ctx, r);
    await exigirSinAnulacionesPendientes(t, ctx, cajaId, r.ultimo_cierre);
    // Si Administración activó el conteo de stock al cerrar, primero hay que enviarlo.
    const Conteo = require("./conteo");
    await Conteo.exigirConteoDelTurno(t, ctx, turno);
    const contado = U.redondear(enVentas + enCambio, 2);
    const autorizacion = { metodo: "TEMPORAL", cajero_id: ctx.usuario.id, cajero: N.nombreActor(ctx) };
    // Todo el efectivo se va en las bolsas: la caja queda en cero para el próximo cajero.
    const c = await asentarCierre(t, ctx, {
      caja, turno, r, contado, queda: 0, observaciones, temporal: true, autorizacion,
      datos: () => ({ efectivo_ventas: enVentas, efectivo_cambio: enCambio }),
    });
    const conteo = turno ? await t.get("SELECT id FROM predio_conteo WHERE predio_id = ? AND turno_id = ? AND estado <> 'ANULADO' ORDER BY id DESC LIMIT 1",
      [ctx.pid, turno.id]) : null;
    if (conteo) await N.actualizar(t, ctx, "predio_conteo", conteo.id, { cierre_id: c.cierreId });
    const boca = await N.obtener(t, ctx, "predio_boca", caja.boca_id);
    await emitirAviso(t, ctx, {
      tipo: "CIERRE_TEMPORAL",
      titulo: `Cierre temporal N° ${c.cierreId} · ${boca?.nombre || "Caja"} · ${caja.nombre}`,
      mensaje: `${N.nombreActor(ctx)} cerró la caja en forma temporal (${textoDiferencia(c.diferencia)}). Dejó la bolsa de recaudación con ${U.pesos(enVentas)} y la de cambio con ${U.pesos(enCambio)}. Falta que Administración o Supervisión reciba las bolsas y haga el cierre definitivo. La caja quedó en $ 0: si quien sigue necesita cambio, cargale el saldo de apertura (también a distancia).`,
      detalle: { cierre_id: c.cierreId, caja_id: cajaId, efectivo_ventas: enVentas, efectivo_cambio: enCambio },
    });
    return {
      id: c.cierreId, tipo: "TEMPORAL", retiro: c.retiro,
      mensaje: `Cierre temporal N° ${c.cierreId} registrado. Guardá cada bolsa con su ticket.`,
    };
  });
}

// Relevo sin cierre: alguien toma una caja que otro usuario dejó abierta. Si el turno
// anterior no tuvo ventas ni movimientos, se libera y listo. Si tuvo, se asienta un cierre
// temporal «por relevo» sin contar: todo el efectivo esperado pasa a una única bolsa que
// guarda quien llega, la caja queda en cero y Administración o Supervisión hace el cierre
// definitivo al recibirla, igual que con cualquier cierre temporal. Así el que sigue
// trabaja con su propio cambio y lo del anterior queda separado para contarlo después.
async function relevar(t, ctx, caja, turno) {
  if (await liberarTurnoVacio(t, ctx, turno)) return { liberado: true, anterior: turno.usuario_nombre, desde: turno.inicio };
  const cajaId = Number(caja.id);
  const r = await resumenAbierto(t, ctx, caja);
  await exigirSinAnulacionesPendientes(t, ctx, cajaId, r.ultimo_cierre,
    `${turno.usuario_nombre} dejó ventas pendientes de anulación en esta caja. Administración o un supervisor autorizado debe resolverlas (también a distancia) antes del relevo.`);
  const contado = Math.max(0, r.saldo_esperado);
  const quien = N.nombreActor(ctx);
  const autorizacion = { metodo: "RELEVO", relevo_id: ctx.usuario.id, relevo: quien, anterior_id: turno.usuario_id, anterior: turno.usuario_nombre };
  // `efectivo_ventas` guarda lo que debería haber en la bolsa única (lo esperado): contra
  // eso se compara lo que recibe Administración. Nadie contó, así que no hay «contado».
  const c = await asentarCierre(t, ctx, {
    caja, turno, r, contado, queda: 0, temporal: true, autorizacion, sinContar: true,
    observaciones: `Relevo sin cierre: ${quien} tomó la caja que dejó abierta ${turno.usuario_nombre}. Efectivo sin contar.`.slice(0, 255),
    datos: () => ({ efectivo_ventas: contado, efectivo_cambio: 0 }),
    detalleRetiro: (cierreId) => `Bolsa única sin contar en custodia · relevo sin cierre N° ${cierreId}`,
  });
  const boca = await N.obtener(t, ctx, "predio_boca", caja.boca_id);
  await emitirAviso(t, ctx, {
    tipo: "CIERRE_TEMPORAL",
    titulo: `Relevo sin cierre N° ${c.cierreId} · ${boca?.nombre || "Caja"} · ${caja.nombre}`,
    mensaje: `${quien} tomó la caja que ${turno.usuario_nombre} había dejado abierta desde el ${turno.inicio}. El turno anterior quedó cerrado en forma temporal sin contar: el sistema esperaba ${U.pesos(contado)} en efectivo, que ${quien} tiene que guardar aparte en una bolsa con su ticket. Falta que Administración o Supervisión reciba esa bolsa, la cuente y haga el cierre definitivo. La caja siguió trabajando desde $ 0 con el cambio que declare ${quien}.`,
    detalle: { cierre_id: c.cierreId, caja_id: cajaId, relevo: true, anterior: turno.usuario_nombre, efectivo_ventas: contado, efectivo_cambio: 0 },
  });
  return { cierre_id: c.cierreId, anterior: turno.usuario_nombre, desde: turno.inicio };
}

// Recibe las bolsas de un cierre temporal y lo cierra en forma definitiva.
// No toca los movimientos de la caja: el efectivo ya había salido al hacer el temporal.
async function definitivoDeTemporal(ctx) {
  const id = U.id(ctx.params.id, "El cierre");
  const recVentas = U.numero(ctx.body.recibido_ventas, { min: 0, max: 99999999, campo: "Lo que hay en la bolsa de recaudación" });
  const recCambio = U.numero(ctx.body.recibido_cambio, { min: 0, max: 99999999, campo: "Lo que hay en la bolsa de cambio" });
  const observaciones = U.texto(ctx.body.observaciones, { max: 255 });
  return ctx.db.tx(async (t) => {
    const c = await N.exigir(t, ctx, "predio_cierre", id, "No encontramos el cierre", { bloquear: true });
    exigirBoca(ctx, c.boca_id, "No tenés acceso a este cierre");
    if (c.tipo !== "TEMPORAL") throw U.error("Ese cierre ya es definitivo.", 409);
    if (c.estado !== "PENDIENTE") {
      throw U.error(`Ese cierre temporal ya lo cerró ${c.definitivo_usuario_nombre || "un administrador"}${c.definitivo_fecha ? ` el ${c.definitivo_fecha}` : ""}.`, 409, { codigo: "CIERRE_YA_DEFINITIVO" });
    }
    const declarado = U.redondear(Number(c.efectivo_ventas || 0) + Number(c.efectivo_cambio || 0), 2);
    const recibido = U.redondear(recVentas + recCambio, 2);
    const diferencia = U.redondear(recibido - declarado, 2);
    const ahora = U.fechaHora();
    await N.actualizar(t, ctx, "predio_cierre", id, {
      estado: "CERRADO", definitivo_fecha: ahora, definitivo_usuario_id: ctx.usuario.id || null, definitivo_usuario_nombre: N.nombreActor(ctx),
      recibido_ventas: recVentas, recibido_cambio: recCambio, diferencia_recepcion: diferencia, observaciones_definitivo: observaciones,
    });
    // En un relevo sin cierre nadie declaró nada: lo recibido se compara con lo esperado.
    const relevo = c.autorizacion === "RELEVO";
    await N.auditar(t, ctx, "Cierre definitivo de cierre temporal", "caja", c.caja_id, {
      cierre_id: id, ...(relevo ? { esperado: declarado, relevo: true } : { declarado }), recibido, recibido_ventas: recVentas, recibido_cambio: recCambio, diferencia, observaciones,
    });
    return {
      id, diferencia_recepcion: diferencia,
      mensaje: diferencia === 0 ? `Cierre N° ${id} cerrado en forma definitiva: ${relevo ? "la bolsa coincide con lo esperado" : "las bolsas coinciden con lo declarado"}`
        : `Cierre N° ${id} cerrado en forma definitiva con ${diferencia > 0 ? "sobrante" : "faltante"} de ${U.pesos(Math.abs(diferencia))} respecto de lo ${relevo ? "esperado" : "declarado"}`,
    };
  });
}

const SQL_CIERRE = `SELECT ci.*, ca.nombre AS caja, ca.ancho_ticket, b.nombre AS boca FROM predio_cierre ci
  JOIN predio_caja ca ON ca.predio_id = ci.predio_id AND ca.id = ci.caja_id
  JOIN predio_boca b ON b.predio_id = ci.predio_id AND b.id = ci.boca_id`;

function leerJson(texto, base) {
  try { return JSON.parse(texto || "null") ?? base; } catch (_e) { return base; }
}

async function detalleCierre(ctx) {
  const id = U.id(ctx.params.id);
  const c = await ctx.db.get(`${SQL_CIERRE} WHERE ci.predio_id = ? AND ci.id = ?`, [ctx.pid, id]);
  if (!c) throw U.error("No encontramos el cierre", 404);
  if (!esAdmin(ctx) && !bocasDe(ctx).includes(Number(c.boca_id))) throw U.error("No tenés acceso a este cierre", 403);
  const config = await N.leerConfig(ctx.db, ctx);
  if (!puedeGestionarCajas(ctx)) {
    // No enviar los JSON crudos: incluyen efectivo y totales. En un relevo la
    // bolsa única no fue contada y efectivo_ventas guarda el importe esperado.
    const declarado = c.tipo === "TEMPORAL" && c.autorizacion !== "RELEVO";
    return {
      cierre: {
        id: c.id, caja: c.caja, boca: c.boca, fecha: c.fecha, usuario_nombre: c.usuario_nombre,
        tipo: c.tipo || "DEFINITIVO", estado: c.estado || "CERRADO", autorizacion: c.autorizacion,
        turno_inicio: c.turno_inicio, turno_usuario_nombre: c.turno_usuario_nombre, ventas_cantidad: c.ventas_cantidad,
        definitivo_usuario_nombre: c.definitivo_usuario_nombre, definitivo_fecha: c.definitivo_fecha,
        ...(declarado ? { efectivo_ventas: c.efectivo_ventas, efectivo_cambio: c.efectivo_cambio,
          efectivo_contado: c.efectivo_contado, observaciones: c.observaciones } : {}),
      },
      ancho: Number(c.ancho_ticket) === 58 ? 58 : 80,
      ventas_por_forma: mediosSinEfectivo(leerJson(c.ventas_detalle, [])),
      empresa: { nombre_predio: config.nombre_predio, razon_social: config.razon_social },
    };
  }
  return {
    cierre: { ...c, tipo: c.tipo || "DEFINITIVO", estado: c.estado || "CERRADO" },
    listado_recepcion: c.estado !== "PENDIENTE" && (await recepciones(ctx)).includes(Number(c.boca_id)),
    ancho: Number(c.ancho_ticket) === 58 ? 58 : 80, ventas_por_forma: leerJson(c.ventas_detalle, []), efectivo: leerJson(c.efectivo_detalle, null),
    empresa: { nombre_predio: config.nombre_predio, razon_social: config.razon_social },
  };
}

// Cierres temporales que esperan que se reciban las bolsas.
async function temporalesPendientes(ctx) {
  const alcance = alcanceCajas(ctx, "ci.boca_id");
  const filas = await ctx.db.all(`${SQL_CIERRE} WHERE ci.predio_id = ? AND ci.tipo = 'TEMPORAL' AND ci.estado = 'PENDIENTE'${alcance.sql} ORDER BY ci.id`, [ctx.pid, ...alcance.params]);
  return { cierres: filas.map((c) => ({ ...c, efectivo: leerJson(c.efectivo_detalle, null) })) };
}

// Resumen de las cajas que puede gestionar la cuenta.
async function panelCajas(ctx) {
  const alcance = alcanceCajas(ctx, "c.boca_id");
  const cajas = await ctx.db.all(
    `SELECT c.id, c.nombre, c.boca_id, b.nombre AS boca FROM predio_caja c
     JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
     WHERE c.predio_id = ? AND c.activo = 1${alcance.sql} ORDER BY b.nombre, c.nombre`, [ctx.pid, ...alcance.params]);
  const temporales = (await temporalesPendientes(ctx)).cierres;
  const salida = [];
  for (const c of cajas) {
    const r = await resumenAbierto(ctx.db, ctx, c);
    const turno = await turnoAbierto(ctx.db, ctx.pid, c.id);
    const jornada = turno ? turno.inicio.slice(0, 10) : U.hoy();
    const apertura = await aperturaVigente(ctx.db, ctx.pid, c.id, jornada, "a.id, a.importe, a.verificacion, a.verificado_por");
    salida.push({
      ...c, saldo: r.saldo_esperado, ventas_cantidad: r.ventas_cantidad, ventas_total: r.ventas_total, ultimo_cierre: r.ultimo_cierre,
      apertura: apertura || null, turno: turno || null,
      temporales_pendientes: temporales.filter((x) => Number(x.caja_id) === Number(c.id)).length,
    });
  }
  return { cajas: salida, temporales, listado_recepcion: (await recepciones(ctx)).length > 0 };
}

async function configurarComanda(ctx) {
  const id = U.id(ctx.params.id, "La caja");
  if (typeof ctx.body.imprimir_comanda !== "boolean") throw U.error("Indicá si la caja imprime comanda");
  if (!puedeGestionarCajas(ctx) && Number(ctx.sesion?.caja_id) !== id) throw U.error("Sólo podés cambiar la comanda de la caja en la que estás trabajando", 403);
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, id);
    if (!Number(caja.activo)) throw U.error("La caja está deshabilitada", 409);
    await N.actualizar(t, ctx, "predio_caja", id, { imprimir_comanda: ctx.body.imprimir_comanda ? 1 : 0 });
    if (!!Number(caja.imprimir_comanda) !== ctx.body.imprimir_comanda) {
      await N.auditar(t, ctx, "Configuración de comanda de caja", "caja", id, { imprimir_comanda: { antes: !!Number(caja.imprimir_comanda), despues: ctx.body.imprimir_comanda } });
    }
    return { id, imprimir_comanda: ctx.body.imprimir_comanda, mensaje: ctx.body.imprimir_comanda ? "Esta caja imprimirá una copia para preparación" : "Esta caja ya no imprimirá la comanda de preparación" };
  });
}

module.exports = {
  ultimoCierre,
  saldoCaja,
  separarEfectivo,
  relevar,
  APERTURA_VIGENTE,
  alcanceCajas,
  rutas: [
    { m: "GET", p: "/caja/estado", h: estado },
    { m: "GET", p: "/caja/panel", h: panelCajas, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/cajas/:id/comanda", h: configurarComanda, escritura: true },
    { m: "POST", p: "/caja/apertura", h: cargarApertura, escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/caja/apertura/declarar", h: declararApertura, escritura: true, soloLocal: true },
    { m: "POST", p: "/caja/apertura/:id/verificar", h: verificarApertura, escritura: true },
    { m: "POST", p: "/caja/ingreso", h: registrarIngreso, escritura: true, soloLocal: true },
    { m: "POST", p: "/caja/ajuste", h: ajuste, escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/caja/cierre/previa", h: previaCierre },
    { m: "POST", p: "/caja/cierre", h: cerrar, escritura: true },
    { m: "POST", p: "/caja/cierre/temporal", h: cerrarTemporal, escritura: true, soloLocal: true },
    { m: "GET", p: "/caja/temporales", h: temporalesPendientes, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/caja/cierres/:id", h: detalleCierre },
    { m: "POST", p: "/caja/cierres/:id/definitivo", h: definitivoDeTemporal, escritura: true, roles: ROLES_GESTION_CAJA },
  ],
};
