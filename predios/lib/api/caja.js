"use strict";

// Caja: saldo de apertura (lo carga quien gestiona la caja y lo confirma el cajero),
// ajustes manuales, cierre de caja y estado del día. El saldo de cada caja es la suma
// de sus movimientos: ingresos menos egresos.
//
// En Miramar los turnos no cortan la caja. La cierran Administración y Supervisión.
// En los demás predios también puede cerrarla quien la atiende. Se decide cuánto
// queda para el próximo turno y lo demás se registra como retiro. El cajero cuenta a
// ciegas: nunca ve lo que esperaba el sistema ni la diferencia.
//
// Fuera de Miramar, si alguien se fue sin cerrar, quien llega cuenta el efectivo y con ese
// conteo queda cerrado el turno anterior (relevar). Un cierre mal hecho lo anula
// Administración o Supervisión para hacerlo de nuevo (anularCierre): el anulado queda como si
// no se hubiera hecho y en su lugar vale el nuevo, con otro número. Las ventas no se tocan.
//
// Hasta diciembre de 2026 el cajero hacía un cierre temporal, con el efectivo en dos
// bolsas. Los que quedaron por completar se completan con definitivoDeTemporal.

const U = require("../util");
const N = require("../negocio");
const { ticketVenta } = require("../tickets-venta");
const { esAdmin, esSupervisor, puedeGestionarCajas, exigirBoca, bocasDe, turnoDeCaja, ROLES_GESTION_CAJA } = require("./comun");
const { emitirAviso } = require("../avisos");

const { turnoAbierto, verificarOperador, liberarTurnoVacio, finalizarTurno } = require("../turnos-caja");

const CONCEPTOS_AJUSTE = ["CIERRE_CAJA", "INGRESO_DINERO", "RETIRO_DINERO", "OTROS"];
const { ACCIONES_CIERRE, leerJson, lugarDe, ultimaVenta, ultimoCierre, cierreQueReemplaza, cierrePorRehacer, cierresDeJornada } = require("../cierres");
const { bocasPermitidas: recepciones } = require("./ventas-recepcion");

// Al declarar $0 no se genera un movimiento. Si el cierre sin arrastre cae en el
// mismo segundo, el orden de auditoría distingue la apertura consumida de una nueva.
// Volver a contar un cierre no vuelve a cortar la caja.
const CORTE_SIN_MOVIMIENTO = `a.movimiento_id IS NULL AND ci.efectivo_detalle LIKE '%"sin_arrastre":true%'
  AND EXISTS (SELECT 1 FROM predio_auditoria corte
    WHERE corte.predio_id = ci.predio_id AND corte.entidad = 'caja' AND corte.entidad_id = ci.caja_id
      AND corte.accion = 'Cierre de caja' AND corte.fecha >= ci.fecha
      AND CAST(JSON_EXTRACT(corte.detalle, '$.cierre_id') AS SIGNED) =
        COALESCE(CAST(JSON_EXTRACT(ci.efectivo_detalle, '$.corte_original') AS SIGNED), ci.id)
      AND NOT EXISTS (SELECT 1 FROM predio_auditoria alta
        WHERE alta.predio_id = corte.predio_id AND alta.entidad = 'caja' AND alta.entidad_id = corte.entidad_id
          AND alta.id > corte.id AND alta.accion IN ('Saldo de apertura', 'Corrección del saldo de apertura',
            'Cambio inicial declarado al abrir la caja', 'Cambio inicial declarado NO coincide')
          AND CAST(JSON_EXTRACT(alta.detalle, '$.apertura_id') AS SIGNED) = a.id))`;

// Un saldo de apertura deja de describir la caja cuando hay un cierre posterior: el
// cajero que sigue no hereda lo que cargó o confirmó el anterior. Las fechas tienen
// precisión de segundos; si el movimiento de la apertura ya entró en un cierre, ese
// cierre la consumió aunque haya ocurrido en el mismo segundo. Un cierre anulado no cuenta.
const APERTURA_VIGENTE = `NOT EXISTS (SELECT 1 FROM predio_cierre ci WHERE ci.predio_id = a.predio_id AND ci.caja_id = a.caja_id
  AND COALESCE(ci.estado, 'CERRADO') <> 'ANULADO'
  AND (ci.fecha > COALESCE(a.fecha_modificacion, a.fecha_creacion)
    OR (ci.fecha = COALESCE(a.fecha_modificacion, a.fecha_creacion) AND ${CORTE_SIN_MOVIMIENTO})))
  AND NOT EXISTS (SELECT 1 FROM predio_caja_movimiento am JOIN predio_cierre ac ON ac.predio_id = am.predio_id AND ac.id = am.cierre_id
  WHERE am.predio_id = a.predio_id AND am.id = a.movimiento_id AND COALESCE(ac.estado, 'CERRADO') <> 'ANULADO'
  AND ac.fecha >= COALESCE(a.fecha_modificacion, a.fecha_creacion))`;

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

// Separa el efectivo esperado en dos: el cambio (saldo inicial y el dinero que se agregó
// durante la jornada) y la recaudación (ventas y demás cobros en efectivo). Los retiros
// del día salen primero de la recaudación.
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

// El cajero cuenta a ciegas y Administración concilia. El total vendido también
// revelaría el efectivo por resta. En ventas divididas, cada parte está en su
// medio de pago. Un MIXTO histórico sin desglose no se puede separar.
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

