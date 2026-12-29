"use strict";

// El orden de los cierres de una caja, compartido por la caja, las ventas, los listados y la
// hoja de Recepción.
//
// Un cierre mal hecho se anula y se hace de nuevo con otro número, pero ocupa el lugar del que
// reemplaza: si después hubo más cierres, siguen siendo posteriores. La relación va al
// principio del desglose del efectivo, {"reemplaza":25,"lugar":25,…}: «reemplaza» es el número
// del anulado y «lugar», el del primero si se rehízo más de una vez.

// Lo que deja asentado un cierre al hacerlo. El temporal ya no se hace, pero hay anteriores.
const ACCIONES_CIERRE = ["Cierre de caja", "Cierre temporal de caja"];

const rehechoSql = (t) => `COALESCE(${t}.efectivo_detalle, '') LIKE '{"reemplaza":%'`;
const numeroSql = (t, clave, si_no) => `CASE WHEN ${rehechoSql(t)} THEN CAST(JSON_EXTRACT(${t}.efectivo_detalle, '$.${clave}') AS SIGNED) ELSE ${si_no} END`;
const reemplazaSql = (t) => numeroSql(t, "reemplaza", "NULL");
const lugarSql = (t) => numeroSql(t, "lugar", `${t}.id`);
const vigenteSql = (t) => `COALESCE(${t}.estado, 'CERRADO') <> 'ANULADO'`;

// Un cierre anulado que es el último de su caja: la caja quedó abierta y hay que cerrarla de nuevo.
const porRehacerSql = (t) => `(${t}.estado = 'ANULADO' AND NOT EXISTS (SELECT 1 FROM predio_cierre s WHERE s.predio_id = ${t}.predio_id AND s.caja_id = ${t}.caja_id
  AND (${lugarSql("s")} > ${lugarSql(t)} OR (${lugarSql("s")} = ${lugarSql(t)} AND s.id > ${t}.id))))`;

function leerJson(texto, base) {
  try { return JSON.parse(texto || "null") ?? base; } catch (_e) { return base; }
}

function lugarDe(cierre) {
  const detalle = leerJson(cierre.efectivo_detalle, null);
  return Number(detalle?.reemplaza ? detalle.lugar : cierre.id);
}

function buscarCierre(db, pid, cajaId, { condicion = "1 = 1", params = [], dir = "DESC", ventas = false }) {
  const campos = ventas ? ", x.boca_id, x.tipo, x.autorizacion, x.ventas_cantidad, x.ventas_total, x.ventas_detalle" : "";
  return db.get(`SELECT x.id, x.fecha, x.caja_id, x.estado, x.efectivo_detalle${campos} FROM predio_cierre x
    WHERE x.predio_id = ? AND x.caja_id = ? AND ${condicion} ORDER BY ${lugarSql("x")} ${dir}, x.id ${dir} LIMIT 1`, [pid, cajaId, ...params]);
}

// La última venta que entró en un cierre quedó en la auditoría de ese cierre. Los históricos
// no la guardaban: para esos, el corte es la fecha (undefined).
async function ultimaVenta(db, pid, cierre) {
  const registros = await db.all(
    `SELECT detalle FROM predio_auditoria WHERE predio_id = ? AND entidad = 'caja' AND entidad_id = ? AND accion IN (?, ?)
     AND fecha >= ? AND detalle LIKE ? ORDER BY id`, [pid, cierre.caja_id, ...ACCIONES_CIERRE, cierre.fecha, `%"cierre_id":${Number(cierre.id)}%`]);
  for (const registro of registros) {
    const detalle = leerJson(registro.detalle, null);
    if (Number(detalle?.cierre_id) === Number(cierre.id) && Number.isSafeInteger(detalle.ultima_venta_id)) return detalle.ultima_venta_id;
  }
  return undefined;
}

// Desde dónde cuenta el período abierto de una caja. Un cierre anulado no lo corta: la caja
// sigue desde el anterior.
async function ultimoCierre(db, pid, cajaId) {
  const c = await buscarCierre(db, pid, cajaId, { condicion: vigenteSql("x") });
  if (!c) return null;
  const venta = await ultimaVenta(db, pid, c);
  return { id: c.id, fecha: c.fecha, ...(venta === undefined ? {} : { ultima_venta_id: venta }) };
}

function cierreAnterior(db, pid, cierre) {
  const lugar = lugarDe(cierre);
  return buscarCierre(db, pid, cierre.caja_id, {
    ventas: true,
    condicion: `${vigenteSql("x")} AND (${lugarSql("x")} < ? OR (${lugarSql("x")} = ? AND x.id < ?))`, params: [lugar, lugar, cierre.id],
  });
}

// En Miramar un relevo o el fin del turno del cajero podían dejar las ventas en
// otro comprobante antes de que Administración cerrara a la mañana. Para informar
// la jornada seguimos los cortes vigentes de esa caja, sin volver a asentarlos.
// La fecha calendario no sirve para delimitar un turno que pasa de medianoche.
async function cierresDeJornada(db, pid, cierre) {
  const cortes = [cierre];
  if (cierre.tipo === "TEMPORAL" || (cierre.estado && cierre.estado !== "CERRADO")) return cortes;
  let anterior = cierre.id ? await cierreAnterior(db, pid, cierre)
    : await buscarCierre(db, pid, cierre.caja_id, { condicion: vigenteSql("x"), ventas: true });
  while (anterior && Number(anterior.boca_id) === Number(cierre.boca_id)
    && anterior.tipo === "DEFINITIVO" && anterior.estado === "CERRADO") {
    // Un recuento de Administración conserva el corte original y su lugar.
    const origen = lugarDe(anterior) === Number(anterior.id) ? anterior : await db.get(
      "SELECT autorizacion, tipo FROM predio_cierre WHERE predio_id=? AND caja_id=? AND id=?",
      [pid, cierre.caja_id, lugarDe(anterior)]);
    if (origen?.tipo !== "DEFINITIVO" || !["CAJERO", "RELEVO"].includes(origen.autorizacion)) break;
    cortes.push(anterior);
    anterior = await cierreAnterior(db, pid, anterior);
  }
  return cortes.reverse();
}

// El que vale en lugar de uno anulado: el primero que quedó en pie desde ahí.
function cierreQueReemplaza(db, pid, cierre) {
  const lugar = lugarDe(cierre);
  return buscarCierre(db, pid, cierre.caja_id, {
    condicion: `${vigenteSql("x")} AND (${lugarSql("x")} > ? OR (${lugarSql("x")} = ? AND x.id > ?))`, params: [lugar, lugar, cierre.id], dir: "ASC",
  });
}

// El cierre anulado que está esperando que la caja se cierre de nuevo, si lo hay.
async function cierrePorRehacer(db, pid, cajaId) {
  const c = await buscarCierre(db, pid, cajaId, {});
  return c?.estado === "ANULADO" ? { id: Number(c.id), fecha: c.fecha, lugar: lugarDe(c) } : null;
}

module.exports = {
  ACCIONES_CIERRE, rehechoSql, reemplazaSql, lugarSql, vigenteSql, porRehacerSql,
  leerJson, lugarDe, ultimaVenta, ultimoCierre, cierreAnterior, cierresDeJornada, cierreQueReemplaza, cierrePorRehacer,
};
