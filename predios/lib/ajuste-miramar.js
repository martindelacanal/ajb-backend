"use strict";

// Una sola vez en la instalación existente. El marcador se replica con el cambio,
// para que una habilitación posterior hecha en Gestión se respete al reiniciar.
const N = require("./negocio");
const { turnoAbierto } = require("./turnos-caja");

async function ajustarMiramar(t, pid) {
  const ctx = { pid, usuario: { nombre: "Actualización de Miramar" }, origen: "SISTEMA" };
  const hecho = clave => t.get("SELECT id FROM predio_config WHERE predio_id=? AND clave=?", [pid, clave]);
  const supervisores = "migracion.supervision-miramar-202612";
  const proveeduria = "migracion.caja-proveeduria-202612";
  if (!await hecho(supervisores)) {
    const filas = await t.all("SELECT id FROM predio_usuario WHERE predio_id=? AND rol='SUPERVISOR' AND gestionar_reservas=1", [pid]);
    for (const { id } of filas) {
      await N.actualizar(t, ctx, "predio_usuario", id, { gestionar_reservas: 0 });
      await N.auditar(t, ctx, "Recepción pasa a ser un permiso opcional de Supervisión", "usuario", id,
        { gestionar_reservas: { antes: 1, despues: 0 } });
    }
    await N.guardarConfig(t, ctx, supervisores, "1");
  }
  if (await hecho(proveeduria)) return true;
  const caja = await t.get(`SELECT c.id FROM predio_caja c JOIN predio_boca b ON c.predio_id=b.predio_id AND c.boca_id=b.id
    WHERE c.predio_id=? AND c.id=5 AND b.id=5 AND b.nombre='Proveeduría' AND c.nombre='Caja 2' AND c.activo=1`, [pid]);
  if (caja) {
    if (await turnoAbierto(t, pid, caja.id)
      || await t.get("SELECT id FROM predio_caja_movimiento WHERE predio_id=? AND caja_id=? AND cierre_id IS NULL LIMIT 1", [pid, caja.id])) return false;
    await N.actualizar(t, ctx, "predio_caja", caja.id, { activo: 0 });
    await N.auditar(t, ctx, "Inhabilitación de Caja 2 de Proveeduría", "caja", caja.id, { activo: { antes: 1, despues: 0 } });
  }
  await N.guardarConfig(t, ctx, proveeduria, "1");
  return true;
}

module.exports = { ajustarMiramar };