// Si ya se cobró en otro turno de esta caja, el dinero recibido sigue dentro
// del mismo período. No volver a pedirlo ni sumarlo como fondo de cambio.
async function continuaCaja(t, ctx, turno, ultimo) {
  if (ctx.codigoPredio !== "MIRAMAR" || !turno) return false;
  const corte = ultimo && ultimo.ultima_venta_id === undefined ? "fecha>?" : "id>?";
  const params = [ctx.pid, turno.caja_id, turno.id];
  return !!(await t.get(`SELECT id FROM predio_venta WHERE predio_id=? AND caja_id=? AND COALESCE(turno_id,0)<>? AND ${corte} LIMIT 1`,
    [...params, ultimo?.ultima_venta_id ?? ultimo?.fecha ?? 0])
    || await t.get(`SELECT id FROM predio_caja_movimiento WHERE predio_id=? AND caja_id=? AND turno_id<>? AND cierre_id IS NULL LIMIT 1`, params));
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
  const continua = operador && !apertura && await continuaCaja(db, ctx, responsable, resumen.ultimo_cierre);
  return {
    caja, jornada, responsable, boca: boca ? { id: boca.id, nombre: boca.nombre } : null, apertura: apertura || null,
    resumen: resumenVisible(ctx, resumen), turno, cambio_inicial: resumen.efectivo.saldo_inicial,
    por_rehacer: await cierrePorRehacer(db, ctx.pid, cajaId),
    operador, puede_declarar_apertura: operador && !apertura && !continua, continua,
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
    // Después de un cierre la apertura del día ya no vale: cargarla otra vez es una
    // apertura nueva para quien sigue, no una corrección.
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
      apertura_id: id, fecha, importe, anterior: vigente ? Number(existente.importe) : undefined, turno_id: turno?.id || null,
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
    if (ctx.codigoPredio === "MIRAMAR" && await continuaCaja(t, ctx, turno, await ultimoCierre(t, ctx.pid, cajaId))) {
      throw U.error("La caja sigue abierta desde el turno anterior. Si te dieron más cambio, cargalo como dinero recibido.", 409, { codigo: "CAJA_CONTINUA" });
    }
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
  const previa = await N.exigir(ctx.db, ctx, "predio_apertura", id, "No encontramos el saldo de apertura");
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, previa.caja_id, true);
    const a = await aperturaVigente(t, ctx.pid, caja.id, previa.fecha);
    if (!a || Number(a.id) !== id) {
      throw U.error("La caja ya se cerró. Volvé a abrir el detalle para revisar el cambio de este turno.", 409, { codigo: "APERTURA_CERRADA" });
    }
    // La apertura de otro turno del mismo día puede reutilizar el ID de la anterior.
    if (!puedeGestionarCajas(ctx) && ctx.codigoPredio === "MIRAMAR") {
      const turno = await verificarOperador(t, ctx, caja.id);
      if (!esOperador(ctx, caja.id, turno)) throw U.error("Volvé a elegir tu caja para confirmar el cambio.", 409, { codigo: "SIN_TURNO" });
    }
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

// El arqueo se hace con los movimientos abiertos. Para mostrar lo facturado
// también se incluyen los turnos ya asentados por la versión anterior, sin
// trasladar su efectivo ni sus diferencias a un segundo cierre.
async function ventasDeJornada(ctx, cierre) {
  const cortes = await cierresDeJornada(ctx.db, ctx.pid, cierre);
  const porForma = new Map();
  let cantidad = 0, total = 0, completo = true;
  for (const c of cortes) {
    cantidad += Number(c.ventas_cantidad);
    const centavos = Math.round(Number(c.ventas_total) * 100);
    total += centavos;
    const medios = c.ventas_por_forma || leerJson(c.ventas_detalle, []);
    let suma = 0;
    for (const p of Array.isArray(medios) ? medios : []) {
      const forma = p.forma_pago;
      const importe = Math.round(Number(p.total) * 100);
      const anterior = porForma.get(forma) || { forma_pago: forma, cantidad: 0, total: 0 };
      anterior.cantidad += Number(p.cantidad);
      anterior.total += importe;
      porForma.set(forma, anterior);
      suma += importe;
      if (forma === "MIXTO") completo = false;
    }
    if (suma !== centavos) completo = false;
  }
  return {
    cierres: cortes.filter(c => c.id).map(c => Number(c.id)), ventas_cantidad: cantidad, ventas_total: total / 100,
    ventas_por_forma: Array.from(porForma.values(), p => ({ ...p, total: p.total / 100 })), completo,
  };
}

async function previaCierre(ctx) {
  const cajaId = cajaDelPedido(ctx, ctx.query.caja_id);
  const caja = await exigirAccesoCaja(ctx.db, ctx, cajaId);
  const turno = await turnoAbierto(ctx.db, ctx.pid, cajaId);
  const resumen = await resumenAbierto(ctx.db, ctx, caja);
  const gestiona = puedeGestionarCajas(ctx);
  const miramar = ctx.codigoPredio === "MIRAMAR";
  return {
    caja, turno, resumen: resumenVisible(ctx, resumen), revision: revisionResumen(resumen),
    ...(miramar && gestiona ? { jornada: await ventasDeJornada(ctx, { ...resumen, caja_id: cajaId, boca_id: caja.boca_id }) } : {}),
    sin_arrastre: miramar,
    // El cambio lo cargó o lo contó quien atiende la caja: no revela lo que espera el sistema.
    cambio: resumen.efectivo.cambio,
    por_rehacer: await cierrePorRehacer(ctx.db, ctx.pid, cajaId),
    puede_cerrar: gestiona || (!miramar && esOperador(ctx, cajaId, turno)),
    puede_terminar_turno: miramar && !gestiona && esOperador(ctx, cajaId, turno),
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

// Movimiento que genera un cierre: la diferencia, el retiro o su anulación. Queda dentro del
// propio cierre y no cuenta para el turno que sigue. El texto termina con el número del
// cierre: así se los distingue de los movimientos del turno (deshacerCierre).
function movimientoDeCierre(t, ctx, cierre, { concepto, importe, observaciones, fecha, turnoId = null }) {
  return N.insertar(t, ctx, "predio_caja_movimiento", {
    caja_id: cierre.caja_id, boca_id: cierre.boca_id, fecha, concepto, tipo: importe > 0 ? "INGRESO" : "EGRESO",
    importe: Math.abs(importe), observaciones: `${observaciones} N° ${cierre.id}`,
    cierre_id: cierre.id, turno_id: turnoId, usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
  });
}

// Incluir los temporales y las correcciones de versiones anteriores. El sufijo solo
// no basta: un ajuste manual del mismo segundo puede decir, por ejemplo, «Recibo N° 25».
const TEXTOS_CIERRE = [
  "Faltante en el cierre", "Sobrante en el cierre", "Retiro de la recaudación · cierre",
  "Corrección de lo contado · cierre", "Corrección del retiro · cierre",
  "Faltante en el cierre temporal", "Sobrante en el cierre temporal",
  "Bolsas de recaudación y de cambio en custodia · cierre temporal", "Bolsas en custodia · cierre temporal",
  "Bolsa única sin contar en custodia · relevo sin cierre",
];
const GENERADOS_POR_CIERRE = `concepto IN ('OTROS', 'CIERRE_CAJA', 'CIERRE_TEMPORAL') AND fecha >= ?
  AND COALESCE(observaciones, '') IN (${TEXTOS_CIERRE.map(() => "?").join(",")})`;
const propiosDe = (ctx, c) => [ctx.pid, c.caja_id, c.id, c.fecha, ...TEXTOS_CIERRE.map(texto => `${texto} N° ${c.id}`)];

// La diferencia y lo que se retira, para que la caja quede con lo que se dejó.
async function generarMovimientos(t, ctx, cierre, { diferencia, retiro, fecha, turnoId }) {
  if (diferencia !== 0) {
    await movimientoDeCierre(t, ctx, cierre, {
      concepto: "OTROS", importe: diferencia, fecha, turnoId, observaciones: `${diferencia > 0 ? "Sobrante" : "Faltante"} en el cierre`,
    });
  }
  if (retiro > 0) {
    await movimientoDeCierre(t, ctx, cierre, { concepto: "CIERRE_CAJA", importe: -retiro, fecha, turnoId, observaciones: "Retiro de la recaudación · cierre" });
  }
}

// Asienta un cierre: lo registra, ajusta la diferencia, saca de la caja lo que se lleva,
// cierra los movimientos y el turno y libera el puesto.
async function asentarCierre(t, ctx, { caja, turno, r, contado, queda, observaciones, autorizacion }) {
  const cajaId = Number(caja.id);
  const sinSaldo = ctx.codigoPredio === "MIRAMAR";
  if (autorizacion.metodo === "RELEVO") {
    // Las pantallas viejas anuncian que el dinero sigue en la caja. No
    // registrar un retiro sin que se haya mostrado el destino del conteo.
    if (sinSaldo !== (ctx.body.sin_arrastre === true)) {
      throw U.error("Actualizá la página con F5 y revisá el retiro de efectivo antes de tomar la caja.", 409, { codigo: "PAGINA_ANTERIOR" });
    }
    queda = sinSaldo ? 0 : contado;
  }
  if (sinSaldo && queda !== 0) {
    throw U.error("En Miramar se retira todo al cerrar. Actualizá la página y declará el cambio al iniciar la próxima caja.", 409, { codigo: "CIERRE_SIN_ARRASTRE" });
  }
  const diferencia = U.redondear(contado - r.saldo_esperado, 2);
  const turnoId = turno?.id || null;
  const retiro = U.redondear(contado - queda, 2);
  const ahora = U.fechaHora();
  const quien = N.nombreActor(ctx);
  // Si el último cierre se anuló y la caja había quedado abierta, este es el que lo reemplaza.
  const anulado = await cierrePorRehacer(t, ctx.pid, cajaId);
  if (ctx.body.por_rehacer_id !== undefined && Number(ctx.body.por_rehacer_id || 0) !== (anulado?.id || 0)) {
    throw U.error("Cambió el cierre que faltaba hacer de nuevo. Volvé a abrir la caja para revisar el turno.", 409);
  }
  const relacion = anulado ? { reemplaza: anulado.id, lugar: anulado.lugar } : {};
  if (sinSaldo) relacion.sin_arrastre = true;
  const cierreId = await N.insertar(t, ctx, "predio_cierre", {
    caja_id: cajaId, boca_id: caja.boca_id, fecha: ahora, usuario_id: ctx.usuario.id, usuario_nombre: quien,
    saldo_inicial: r.saldo_inicial, ingresos: r.ingresos, egresos: r.egresos, ventas_cantidad: r.ventas_cantidad,
    ventas_total: r.ventas_total, ventas_efectivo: r.ventas_efectivo, ventas_detalle: JSON.stringify(r.ventas_por_forma),
    saldo_esperado: r.saldo_esperado, efectivo_contado: contado, diferencia, retiro, queda_en_caja: queda, observaciones,
    tipo: "DEFINITIVO", estado: "CERRADO",
    turno_id: turnoId, turno_inicio: turno?.inicio || null, turno_usuario_nombre: turno?.usuario_nombre || null,
    esperado_ventas: r.efectivo.esperado_ventas, esperado_cambio: r.efectivo.esperado_cambio, efectivo_detalle: JSON.stringify({ ...relacion, ...r.efectivo }),
    autorizacion: autorizacion.metodo,
    definitivo_fecha: ahora, definitivo_usuario_id: ctx.usuario.id || null, definitivo_usuario_nombre: quien,
  });
  await generarMovimientos(t, ctx, { id: cierreId, caja_id: cajaId, boca_id: caja.boca_id }, { diferencia, retiro, fecha: ahora, turnoId });
  await t.run("UPDATE predio_caja_movimiento SET cierre_id = ? WHERE predio_id = ? AND caja_id = ? AND cierre_id IS NULL", [cierreId, ctx.pid, cajaId]);
  const ultima = await t.get("SELECT COALESCE(MAX(id),0) AS id FROM predio_venta WHERE predio_id=? AND caja_id=?", [ctx.pid, cajaId]);
  // Un conteo de stock que quedó sin enviar ya no se puede completar después del cierre.
  await require("./conteo").anularPendientes(t, ctx, { cajaId });
  // En Miramar puede haber varios turnos ya terminados antes del único cierre.
  if (ctx.codigoPredio === "MIRAMAR") {
    await t.run(`UPDATE predio_conteo SET cierre_id=? WHERE predio_id=? AND caja_id=?
      AND turno_id IS NOT NULL AND cierre_id IS NULL AND estado <> 'ANULADO'`, [cierreId, ctx.pid, cajaId]);
  } else if (turno) {
    const conteo = await t.get("SELECT id FROM predio_conteo WHERE predio_id = ? AND turno_id = ? AND estado <> 'ANULADO' ORDER BY id DESC LIMIT 1",
      [ctx.pid, turno.id]);
    if (conteo) await N.actualizar(t, ctx, "predio_conteo", conteo.id, { cierre_id: cierreId });
  }
  // Las instalaciones anteriores podían tener turnos superpuestos en una caja.
  // Un único cierre contable libera todos sus turnos y tokens asociados.
  await t.run("UPDATE predio_turno SET fin=?, estado='CERRADO' WHERE predio_id=? AND caja_id=? AND estado='ABIERTO'", [ahora, ctx.pid, cajaId]);
  if (t.dialecto === "sqlite") await t.run("UPDATE predio_sesion SET boca_id=NULL, caja_id=NULL, turno_id=NULL WHERE caja_id=?", [cajaId]);
  await N.auditar(t, ctx, "Cierre de caja", "caja", cajaId, {
    cierre_id: cierreId, turno_id: turnoId, inicio_turno: turno?.inicio || null, autorizacion, ultima_venta_id: Number(ultima.id),
    esperado: r.saldo_esperado, contado, diferencia, retiro, queda, reemplaza: relacion.reemplaza,
  });
  return { cierreId, diferencia, retiro, queda, ahora, sinSaldo };
}

function textoDiferencia(diferencia) {
  return diferencia === 0 ? "sin diferencias" : `con ${diferencia > 0 ? "sobrante" : "faltante"} de ${U.pesos(Math.abs(diferencia))}`;
}

function leerContado(ctx) {
  return U.numero(ctx.body.efectivo_contado, { min: 0, max: 99999999, campo: "El efectivo contado" });
}

function leerQueda(ctx, contado, siFalta) {
  const queda = U.numero(ctx.body.queda_en_caja ?? siFalta, { min: 0, max: 99999999, campo: "Lo que queda en la caja" });
  if (queda > contado) throw U.error("Lo que queda en la caja no puede ser más que lo contado");
  return queda;
}

async function lugarDeCaja(t, ctx, caja) {
  const boca = await N.obtener(t, ctx, "predio_boca", caja.boca_id);
  return `${boca?.nombre || "Caja"} · ${caja.nombre}`;
}

// El cajero de Miramar libera su puesto sin retirar dinero ni cortar las ventas.
async function terminarTurno(ctx) {
  if (ctx.codigoPredio !== "MIRAMAR") throw U.error("Esta operación es para el cajero de Miramar.", 403);
  const cajaId = cajaDelPedido(ctx, ctx.body.caja_id);
  return ctx.db.tx(async t => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await verificarOperador(t, ctx, cajaId);
    if (!esOperador(ctx, cajaId, turno) || Number(ctx.body.turno_id) !== Number(turno.id)) {
      throw U.error("Cambió el turno. Volvé a elegir tu caja.", 409, { codigo: "SIN_TURNO" });
    }
    const r = await resumenAbierto(t, ctx, caja);
    comprobarCorte(ctx, turno, r.ultimo_cierre);
    comprobarRevision(ctx, r);
    await exigirSinAnulacionesPendientes(t, ctx, cajaId, r.ultimo_cierre);
    await require("./conteo").exigirConteoDelTurno(t, ctx, turno);
    await finalizarTurno(t, ctx, turno, "Fin de turno sin cierre de caja");
    return { turno_id: turno.id, mensaje: "Terminaste tu turno. Las ventas y el efectivo siguen en la caja para el cierre de Administración." };
  });
}

async function cerrar(ctx) {
  const gestiona = puedeGestionarCajas(ctx);
  if (!gestiona && ctx.codigoPredio === "MIRAMAR") {
    throw U.error("En Miramar solo Administración y Supervisión cierran la caja. Actualizá la página con F5 y elegí «Terminar turno».", 403, { codigo: "CIERRE_GESTION" });
  }
  const cajaId = cajaDelPedido(ctx, ctx.body.caja_id);
  const contado = leerContado(ctx);
  const queda = leerQueda(ctx, contado, 0);
  const observaciones = U.texto(ctx.body.observaciones, { max: 255 });
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, cajaId, true);
    const turno = await turnoAbierto(t, ctx.pid, cajaId);
    if (!gestiona) {
      if (!esOperador(ctx, cajaId, turno)) throw U.error("La caja la cierra quien la está atendiendo, desde su turno.", 403, { codigo: "SIN_TURNO" });
      await verificarOperador(t, ctx, cajaId);
    }
    const r = await resumenAbierto(t, ctx, caja);
    comprobarCorte(ctx, turno, r.ultimo_cierre);
    comprobarRevision(ctx, r);
    await exigirSinAnulacionesPendientes(t, ctx, cajaId, r.ultimo_cierre);
    // Si Administración activó el conteo de stock al cerrar, el cajero primero lo envía.
    await require("./conteo").exigirConteoDelTurno(t, ctx, turno);
    const quien = N.nombreActor(ctx);
    const autorizacion = esAdmin(ctx) ? { metodo: "ADMIN", admin_id: ctx.usuario.id, administrador: quien }
      : gestiona ? { metodo: "SUPERVISOR", supervisor_id: ctx.usuario.id, supervisor: quien }
        : { metodo: "CAJERO", cajero_id: ctx.usuario.id, cajero: quien };
    const c = await asentarCierre(t, ctx, { caja, turno, r, contado, queda, observaciones, autorizacion });
    const hecho = { id: c.cierreId, tipo: "DEFINITIVO", retiro: c.retiro, queda };
    if (gestiona) {
      return { ...hecho, diferencia: c.diferencia, mensaje: c.diferencia === 0 ? "Caja cerrada sin diferencias" : `Caja cerrada ${textoDiferencia(c.diferencia)}` };
    }
    await emitirAviso(t, ctx, {
      tipo: "CIERRE_CAJA", titulo: `Cierre N° ${c.cierreId} · ${await lugarDeCaja(t, ctx, caja)}`.slice(0, 180),
      mensaje: `${quien} cerró la caja ${textoDiferencia(c.diferencia)}. Contó ${U.pesos(contado)}: se retiraron ${U.pesos(c.retiro)} y quedaron ${U.pesos(queda)} para el próximo turno. Si algo quedó mal, abrí el cierre y anulalo para hacerlo de nuevo.`,
      detalle: { cierre_id: c.cierreId, caja_id: cajaId },
    });
    // La respuesta no dice si coincidió: el cajero cuenta a ciegas.
    return { ...hecho, mensaje: `Caja cerrada. Quedó registrado el cierre N° ${c.cierreId}.` };
  });
}

