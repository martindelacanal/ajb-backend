"use strict";

const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { enviarCorreoPlantilla } = require("./correo");
const { validarPassword } = require("../security/password-policy");
const { MODULOS, MODULOS_ECONOMICOS, MENSAJE_DEUDA, obtenerBloqueo } = require("../security/restricciones-cuenta");

function errorAcceso(mensaje, statusCode = 400) { return Object.assign(new Error(mensaje), { statusCode }); }
function idValido(valor) { return /^\d+$/.test(String(valor)) && Number.isSafeInteger(Number(valor)) && Number(valor) > 0; }

function autorizarGestionAcceso(actor, objetivo) {
  if (!actor || !objetivo) throw errorAcceso("Usuario inexistente", 404);
  if (Number(actor.id) === Number(objetivo.id)) throw errorAcceso("No podés bloquear ni resetear tu propia cuenta desde esta acción.", 403);
  if (["admin", "admin-central"].includes(actor.rol)) return;
  if (actor.rol === "departamental" && objetivo.rol === "afiliado"
    && Number(actor.departamental_id) > 0 && Number(actor.departamental_id) === Number(objetivo.departamental_id)) return;
  throw errorAcceso("No tenés permisos para administrar el acceso de este usuario.", 403);
}

function normalizarBloqueo(body) {
  if (!["total", "modulos"].includes(body?.tipo)) throw errorAcceso("Elegí un tipo de bloqueo válido.");
  if (body.mensaje != null && (typeof body.mensaje !== "string" || body.mensaje.length > 1000)) throw errorAcceso("El mensaje admite hasta 1000 caracteres.");
  if (body.economicos !== undefined && typeof body.economicos !== "boolean") throw errorAcceso("La selección de módulos económicos es inválida.");
  if (body.modulos !== undefined && (!Array.isArray(body.modulos) || body.modulos.some((m) => !MODULOS.includes(m)))) throw errorAcceso("La selección de módulos es inválida.");
  const modulos = body.tipo === "total" ? [...MODULOS]
    : [...new Set([...(body.modulos || []), ...(body.economicos ? MODULOS_ECONOMICOS : [])])];
  if (body.tipo === "modulos" && !modulos.length) throw errorAcceso("Seleccioná al menos un módulo para bloquear.");
  return { tipo: body.tipo, modulos, mensaje: body.mensaje?.trim() || MENSAJE_DEUDA };
}

async function auditar(connection, actorId, objetivoId, campo, anterior, nuevo, observaciones) {
  await connection.query(`INSERT INTO historial_usuario
    (usuario_id, tipo_operacion, tabla_afectada, campo_modificado, valor_anterior, valor_nuevo, usuario_modificador_id, observaciones)
    VALUES (?, 'UPDATE', 'usuario', ?, ?, ?, ?, ?)`, [objetivoId, campo, anterior, nuevo, actorId, observaciones]);
}

async function revocarCredenciales(connection, usuarioId, { passkeys = false } = {}) {
  await connection.query("UPDATE auth_sesion SET revocado_en = NOW(6) WHERE usuario_id = ? AND revocado_en IS NULL", [usuarioId]);
  await connection.query("UPDATE auth_recuperacion SET consumido_en = NOW(6), reset_hash = NULL, codigo_hash = NULL WHERE usuario_id = ?", [usuarioId]);
  if (passkeys) await connection.query("DELETE FROM webauthn_credencial WHERE usuario_id = ?", [usuarioId]);
}

async function enviarClaveTemporal({ para, nombre, passwordTemporal }) {
  return enviarCorreoPlantilla({ para, autenticacion: true,
    asunto: "Se restableció tu contraseña de Mi AJB", titulo: "Tu acceso a Mi AJB",
    previsualizacion: "Ingresá con tu clave temporal y elegí una nueva contraseña.",
    saludo: `Hola ${nombre || ""},`,
    parrafos: ["La administración restableció tu contraseña. Usá tu documento y esta clave temporal para ingresar a Mi AJB.",
      "Al iniciar sesión, deberás elegir una nueva contraseña personal antes de realizar cualquier gestión.",
      "Si no solicitaste este cambio, contactá a tu departamental."],
    datos: [{ etiqueta: "Clave temporal", valor: passwordTemporal }],
  });
}

