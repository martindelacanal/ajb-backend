"use strict";

const U = require("./util");

async function bocaReservas(db, ctx) {
  const fila = await db.get("SELECT valor FROM predio_config WHERE predio_id=? AND clave='reservas_boca_id'", [ctx.pid]);
  return fila?.valor ? U.id(fila.valor, "La boca de reservas") : null;
}

async function validarBoca(db, ctx, id) {
  const disponible = await db.get(`SELECT b.id FROM predio_boca b
    JOIN predio_caja c ON c.predio_id=b.predio_id AND c.boca_id=b.id
    WHERE b.predio_id=? AND b.id=? AND b.activo=1 AND c.activo=1 LIMIT 1`, [ctx.pid, id]);
  if (!disponible) throw U.error("Elegí una boca habilitada que tenga al menos una caja activa.", 409);
}

module.exports = { bocaReservas, validarBoca };