// Una página que quedó abierta desde antes de esta versión todavía ofrece el cierre temporal.
async function cierreDeVersionAnterior() {
  throw U.error("El sistema se actualizó y ahora el cierre de caja es uno solo. Actualizá la página con la tecla F5 y cerrá la caja de nuevo.", 409, { codigo: "PAGINA_ANTERIOR" });
}

// Alguien toma una caja que otro usuario dejó abierta. Si el turno anterior no tuvo ventas
// ni movimientos, se libera y listo. Si tuvo, quien llega cuenta el efectivo (a ciegas) y
// con ese conteo se cierra el turno anterior. En Recepción se entrega íntegro,
// en las otras bocas queda como apertura de quien toma la caja.
async function relevar(t, ctx, caja, turno, efectivo) {
  const anterior = { anterior: turno.usuario_nombre, desde: turno.inicio };
  if (await liberarTurnoVacio(t, ctx, turno)) return { liberado: true, ...anterior };
  if (efectivo === undefined || efectivo === null || efectivo === "") {
    throw U.error("Contá el efectivo que hay en la caja y anotalo para tomarla.", 409, { codigo: "FALTA_CONTAR" });
  }
  const contado = U.numero(efectivo, { min: 0, max: 99999999, campo: "El efectivo contado" });
  const r = await resumenAbierto(t, ctx, caja);
  await exigirSinAnulacionesPendientes(t, ctx, caja.id, r.ultimo_cierre,
    `${turno.usuario_nombre} dejó ventas pendientes de anulación en esta caja. Administración o un supervisor autorizado debe resolverlas (también a distancia) antes de que la tomes.`);
  const quien = N.nombreActor(ctx);
  const c = await asentarCierre(t, ctx, {
    caja, turno, r, contado,
    observaciones: `${turno.usuario_nombre} se fue sin cerrar. ${quien} contó el efectivo al tomar la caja.`.slice(0, 255),
    autorizacion: { metodo: "RELEVO", relevo_id: ctx.usuario.id, relevo: quien, anterior_id: turno.usuario_id, anterior: turno.usuario_nombre },
  });
  await emitirAviso(t, ctx, {
    tipo: "CIERRE_CAJA", titulo: `Cierre N° ${c.cierreId} · ${await lugarDeCaja(t, ctx, caja)}`.slice(0, 180),
    mensaje: `${turno.usuario_nombre} se fue sin cerrar la caja y ${quien} la tomó para seguir trabajando. Contó ${U.pesos(contado)}. El turno de ${turno.usuario_nombre} quedó cerrado ${textoDiferencia(c.diferencia)}. ${c.sinSaldo ? "Se retiró todo. El nuevo turno empieza en cero." : "Ese efectivo sigue en la caja."} Si algo quedó mal, abrí el cierre y anulalo para hacerlo de nuevo.`,
    detalle: { cierre_id: c.cierreId, caja_id: Number(caja.id), relevo: true, anterior: turno.usuario_nombre },
    leidoPorAutor: esAdmin(ctx),
  });
  return { cierre_id: c.cierreId, contado, ...anterior, ...(c.sinSaldo ? { sin_arrastre: true } : {}) };
}

