"use strict";
const U = require("../../predios/lib/util");
const { evento } = require("./predios-central");

function validar(body, actuales) {
  const r = body?.reporte;
  if (!r || typeof r.correo !== "boolean" || typeof r.notificacion !== "boolean" ||
      !Number.isInteger(r.hora) || r.hora < 0 || r.hora > 23 ||
      !["DIARIA", "SEMANAL", "MENSUAL"].includes(r.frecuencia)) throw U.error("Revisá la frecuencia, la hora y los medios de envío.");
  if (!Array.isArray(body.convenios) || body.convenios.length > 100) throw U.error("Se admiten hasta 100 convenios.");
  const nombres = new Set();
  const pendientes = new Set(actuales.map(t => t.id));
  const convenios = body.convenios.map(c => {
    if (!c || typeof c.nombre !== "string" || typeof c.activo !== "boolean" || (c.id != null && !pendientes.delete(c.id))) throw U.error("Revisá los convenios de Miramar.");
    const nombre = U.texto(c.nombre, { max: 65, requerido: true, campo: "El nombre del convenio" });
    const clave = nombre.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    if (nombres.has(clave) || ["ajb", "particular", "afiliado", "federacion"].includes(clave)) throw U.error("Elegí un nombre de convenio distinto de los otros tipos de reserva.");
    nombres.add(clave);
    return { id: c.id ?? null, nombre, activo: c.activo,
      descuento_pct: U.numero(c.descuento_pct, { min: 0, max: 100, campo: "El descuento" }) };
  });
  if (pendientes.size) throw U.error("Para conservar el historial, desactivá el convenio que ya no corresponda.");
  return { convenios, reporte: { correo: r.correo, notificacion: r.notificacion, frecuencia: r.frecuencia, hora: r.hora } };
}

async function leer(db, predio) {
  if (predio.codigo !== "MIRAMAR") throw U.error("Esta configuración corresponde a Miramar.", 404);
  const [[reporte]] = await db.query("SELECT frecuencia,hora,correo,notificacion FROM turismo_reporte_predio WHERE predio_id=?", [predio.id]);
  const [convenios] = await db.query("SELECT id,nombre,descuento_pct,activo FROM turismo_convenio_predio WHERE predio_id=? ORDER BY id", [predio.id]);
  const estado = {
    reporte: { correo: !!Number(reporte?.correo), notificacion: !!Number(reporte?.notificacion),
      frecuencia: reporte?.frecuencia || "SEMANAL", hora: Number(reporte?.hora ?? 8) },
    convenios: convenios.map(t => ({ id: t.id, nombre: t.nombre, activo: !!Number(t.activo), descuento_pct: Number(t.descuento_pct) }))
  };
  return { ...estado, version: U.sha256(JSON.stringify(estado)) };
}

async function guardar(pool, predio, actor, body) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    await c.query("SELECT id FROM predio WHERE id=? FOR UPDATE", [predio.id]);
    const anterior = await leer(c, predio);
    if (anterior.version !== body?.version) throw U.error("Otra persona modificó la configuración. Volvé a cargarla antes de guardar.", 409);
    const { convenios, reporte } = validar(body, anterior.convenios);
    for (const t of convenios) {
      const valores = [t.nombre, t.descuento_pct, Number(t.activo), actor.id, predio.id];
      if (!t.id) {
        await c.query("INSERT INTO turismo_convenio_predio(nombre,descuento_pct,activo,actualizado_por,predio_id) VALUES(?,?,?,?,?)", valores);
      } else if (JSON.stringify(t) !== JSON.stringify(anterior.convenios.find(a => a.id === t.id))) {
        await c.query("UPDATE turismo_convenio_predio SET nombre=?,descuento_pct=?,activo=?,actualizado_por=? WHERE predio_id=? AND id=?", [...valores,t.id]);
      }
    }
    const datos = [Number(reporte.correo), Number(reporte.notificacion), reporte.frecuencia, reporte.hora, actor.id];
    await c.query(`INSERT INTO turismo_reporte_predio(predio_id,correo,notificacion,frecuencia,hora,actualizado_por)
      VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE correo=?,notificacion=?,frecuencia=?,hora=?,actualizado_por=?`,
      [predio.id, ...datos, ...datos]);
    const actual = await leer(c, predio);
    if (anterior.version !== actual.version) await evento(c, predio.id, "REPORTES_Y_CONVENIOS", { anterior, actual }, actor.id);
    await c.commit();
    return actual;
  } catch (e) {
    await c.rollback();
    if (e.code === "ER_DUP_ENTRY") throw U.error("Ya hay un convenio con ese nombre.", 409);
    throw e;
  } finally { c.release(); }
}
module.exports = { leer, guardar, validar };
