"use strict";

// Hojas de ventas de Recepción y del cierre de cada caja. Un ticket puede tener dos pagos, pero
// ocupa un solo renglón. Los cobros de reservas tienen sus propios comprobantes.
const U = require("../util");
const N = require("../negocio");
const { ticketVenta, ticketCaja } = require("../tickets-venta");
const OpcionesBoca = require("../opciones-boca");
const Cierres = require("../cierres");
const { turnoAbierto } = require("../turnos-caja");
const { esAdmin, bocasDe, exigirBoca, ROLES_GESTION_CAJA } = require("./comun");

async function bocasPermitidas(ctx) {
  const ids = await OpcionesBoca.bocasRecepcion(ctx.db, ctx);
  return esAdmin(ctx) ? ids : ids.filter(id => bocasDe(ctx).includes(id));
}

// Los límites son los mismos que usa el cierre. Un turno puede cruzar la
// medianoche y el primer ticket del turno siguiente caer en el mismo segundo.
async function corteCierre(ctx, id, { bocas, jornada = false }) {
  const c = await ctx.db.get(`SELECT ci.id, ci.fecha, ci.caja_id, ci.boca_id, ci.estado, ci.tipo, ci.autorizacion,
      ci.ventas_cantidad, ci.ventas_total, ci.efectivo_detalle, ca.nombre AS caja, b.nombre AS boca
    FROM predio_cierre ci JOIN predio_caja ca ON ca.predio_id=ci.predio_id AND ca.id=ci.caja_id
    JOIN predio_boca b ON b.predio_id=ci.predio_id AND b.id=ci.boca_id
    WHERE ci.predio_id=? AND ci.id=?`, [ctx.pid, id]);
  if (!c) throw U.error("No encontramos el cierre", 404);
  if (jornada) exigirBoca(ctx, c.boca_id, "No tenés acceso a este cierre.");
  else if (!bocas.includes(Number(c.boca_id))) throw U.error("No tenés acceso a un cierre de Recepción con ese número.", 403);
  if (c.estado === "ANULADO") throw U.error(`El cierre N° ${id} está anulado.`, 409);
  if (c.estado && c.estado !== "CERRADO") throw U.error("Primero completá el cierre.", 409);
  // La consulta original de Recepción siempre corresponde a un único turno.
  const cierres = jornada ? await Cierres.cierresDeJornada(ctx.db, ctx.pid, c) : [c];
  const anterior = await Cierres.cierreAnterior(ctx.db, ctx.pid, cierres[0]);
  // Los cierres anteriores a la incorporación de ultima_venta_id usaban la fecha.
  const inicio = anterior ? await Cierres.ultimaVenta(ctx.db, ctx.pid, anterior) : 0;
  const fin = await Cierres.ultimaVenta(ctx.db, ctx.pid, c);
  const reemplaza = Cierres.leerJson(c.efectivo_detalle, {}).reemplaza;
  return {
    cierre: {
      id: c.id, caja: c.caja, fecha: c.fecha, reemplaza: reemplaza ? Number(reemplaza) : null,
      ...(jornada ? { boca: c.boca, cierres: cierres.map(x => Number(x.id)) } : {}),
    },
    caja_id: c.caja_id, boca_id: c.boca_id,
    cantidad: cierres.reduce((n, x) => n + Number(x.ventas_cantidad), 0),
    centavos: cierres.reduce((s, x) => s + Math.round(Number(x.ventas_total) * 100), 0),
    sql: `v.caja_id=? AND v.boca_id=? AND ${inicio == null ? "v.fecha" : "v.id"}>? AND ${fin == null ? "v.fecha" : "v.id"}<=?`,
    params: [c.caja_id, c.boca_id, inicio ?? anterior.fecha, fin ?? c.fecha],
  };
}

// Igual que la previa del cierre: cuenta desde el último cierre vigente de la
// caja, aunque haya cambiado el día o se haya reabierto un turno anterior.
async function corteActual(ctx, cajaId, bocas) {
  const caja = await ctx.db.get("SELECT boca_id, nombre FROM predio_caja WHERE predio_id=? AND id=?", [ctx.pid, cajaId]);
  if (!caja || !bocas.includes(Number(caja.boca_id))) throw U.error("No tenés acceso a una caja de Recepción con ese número.", 403);
  const ultimo = await Cierres.ultimoCierre(ctx.db, ctx.pid, cajaId);
  const corte = ultimo && ultimo.ultima_venta_id === undefined ? "v.fecha" : "v.id";
  return {
    turno_actual: { caja_id: cajaId, caja: caja.nombre, ultimo_cierre_id: ultimo?.id ?? null },
    sql: `v.caja_id=? AND v.boca_id=? AND ${corte}>?`,
    params: [cajaId, caja.boca_id, ultimo?.ultima_venta_id ?? ultimo?.fecha ?? 0],
  };
}