const NOTA_APERTURA_RELEVO = "Contado al tomar la caja · cierre N°";

// Quien tomó la caja ya contó el efectivo: ese conteo es el saldo con el que arranca.
async function aperturaPorRelevo(t, ctx, { cajaId, jornada, relevo }) {
  const datos = {
    importe: relevo.contado, verificacion: "CORRECTO", verificado_por: N.nombreActor(ctx), verificado_fecha: U.fechaHora(),
    observacion: `${NOTA_APERTURA_RELEVO} ${relevo.cierre_id}`, movimiento_id: null,
  };
  const existente = await t.get("SELECT id FROM predio_apertura WHERE predio_id = ? AND caja_id = ? AND fecha = ?", [ctx.pid, cajaId, jornada]);
  if (existente) await N.actualizar(t, ctx, "predio_apertura", existente.id, datos);
  else await N.insertar(t, ctx, "predio_apertura", { caja_id: cajaId, fecha: jornada, ...datos });
}

// ------------------------------------------------------------------ anular un cierre
const aNumero = (v) => (v === null || v === undefined ? null : Number(v));

// Identifica el cierre tal como se lo mostró: una orden a distancia atrasada no pisa otra.
function revisionCierre(c) {
  return U.sha256(JSON.stringify([Number(c.id), c.estado || "CERRADO", aNumero(c.efectivo_contado), aNumero(c.queda_en_caja),
    aNumero(c.recibido_ventas), aNumero(c.recibido_cambio)]));
}