function crearServicioAccesoUsuarios({ db, enviar = enviarClaveTemporal }) {
  async function gestionar(actorId, usuarioId, operacion, autorizar = autorizarGestionAcceso) {
    if (!idValido(usuarioId)) throw errorAcceso("Usuario inválido.");
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      // Orden estable para operaciones simultáneas entre administradores.
      const [usuarios] = await connection.query(`SELECT u.*, r.nombre AS rol FROM usuario u INNER JOIN rol r ON r.id = u.rol_id
        WHERE u.id IN (?, ?) ORDER BY u.id FOR UPDATE`, [actorId, usuarioId]);
      const actor = usuarios.find((u) => Number(u.id) === Number(actorId));
      const objetivo = usuarios.find((u) => Number(u.id) === Number(usuarioId));
      await autorizar(actor, objetivo, connection);
      if (["N", "0"].includes(String(actor.habilitado)) || actor.bloqueo_tipo === "total" || Number(actor.requiere_cambio_clave) === 1) {
        throw errorAcceso("Tu cuenta no está habilitada para esta operación.", 403);
      }
      const resultado = await operacion(connection, objetivo);
      await connection.commit();
      return resultado;
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }

  async function autorizarTurismo(actor, objetivo, db, accion) {
    if (!actor || !objetivo) throw errorAcceso("Usuario inexistente.", 404);
    const general = ["admin", "admin-central"].includes(actor.rol);
    const local = accion === "desafiliacion" && actor.rol === "departamental"
      && Number(actor.departamental_id) > 0 && Number(actor.departamental_id) === Number(objetivo.departamental_id)
      && ["afiliado", "invitado"].includes(objetivo.rol);
    if ((!general && !local) || Number(actor.id) === Number(objetivo.id) || objetivo.usuario_familiar_id) {
      throw errorAcceso("No podés gestionar los beneficios de esta persona.", 403);
    }
    const [padron] = await db.query(`SELECT usuario_id FROM usuario_padron
      WHERE usuario_id=? AND afiliado=1 AND principal=1 AND cod_sit <> '4' LIMIT 1 FOR SHARE`, [objetivo.id]);
    const afiliado = objetivo.rol === "afiliado" || padron.length > 0;
    const marcado = Number(objetivo.desafiliacion_en_proceso) === 1;
    if (accion === "desafiliacion" ? (!afiliado && !marcado) : (afiliado || objetivo.rol !== "invitado" || marcado)) {
      throw errorAcceso("La situación de la persona no permite esa acción. Actualizá el listado.", 409);
    }
  }

  async function desafiliacion({ actorId, usuarioId, body }) {
    if (typeof body?.en_proceso !== "boolean" || typeof body.anterior !== "boolean") throw errorAcceso("Indicá el estado de la desafiliación.");
    return gestionar(actorId, usuarioId, async (c, u) => {
      const previa = Number(u.desafiliacion_en_proceso) === 1;
      if (previa !== body.anterior) throw errorAcceso("Otra persona cambió la marca. Actualizá el listado.", 409);
      if (previa !== body.en_proceso) {
        await c.query("UPDATE usuario SET desafiliacion_en_proceso=? WHERE id=?", [Number(body.en_proceso), usuarioId]);
        await auditar(c, actorId, usuarioId, "desafiliacion_en_proceso", String(+previa), String(+body.en_proceso),
          body.en_proceso ? "Inicio de trámite de desafiliación" : "Retiro de la marca de desafiliación");
      }
      return { success: true, desafiliacion_en_proceso: body.en_proceso };
    }, (a, u, c) => autorizarTurismo(a, u, c, "desafiliacion"));
  }

  async function convenios({ actorId, usuarioId, body }, guardar = false) {
    return gestionar(actorId, usuarioId, async c => {
      const [opciones] = await c.query(`SELECT t.id,t.nombre,t.descuento_pct,COALESCE(uc.activo,0) AS asociado
        FROM turismo_convenio_predio t JOIN predio p ON t.predio_id=p.id
        LEFT JOIN turismo_usuario_convenio uc ON uc.convenio_id=t.id AND uc.usuario_id=?
        WHERE t.activo=1 AND p.codigo='MIRAMAR' AND p.activo=1 ORDER BY t.id FOR SHARE`, [usuarioId]);
      if (!guardar) return { convenios: opciones };
      const previos = opciones.filter(o => Number(o.asociado)).map(o => o.id);
      const normalizar = datos => {
        if (!Array.isArray(datos) || datos.length > opciones.length || datos.some(id => !opciones.some(o => o.id === id))) {
          throw errorAcceso("Revisá los convenios vigentes de Miramar.");
        }
        return [...new Set(datos)].sort((a,b) => a-b);
      };
      const nuevos = normalizar(body?.ids);
      if (JSON.stringify(normalizar(body.anterior)) !== JSON.stringify(previos)) throw errorAcceso("Se modificaron los convenios. Actualizá el listado.", 409);
      for (const { id } of opciones) {
        if (previos.includes(id) === nuevos.includes(id)) continue;
        const activo = Number(nuevos.includes(id));
        await c.query(`INSERT INTO turismo_usuario_convenio(usuario_id,convenio_id,activo,actualizado_por) VALUES (?,?,?,?)
          ON DUPLICATE KEY UPDATE activo=?, actualizado_por=?`, [usuarioId, id, activo, actorId, activo, actorId]);
      }
      if (JSON.stringify(previos) !== JSON.stringify(nuevos)) await auditar(c, actorId, usuarioId, "convenios_miramar",
        JSON.stringify(previos), JSON.stringify(nuevos), "Convenios habilitados para reservas de Miramar");
      return { success: true, ids: nuevos };
    }, (a, u, c) => autorizarTurismo(a, u, c, "convenios"));
  }

  async function bloquear({ actorId, usuarioId, body }) {
    const bloqueo = normalizarBloqueo(body);
    return gestionar(actorId, usuarioId, async (connection, objetivo) => {
      await connection.query(`UPDATE usuario SET bloqueo_tipo = ?, bloqueo_modulos = ?, bloqueo_mensaje = ?
        ${bloqueo.tipo === "total" ? ", auth_revocado_desde = NOW(6)" : ""} WHERE id = ?`,
      [bloqueo.tipo, JSON.stringify(bloqueo.modulos), bloqueo.mensaje, usuarioId]);
      if (bloqueo.tipo === "total") await revocarCredenciales(connection, usuarioId);
      await auditar(connection, actorId, usuarioId, "bloqueo", JSON.stringify(obtenerBloqueo(objetivo)), JSON.stringify(bloqueo), "Bloqueo manual de acceso");
      return { success: true, bloqueo };
    });
  }

  async function desbloquear({ actorId, usuarioId }) {
    return gestionar(actorId, usuarioId, async (connection, objetivo) => {
      await connection.query("UPDATE usuario SET bloqueo_tipo = NULL, bloqueo_modulos = NULL, bloqueo_mensaje = NULL WHERE id = ?", [usuarioId]);
      await auditar(connection, actorId, usuarioId, "bloqueo", JSON.stringify(obtenerBloqueo(objetivo)), null, "Desbloqueo manual de acceso");
      return { success: true, bloqueo: null };
    });
  }

  async function resetear({ actorId, usuarioId }) {
    const passwordTemporal = `AJB-${crypto.randomBytes(12).toString("base64url")}`;
    const hash = await bcrypt.hash(passwordTemporal, 12);
    const destinatario = await gestionar(actorId, usuarioId, async (connection, objetivo) => {
      await connection.query("UPDATE usuario SET password = ?, requiere_cambio_clave = 1, auth_revocado_desde = NOW(6) WHERE id = ?", [hash, usuarioId]);
      await revocarCredenciales(connection, usuarioId, { passkeys: true });
      await auditar(connection, actorId, usuarioId, "password", "[PROTEGIDA]", "[TEMPORAL]", "Blanqueo de contraseña; cambio obligatorio en el próximo ingreso");
      return { para: objetivo.email, nombre: objetivo.nombre };
    });
    let emailEnviado = false;
    try { emailEnviado = Boolean((await enviar({ ...destinatario, passwordTemporal }))?.enviado); }
    catch (_) { /* La clave ya fue restablecida y sigue disponible para copiar. */ }
    return { success: true, passwordTemporal, emailEnviado, mensaje: emailEnviado
      ? "Contraseña temporal generada y enviada por correo. Se solicitará una nueva al ingresar."
      : "Contraseña temporal generada. No se pudo enviar el correo; copiá la clave para entregársela al usuario." };
  }

  async function cambiarObligatoria({ usuarioId, passwordActual, password }) {
    if (typeof passwordActual !== "string" || Buffer.byteLength(passwordActual) > 72) throw errorAcceso("Ingresá tu contraseña actual.");
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [usuarios] = await connection.query("SELECT id, password, requiere_cambio_clave, bloqueo_tipo, habilitado, rol_id, documento FROM usuario WHERE id = ? FOR UPDATE", [usuarioId]);
      const usuario = usuarios[0];
      if (!usuario || usuario.bloqueo_tipo === "total" || usuario.habilitado === "N") throw errorAcceso("Usuario inhabilitado.", 403);
      if (Number(usuario.requiere_cambio_clave) !== 1) throw errorAcceso("No hay un cambio obligatorio de contraseña pendiente.", 409);
      if (!await bcrypt.compare(passwordActual, usuario.password)) throw errorAcceso("La contraseña actual no es correcta.");
      if (typeof password === "string" && await bcrypt.compare(password, usuario.password)) throw errorAcceso("Elegí una contraseña distinta de la temporal.");
      validarPassword(password, usuario);
      const hash = await bcrypt.hash(password, 12);
      await connection.query("UPDATE usuario SET password = ?, requiere_cambio_clave = 0, auth_revocado_desde = NOW(6) WHERE id = ?", [hash, usuarioId]);
      await revocarCredenciales(connection, usuarioId);
      await auditar(connection, usuarioId, usuarioId, "password", "[TEMPORAL]", "[PROTEGIDA]", "Cambio obligatorio de contraseña completado");
      await connection.commit();
      return { mensaje: "Contraseña actualizada. Volvé a iniciar sesión." };
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  return { bloquear, desbloquear, resetear, cambiarObligatoria, desafiliacion, convenios, guardarConvenios: args => convenios(args, true) };
}

module.exports = { crearServicioAccesoUsuarios, normalizarBloqueo, autorizarGestionAcceso, enviarClaveTemporal };
