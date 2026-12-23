"use strict";

// Hoja de ventas de la boca Recepción. Un ticket puede tener dos pagos, pero
// ocupa un solo renglón. Los cobros de reservas tienen sus propios comprobantes.
const U = require("../util");
const N = require("../negocio");
const OpcionesBoca = require("../opciones-boca");
const { esAdmin, bocasDe, ROLES_GESTION_CAJA } = require("./comun");

// Lo que deja asentado un cierre al hacerlo. El temporal ya no se hace, pero hay anteriores.
const ACCIONES_CIERRE = ["Cierre de caja", "Cierre temporal de caja"];

async function bocasPermitidas(ctx) {
  const ids = await OpcionesBoca.bocasRecepcion(ctx.db, ctx);
  return esAdmin(ctx) ? ids : ids.filter(id => bocasDe(ctx).includes(id));
}

// Los límites son los mismos que usa el cierre. Un turno puede cruzar la
// medianoche y el primer ticket del turno siguiente caer en el mismo segundo.
async function corteCierre(ctx, id, bocas) {
  const c = await ctx.db.get(`SELECT ci.id, ci.fecha, ci.caja_id, ci.boca_id, ci.estado, ci.ventas_cantidad, ci.ventas_total, ca.nombre AS caja
    FROM predio_cierre ci JOIN predio_caja ca ON ca.predio_id=ci.predio_id AND ca.id=ci.caja_id
    WHERE ci.predio_id=? AND ci.id=?`, [ctx.pid, id]);
  if (!c) throw U.error("No encontramos el cierre", 404);
  if (!bocas.includes(Number(c.boca_id))) throw U.error("No tenés acceso a un cierre de Recepción con ese número.", 403);
  if (c.estado === "ANULADO") throw U.error(`El cierre N° ${id} está anulado.`, 409);
  if (c.estado && c.estado !== "CERRADO") throw U.error("Primero completá el cierre.", 409);
  const anterior = await ctx.db.get(`SELECT id, fecha FROM predio_cierre
    WHERE predio_id=? AND caja_id=? AND id<? AND COALESCE(estado,'CERRADO')<>'ANULADO' ORDER BY id DESC LIMIT 1`, [ctx.pid, c.caja_id, id]);
  const registros = await ctx.db.all(`SELECT detalle FROM predio_auditoria
    WHERE predio_id=? AND entidad='caja' AND entidad_id=? AND accion IN (?, ?) AND fecha>=? AND fecha<?`,
  [ctx.pid, c.caja_id, ...ACCIONES_CIERRE, anterior?.fecha || c.fecha, U.sumarDias(c.fecha, 2)]);
  const limites = new Map();
  for (const fila of registros) {
    let d;
    try { d = JSON.parse(fila.detalle); } catch (_e) { continue; }
    if (Number.isSafeInteger(d?.ultima_venta_id)) limites.set(Number(d.cierre_id), d.ultima_venta_id);
  }
  // Los cierres anteriores a la incorporación de ultima_venta_id usaban la fecha.
  const inicio = anterior ? limites.get(Number(anterior.id)) : 0;
  const fin = limites.get(id);
  return {
    cierre: c,
    sql: `v.caja_id=? AND v.boca_id=? AND ${inicio == null ? "v.fecha" : "v.id"}>? AND ${fin == null ? "v.fecha" : "v.id"}<=?`,
    params: [c.caja_id, c.boca_id, inicio ?? anterior.fecha, fin ?? c.fecha],
  };
}

async function listado(ctx) {
  const bocas = await bocasPermitidas(ctx);
  if (!bocas.length) throw U.error("No tenés acceso a las ventas de Recepción.", 403);
  let filtro;
  if (ctx.query.cierre_id != null) {
    filtro = await corteCierre(ctx, U.id(ctx.query.cierre_id, "El cierre"), bocas);
  } else {
    const desde = U.fecha(ctx.query.desde, { requerido: true, campo: "La fecha inicial" });
    const hasta = U.fecha(ctx.query.hasta, { requerido: true, campo: "La fecha final" });
    if (desde > hasta) throw U.error("La fecha final debe ser igual o posterior a la inicial.");
    filtro = {
      desde, hasta, sql: `v.boca_id IN (${bocas.map(() => "?").join(",")}) AND v.fecha>=? AND v.fecha<?`,
      params: [...bocas, desde, U.sumarDias(hasta, 1)],
    };
  }
  const filas = await ctx.db.all(`SELECT v.id, v.fecha, v.afiliado_nombre, v.afiliado_legajo, v.afiliado_dni, v.estado,
      v.total, COALESCE(p.forma,v.forma_pago) AS forma, COALESCE(p.importe,v.total) AS importe
    FROM predio_venta v LEFT JOIN predio_venta_pago p ON p.predio_id=v.predio_id AND p.venta_id=v.id
    WHERE v.predio_id=? AND ${filtro.sql} ORDER BY v.id, p.id`, [ctx.pid, ...filtro.params]);
  const ventas = [], porForma = new Map();
  let venta, confirmadas = 0, total = 0;
  for (const f of filas) {
    if (venta?.id !== f.id) {
      venta = {
        id: f.id, fecha: f.fecha, nombre: f.afiliado_nombre, legajo: f.afiliado_legajo, dni: f.afiliado_dni,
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
  if ((c && (confirmadas !== Number(c.ventas_cantidad) || total !== Math.round(Number(c.ventas_total) * 100))) ||
      ventas.some(v => v.pagos.some(p => p.forma === "MIXTO") ||
        v.pagos.reduce((s, p) => s + Math.round(p.importe * 100), 0) !== Math.round(v.total * 100))) {
    throw U.error("El detalle de las ventas aún no coincide con los totales. Revisá la sincronización y volvé a intentar.", 409);
  }
  const config = await N.leerConfig(ctx.db, ctx);
  return {
    empresa: { nombre_predio: config.nombre_predio, razon_social: config.razon_social },
    ...(c ? { cierre: { id: c.id, caja: c.caja, fecha: c.fecha } } : { desde: filtro.desde, hasta: filtro.hasta }),
    ventas, confirmadas, total: total / 100,
    por_forma: Array.from(porForma, ([forma, centavos]) => ({ forma, total: centavos / 100 })),
  };
}

module.exports = {
  ACCIONES_CIERRE, bocasPermitidas,
  rutas: [{ m: "GET", p: "/caja/ventas-recepcion", h: listado, roles: ROLES_GESTION_CAJA }],
};