// Si el cambio coincide con lo que quedó, la nueva apertura no genera movimiento. Los ID
// de auditoría distinguen el orden aun en el mismo segundo. Volver a contar un cierre
// (reemplazo con motivo) no inicia otro turno ni deja sin efecto una apertura posterior.
async function hayAperturaPosterior(db, ctx, c) {
  const acciones = [...ACCIONES_CIERRE, "Saldo de apertura", "Corrección del saldo de apertura",
    "Cambio inicial declarado al abrir la caja", "Cambio inicial declarado NO coincide", "Saldo de apertura confirmado", "Saldo de apertura NO coincide"];
  const registros = await db.all(`SELECT accion, detalle FROM predio_auditoria
    WHERE predio_id = ? AND entidad = 'caja' AND entidad_id = ? AND fecha >= ?
    AND accion IN (${acciones.map(() => "?").join(",")}) ORDER BY id DESC`, [ctx.pid, c.caja_id, c.fecha, ...acciones]);
  for (const r of registros) {
    if (!ACCIONES_CIERRE.includes(r.accion)) return true;
    const detalle = leerJson(r.detalle, {});
    if (!detalle.reemplaza || !detalle.motivo) return false;
  }
  return false;
}

// Por qué la caja ya no se puede volver a abrir como estaba antes de un cierre. Null: se puede.
async function motivoSinReabrir(db, ctx, c) {
  const ultimo = await ultimoCierre(db, ctx.pid, c.caja_id);
  if (Number(ultimo?.id) !== Number(c.id)) return `después se hizo el cierre N° ${ultimo?.id}`;
  const pendiente = await cierrePorRehacer(db, ctx.pid, c.caja_id);
  if (pendiente) return `todavía falta hacer de nuevo el cierre N° ${pendiente.id}`;
  const turno = await turnoAbierto(db, ctx.pid, c.caja_id);
  const cerrado = c.turno_id ? await N.obtener(db, ctx, "predio_turno", c.turno_id) : null;
  if (turno && Number(turno.usuario_id) !== Number(cerrado?.usuario_id)) return `${turno.usuario_nombre} ya está atendiendo la caja`;
  const corte = ultimo.ultima_venta_id === undefined ? "fecha>?" : "id>?";
  const hubo = await db.get("SELECT id FROM predio_caja_movimiento WHERE predio_id=? AND caja_id=? AND cierre_id IS NULL LIMIT 1", [ctx.pid, c.caja_id])
    || await db.get(`SELECT id FROM predio_venta WHERE predio_id=? AND caja_id=? AND ${corte} LIMIT 1`, [ctx.pid, c.caja_id, ultimo.ultima_venta_id ?? ultimo.fecha]);
  if (hubo) return "ya hay ventas o movimientos posteriores";
  return await hayAperturaPosterior(db, ctx, c) ? "ya se registró el cambio del turno siguiente" : null;
}

// Qué se puede hacer con un cierre ya hecho, para armar la pantalla antes de pedirlo.
async function opcionesDeAnulacion(db, ctx, c) {
  if (c.estado === "ANULADO") return null;
  const impide = await motivoSinReabrir(db, ctx, c);
  const base = { revision: revisionCierre(c), reabrir: !impide, impide_reabrir: impide, contar: true };
  if (c.estado === "PENDIENTE") return { ...base, contar: false };
  // Mantener el corte original también al recontar un relevo. Los relevos
  // anteriores a esta regla conservaron el efectivo y se tratan como antes.
  if (leerJson(c.efectivo_detalle, {}).sin_arrastre) return { ...base, queda_fija: true, sin_arrastre: true };
  // En un relevo todo lo contado siguió en la caja. Si el turno que siguió también se cerró,
  // la diferencia ya quedó en el cierre siguiente.
  if (c.tipo !== "TEMPORAL" && c.autorizacion === "RELEVO") {
    const ultimo = await ultimoCierre(db, ctx.pid, c.caja_id);
    if (Number(ultimo?.id) !== Number(c.id)) return { ...base, contar: false, impide_contar: `Con ese efectivo siguió el turno siguiente, que se cerró con el N° ${ultimo.id}: la diferencia ya quedó en ese cierre.` };
    return { ...base, sigue_todo: true };
  }
  return { ...base, queda_fija: !!impide };
}

// Anula un cierre mal hecho. Hay dos maneras:
//  - CONTAR: se hace de nuevo ahí mismo, con el efectivo bien contado. El anulado queda como
//    si no se hubiera hecho y lo reemplaza otro, con su propio número y las mismas ventas.
//    Sirve aunque la caja haya seguido trabajando.
//  - REABRIR: la caja vuelve a estar como antes de cerrarla, con sus movimientos y su turno,
//    para cobrar o anular algo que faltaba. Después se cierra de nuevo. Sólo si nadie
//    trabajó después.
// No se borra nada: lo que había generado el cierre anulado se compensa con otro movimiento.
async function anularCierre(ctx) {
  const id = U.id(ctx.params.id, "El cierre");
  const modo = U.opcion(ctx.body.modo, ["CONTAR", "REABRIR"], "La forma de rehacer el cierre");
  const motivo = U.texto(ctx.body.motivo, { max: 255, campo: "El motivo", requerido: true });
  // La transacción empieza bloqueando la caja: así ve cualquier movimiento recién confirmado.
  const previo = await N.exigir(ctx.db, ctx, "predio_cierre", id, "No encontramos el cierre");
  return ctx.db.tx(async (t) => {
    const caja = await exigirAccesoCaja(t, ctx, previo.caja_id, true);
    const c = await N.obtener(t, ctx, "predio_cierre", id, { bloquear: true });
    if (c.estado === "ANULADO") throw U.error(`El cierre N° ${id} ya está anulado.`, 409, { codigo: "CIERRE_ANULADO" });
    if ((ctx.origen === "REMOTO" || ctx.body.revision !== undefined) && ctx.body.revision !== revisionCierre(c)) {
      throw U.error("El cierre cambió mientras lo mirabas. Volvé a abrirlo antes de anularlo.", 409);
    }
    const puede = await opcionesDeAnulacion(t, ctx, c);
    return modo === "REABRIR" ? reabrirCierre(t, ctx, caja, c, motivo, puede) : rehacerCierre(t, ctx, c, motivo, puede);
  });
}

