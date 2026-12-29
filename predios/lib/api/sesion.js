"use strict";

// Ingreso al sistema del predio (sólo en el servidor local del camping).
// Usuarios propios del predio (administradores y usuarios de boca) y, además, los
// administradores del sistema general con su DNI y contraseña de siempre.

const U = require("../util");
const N = require("../negocio");
const acceso = require("../acceso");
const { turnoAbierto, turnoUsuario, turnoVacio, exigirCierreOLiberar, finalizarTurno, liberarTurnoVacio } = require("../turnos-caja");
const clavesUsuario = require("../claves-usuario");
const OpcionesBoca = require("../opciones-boca");
const { puedeEnviar } = require("../permiso-envio");
const { puedeGestionarCajas } = require("./comun");

async function bocasUsuario(db, ctx, usuario) {
  if (usuario.rol === "SEGURIDAD") return [];
  if (usuario.rol === "ADMIN") {
    const filas = await db.all("SELECT id FROM predio_boca WHERE predio_id = ? AND activo = 1", [ctx.pid]);
    return filas.map((f) => Number(f.id));
  }
  const filas = await db.all(
    `SELECT ub.boca_id FROM predio_usuario_boca ub JOIN predio_boca b ON b.predio_id = ub.predio_id AND b.id = ub.boca_id
     WHERE ub.predio_id = ? AND ub.usuario_id = ? AND b.activo = 1`, [ctx.pid, usuario.id]);
  return filas.map((f) => Number(f.boca_id));
}

async function puestosDisponibles(db, ctx, bocas) {
  if (!bocas.length) return [];
  const l = bocas.map(() => "?").join(", ");
  const filas = await db.all(
    `SELECT b.id AS boca_id, b.nombre AS boca, b.es_almacen, b.es_origen, b.es_destino, c.id AS caja_id, c.nombre AS caja,
            tu.usuario_id AS ocupante_id, tu.usuario_nombre AS ocupante, tu.inicio AS ocupada_desde
     FROM predio_boca b LEFT JOIN predio_caja c ON c.predio_id = b.predio_id AND c.boca_id = b.id AND c.activo = 1
     LEFT JOIN predio_turno tu ON tu.predio_id = c.predio_id AND tu.caja_id = c.id AND tu.estado = 'ABIERTO'
     WHERE b.predio_id = ? AND b.activo = 1 AND b.id IN (${l}) ORDER BY b.nombre, c.nombre, tu.id`, [ctx.pid, ...bocas]);
  const mapa = new Map();
  for (const f of filas) {
    if (!mapa.has(f.boca_id)) {
      mapa.set(f.boca_id, { boca_id: f.boca_id, boca: f.boca, es_almacen: !!Number(f.es_almacen), es_origen: !!Number(f.es_origen), es_destino: !!Number(f.es_destino), cajas: [] });
    }
    if (f.caja_id) {
      // Quién tiene abierta la caja: se muestra antes de entrar, para poder tomarla.
      const cajas = mapa.get(f.boca_id).cajas;
      const caja = { caja_id: f.caja_id, caja: f.caja, ocupante_id: f.ocupante_id ?? null, ocupante: f.ocupante ?? null, ocupada_desde: f.ocupada_desde ?? null };
      const i = cajas.findIndex((c) => Number(c.caja_id) === Number(f.caja_id));
      if (i < 0) cajas.push(caja);
      else cajas[i] = caja;
    }
  }
  return [...mapa.values()];
}

