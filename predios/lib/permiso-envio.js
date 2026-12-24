"use strict";

const U = require("./util");
const N = require("./negocio");
const { verificar } = require("./firma");

// Como las opciones por boca, se replica y se respalda sin cambiar el modelo LAN.
const clave = id => "usuario.envio." + U.id(id, "La cuenta");

async function puedeEnviar(db, ctx, usuario) {
  if (usuario?.rol !== "CAJERO" || !usuario.id) return false;
  const fila = await db.get("SELECT valor FROM predio_config WHERE predio_id = ? AND clave = ?", [ctx.pid, clave(usuario.id)]);
  return fila?.valor === "1";
}

async function guardarEnvio(t, ctx, id, habilitado) {
  await N.guardarConfig(t, ctx, clave(id), habilitado ? "1" : "0");
}

// Mantenimiento desde la central. La autorización es para una orden, instalación
// y revisión de cuenta concretas. Se ejecuta dentro de la transacción del agente.
async function habilitarEnvioFirmado(t, comando, { config, equipoId, instancia, grupo, consultarQuorum }) {
  const { contenido, firma } = comando.cuerpo || {};
  if (typeof contenido !== "string" || !verificar(contenido, firma, config.clave_publica)) {
    throw U.error("Falta una autorización firmada para el permiso de envío", 403);
  }
  const o = JSON.parse(contenido);
  const ahora = Date.now(), pid = Number(config.predio_id);
  if (o.accion !== "HABILITAR_ENVIO_ALMACEN" || o.comando !== Number(comando.id) ||
      !Number.isSafeInteger(o.vence) || o.vence <= ahora || o.vence > ahora + 600000 ||
      !pid || o.predio_id !== pid || !equipoId || o.equipo !== equipoId || !instancia || o.instancia !== instancia) {
    throw U.error("La autorización venció o pertenece a otra orden o instalación", 403);
  }
  const q = await consultarQuorum?.();
  if (!grupo?.habilitado || grupo.nodoId !== equipoId || !grupo.escritor || grupo.degradado || grupo.pendiente ||
      !grupo.miembros?.some(m => m.id === equipoId && m.preferido) ||
      q?.solo_principal !== true || q.regreso_automatico !== false || q.degradado || q.escritor !== equipoId ||
      q.votantes?.length !== 1 || q.votantes[0] !== equipoId) {
    throw U.error("Se requiere la notebook principal como único servidor de escritura", 409);
  }
  const id = U.id(o.usuario_id, "La cuenta");
  const cuenta = await t.get(`SELECT u.id, u.rol FROM predio_usuario u
    JOIN predio_usuario_boca ub ON ub.predio_id = u.predio_id AND ub.usuario_id = u.id
    JOIN predio_boca b ON b.predio_id = ub.predio_id AND b.id = ub.boca_id
    WHERE u.predio_id = ? AND u.id = ? AND u.rol = 'CAJERO' AND u.activo = 1 AND COALESCE(u.es_admin_general,0) = 0
      AND b.activo = 1 AND b.es_almacen = 1 AND b.es_origen = 1 LIMIT 1`, [pid, id]);
  const revision = await t.get("SELECT MAX(id) AS ultima FROM predio_auditoria WHERE predio_id = ? AND entidad = 'usuario' AND entidad_id = ?", [pid, id]);
  if (!cuenta || !Number.isSafeInteger(o.revision) || o.revision < 1 || revision.ultima !== o.revision ||
      await puedeEnviar(t, { pid }, cuenta)) {
    throw U.error("La cuenta de boca cambió o no tiene Almacén asignado", 409);
  }
  const ctx = { pid, origen: "SISTEMA", usuario: { id: null, nombre: "Mantenimiento autorizado de Mi AJB" } };
  await guardarEnvio(t, ctx, id, true);
  await N.auditar(t, ctx, "Modificación de usuario", "usuario", id, {
    puede_enviar_mercaderia: { antes: 0, despues: 1 }, comando: o.comando,
  });
  return { id, puede_enviar_mercaderia: true };
}

module.exports = { puedeEnviar, guardarEnvio, habilitarEnvioFirmado };