function firmaDeCorreccion(ctx, motivo) {
  return { definitivo_fecha: U.fechaHora(), definitivo_usuario_id: ctx.usuario.id || null, definitivo_usuario_nombre: N.nombreActor(ctx), observaciones_definitivo: motivo };
}

// Anula un cierre: compensa la diferencia y el retiro que había generado y pasa los movimientos
// del turno al que lo reemplaza. Sin reemplazo (null) vuelven a estar sin cerrar.
async function deshacerCierre(t, ctx, c, firma, nuevoId) {
  const propios = propiosDe(ctx, c);
  const generados = await t.all(`SELECT concepto, tipo, importe FROM predio_caja_movimiento
    WHERE predio_id = ? AND caja_id = ? AND cierre_id = ? AND ${GENERADOS_POR_CIERRE}`, propios);
  const neto = new Map();
  for (const m of generados) neto.set(m.concepto, U.redondear((neto.get(m.concepto) || 0) + (m.tipo === "INGRESO" ? 1 : -1) * Number(m.importe), 2));
  // Tanto para volver a contar como para reabrir, comprobar las dos partes antes de
  // compensar dinero: lo que entró en el turno y lo que generó el cierre al terminarlo.
  const turno = await t.get(`SELECT COALESCE(SUM(CASE WHEN tipo = 'INGRESO' THEN importe ELSE 0 END), 0) AS ingresos,
      COALESCE(SUM(CASE WHEN tipo = 'EGRESO' THEN importe ELSE 0 END), 0) AS egresos FROM predio_caja_movimiento
    WHERE predio_id = ? AND caja_id = ? AND cierre_id = ? AND NOT (${GENERADOS_POR_CIERRE})`, propios);
  const retiro = U.redondear(-(neto.get("CIERRE_CAJA") || 0) - (neto.get("CIERRE_TEMPORAL") || 0), 2);
  if (["ingresos", "egresos"].some((k) => U.redondear(Number(turno[k]), 2) !== Number(c[k] || 0))
    || (c.diferencia != null && (neto.get("OTROS") || 0) !== Number(c.diferencia))
    || (c.retiro != null && retiro !== Number(c.retiro))) {
    throw U.error(`Los movimientos del cierre N° ${c.id} no coinciden con sus totales. No se cambió nada. Avisá al soporte del sistema.`, 409, { codigo: "CIERRE_INCONSISTENTE" });
  }
  await t.run(`UPDATE predio_caja_movimiento SET cierre_id = ?
    WHERE predio_id = ? AND caja_id = ? AND cierre_id = ? AND NOT (${GENERADOS_POR_CIERRE})`, [nuevoId, ...propios]);
  for (const [concepto, total] of neto) {
    if (total) await movimientoDeCierre(t, ctx, c, { concepto, importe: -total, fecha: firma.definitivo_fecha, observaciones: "Anulación del cierre" });
  }
  await t.run("UPDATE predio_conteo SET cierre_id = ? WHERE predio_id = ? AND cierre_id = ?", [nuevoId, ctx.pid, c.id]);
  const motivo = firma.observaciones_definitivo;
  await N.actualizar(t, ctx, "predio_cierre", c.id, {
    ...firma, estado: "ANULADO",
    efectivo_detalle: JSON.stringify({ ...leerJson(c.efectivo_detalle, {}), anulacion: { fecha: firma.definitivo_fecha, usuario: firma.definitivo_usuario_nombre, motivo } }),
  });
  await N.auditar(t, ctx, "Cierre de caja anulado", "caja", c.caja_id, {
    cierre_id: Number(c.id), reemplazo: nuevoId || undefined, motivo, turno_id: c.turno_id || null,
    contado: aNumero(c.efectivo_contado), queda: aNumero(c.queda_en_caja), retiro: aNumero(c.retiro),
  });
}

// Hace de nuevo un cierre, de cero: se vuelve a contar el efectivo y queda otro en su lugar, con
// las mismas ventas y la misma fecha. No cambia nada de lo que se hizo después en la caja.
async function rehacerCierre(t, ctx, c, motivo, puede) {
  if (c.estado === "PENDIENTE") throw U.error("Este cierre todavía no está completo: anotá el efectivo que recibiste.", 409);
  if (!puede.contar) throw U.error(puede.impide_contar, 409, { codigo: "CIERRE_POSTERIOR" });
  const contado = leerContado(ctx);
  const quedaba = U.redondear(Number(c.queda_en_caja || 0), 2);
  // La caja pudo seguir trabajando mientras se completaba el formulario. Nunca confirmar
  // un retiro distinto al que se le mostró a quien está corrigiendo el cierre.
  if (puede.sin_arrastre && ctx.body.queda_en_caja != null && leerQueda(ctx, contado, 0) !== 0) {
    throw U.error("En Miramar se retira todo el efectivo al cerrar.", 409, { codigo: "CIERRE_SIN_ARRASTRE" });
  }
  if (puede.queda_fija && ctx.body.revision !== undefined && ctx.body.queda_en_caja != null
      && U.numero(ctx.body.queda_en_caja, { min: 0, max: 99999999, campo: "Lo que queda en la caja" }) !== quedaba) {
    throw U.error("La caja siguió trabajando y ya no se puede cambiar lo que quedó. Volvé a abrir el cierre y revisá los importes.", 409);
  }
  const queda = puede.sigue_todo ? contado : puede.queda_fija ? quedaba : leerQueda(ctx, contado, quedaba);
  if (contado < queda) {
    throw U.error(`En la caja quedaron ${U.pesos(queda)} y con eso siguió el turno siguiente: lo contado no puede ser menos.`);
  }
  const firma = firmaDeCorreccion(ctx, motivo);
  const diferencia = U.redondear(contado - Number(c.saldo_esperado || 0), 2);
  const retiro = U.redondear(contado - queda, 2);
  const { reemplaza: _r, lugar: _l, correcciones: _c, anulacion: _a, ...efectivo } = leerJson(c.efectivo_detalle, {});
  // El recuento conserva el corte efectivo. Reabrir y cerrar otra vez sí crea uno nuevo.
  if (efectivo.sin_arrastre) efectivo.corte_original ??= Number(c.id);
  // El que se hacía al tomar la caja sin contar sacaba todo el efectivo: ya no es un relevo.
  const autorizacion = puede.sigue_todo ? "RELEVO" : esAdmin(ctx) ? "ADMIN" : "SUPERVISOR";
  const igual = ["caja_id", "boca_id", "fecha", "saldo_inicial", "ingresos", "egresos", "ventas_cantidad", "ventas_total", "ventas_efectivo", "ventas_detalle",
    "saldo_esperado", "observaciones", "turno_id", "turno_inicio", "turno_usuario_nombre", "esperado_ventas", "esperado_cambio"];
  const nuevoId = await N.insertar(t, ctx, "predio_cierre", {
    ...Object.fromEntries(igual.map((k) => [k, c[k]])), ...firma,
    usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx), tipo: "DEFINITIVO", estado: "CERRADO", autorizacion,
    efectivo_contado: contado, diferencia, retiro, queda_en_caja: queda,
    efectivo_detalle: JSON.stringify({ reemplaza: Number(c.id), lugar: lugarDe(c), ...efectivo }),
  });
  const ultimaVentaId = await ultimaVenta(t, ctx.pid, c);
  await deshacerCierre(t, ctx, c, firma, nuevoId);
  await generarMovimientos(t, ctx, { ...c, id: nuevoId }, { diferencia, retiro, fecha: c.fecha, turnoId: c.turno_id || null });
  if (puede.sigue_todo) {
    const apertura = await t.get("SELECT id FROM predio_apertura WHERE predio_id = ? AND caja_id = ? AND observacion = ? ORDER BY id DESC LIMIT 1",
      [ctx.pid, c.caja_id, `${NOTA_APERTURA_RELEVO} ${c.id}`]);
    if (apertura) await N.actualizar(t, ctx, "predio_apertura", apertura.id, { importe: contado, observacion: `${NOTA_APERTURA_RELEVO} ${nuevoId}` });
  }
  await N.auditar(t, ctx, "Cierre de caja", "caja", c.caja_id, {
    cierre_id: nuevoId, reemplaza: Number(c.id), motivo, turno_id: c.turno_id || null, inicio_turno: c.turno_inicio || null,
    autorizacion: { metodo: autorizacion, usuario_id: ctx.usuario.id, usuario: N.nombreActor(ctx) }, ultima_venta_id: ultimaVentaId,
    esperado: aNumero(c.saldo_esperado), contado, diferencia, retiro, queda,
  });
  return {
    id: nuevoId, anulado: Number(c.id), modo: "CONTAR", caja_id: Number(c.caja_id), diferencia, retiro, queda,
    mensaje: `El cierre N° ${c.id} quedó anulado y en su lugar vale el N° ${nuevoId}, ${textoDiferencia(diferencia)}.`,
  };
}

