"use strict";
const U = require("../../predios/lib/util");
const { exigirAltaParaUsuario } = require("../security/restricciones-cuenta");

async function situacion(c, predio, usuarioId, bloquear = false) {
  if (!usuarioId) return { afiliado: false, acreditable: false, convenios: [] };
  const [[p]] = await c.query(`SELECT u.rol_id,u.habilitado,u.usuario_familiar_id,u.desafiliacion_en_proceso,
    u.bloqueo_tipo,u.bloqueo_modulos,u.bloqueo_mensaje,
    EXISTS(SELECT 1 FROM usuario_padron up WHERE up.usuario_id=u.id AND up.principal=1 AND up.afiliado=1 AND up.cod_sit<>'4') AS padron
    FROM usuario u WHERE u.id=?${bloquear ? " FOR UPDATE" : ""}`, [usuarioId]);
  if (!p) throw U.error("Revisá la ficha de la persona.", 409);
  const enTramite = Number(p.desafiliacion_en_proceso) === 1;
  const afiliado = !enTramite && !p.usuario_familiar_id && Number(p.rol_id) === 2 && p.habilitado === "Y";
  // Un legajo por sí solo nunca habilita acceso, descuentos de haberes o crédito.
  const acreditable = !enTramite && !p.usuario_familiar_id && Number(p.rol_id) === 4 && Number(p.padron) === 1;
  const [convenios] = afiliado || acreditable || p.usuario_familiar_id || enTramite ? [[]] :
    await c.query(`SELECT t.id,t.nombre,t.descuento_pct FROM turismo_convenio_predio t
      JOIN turismo_usuario_convenio a ON a.convenio_id=t.id AND a.activo=1
      WHERE t.predio_id=? AND t.activo=1 AND a.usuario_id=? ORDER BY t.nombre${bloquear ? " FOR SHARE" : ""}`, [predio.id, usuarioId]);
  return { afiliado, acreditable, enTramite, convenios, cuenta: p };
}

async function opciones(c, predio, persona) {
  if (predio.codigo !== "MIRAMAR" || !persona) return {};
  const { afiliado, acreditable, enTramite, convenios } = await situacion(c, predio, persona.id);
  return { beneficios: { afiliado, acreditable, en_tramite: enTramite, convenios } };
}

function resolver(estado, b, anterior, titular, tipo, nuevaEntrada) {
  const anteriorPerfil = anterior?.perfil_tarifa;
  const anteriorAJB = anteriorPerfil ? anteriorPerfil.codigo === "AFILIADO" : !!Number(anterior?.afiliado);
  // Conservar la cotización de una estadía en curso incluso cuando se tramita
  // la baja. Siempre se permite registrar la salida y liquidar la cuenta.
  if (anterior && anteriorAJB && nuevaEntrada && (!estado.afiliado && !estado.acreditable || estado.enTramite)) {
    throw U.error("El titular ya no puede ingresar como afiliado. Revisá la situación con la departamental.", 403);
  }
  if (anteriorPerfil?.codigo === "CONVENIO" && (tipo !== "GENERAL" || (b.convenio_id && Number(b.convenio_id) !== anteriorPerfil.id))) {
    throw U.error("La reserva conserva el convenio elegido y su modalidad general.", 422);
  }
  if (anteriorPerfil && !anteriorAJB) {
    if (anteriorPerfil.codigo === "CONVENIO") return anteriorPerfil;
    return tipo === "FEDERACION" ? { codigo: tipo, nombre: "Federación" } : { codigo: "PARTICULAR", nombre: "Particular" };
  }
  const padron = !anterior && b.afiliado_verificado === true;
  if (padron && !estado.acreditable) throw U.error("El padrón vigente no acredita al titular. Volvé a buscar por DNI.", 409);
  const afiliado = anterior ? anteriorAJB : estado.afiliado || padron;
  if (!anterior && b.perfil_esperado === "AFILIADO" && !afiliado) throw U.error("Cambió la afiliación. Volvé a buscar al titular.", 409);
  if (afiliado) {
    if ((tipo === "FEDERACION" && anterior?.tipo !== "FEDERACION") || b.convenio_id) {
      throw U.error("Al titular afiliado le corresponde la tarifa AJB.", 422);
    }
    if (!anterior || nuevaEntrada) exigirAltaParaUsuario(estado.cuenta, "turismo");
    const viaja = personas => personas?.some(v => String(v.dni) === String(titular.dni));
    const quitaTitular = !anterior || viaja(anterior.personas);
    if (quitaTitular && !viaja(b.personas) && !anteriorPerfil?.solicitud_titular && b.solicitud_titular !== true) {
      throw U.error("Confirmá que el afiliado hizo la reserva para sus invitados.", 422);
    }
    if (anteriorPerfil) return !anteriorPerfil.solicitud_titular && b.solicitud_titular === true
      ? { ...anteriorPerfil, solicitud_titular: true } : anteriorPerfil;
    return { codigo: "AFILIADO", nombre: "Afiliados y grupo familiar directo", verificado_padron: padron,
      solicitud_titular: b.solicitud_titular === true };
  }
  if (!anterior && b.convenio_id != null && b.convenio_id !== "") {
    const convenio = estado.convenios.find(x => Number(x.id) === U.id(b.convenio_id, "La tarifa"));
    if (!convenio || tipo !== "GENERAL") throw U.error("Esa tarifa no está asociada al titular o no está vigente para esta modalidad.", 403);
    return { codigo: "CONVENIO", id: Number(convenio.id), nombre: convenio.nombre, porcentaje: Number(convenio.descuento_pct) };
  }
  if (tipo === "FEDERACION") return { codigo: tipo, nombre: "Federación" };
  return { codigo: "PARTICULAR", nombre: "Particular" };
}

// La tarifa es de esta reserva. Nunca cambia el rol ni la ficha de quien viaja.
function tipoPasajero(p, titularId, perfil) {
  if (Number(p.edad) < 2) return 5;
  if (perfil.codigo !== "AFILIADO") return 4;
  const vinculo = Number(p.parentesco_id);
  if (Number(p.usuario_id) === Number(titularId) || [2, 3].includes(vinculo)) return 1;
  return vinculo === 4 ? 2 : 3;
}

module.exports = { situacion, opciones, resolver, tipoPasajero };
