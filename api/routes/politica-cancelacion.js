"use strict";

const express = require("express");
const jwt = require("jsonwebtoken");
const mysqlConnection = require("../connection/connection");
const { verificarTokenConAutorizacionActual } = require("../security/autorizacion-sesion");
const { esAdministradorTurismo, tieneAreaTurismo, normalizarIdPositivo } = require("../services/turismo-catalogo");
const { REGLA_CANCELACION_SIN_FIRMA, validarTransicionTurismo } = require("../services/reservas-turismo");
const { obtenerFechaCivilArgentina, normalizarFechaCivil } = require("../services/valores-dominio");
const { registrarErrorRuta } = require("../services/errores");
const {
  ZONA_HORARIA, errorPolitica, obtenerPoliticaVigente, listarPoliticas, crearVersionPolitica, cotizarCancelacion,
  resumenPoliticaTexto,
} = require("../services/politica-cancelacion");

const { parametrosNumericos } = require("../security/parametros-ruta");
const router = express.Router();
parametrosNumericos(router, "id");

function verifyToken(req, res, next) {
  return verificarTokenConAutorizacionActual({
    req, res, next, jwt, jwtSecret: process.env.JWT_SECRET, db: mysqlConnection.promise(), mensajeAuthorization: "No autorizado",
  });
}

function actorDe(req) { return JSON.parse(req.data.data); }

function responderError(res, error) {
  if (error?.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message, codigo: error.codigo });
  registrarErrorRuta(error);
  return res.status(500).json({ success: false, message: "No se pudo procesar la política de cancelación" });
}

function puedeLeerPolitica(actor) {
  if (actor?.rol === "familiar") return actor.modulo_turismo == null || Number(actor.modulo_turismo) === 1;
  return tieneAreaTurismo(actor);
}

router.get("/turismo/politica-cancelacion", verifyToken, async (req, res) => {
  try {
    if (!puedeLeerPolitica(actorDe(req))) throw errorPolitica("No autorizado", 403, "POLITICA_NO_AUTORIZADA");
    const politica = await obtenerPoliticaVigente(mysqlConnection.promise(), { servicioId: req.query.servicio_id });
    // El motivo de los cambios y la identidad de sus autores son de auditoría.
    const { motivo, creada_por, autor_nombre, ...publica } = politica;
    // `resumen`: las condiciones en una oración (el guion del staff para leerlas por teléfono).
    return res.json({
      politica: publica, resumen: resumenPoliticaTexto(publica),
      fecha_actual: obtenerFechaCivilArgentina(), zona_horaria: ZONA_HORARIA,
    });
  } catch (error) { return responderError(res, error); }
});

router.get("/admin/turismo/politicas-cancelacion", verifyToken, async (req, res) => {
  let connection;
  try {
    if (!esAdministradorTurismo(actorDe(req))) throw errorPolitica("Sólo un administrador de Turismo puede consultar la auditoría", 403, "POLITICA_NO_AUTORIZADA");
    connection = await mysqlConnection.promise().getConnection();
    // Historial, catálogo y versiones deben corresponder al mismo instante:
    // una publicación concurrente no puede mezclar plantilla vieja y versión nueva.
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const resultado = await listarPoliticas(connection);
    await connection.commit();
    return res.json(resultado);
  } catch (error) {
    if (connection) await connection.rollback().catch(registrarErrorRuta);
    return responderError(res, error);
  } finally { if (connection) connection.release(); }
});

router.post("/admin/turismo/politicas-cancelacion", verifyToken, async (req, res) => {
  let connection;
  try {
    const actor = actorDe(req);
    if (!esAdministradorTurismo(actor)) throw errorPolitica("Sólo un administrador de Turismo puede modificar la política", 403, "POLITICA_NO_AUTORIZADA");
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const politica = await crearVersionPolitica(connection, {
      serviciosIds: req.body?.servicios_ids,
      versionesActuales: req.body?.versiones_actuales,
      titulo: req.body?.titulo,
      motivo: req.body?.motivo,
      reglas: req.body?.reglas,
      usuarioId: actor.id,
    });
    await connection.commit();
    return res.status(201).json({ success: true, politica });
  } catch (error) {
    if (connection) await connection.rollback().catch(registrarErrorRuta);
    return responderError(res, error);
  } finally { if (connection) connection.release(); }
});

router.get("/reserva/:id/cancelacion-cotizacion", verifyToken, async (req, res) => {
  try {
    const actor = actorDe(req);
    if (!puedeLeerPolitica(actor)) throw errorPolitica("No autorizado", 403, "RESERVA_NO_AUTORIZADA");
    const reservaId = normalizarIdPositivo(req.params.id);
    if (!reservaId) throw errorPolitica("Reserva inválida");
    const db = mysqlConnection.promise();
    const [rows] = await db.query(
      `SELECT r.*, er.nombre AS estado_nombre, u.departamental_id AS usuario_departamental_id
         FROM reserva r INNER JOIN usuario u ON u.id = r.usuario_id
         LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id WHERE r.id = ?`, [reservaId]
    );
    const reserva = rows[0];
    if (!reserva) throw errorPolitica("Reserva no encontrada", 404, "RESERVA_NO_ENCONTRADA");
    if (actor.rol === "departamental" && (!normalizarIdPositivo(actor.departamental_id)
      || normalizarIdPositivo(actor.departamental_id) !== normalizarIdPositivo(reserva.usuario_departamental_id))) {
      throw errorPolitica("No puedes gestionar reservas de otra departamental", 403, "RESERVA_OTRA_DEPARTAMENTAL");
    }
    // El staff (admin o departamental de la jurisdicción) cotiza para cancelar a
    // pedido de la persona afiliada: el mismo cálculo que vería ella en la app.
    const transicion = validarTransicionTurismo({
      rol: actor.rol, usuarioId: actor.id, propietarioId: reserva.usuario_id,
      estadoActual: reserva.estado_nombre, estadoSolicitado: "Cancelada", modalidad: reserva.modalidad,
      aPedidoAfiliado: actor.rol !== "afiliado",
    });
    if (!transicion.valido) throw errorPolitica(transicion.mensaje, transicion.statusCode, transicion.codigo);
    // Sin firma no hay nada que cobrar: se da de baja aunque haya pasado el ingreso.
    if (transicion.regla !== REGLA_CANCELACION_SIN_FIRMA
      && normalizarFechaCivil(reserva.fecha_inicio) < obtenerFechaCivilArgentina()) {
      throw errorPolitica("No se puede cancelar una reserva cuya fecha de ingreso ya pasó", 409, "RESERVA_FECHA_VENCIDA");
    }
    const cotizacion = await cotizarCancelacion(db, { reserva });
    const { motivo, creada_por, autor_nombre, ...politica } = cotizacion.politica;
    return res.json({ ...cotizacion, politica });
  } catch (error) { return responderError(res, error); }
});

module.exports = router;