async function reabrirCierre(t, ctx, caja, c, motivo, puede) {
  if (!puede.reabrir) throw U.error(`La caja no se puede volver a abrir: ${puede.impide_reabrir}.`, 409, { codigo: "CAJA_CON_ACTIVIDAD" });
  if (!Number(caja.activo)) throw U.error("La caja está deshabilitada: habilitala antes de volver a abrirla.", 409);
  await deshacerCierre(t, ctx, c, firmaDeCorreccion(ctx, motivo), null);
  if (c.turno_id) {
    const vuelto = await turnoAbierto(t, ctx.pid, c.caja_id);
    await t.run("UPDATE predio_turno SET fin = NULL, estado = 'ABIERTO' WHERE predio_id = ? AND id = ?", [ctx.pid, c.turno_id]);
    // Quien cerró pudo volver a entrar a la caja sin hacer nada: sigue en su turno de antes.
    if (vuelto && Number(vuelto.id) !== Number(c.turno_id)) {
      if (t.dialecto === "sqlite") await t.run("UPDATE predio_sesion SET turno_id = ? WHERE turno_id = ?", [c.turno_id, vuelto.id]);
      await liberarTurnoVacio(t, ctx, vuelto);
    }
  }
  return {
    id: Number(c.id), modo: "REABRIR", caja_id: Number(c.caja_id), turno_id: c.turno_id ? Number(c.turno_id) : null,
    mensaje: `El cierre N° ${c.id} quedó anulado y la caja volvió a abrirse, con sus ventas y su efectivo. Falta cerrarla de nuevo.`,
  };
}

