"use strict";

// Tabla única de rutas de la API del predio. La usa el servidor local del camping y
// también el sistema general (modo remoto), con la misma lógica de negocio.

const U = require("../util");
const listados = require("../listados");
const N = require("../negocio");
const { exigirCambio } = require("../claves-usuario");
const { puedeGestionarCajas, esSupervisor, bocasDe, exigirBoca } = require("./comun");

const modulos = [
  require("./sesion"),
  require("./catalogo"),
  require("./eliminar"),
  require("./stock"),
  require("./compras"),
  require("./ventas"),
  require("./ventas-recepcion"),
  require("./recepcion"),
  require("./recepcion-articulos"),
  require("./contable"),
  require("./vehiculos"),
  require("./caja"),
  require("./afiliados"),
  require("./permisos"),
  require("./proyeccion"),
  require("./conteo"),
  require("./pesables"),
];

async function metaListado(ctx) {
  return listados.meta(ctx, ctx.params.nombre);
}

async function verListado(ctx) {
  const nombre = ctx.params.nombre;
  // Mientras el cajero cuenta a ciegas no puede mirar lo que dice el sistema.
  if (["stock", "movimientos", "productos"].includes(nombre)) await require("./conteo").exigirSinConteo(ctx.db, ctx);
  if (nombre === "productos") {
    const almacen = await N.bocaAlmacen(ctx.db, ctx);
    ctx.almacenId = almacen && (!esSupervisor(ctx) || bocasDe(ctx).includes(Number(almacen.id))) ? almacen.id : null;
  }
  if (nombre === "ventas" && ctx.query.ambito === "caja" && !puedeGestionarCajas(ctx) && ctx.sesion?.caja_id) {
    const p = await ctx.db.get(
      `SELECT id FROM predio_permiso WHERE predio_id = ? AND usuario_id = ? AND tipo = 'VER_VENTAS_CAJA'
       AND estado IN ('APROBADO', 'USADO') AND referencia_id = ? AND vence >= ? ORDER BY id DESC LIMIT 1`,
      [ctx.pid, ctx.usuario.id, ctx.sesion.caja_id, U.fechaHora()]);
    if (!p) throw U.error("Para ver todas las ventas de la caja necesitás la autorización del administrador", 403, { codigo: "SIN_AUTORIZACION", tipo: "VER_VENTAS_CAJA" });
    ctx.verVentasCaja = true;
  }
  const datos = await listados.ejecutar(ctx, nombre, ctx.query);
  // Resultados del padrón separados de los saldos, filtros, exportaciones y
  // modificaciones masivas de las cuentas ya abiertas en el predio.
  if (nombre === "afiliados" && datos.pagina === 1 && ctx.query.q &&
      !Object.keys(ctx.query).some(k => k.startsWith("f_") && ctx.query[k])) {
    const personas = await require("./padron").enGestion(ctx);
    if (personas.length) datos.padron = personas;
  }
  return datos;
}

const RUTAS = [
  ...modulos.flatMap((m) => m.rutas),
  { m: "GET", p: "/listados/:nombre/meta", h: metaListado },
  { m: "GET", p: "/listados/:nombre", h: verListado },
];

const COMPILADAS = RUTAS.map((r) => {
  const nombres = [];
  const patron = r.p.replace(/:([a-z_]+)/g, (_m, n) => { nombres.push(n); return "([^/]+)"; });
  return { ...r, regex: new RegExp(`^${patron}/?$`), nombres };
});

function buscarRuta(metodo, ruta) {
  for (const r of COMPILADAS) {
    if (r.m !== metodo) continue;
    const m = r.regex.exec(ruta);
    if (m) {
      const params = {};
      r.nombres.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
      return { ruta: r, params };
    }
  }
  return null;
}

function exigirPermisoSeguridad(usuario, ruta) {
  if (usuario?.rol === "SEGURIDAD" && !ruta?.seguridad && !ruta?.roles?.includes("SEGURIDAD")) {
    throw U.error("Tu cuenta de Seguridad sólo puede consultar los vehículos del predio.", 403);
  }
}

function exigirPermisoRuta(usuario, ruta) {
  exigirPermisoSeguridad(usuario, ruta);
  if (ruta.roles && !ruta.roles.includes(usuario?.rol)) throw U.error("Tu cuenta no tiene permiso para esta acción", 403);
}

// Vista de venta desde el sistema general. Allá nadie trabaja en una caja, pero la pantalla
// «Vender» muestra la de cualquier boca tal como la ve quien cobra. Las consultas que la arman
// (productos que se venden, alquileres, saldos de huéspedes) necesitan saber de qué boca y de
// qué caja se trata: se les presta un puesto de sólo lectura, sin turno. Vale únicamente para
// las consultas marcadas con `vistaRemota` y nunca acompaña a una escritura: los cobros se
// siguen registrando en las PCs del camping.
const PARAMETRO_VISTA = "vista_caja";

function pideVista(ruta, query) {
  return !!ruta && ruta.m === "GET" && ruta.vistaRemota === true && !ruta.escritura
    && !!query && query[PARAMETRO_VISTA] !== undefined;
}

async function prestarPuestoDeVista(ctx) {
  const cajaId = U.id(ctx.query[PARAMETRO_VISTA], "La caja");
  if (!puedeGestionarCajas(ctx)) throw U.error("Tu cuenta no puede ver las cajas a distancia", 403);
  const caja = await ctx.db.get(
    `SELECT c.id, c.boca_id FROM predio_caja c JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
     WHERE c.predio_id = ? AND c.id = ? AND c.activo = 1 AND b.activo = 1`, [ctx.pid, cajaId]);
  if (!caja) throw U.error("Esa caja ya no está disponible. Elegí otra.", 409, { codigo: "CAJA_NO_DISPONIBLE" });
  exigirBoca(ctx, caja.boca_id, "No tenés asignada la boca de esa caja");
  const query = { ...ctx.query };
  delete query[PARAMETRO_VISTA];
  ctx.query = query;
  ctx.sesion = { boca_id: Number(caja.boca_id), caja_id: Number(caja.id), turno_id: null, vista: true };
}

// Ejecuta una ruta con un contexto ya autenticado (o público si la ruta lo permite).
async function ejecutar(ctx, metodo, ruta) {
  const encontrada = buscarRuta(metodo, ruta);
  if (!encontrada) throw U.error("No encontramos esa operación", 404);
  const r = encontrada.ruta;
  exigirCambio(ctx.usuario, metodo, ruta);
  ctx.query = ctx.query || {};
  const vista = ctx.modo === "central" && pideVista(r, ctx.query);
  if (ctx.modo === "central" && r.soloLocal && !vista) throw U.error("Esta operación se hace desde el camping", 409);
  if (!r.publica && !ctx.usuario) throw U.error("Iniciá sesión para continuar", 401, { codigo: "SIN_SESION" });
  exigirPermisoRuta(ctx.usuario, r);
  if (vista) await prestarPuestoDeVista(ctx);
  ctx.params = encontrada.params;
  ctx.body = ctx.body && typeof ctx.body === "object" ? ctx.body : {};
  return r.h(ctx);
}

module.exports = { RUTAS, buscarRuta, ejecutar, exigirPermisoSeguridad, exigirPermisoRuta, pideVista };