async function listado(ctx) {
  const bocas = await bocasPermitidas(ctx);
  if (!bocas.length) throw U.error("No tenés acceso a las ventas de Recepción.", 403);
  let filtro;
  if (ctx.query.caja_id != null) {
    if (ctx.query.cierre_id != null || ctx.query.desde != null || ctx.query.hasta != null) {
      throw U.error("Para consultar el turno actual elegí sólo la caja, sin cierre ni fechas.");
    }
    filtro = await corteActual(ctx, U.id(ctx.query.caja_id, "La caja"), bocas);
  } else if (ctx.query.cierre_id != null) {
    filtro = await corteCierre(ctx, U.id(ctx.query.cierre_id, "El cierre"), { bocas });
  } else {
    const desde = U.fecha(ctx.query.desde, { requerido: true, campo: "La fecha inicial" });
    const hasta = U.fecha(ctx.query.hasta, { requerido: true, campo: "La fecha final" });
    if (desde > hasta) throw U.error("La fecha final debe ser igual o posterior a la inicial.");
    filtro = {
      desde, hasta, sql: `v.boca_id IN (${bocas.map(() => "?").join(",")}) AND v.fecha>=? AND v.fecha<?`,
      params: [...bocas, desde, U.sumarDias(hasta, 1)],
    };
  }
  return ventasDelPeriodo(ctx, filtro);
}

async function ventasDeCierre(ctx) {
  if (ctx.codigoPredio !== "MIRAMAR") throw U.error("Este listado sólo está disponible en Miramar.", 403);
  const filtro = await corteCierre(ctx, U.id(ctx.params.id, "El cierre"), { jornada: true });
  const datos = await ventasDelPeriodo(ctx, filtro);
  const ids = filtro.cierre.cierres;
  const marcas = ids.map(() => "?").join(",");
  const { caja_id: caja, boca_id: boca } = filtro;
  const params = [ctx.pid, caja, boca, ...ids];
  const cierres = await ctx.db.all(`SELECT id, fecha, tipo, usuario_nombre, saldo_inicial, ingresos, egresos,
      saldo_esperado, efectivo_contado, diferencia, retiro, queda_en_caja, observaciones, turno_id
    FROM predio_cierre WHERE predio_id=? AND caja_id=? AND boca_id=? AND id IN (${marcas})
      AND COALESCE(estado,'CERRADO')='CERRADO'`, params);
  const movimientos = await ctx.db.all(`SELECT m.id, m.fecha, m.concepto, m.tipo, m.importe, m.observaciones, m.usuario_nombre,
      m.cierre_id, m.venta_id, ${ticketCaja.numero} AS numero_ticket, m.turno_id, m.recibo FROM predio_caja_movimiento m
    ${ticketCaja.union}
    WHERE m.predio_id=? AND m.caja_id=? AND m.boca_id=? AND m.cierre_id IN (${marcas}) ORDER BY m.fecha, m.id`, params);
  // Una venta puramente electrónica no genera movimiento de efectivo. Usar
  // también sus turnos evita perder al cajero que sólo cobró por QR.
  const turnosIds = new Set([...datos.ventas, ...movimientos, ...cierres].map(x => x.turno_id).filter(Boolean));
  const turnos = turnosIds.size ? await ctx.db.all(`SELECT id, usuario_nombre, inicio, fin FROM predio_turno
    WHERE predio_id=? AND caja_id=? AND boca_id=? AND id IN (${Array.from(turnosIds, () => "?").join(",")}) ORDER BY inicio, id`,
    [ctx.pid, caja, boca, ...turnosIds]) : [];
  const ordenados = ids.map(id => cierres.find(c => Number(c.id) === id));
  // Si la réplica aún no recibió el ingreso ni el retiro, el neto puede
  // coincidir en cero. Verificar también los importes por separado. Las
  // correcciones históricas pueden agregar pares de movimientos compensados.
  const centavos = n => Math.round(Number(n || 0) * 100);
  if (turnos.length !== turnosIds.size || ordenados.some(c => {
    if (!c) return true;
    let ingresos = 0, egresos = 0;
    for (const m of movimientos) {
      if (Number(m.cierre_id) !== Number(c.id)) continue;
      if (m.tipo === "INGRESO") ingresos += centavos(m.importe);
      else egresos += centavos(m.importe);
    }
    if (centavos(c.saldo_inicial) + ingresos - egresos !== centavos(c.queda_en_caja)) return true;
    return c.tipo === "DEFINITIVO" && (
      ingresos < centavos(c.ingresos) + Math.max(0, centavos(c.diferencia)) ||
      egresos < centavos(c.egresos) + centavos(c.retiro) + Math.max(0, -centavos(c.diferencia)));
  })) throw U.error("Los movimientos aún no coinciden con el cierre. Revisá la sincronización y volvé a intentar.", 409);
  return { ...datos, arqueo: { cierres: ordenados, movimientos, turnos } };
}