async function crearSesion(ctx, usuario, recordar) {
  const token = U.tokenAleatorio(32);
  const ahora = U.fechaHora();
  const puesto = await ctx.db.tx(async (t) => {
    const vigente = await N.obtener(t, ctx, "predio_usuario", usuario.id);
    if (!Number(vigente?.activo) || vigente.password_hash !== usuario.password_hash || vigente.rol !== usuario.rol) throw U.error("Tu cuenta cambió. Volvé a ingresar.", 401);
    await t.run(
      `INSERT INTO predio_sesion (token_hash, usuario_id, recordar, creada, vence, ultimo_uso, ip, agente)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [U.sha256(token), usuario.id, recordar ? 1 : 0, ahora,
        recordar ? null : U.fechaHora(new Date(Date.now() + 12 * 3600 * 1000)), ahora,
        String(ctx.ip || "").slice(0, 45), String(ctx.agenteHttp || "").slice(0, 200)]);
    const turno = usuario.rol === "SEGURIDAD" ? null : await turnoUsuario(t, ctx.pid, usuario.id);
    // Un ingreso nuevo recupera el turno abierto del usuario: vuelve a la caja en la que
    // estaba (aunque haya cerrado sesión o vencido el token anterior). Sus otras sesiones
    // abiertas, en otra PC u otra pestaña, siguen trabajando en el mismo turno.
    if (turno && (usuario.rol !== "SUPERVISOR" || (await bocasUsuario(t, ctx, usuario)).includes(Number(turno.boca_id))) &&
        (await turnoAbierto(t, ctx.pid, turno.caja_id))?.id === turno.id) {
      await asignarPuesto(t, U.sha256(token), usuario.id, turno.boca_id, turno.caja_id, turno.id);
    }
    await t.run("UPDATE predio_usuario SET ultimo_ingreso = ? WHERE predio_id = ? AND id = ?", [ahora, ctx.pid, usuario.id]);
    await N.auditar(t, { ...ctx, usuario }, "Ingreso al sistema", "sesion", usuario.id, { recordar: !!recordar });
    return await t.get("SELECT boca_id, caja_id, turno_id FROM predio_sesion WHERE token_hash=?", [U.sha256(token)]);
  });
  return { token, puesto };
}

async function asegurarUsuarioGeneral(ctx, datos) {
  return ctx.db.tx(async (t) => {
    const usuario = `dni${datos.documento}`;
    let fila = await t.get("SELECT * FROM predio_usuario WHERE predio_id = ? AND (general_usuario_id = ? OR usuario = ?)", [ctx.pid, datos.id, usuario]);
    const actor = { ...ctx, usuario: { id: null, nombre: "Sistema" } };
    if (!fila) {
      const id = await N.insertar(t, actor, "predio_usuario", {
        usuario, nombre: datos.nombre, rol: "ADMIN", activo: 1, es_admin_general: 1, general_usuario_id: datos.id, documento: String(datos.documento),
      });
      fila = await N.obtener(t, ctx, "predio_usuario", id);
    } else if (fila.nombre !== datos.nombre || Number(fila.activo) !== 1 || fila.rol !== "ADMIN") {
      await N.actualizar(t, actor, "predio_usuario", fila.id, { nombre: datos.nombre, activo: 1, rol: "ADMIN", es_admin_general: 1, general_usuario_id: datos.id });
      fila = await N.obtener(t, ctx, "predio_usuario", fila.id);
    }
    return fila;
  });
}

async function login(ctx) {
  return acceso.serializarIngreso(ctx, () => ingresar(ctx));
}

async function ingresar(ctx) {
  const identificador = String(ctx.body.usuario || "").trim().toLowerCase();
  const password = String(ctx.body.password || "");
  const recordar = U.bool(ctx.body.recordar);
  if (!identificador || !password) throw U.error("Escribí tu usuario y tu contraseña");
  let usuario = await ctx.db.get("SELECT * FROM predio_usuario WHERE predio_id = ? AND usuario = ? AND es_admin_general = 0", [ctx.pid, identificador]);
  const dni = identificador.replace(/[.\s]/g, "");
  const documento = /^\d{6,9}$/.test(dni) ? String(Number(dni)) : null;
  const cuenta = usuario || (documento ? await ctx.db.get("SELECT * FROM predio_usuario WHERE predio_id = ? AND es_admin_general = 1 AND documento = ?", [ctx.pid, documento]) : null);
  const claves = acceso.clavesDe(ctx, documento || identificador, cuenta);
  await acceso.controlarIntentos(ctx, claves);
  if (usuario && Number(usuario.activo) === 1 && U.verificarPassword(password, usuario.password_hash)) {
    // usuario del predio
  } else {
    usuario = null;
    if (documento) {
      const general = await verificarAdminGeneral(ctx, documento, password);
      if (general) usuario = await asegurarUsuarioGeneral(ctx, general);
    }
  }
  if (!usuario) {
    const bloqueo = await acceso.registrarFallo(ctx, claves, documento || identificador, cuenta);
    if (bloqueo) throw bloqueo;
    throw U.error("Usuario o contraseña incorrectos", 401);
  }
  await acceso.registrarExito(ctx, claves);
  const { token, puesto } = await crearSesion(ctx, usuario, recordar);
  return { token, recordar: !!recordar, ...(await armarSesion(ctx, usuario, puesto)) };
}

// Administradores del sistema general: se validan contra el sistema general cuando hay
// internet y se recuerdan (hash local) para poder entrar aunque se corte la conexión.
async function verificarAdminGeneral(ctx, documento, password) {
  const agente = ctx.servicios?.agente;
  let remoto = null;
  let consultado = false;
  if (agente && agente.configurado()) {
    try {
      remoto = await agente.verificarAdminGeneral(documento, password);
      consultado = true;
    } catch (_e) {
      consultado = false;
    }
  }
  if (consultado) {
    if (remoto && remoto.ok) {
      await ctx.db.run(
        `INSERT INTO predio_admin_cache (documento, hash, nombre, general_id, actualizado) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(documento) DO UPDATE SET hash = excluded.hash, nombre = excluded.nombre, general_id = excluded.general_id, actualizado = excluded.actualizado`,
        [documento, U.hashPassword(password), remoto.nombre, remoto.id, U.fechaHora()]);
      return { id: remoto.id, nombre: remoto.nombre, documento };
    }
    if (remoto && remoto.motivo === "NO_ADMIN") await ctx.db.run("DELETE FROM predio_admin_cache WHERE documento = ?", [documento]);
    return null;
  }
  const cache = await ctx.db.get("SELECT * FROM predio_admin_cache WHERE documento = ?", [documento]);
  if (cache && U.verificarPassword(password, cache.hash)) return { id: cache.general_id, nombre: cache.nombre, documento };
  return null;
}

// ------------------------------------------------------------------ administrador presente
// En la PC de un usuario de boca, el administrador escribe su usuario (o su DNI, si es
// del sistema general) y su contraseña para aprobar algo en el momento: el cierre
// definitivo de la caja, un pedido de productos o ver todas las ventas de la caja.
// Los fallos se cuentan en memoria (5 cada 10 minutos por PC y por cuenta) porque la
// petición puede correr dentro de una transacción que se revierte al fallar.
const fallosAdmin = new Map();
const VENTANA_ADMIN_MS = 10 * 60 * 1000;
const MAX_FALLOS_ADMIN = 5;

function clavesFalloAdmin(ctx, identificador) {
  return [`ip:${ctx.pid}:${ctx.ip || "sin-ip"}`, `cuenta:${ctx.pid}:${U.sha256(identificador)}`];
}

function controlarFallosAdmin(claves) {
  const ahora = Date.now();
  for (const k of claves) {
    const e = fallosAdmin.get(k);
    if (e && ahora - e.inicio < VENTANA_ADMIN_MS && e.n >= MAX_FALLOS_ADMIN) {
      throw U.error("Demasiados intentos con la contraseña del administrador. Esperá unos minutos o pedí la autorización a distancia.", 429, { codigo: "ADMIN_BLOQUEADO" });
    }
  }
}

function registrarFalloAdmin(ctx, claves, identificador, motivo) {
  const ahora = Date.now();
  for (const k of claves) {
    const e = fallosAdmin.get(k);
    if (!e || ahora - e.inicio >= VENTANA_ADMIN_MS) fallosAdmin.set(k, { inicio: ahora, n: 1 });
    else e.n++;
  }
  while (fallosAdmin.size > 2000) fallosAdmin.delete(fallosAdmin.keys().next().value);
  // La auditoría va fuera de la transacción de la petición (que se revierte).
  const db = ctx.dbAuditoria || ctx.db;
  const detalle = { motivo, usuario: identificador.slice(0, 60), ip: String(ctx.ip || "").slice(0, 45), caja_id: ctx.sesion?.caja_id || null };
  Promise.resolve().then(() => db.tx((t) => N.auditar(t, { ...ctx, db: t }, "Contraseña del administrador incorrecta", "permiso", null, detalle))).catch(() => {});
}

async function verificarAdministrador(ctx, usuario, password) {
  const identificador = String(usuario || "").trim().toLowerCase();
  const clave = String(password || "");
  if (!identificador || !clave) throw U.error("Escribí el usuario y la contraseña del administrador", 403, { codigo: "ADMIN_REQUERIDO" });
  const claves = clavesFalloAdmin(ctx, identificador.slice(0, 60));
  controlarFallosAdmin(claves);
  let admin = null;
  const propio = await ctx.db.get("SELECT * FROM predio_usuario WHERE predio_id = ? AND usuario = ? AND es_admin_general = 0", [ctx.pid, identificador]);
  if (propio && propio.rol === "ADMIN" && Number(propio.activo) === 1 && U.verificarPassword(clave, propio.password_hash)) {
    admin = { id: Number(propio.id), nombre: propio.nombre || propio.usuario, usuario: propio.usuario };
  } else if (!propio) {
    const dni = identificador.replace(/[.\s]/g, "");
    const documento = /^\d{6,9}$/.test(dni) ? String(Number(dni)) : null;
    const general = documento ? await verificarAdminGeneral(ctx, documento, clave) : null;
    if (general) {
      const fila = await ctx.db.get(
        "SELECT id, nombre FROM predio_usuario WHERE predio_id = ? AND es_admin_general = 1 AND (general_usuario_id = ? OR documento = ?) LIMIT 1",
        [ctx.pid, general.id, documento]);
      admin = { id: fila ? Number(fila.id) : null, nombre: fila?.nombre || general.nombre || `DNI ${documento}`, usuario: `dni${documento}`, general_usuario_id: Number(general.id) || null };
    }
  }
  if (!admin) {
    registrarFalloAdmin(ctx, claves, identificador, propio && propio.rol !== "ADMIN" ? "NO_ES_ADMINISTRADOR" : "CREDENCIALES");
    throw U.error("El usuario o la contraseña del administrador no son correctos", 403, { codigo: "ADMIN_INCORRECTO" });
  }
  fallosAdmin.delete(claves[1]);
  return admin;
}

async function armarSesion(ctx, usuario, sesion) {
  // La petición autenticada ya leyó el permiso. En el ingreso aún no hay sesión.
  const envio = ctx.sesion?.token_hash && ctx.usuario?.id === usuario.id
    ? ctx.usuario.puede_enviar_mercaderia : undefined;
  const identidad = identidadUsuario(usuario, envio ?? await puedeEnviar(ctx.db, ctx, usuario));
  if (identidad.debe_cambiar_clave) return { usuario: identidad, puesto: null, puestos: [], predio: {} };
  const bocas = await bocasUsuario(ctx.db, ctx, usuario);
  const puestos = await puestosDisponibles(ctx.db, ctx, bocas);
  const config = await N.leerConfig(ctx.db, ctx);
  let puesto = null;
  if (sesion.caja_id) {
    puesto = await ctx.db.get(
      `SELECT c.id AS caja_id, c.nombre AS caja, c.ancho_ticket, c.impresion_automatica, c.imprimir_comanda, b.id AS boca_id, b.nombre AS boca, b.es_almacen
       FROM predio_caja c JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
       WHERE c.predio_id = ? AND c.id = ?`, [ctx.pid, sesion.caja_id]);
    if (puesto) { puesto.turno_id = sesion.turno_id; puesto.imprimir_comanda = !!Number(puesto.imprimir_comanda); }
  } else if (sesion.boca_id) {
    const b = await ctx.db.get("SELECT id AS boca_id, nombre AS boca, es_almacen FROM predio_boca WHERE predio_id = ? AND id = ?", [ctx.pid, sesion.boca_id]);
    if (b) puesto = { ...b, caja_id: null };
  }
  // Qué se puede cobrar en esta boca: transferencia, pago dividido y alquileres por día.
  if (puesto) {
    puesto.opciones = await OpcionesBoca.paraVenta(ctx.db, ctx, puesto.boca_id, puesto.boca);
  }
  return {
    usuario: { ...identidad, bocas },
    puestos,
    puesto,
    predio: { codigo: ctx.codigoPredio, nombre: config.nombre_predio, razon_social: config.razon_social },
  };
}

function identidadUsuario(u, envio = false) {
  const seguridad = u.rol === "SEGURIDAD";
  return { id: Number(u.id), usuario: u.usuario, nombre: u.nombre, rol: u.rol, es_admin_general: !!Number(u.es_admin_general),
    gestionar_reservas: !seguridad && !!Number(u.gestionar_reservas), puede_cerrar_caja: !seguridad && !!Number(u.puede_cerrar_caja),
    puede_enviar_mercaderia: u.rol === "CAJERO" && envio === true,
    puede_anular_ticket: !seguridad && !!Number(u.puede_anular_ticket), debe_cambiar_clave: !!Number(u.debe_cambiar_clave) };
}

async function verSesion(ctx) {
  const u = await N.exigir(ctx.db, ctx, "predio_usuario", ctx.usuario.id, "El usuario ya no existe");
  return armarSesion(ctx, u, ctx.sesion || {});
}

// Un usuario puede tener el sistema abierto en varias PCs o pestañas a la vez: todas sus
// sesiones comparten su turno. Lo que sigue siendo único es el turno abierto de cada caja.
async function asignarPuesto(t, token, usuarioId, bocaId, cajaId, turnoId) {
  const r = await t.run("UPDATE predio_sesion SET boca_id=?, caja_id=?, turno_id=? WHERE token_hash=? AND usuario_id=?", [bocaId, cajaId, turnoId, token, usuarioId]);
  if (!r.cambios) throw U.error("Volvé a ingresar para elegir un puesto.", 401);
}

// Una caja con ventas o movimientos en los últimos minutos, cuyo responsable sigue con el
// sistema abierto, se está usando: no se toma por relevo. Se libera sola cuando pasa ese
// tiempo o en el acto si su responsable cierra sesión (cerrar sesión no cierra la caja).
const MINUTOS_CAJA_EN_USO = 3;

// Última venta o movimiento de caja de un turno ('YYYY-MM-DD HH:MM:SS'); null si no tuvo.
async function ultimaActividadTurno(t, pid, turnoId) {
  const venta = await t.get("SELECT MAX(fecha) AS fecha FROM predio_venta WHERE predio_id=? AND turno_id=?", [pid, turnoId]);
  const movimiento = await t.get("SELECT MAX(fecha) AS fecha FROM predio_caja_movimiento WHERE predio_id=? AND turno_id=?", [pid, turnoId]);
  return [venta?.fecha, movimiento?.fecha].filter(Boolean).map(String).sort().pop() || null;
}

// Si la caja se está usando, devuelve desde cuándo se la puede tomar; si no, null.
async function cajaEnUsoHasta(t, turno, actividad) {
  if (t.dialecto !== "sqlite" || !actividad) return null;
  const limite = Date.parse(`${actividad.replace(" ", "T")}-03:00`) + MINUTOS_CAJA_EN_USO * 60000;
  // Una fecha ilegible o adelantada (reloj corregido) no deja la caja trabada.
  const falta = limite - Date.now();
  if (!(falta > 0 && falta <= MINUTOS_CAJA_EN_USO * 60000)) return null;
  const abierta = await t.get("SELECT 1 AS n FROM predio_sesion WHERE usuario_id = ? AND turno_id = ? LIMIT 1", [turno.usuario_id, turno.id]);
  return abierta ? U.fechaHora(new Date(limite)) : null;
}

// En Miramar el relevo sólo cambia quién atiende. El cierre definitivo de la caja
// incluye todas las ventas de los turnos que se sucedieron desde el último cierre.
async function continuarCaja(t, ctx, turno) {
  const { ultimoCierre, exigirSinAnulacionesPendientes } = require("./caja");
  const anterior = await ultimoCierre(t, ctx.pid, turno.caja_id);
  await exigirSinAnulacionesPendientes(t, ctx, turno.caja_id, anterior,
    "Hay ventas pendientes de anulación. Administración o un supervisor autorizado debe resolverlas antes de que tomes la caja.");
  const datos = { anterior: turno.usuario_nombre, desde: turno.inicio };
  if (await liberarTurnoVacio(t, ctx, turno)) return { liberado: true, ...datos };
  if (ctx.body.turno_anterior_id == null || ctx.body.efectivo_contado != null || ctx.body.sin_arrastre) {
    throw U.error("El relevo cambió. Actualizá la página con F5 y volvé a tomar la caja sin contar ni retirar el efectivo.", 409, { codigo: "PAGINA_ANTERIOR" });
  }
  await finalizarTurno(t, ctx, turno, "Fin de turno por relevo");
  return { continua: true, ...datos };
}

async function elegirPuesto(ctx) {
  const bocaId = U.id(ctx.body.boca_id, "La boca");
  const cajaId = ctx.body.caja_id ? U.id(ctx.body.caja_id, "La caja") : null;
  const u = await N.exigir(ctx.db, ctx, "predio_usuario", ctx.usuario.id, "El usuario ya no existe");
  const puesto = await ctx.db.tx(async (t) => {
    const bocas = await bocasUsuario(t, ctx, u);
    if (!bocas.includes(bocaId)) throw U.error("No tenés asignada esa boca", 403);
    const propio = await turnoUsuario(t, ctx.pid, u.id);
    if (propio && Number(propio.caja_id) !== cajaId) await exigirCierreOLiberar(t, ctx, propio);
    let turnoId = null;
    let relevo = null;
    if (cajaId) {
      const caja = await N.exigir(t, ctx, "predio_caja", cajaId, "No encontramos la caja", { bloquear: true });
      if (Number(caja.boca_id) !== bocaId || !Number(caja.activo)) throw U.error("La caja no pertenece a esa boca");
      const responsable = await turnoAbierto(t, ctx.pid, cajaId);
      const miramar = ctx.codigoPredio === "MIRAMAR";
      if (miramar && ctx.body.relevo === true && ctx.body.turno_anterior_id != null &&
          Number(ctx.body.turno_anterior_id) !== Number(responsable?.id)) {
        throw U.error("El turno cambió. Volvé a elegir la caja para ver quién la está atendiendo.", 409, { codigo: "TURNO_CAMBIADO" });
      }
      if (responsable && Number(responsable.usuario_id) !== Number(u.id)) {
        // Siempre hay que confirmar antes de terminar el turno del otro usuario.
        const actividad = await ultimaActividadTurno(t, ctx.pid, responsable.id);
        // Lo que no se puede es sacarle la caja a quien la está usando en este momento.
        // Administración y Supervisión, que pueden cerrar cualquier caja, no tienen ese freno.
        const enUsoHasta = puedeGestionarCajas(ctx) ? null : await cajaEnUsoHasta(t, responsable, actividad);
        if (enUsoHasta) {
          throw U.error(`${responsable.usuario_nombre} está usando esta caja: registró una venta o un movimiento hace instantes y sigue con el sistema abierto. Si ya terminó, pedile que cierre sesión (no hace falta que cierre la caja) y la tomás enseguida. Si ya se fue, vas a poder tomarla a partir de las ${enUsoHasta.slice(11, 16)}.`, 409,
            { codigo: "CAJA_EN_USO", ocupante: responsable.usuario_nombre, desde: responsable.inicio, ultima_actividad: actividad, disponible_desde: enUsoHasta });
        }
        if (ctx.body.relevo !== true) {
          const conActividad = !(await turnoVacio(t, ctx.pid, responsable.id));
          const contar = !miramar && conActividad;
          const sinSaldo = contar && !!(await OpcionesBoca.leer(t, ctx, bocaId)).recepcion;
          const aviso = contar ? "Para tomarla, contá el efectivo que hay: con eso queda cerrado su turno y empieza el tuyo."
            : conActividad ? "Al tomarla termina su turno y empieza el tuyo. La caja sigue abierta con todas las ventas y el efectivo."
              : "Su turno no tuvo ventas ni movimientos: podés tomarla y empezar el tuyo.";
          throw U.error(`${responsable.usuario_nombre} dejó abierta esta caja. ${aviso}`, 409, {
            codigo: "CAJA_OCUPADA", ocupante: responsable.usuario_nombre, desde: responsable.inicio, ultima_actividad: actividad,
            puede_relevar: true, contar, sin_arrastre: sinSaldo,
            ...(miramar ? { turno_anterior_id: responsable.id, continua: conActividad } : {}),
          });
        }
        relevo = miramar ? await continuarCaja(t, ctx, responsable)
          : await require("./caja").relevar(t, ctx, caja, responsable, ctx.body.efectivo_contado);
      } else turnoId = responsable?.id;
      if (!turnoId) {
        const inicio = U.fechaHora();
        turnoId = await N.insertar(t, ctx, "predio_turno", { caja_id: cajaId, boca_id: bocaId, usuario_id: u.id, usuario_nombre: u.nombre, inicio, estado: "ABIERTO" });
        await N.auditar(t, ctx, "Inicio de turno", "caja", cajaId, { turno_id: turnoId, boca_id: bocaId, relevo: relevo || undefined });
        if (relevo?.cierre_id && !relevo.sin_arrastre) await require("./caja").aperturaPorRelevo(t, ctx, { cajaId, jornada: inicio.slice(0, 10), relevo });
      }
    }
    await asignarPuesto(t, ctx.sesion?.token_hash, u.id, bocaId, cajaId, turnoId);
    return { boca_id: bocaId, caja_id: cajaId, turno_id: turnoId, relevo };
  });
  await acceso.registrarPuesto(ctx, bocaId, cajaId);
  const sesion = await armarSesion(ctx, u, puesto);
  return puesto.relevo ? { ...sesion, relevo: puesto.relevo } : sesion;
}

async function salirPuesto(ctx) {
  const s = ctx.sesion || {};
  if (!s.token_hash) throw U.error("Iniciá sesión para continuar", 401);
  await ctx.db.tx(async (t) => {
    await exigirCierreOLiberar(t, ctx, await turnoUsuario(t, ctx.pid, ctx.usuario.id));
    await asignarPuesto(t, s.token_hash, ctx.usuario.id, null, null, null);
    await N.auditar(t, ctx, "Salida del puesto de caja", "caja", s.caja_id || null, { boca_id: s.boca_id || null });
  });
  const usuario = await N.exigir(ctx.db, ctx, "predio_usuario", ctx.usuario.id, "El usuario ya no existe");
  return { ok: true, ...(await armarSesion(ctx, usuario, {})) };
}

// Cerrar sesión no exige cerrar la caja: el turno con ventas o movimientos queda abierto y
// se recupera al volver a ingresar. Un turno vacío se libera, salvo que el usuario lo siga
// usando desde otra sesión.
async function logout(ctx) {
  const pendiente = await ctx.db.tx(async (t) => {
    const turno = await turnoUsuario(t, ctx.pid, ctx.usuario.id);
    let abierto = null;
    if (turno) {
      const otra = await t.get("SELECT 1 AS n FROM predio_sesion WHERE usuario_id = ? AND turno_id = ? AND token_hash <> ? LIMIT 1",
        [ctx.usuario.id, turno.id, ctx.sesion.token_hash]);
      if (otra || !(await liberarTurnoVacio(t, ctx, turno))) abierto = turno;
    }
    await t.run("DELETE FROM predio_sesion WHERE token_hash = ?", [ctx.sesion.token_hash]);
    await N.auditar(t, ctx, "Salida del sistema", "sesion", ctx.usuario.id, abierto ? { turno_abierto: abierto.id, caja_id: abierto.caja_id } : null);
    if (!abierto) return null;
    const caja = await t.get(
      `SELECT c.nombre AS caja, b.nombre AS boca FROM predio_caja c JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
       WHERE c.predio_id = ? AND c.id = ?`, [ctx.pid, abierto.caja_id]);
    return { turno_id: abierto.id, caja_id: abierto.caja_id, caja: caja?.caja || null, boca: caja?.boca || null, inicio: abierto.inicio };
  });
  return { ok: true, turno_abierto: pendiente };
}

async function cambiarClave(ctx) {
  if (ctx.usuario.es_admin_general) throw U.error("Cambiá tu contraseña desde el sistema general", 403);
  await ctx.db.tx(async (t) => {
    const u = await N.exigir(t, ctx, "predio_usuario", ctx.usuario.id, "El usuario ya no existe");
    const hash = ctx.hashClaveValidada || clavesUsuario.hashDeCambio(u, String(ctx.body.actual || ""), ctx.body.nueva);
    await N.actualizar(t, ctx, "predio_usuario", u.id, { password_hash: hash, debe_cambiar_clave: 0 });
    if (t.dialecto === "sqlite") await t.run("DELETE FROM predio_sesion WHERE usuario_id = ? AND token_hash <> ?", [u.id, ctx.sesion?.token_hash || ""]);
    await N.auditar(t, ctx, "Cambio de contraseña propia", "usuario", u.id, null);
  });
  return { mensaje: "Contraseña cambiada" };
}

async function estadoPublico(ctx) {
  const usuarios = await ctx.db.get("SELECT COUNT(*) AS n FROM predio_usuario WHERE predio_id = ? AND es_admin_general = 0", [ctx.pid]);
  const config = await N.leerConfig(ctx.db, ctx);
  const agente = ctx.servicios?.agente;
  return {
    nombre: config.nombre_predio,
    razon_social: config.razon_social,
    configurado: Number(usuarios.n) > 0,
    local: ctx.esLocalhost === true,
    version: ctx.servicios?.version || null,
    en_linea: agente ? agente.enLinea() : false,
    vinculado: agente ? agente.configurado() : false,
    hora: U.fechaHora(),
  };
}

async function primerUso(ctx) {
  if (!ctx.esLocalhost) throw U.error("La configuración inicial se hace desde la notebook servidor", 403);
  const existe = await ctx.db.get("SELECT COUNT(*) AS n FROM predio_usuario WHERE predio_id = ? AND es_admin_general = 0", [ctx.pid]);
  if (Number(existe.n) > 0) throw U.error("El sistema ya tiene usuarios", 409);
  const usuario = U.texto(ctx.body.usuario, { max: 60, min: 3, campo: "El usuario", requerido: true }).toLowerCase().replace(/\s+/g, "");
  if (!/^[a-z0-9._-]+$/.test(usuario)) throw U.error("El usuario sólo puede tener letras, números, punto, guion o guion bajo");
  const nombre = U.texto(ctx.body.nombre, { max: 120, campo: "El nombre", requerido: true });
  const password = String(ctx.body.password || "");
  clavesUsuario.validarNueva(password, usuario);
  const actor = { ...ctx, usuario: { id: null, nombre: "Configuración inicial" } };
  const id = await ctx.db.tx(async (t) => {
    const nuevo = await N.insertar(t, actor, "predio_usuario", {
      usuario, nombre, rol: "ADMIN", password_hash: U.hashPassword(password), activo: 1, es_admin_general: 0,
    });
    await N.auditar(t, actor, "Alta del primer administrador", "usuario", nuevo, { usuario, nombre });
    return nuevo;
  });
  const u = await N.obtener(ctx.db, ctx, "predio_usuario", id);
  const { token, puesto } = await crearSesion(ctx, u, U.bool(ctx.body.recordar));
  return { token, ...(await armarSesion(ctx, u, puesto)) };
}

// Valida el token de una petición y arma ctx.usuario / ctx.sesion.
async function autenticar(ctx, token) {
  if (!token) return null;
  const hash = U.sha256(token);
  const s = await ctx.db.get("SELECT * FROM predio_sesion WHERE token_hash = ?", [hash]);
  if (!s) return null;
  const ahora = U.fechaHora();
  if (s.vence && s.vence < ahora) {
    if (!ctx.soloLectura) await ctx.db.run("DELETE FROM predio_sesion WHERE token_hash = ?", [hash]);
    return null;
  }
  const u = await ctx.db.get("SELECT * FROM predio_usuario WHERE predio_id = ? AND id = ?", [ctx.pid, s.usuario_id]);
  if (!u || Number(u.activo) !== 1) return null;
  if (!ctx.soloLectura && (!s.ultimo_uso || s.ultimo_uso < U.fechaHora(new Date(Date.now() - 60000)))) {
    const vence = s.recordar ? null : U.fechaHora(new Date(Date.now() + 12 * 3600 * 1000));
    await ctx.db.run("UPDATE predio_sesion SET ultimo_uso = ?, vence = ? WHERE token_hash = ?", [ahora, vence, hash]);
  }
  const bocas = await bocasUsuario(ctx.db, ctx, u);
  const vigente = u.rol !== "SUPERVISOR" || !s.boca_id || bocas.includes(Number(s.boca_id));
  return {
    usuario: { ...identidadUsuario(u, await puedeEnviar(ctx.db, ctx, u)), bocas },
    sesion: vigente ? { token_hash: hash, boca_id: s.boca_id, caja_id: s.caja_id, turno_id: s.turno_id } :
      { token_hash: hash, boca_id: null, caja_id: null, turno_id: null },
  };
}

module.exports = {
  autenticar,
  bocasUsuario,
  identidadUsuario,
  puestosDisponibles,
  asegurarUsuarioGeneral,
  verificarAdministrador,
  rutas: [
    { m: "GET", p: "/estado-publico", h: estadoPublico, publica: true, soloLocal: true, seguridad: true },
    { m: "POST", p: "/primer-uso", h: primerUso, publica: true, soloLocal: true },
    { m: "POST", p: "/login", h: login, publica: true, soloLocal: true },
    { m: "POST", p: "/logout", h: logout, soloLocal: true, seguridad: true },
    { m: "GET", p: "/sesion", h: verSesion, soloLocal: true, seguridad: true },
    { m: "POST", p: "/sesion/puesto", h: elegirPuesto, soloLocal: true },
    { m: "POST", p: "/sesion/salir-puesto", h: salirPuesto, soloLocal: true },
    { m: "POST", p: "/sesion/clave", h: cambiarClave, escritura: true, seguridad: true },
  ],
};