// Completa un cierre temporal de los que se hacían antes: se anota el efectivo recibido.
// No toca los movimientos de la caja: el efectivo ya había salido al hacer el temporal.
async function definitivoDeTemporal(ctx) {
  const id = U.id(ctx.params.id, "El cierre");
  const recVentas = U.numero(ctx.body.recibido_ventas, { min: 0, max: 99999999, campo: "El efectivo recibido" });
  const recCambio = U.numero(ctx.body.recibido_cambio ?? 0, { min: 0, max: 99999999, campo: "El cambio recibido" });
  const observaciones = U.texto(ctx.body.observaciones, { max: 255 });
  return ctx.db.tx(async (t) => {
    const c = await N.exigir(t, ctx, "predio_cierre", id, "No encontramos el cierre", { bloquear: true });
    exigirBoca(ctx, c.boca_id, "No tenés acceso a este cierre");
    if (c.tipo !== "TEMPORAL") throw U.error("Ese cierre ya es definitivo.", 409);
    if (c.estado !== "PENDIENTE") {
      throw U.error(c.estado === "ANULADO" ? "Ese cierre está anulado."
        : `Ese cierre ya lo completó ${c.definitivo_usuario_nombre || "un administrador"}${c.definitivo_fecha ? ` el ${c.definitivo_fecha}` : ""}.`, 409, { codigo: "CIERRE_YA_DEFINITIVO" });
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
    const contra = relevo ? "esperado" : "declarado";
    return {
      id, diferencia_recepcion: diferencia,
      mensaje: diferencia === 0 ? `Cierre N° ${id} completo: el efectivo coincide con lo ${contra}`
        : `Cierre N° ${id} completo, con ${diferencia > 0 ? "sobrante" : "faltante"} de ${U.pesos(Math.abs(diferencia))} respecto de lo ${contra}`,
    };
  });
}

const SQL_CIERRE = `SELECT ci.*, ca.nombre AS caja, ca.ancho_ticket, b.nombre AS boca FROM predio_cierre ci
  JOIN predio_caja ca ON ca.predio_id = ci.predio_id AND ca.id = ci.caja_id
  JOIN predio_boca b ON b.predio_id = ci.predio_id AND b.id = ci.boca_id`;

// Sólo identificar pares que se compensaron en este cierre y corresponden a la misma
// venta anulada. Dos importes iguales por sí solos no identifican una operación.
async function anulacionesDeVenta(db, pid, c) {
  const filas = await db.all(`SELECT m.venta_id, MAX(${ticketVenta.numero}) AS numero_ticket,
      MAX(CASE WHEN m.concepto = 'VENTA' THEN m.id END) AS ingreso_id,
      MAX(CASE WHEN m.concepto = 'ANULACION_VENTA' THEN m.id END) AS egreso_id, MAX(m.importe) AS importe
    FROM predio_caja_movimiento m JOIN predio_venta v
      ON v.predio_id = m.predio_id AND v.caja_id = m.caja_id AND v.id = m.venta_id
    ${ticketVenta.union}
    WHERE m.predio_id = ? AND m.caja_id = ? AND m.cierre_id = ? AND v.estado = 'ANULADA'
      AND ((m.concepto = 'VENTA' AND m.tipo = 'INGRESO') OR (m.concepto = 'ANULACION_VENTA' AND m.tipo = 'EGRESO'))
    GROUP BY m.venta_id HAVING COUNT(*) = 2 AND COUNT(DISTINCT m.concepto) = 2 AND MIN(m.importe) = MAX(m.importe)
    ORDER BY ingreso_id`, [pid, c.caja_id, c.id]);
  return filas.map(f => ({ venta_id: Number(f.venta_id), numero_ticket: Number(f.numero_ticket),
    ingreso_id: Number(f.ingreso_id), egreso_id: Number(f.egreso_id), importe: Number(f.importe) }));
}

async function detalleCierre(ctx) {
  const id = U.id(ctx.params.id);
  const c = await ctx.db.get(`${SQL_CIERRE} WHERE ci.predio_id = ? AND ci.id = ?`, [ctx.pid, id]);
  if (!c) throw U.error("No encontramos el cierre", 404);
  if (!esAdmin(ctx) && !bocasDe(ctx).includes(Number(c.boca_id))) throw U.error("No tenés acceso a este cierre", 403);
  const config = await N.leerConfig(ctx.db, ctx);
  const detalle = leerJson(c.efectivo_detalle, null);
  const reemplazo = c.estado === "ANULADO" ? await cierreQueReemplaza(ctx.db, ctx.pid, c) : null;
  const pendiente = c.estado === "ANULADO" && !reemplazo ? await cierrePorRehacer(ctx.db, ctx.pid, c.caja_id) : null;
  const comun = {
    ancho: Number(c.ancho_ticket) === 58 ? 58 : 80,
    empresa: { nombre_predio: config.nombre_predio, razon_social: config.razon_social },
    // Qué cierre reemplazó, cuál lo reemplaza y si la caja todavía espera que se la cierre de nuevo.
    reemplaza: detalle?.reemplaza ? Number(detalle.reemplaza) : null,
    reemplazado_por: reemplazo ? Number(reemplazo.id) : null,
    por_rehacer: pendiente?.id === Number(c.id),
    pendiente_id: pendiente?.id || null,
  };
  if (!puedeGestionarCajas(ctx)) {
    // No enviar los JSON crudos: incluyen efectivo y totales. Los importes que contó los ve
    // quien hizo el cierre, y como los contó: sin las correcciones que se hacían sobre él.
    const propio = c.usuario_id != null && Number(c.usuario_id) === Number(ctx.usuario.id) && (c.tipo !== "TEMPORAL" || c.autorizacion !== "RELEVO");
    // En los temporales se corregía lo que recibió Administración, no la declaración
    // del cajero. El cajero siempre debe ver su propia declaración.
    const original = c.tipo !== "TEMPORAL" && detalle?.correcciones?.[0];
    const contado = original || { contado: aNumero(c.efectivo_contado), queda: aNumero(c.queda_en_caja), retiro: aNumero(c.retiro) };
    return {
      ...comun,
      cierre: {
        id: c.id, caja: c.caja, boca: c.boca, fecha: c.fecha, usuario_nombre: c.usuario_nombre,
        tipo: c.tipo || "DEFINITIVO", estado: c.estado || "CERRADO", autorizacion: c.autorizacion,
        turno_inicio: c.turno_inicio, turno_usuario_nombre: c.turno_usuario_nombre, ventas_cantidad: c.ventas_cantidad,
        definitivo_usuario_nombre: c.definitivo_usuario_nombre, definitivo_fecha: c.definitivo_fecha,
        ...(propio ? { efectivo_contado: contado.contado, queda_en_caja: contado.queda, retiro: contado.retiro, observaciones: c.observaciones } : {}),
      },
      ventas_por_forma: mediosSinEfectivo(leerJson(c.ventas_detalle, [])),
    };
  }
  return {
    ...comun,
    cierre: { ...c, tipo: c.tipo || "DEFINITIVO", estado: c.estado || "CERRADO" },
    ...(ctx.codigoPredio === "MIRAMAR" && (c.estado || "CERRADO") === "CERRADO"
      ? { jornada: await ventasDeJornada(ctx, c) } : {}),
    anulaciones_efectivo: await anulacionesDeVenta(ctx.db, ctx.pid, c),
    listado_recepcion: (c.estado || "CERRADO") === "CERRADO" && (await recepciones(ctx)).includes(Number(c.boca_id)),
    ventas_por_forma: leerJson(c.ventas_detalle, []),
    // Los cierres anteriores a este desglose sólo tienen los totales.
    efectivo: detalle?.cambio === undefined ? null : detalle,
    correcciones: detalle?.correcciones || [],
    anulacion: await opcionesDeAnulacion(ctx.db, ctx, c),
  };
}

// Cierres temporales, de los que se hacían antes, que quedaron por completar.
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
  const bocasRecepcion = await recepciones(ctx);
  const salida = [];
  for (const c of cajas) {
    const r = await resumenAbierto(ctx.db, ctx, c);
    const turno = await turnoAbierto(ctx.db, ctx.pid, c.id);
    const jornada = turno ? turno.inicio.slice(0, 10) : U.hoy();
    const apertura = await aperturaVigente(ctx.db, ctx.pid, c.id, jornada, "a.id, a.importe, a.verificacion, a.verificado_por");
    salida.push({
      ...c, recepcion: bocasRecepcion.includes(Number(c.boca_id)),
      saldo: r.saldo_esperado, ventas_cantidad: r.ventas_cantidad, ventas_total: r.ventas_total, ultimo_cierre: r.ultimo_cierre,
      apertura: apertura || null, turno: turno || null,
      temporales_pendientes: temporales.filter((x) => Number(x.caja_id) === Number(c.id)).length,
      por_rehacer: await cierrePorRehacer(ctx.db, ctx.pid, c.id),
    });
  }
  return { cajas: salida, temporales, listado_recepcion: bocasRecepcion.length > 0 };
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
  exigirSinAnulacionesPendientes,
  saldoCaja,
  separarEfectivo,
  relevar,
  aperturaPorRelevo,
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
    { m: "POST", p: "/caja/fin-turno", h: terminarTurno, roles: ["CAJERO"], escritura: true, soloLocal: true },
    { m: "POST", p: "/caja/cierre", h: cerrar, escritura: true },
    { m: "POST", p: "/caja/cierre/temporal", h: cierreDeVersionAnterior, escritura: true, soloLocal: true },
    { m: "GET", p: "/caja/temporales", h: temporalesPendientes, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/caja/cierres/:id", h: detalleCierre },
    { m: "POST", p: "/caja/cierres/:id/anular", h: anularCierre, escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/caja/cierres/:id/definitivo", h: definitivoDeTemporal, escritura: true, roles: ROLES_GESTION_CAJA },
  ],
};