async function ventasDelPeriodo(ctx, filtro) {
  const filas = await ctx.db.all(`SELECT v.id, ${ticketVenta.numero} AS numero_ticket, v.fecha, v.turno_id, v.usuario_nombre, v.afiliado_nombre, v.afiliado_legajo, v.afiliado_dni, v.estado,
      v.total, COALESCE(p.forma,v.forma_pago) AS forma, COALESCE(p.importe,v.total) AS importe
    FROM predio_venta v LEFT JOIN predio_venta_pago p ON p.predio_id=v.predio_id AND p.venta_id=v.id
    ${ticketVenta.union}
    WHERE v.predio_id=? AND ${filtro.sql} ORDER BY v.id, p.id`, [ctx.pid, ...filtro.params]);
  const actual = filtro.turno_actual;
  if (actual) {
    const turno = await turnoAbierto(ctx.db, ctx.pid, actual.caja_id);
    // Si alguien cerró mientras se consultaba, el listado podría mezclar dos turnos.
    const ultimo = await Cierres.ultimoCierre(ctx.db, ctx.pid, actual.caja_id);
    if ((ultimo?.id ?? null) !== actual.ultimo_cierre_id) {
      throw U.error("Cambió el cierre de la caja. Volvé a consultar el turno actual.", 409);
    }
    actual.turno_id = turno?.id ?? null;
    actual.inicio = turno?.inicio ?? null;
    actual.usuario_nombre = turno?.usuario_nombre ?? null;
  }
  const ventas = [], porForma = new Map();
  let venta, confirmadas = 0, total = 0;
  for (const f of filas) {
    if (venta?.id !== f.id) {
      venta = {
        id: f.id, numero_ticket: f.numero_ticket, fecha: f.fecha, nombre: f.afiliado_nombre, legajo: f.afiliado_legajo, dni: f.afiliado_dni,
        ...(filtro.cierre?.cierres ? { turno_id: f.turno_id, usuario_nombre: f.usuario_nombre } : {}),
        anulada: f.estado === "ANULADA", total: Number(f.total), pagos: [],
      };
      ventas.push(venta);
      if (!venta.anulada) {
        confirmadas++;
        total += Math.round(venta.total * 100);
      }
    }
    venta.pagos.push({ forma: f.forma, importe: Number(f.importe) });
    if (!venta.anulada) porForma.set(f.forma, (porForma.get(f.forma) || 0) + Math.round(Number(f.importe) * 100));
  }
  const c = filtro.cierre;
  // Evitar imprimir una lista parcial si la réplica todavía no recibió el corte o todos los pagos.
  if ((c && (confirmadas !== filtro.cantidad || total !== filtro.centavos)) ||
      ventas.some(v => v.pagos.some(p => p.forma === "MIXTO") ||
        v.pagos.reduce((s, p) => s + Math.round(p.importe * 100), 0) !== Math.round(v.total * 100))) {
    throw U.error("El detalle de las ventas aún no coincide con los totales. Revisá la sincronización y volvé a intentar.", 409);
  }
  const config = await N.leerConfig(ctx.db, ctx);
  return {
    empresa: { nombre_predio: config.nombre_predio, razon_social: config.razon_social },
    ...(c ? { cierre: c } : actual ? { turno_actual: actual } : { desde: filtro.desde, hasta: filtro.hasta }),
    ventas, confirmadas, total: total / 100,
    por_forma: Array.from(porForma, ([forma, centavos]) => ({ forma, total: centavos / 100 })),
  };
}

module.exports = {
  bocasPermitidas,
  rutas: [
    { m: "GET", p: "/caja/ventas-recepcion", h: listado, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/caja/cierres/:id/ventas", h: ventasDeCierre, roles: ROLES_GESTION_CAJA },
  ],
};
