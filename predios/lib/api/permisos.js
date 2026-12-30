"use strict";

// Pedidos de autorización (pedir productos, anular ventas, ver todas las ventas de la caja),
// avisos para la campana y estadísticas.

const U = require("../util");
const N = require("../negocio");
const { ticketVenta, ticketPermiso } = require("../tickets-venta");
const { listarAvisos, historialAvisos, leerAviso } = require("../avisos");
const { revisarPreciosVencidos } = require("../precios");
const { revisarStockMinimo } = require("../stock-minimo");
const { TIPOS_PERMISO, textoDe } = require("../listados");
const { exigirAdmin, esAdmin, esSupervisor, bocasDe, exigirBoca, exigirPuesto, puedeGestionarCajas, puedeGestionarReservas, ROLES_GESTION_CAJA } = require("./comun");
const { subtotalCompra } = require("../../public/js/redondeo-compra");
const { verificarAdministrador } = require("./sesion");
const { anularVenta, solicitarAnulacion } = require("./ventas");
const { turismo } = require("./recepcion");

const TIPOS = TIPOS_PERMISO.map((t) => t.valor);
const { APERTURA_VIGENTE, alcanceCajas } = require("./caja");

function supervisaAnulaciones(ctx) {
  return esSupervisor(ctx) && Number(ctx.usuario.puede_anular_ticket) === 1;
}

function puedeResolver(ctx, pedido) {
  return esAdmin(ctx) || supervisaAnulaciones(ctx) && pedido.tipo === "ANULAR_VENTA" && bocasDe(ctx).includes(Number(pedido.boca_id));
}

async function pedir(ctx) {
  if (esAdmin(ctx)) throw U.error("Como administrador no necesitás pedir autorización");
  const tipo = U.opcion(ctx.body.tipo, TIPOS, "El tipo de autorización");
  const referenciaId = ctx.body.referencia_id ? U.id(ctx.body.referencia_id, "La referencia") : (tipo === "VER_VENTAS_CAJA" ? ctx.sesion?.caja_id || null : null);
  const detalle = U.texto(ctx.body.detalle, { max: 255 });
  if (tipo === "ANULAR_VENTA") {
    if (!referenciaId) throw U.error("Indicá qué venta querés anular");
    return solicitarAnulacion(ctx, referenciaId, detalle);
  }
  return ctx.db.tx(async (t) => {
    const abierto = await t.get(
      `SELECT id FROM predio_permiso WHERE predio_id = ? AND usuario_id = ? AND tipo = ? AND estado = 'PENDIENTE'
       AND (referencia_id = ? OR (referencia_id IS NULL AND ? IS NULL)) ORDER BY id DESC LIMIT 1`,
      [ctx.pid, ctx.usuario.id, tipo, referenciaId, referenciaId]);
    if (abierto) return { id: abierto.id, mensaje: "Ya pediste esta autorización: esperá la respuesta del administrador" };
    const id = await N.insertar(t, ctx, "predio_permiso", {
      tipo, estado: "PENDIENTE", usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
      boca_id: ctx.sesion?.boca_id || null, caja_id: ctx.sesion?.caja_id || null, referencia_id: referenciaId,
      detalle, fecha_solicitud: U.fechaHora(),
    });
    await N.auditar(t, ctx, "Pedido de autorización", "permiso", id, { tipo, referencia_id: referenciaId, detalle });
    return { id, mensaje: "Le avisamos al administrador. Cuando lo apruebe vas a poder seguir." };
  });
}

async function verPermiso(ctx) {
  const id = U.id(ctx.params.id);
  const p = await N.exigir(ctx.db, ctx, "predio_permiso", id, "No encontramos el pedido");
  if (!puedeResolver(ctx, p) && Number(p.usuario_id) !== Number(ctx.usuario.id)) throw U.error("No tenés acceso a este pedido", 403);
  const vencido = p.estado === "APROBADO" && p.vence && p.vence < U.fechaHora();
  return { permiso: { ...p, estado: vencido ? "VENCIDO" : p.estado } };
}

async function resolver(ctx) {
  const id = U.id(ctx.params.id);
  const aprobar = ctx.body.aprobar === true || ctx.body.aprobar === 1 || ctx.body.aprobar === "1";
  if (aprobar) {
    const pedido = await N.exigir(ctx.db, ctx, "predio_permiso", id, "No encontramos el pedido");
    if (!puedeResolver(ctx, pedido)) throw U.error("No tenés permiso para resolver este pedido", 403);
    if (pedido.tipo === "ANULAR_VENTA") {
      const resultado = await anularVenta(ctx, pedido);
      return { ...resultado, venta_id: resultado.id, id: pedido.id };
    }
  }
  return ctx.db.tx(async (t) => {
    const p = await N.exigir(t, ctx, "predio_permiso", id, "No encontramos el pedido", { bloquear: true });
    if (!puedeResolver(ctx, p)) throw U.error("No tenés permiso para resolver este pedido", 403);
    if (p.estado !== "PENDIENTE") throw U.error("Ese pedido ya fue resuelto", 409);
    const config = await N.leerConfig(t, ctx);
    const ahora = new Date();
    await N.actualizar(t, ctx, "predio_permiso", id, {
      estado: aprobar ? "APROBADO" : "RECHAZADO", resuelto_por: N.nombreActor(ctx), resuelto_fecha: U.fechaHora(ahora),
      metodo: esSupervisor(ctx) ? "SUPERVISOR" : "REMOTO",
      vence: aprobar ? U.fechaHora(new Date(ahora.getTime() + Number(config.minutos_permiso || 30) * 60000)) : null,
    });
    await N.auditar(t, ctx, aprobar ? "Autorización aprobada" : "Autorización rechazada", "permiso", id, { tipo: p.tipo, usuario: p.usuario_nombre });
    return { id, mensaje: aprobar ? `Aprobaste: ${textoDe(TIPOS_PERMISO, p.tipo).toLowerCase()} para ${p.usuario_nombre}` : "Pedido rechazado" };
  });
}

// El administrador está en la PC del usuario de boca: escribe su usuario y su contraseña
// y queda aprobado en el momento, igual que si lo aprobara a distancia.
async function aprobarPresencial(ctx) {
  if (esAdmin(ctx)) throw U.error("Como administrador no necesitás pedir autorización");
  const tipo = U.opcion(ctx.body.tipo, TIPOS.filter((t) => t !== "ANULAR_VENTA"), "El tipo de autorización");
  const referenciaId = ctx.body.referencia_id ? U.id(ctx.body.referencia_id, "La referencia") : (tipo === "VER_VENTAS_CAJA" ? ctx.sesion?.caja_id || null : null);
  const detalle = U.texto(ctx.body.detalle, { max: 255 });
  const admin = await verificarAdministrador(ctx, ctx.body.admin_usuario, ctx.body.admin_password);
  return ctx.db.tx(async (t) => {
    const config = await N.leerConfig(t, ctx);
    const ahora = new Date();
    const id = await N.insertar(t, ctx, "predio_permiso", {
      tipo, estado: "APROBADO", usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
      boca_id: ctx.sesion?.boca_id || null, caja_id: ctx.sesion?.caja_id || null, referencia_id: referenciaId, detalle,
      fecha_solicitud: U.fechaHora(ahora), resuelto_por: admin.nombre, resuelto_fecha: U.fechaHora(ahora), metodo: "PRESENCIAL",
      vence: U.fechaHora(new Date(ahora.getTime() + Number(config.minutos_permiso || 30) * 60000)),
    });
    await N.auditar(t, ctx, "Autorizado con la contraseña del administrador", "permiso", id, {
      tipo, referencia_id: referenciaId, administrador: admin.nombre, admin_id: admin.id, admin_usuario: admin.usuario,
    });
    return { id, permiso_id: id, mensaje: `Aprobado por ${admin.nombre}` };
  });
}

async function avisos(ctx) {
  if (esAdmin(ctx) && !ctx.soloLectura) await revisarPreciosVencidos(ctx.db, ctx);
  await revisarStockMinimo(ctx.db, ctx);
  const db = ctx.db;
  const pid = ctx.pid;
  const hoy = U.hoy();
  const salida = { permisos: [], solicitudes_despachar: 0, solicitudes_recibir: 0, aperturas: [], cierres_temporales: 0, vencimientos: 0, stock_negativo: 0, mis_permisos: [] };
  if (ctx.sesion?.token_hash) {
    salida.turno_id = ctx.sesion.turno_id || null;
    // La sesión local puede seguir abierta mientras Administración cambia el rol.
    const u = ctx.usuario;
    salida.acceso = { id: u.id, rol: u.rol, bocas: bocasDe(ctx),
      puede_enviar_mercaderia: u.rol === "CAJERO" && Number(u.puede_enviar_mercaderia) === 1,
      gestionar_reservas: !!Number(u.gestionar_reservas), puede_anular_ticket: !!Number(u.puede_anular_ticket) };
  }
  salida.notificaciones = await listarAvisos(ctx);
  const historial = await historialAvisos(ctx, { pagina: 1, tam: 10 });
  salida.recientes = historial.filas;
  salida.notificaciones_total = historial.total;
  salida.notificaciones_no_leidas = historial.no_leidas;
  if (esAdmin(ctx) || supervisaAnulaciones(ctx)) {
    const alcance = alcanceCajas(ctx, "x.boca_id");
    const tipo = esAdmin(ctx) ? "" : " AND x.tipo = 'ANULAR_VENTA'";
    salida.permisos = await db.all(
      `SELECT x.id, x.tipo, x.referencia_id, x.usuario_nombre, x.detalle, x.fecha_solicitud, b.nombre AS boca, c.nombre AS caja,
        ${ticketPermiso.numero} AS numero_ticket
       FROM predio_permiso x LEFT JOIN predio_boca b ON b.predio_id = x.predio_id AND b.id = x.boca_id
       ${ticketPermiso.union}
       LEFT JOIN predio_caja c ON c.predio_id = x.predio_id AND c.id = x.caja_id
       WHERE x.predio_id = ? AND x.estado = 'PENDIENTE'${tipo}${alcance.sql} ORDER BY x.id DESC LIMIT 30`, [pid, ...alcance.params]);
  }
  if (puedeGestionarCajas(ctx)) {
    const alcanceAperturas = alcanceCajas(ctx, "c.boca_id");
    const alcanceTemporales = alcanceCajas(ctx, "boca_id");
    salida.aperturas = await db.all(
      `SELECT a.id, a.caja_id, a.importe, a.verificado_por, a.observacion, c.nombre AS caja, b.nombre AS boca
       FROM predio_apertura a JOIN predio_caja c ON c.predio_id = a.predio_id AND c.id = a.caja_id
       JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
       WHERE a.predio_id = ? AND a.fecha = COALESCE((SELECT SUBSTR(t.inicio,1,10) FROM predio_turno t
          WHERE t.predio_id=a.predio_id AND t.caja_id=a.caja_id AND t.estado='ABIERTO' ORDER BY t.id DESC LIMIT 1), ?) AND a.verificacion = 'NO_COINCIDE' AND ${APERTURA_VIGENTE}${alcanceAperturas.sql}`,
      [pid, hoy, ...alcanceAperturas.params]);
    const temporales = await db.get(
      `SELECT COUNT(*) AS n FROM predio_cierre WHERE predio_id = ? AND tipo = 'TEMPORAL' AND estado = 'PENDIENTE'${alcanceTemporales.sql}`,
      [pid, ...alcanceTemporales.params]);
    salida.cierres_temporales = Number(temporales.n);
    const alcanceConteos = alcanceCajas(ctx, "boca_id");
    const conteos = await db.get(
      `SELECT COUNT(*) AS n FROM predio_conteo WHERE predio_id = ? AND estado = 'CON_DIFERENCIAS'${alcanceConteos.sql}`,
      [pid, ...alcanceConteos.params]);
    salida.conteos_diferencia = Number(conteos?.n || 0);
  }
  if (esAdmin(ctx)) {
    const d = await db.get("SELECT COUNT(*) AS n FROM predio_solicitud WHERE predio_id = ? AND estado = 'PENDIENTE'", [pid]);
    const r = await db.get("SELECT COUNT(*) AS n FROM predio_solicitud WHERE predio_id = ? AND estado = 'DESPACHADA'", [pid]);
    salida.solicitudes_despachar = Number(d.n);
    salida.solicitudes_recibir = Number(r.n);
    const v = await db.get(
      `SELECT COUNT(*) AS n FROM predio_producto p WHERE p.predio_id = ? AND ${require("../vencimientos").condicionVencimiento(db.dialecto, "?")}`,
      [pid, hoy]);
    salida.vencimientos = Number(v.n);
    const neg = await db.get("SELECT COUNT(*) AS n FROM predio_stock WHERE predio_id = ? AND cantidad < 0", [pid]);
    salida.stock_negativo = Number(neg.n);
  } else {
    const bocas = bocasDe(ctx);
    if (bocas.length) {
      const l = bocas.map(() => "?").join(", ");
      const d = await db.get(`SELECT COUNT(*) AS n FROM predio_solicitud WHERE predio_id = ? AND estado = 'PENDIENTE' AND boca_origen_id IN (${l})`, [pid, ...bocas]);
      const r = await db.get(`SELECT COUNT(*) AS n FROM predio_solicitud WHERE predio_id = ? AND estado = 'DESPACHADA' AND boca_destino_id IN (${l})`, [pid, ...bocas]);
      salida.solicitudes_despachar = Number(d.n);
      salida.solicitudes_recibir = Number(r.n);
    }
    // Una anulación confirmada queda como USADO: quien la pidió necesita enterarse y saber cuánto devolver.
    salida.mis_permisos = await db.all(
      `SELECT x.id, x.tipo, x.estado, x.referencia_id, x.vence, x.resuelto_por, x.resuelto_fecha,
        ${ticketPermiso.numero} AS numero_ticket, b.nombre AS boca,
        (SELECT SUM(m.importe) FROM predio_caja_movimiento m WHERE m.predio_id = x.predio_id AND x.tipo = 'ANULAR_VENTA'
          AND m.venta_id = x.referencia_id AND m.concepto = 'ANULACION_VENTA') AS devolver_efectivo
       FROM predio_permiso x LEFT JOIN predio_boca b ON b.predio_id=x.predio_id AND b.id=x.boca_id
       ${ticketPermiso.union}
       WHERE x.predio_id = ? AND x.usuario_id = ? AND (x.estado = 'PENDIENTE'
         OR ((x.estado IN ('APROBADO', 'RECHAZADO') OR (x.estado = 'USADO' AND x.tipo = 'ANULAR_VENTA')) AND x.resuelto_fecha >= ?))
       ORDER BY x.id DESC LIMIT 10`, [pid, ctx.usuario.id, U.fechaHora(new Date(Date.now() - 2 * 3600000))]);
    if (ctx.sesion?.caja_id) {
      salida.apertura = await db.get(
        `SELECT a.id, a.importe, a.verificacion FROM predio_apertura a WHERE a.predio_id=? AND a.caja_id=?
         AND a.fecha=COALESCE((SELECT SUBSTR(t.inicio,1,10) FROM predio_turno t WHERE t.predio_id=? AND t.id=? AND t.estado='ABIERTO'), ?)
         AND ${APERTURA_VIGENTE}`,
        [pid, ctx.sesion.caja_id, pid, ctx.sesion.turno_id || -1, hoy]) || null;
    }
  }
  salida.total = salida.notificaciones_no_leidas + salida.permisos.length + salida.aperturas.length + salida.cierres_temporales + salida.solicitudes_despachar + salida.solicitudes_recibir;
  return salida;
}

// ------------------------------------------------------------------ estadísticas

function estadisticasEstadias(ctx) {
  const consultar = db => turismo(db, ctx, "estadisticas", ctx.query);
  return ctx.modo === "central" ? ctx.db.tx(consultar) : consultar(ctx.db);
}

async function estadisticas(ctx) {
  exigirAdmin(ctx);
  const db = ctx.db;
  const pid = ctx.pid;
  const hasta = U.esFechaIso(ctx.query.hasta) ? ctx.query.hasta : U.hoy();
  const desde = U.esFechaIso(ctx.query.desde) ? ctx.query.desde : U.sumarDias(hasta, -29);
  const bocaId = Number(ctx.query.boca_id) || null;
  const filtroBoca = bocaId ? " AND v.boca_id = ?" : "";
  const p = [pid, desde, U.sumarDias(hasta, 1), ...(bocaId ? [bocaId] : [])];
  const base = `FROM predio_venta v WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA' AND v.fecha >= ? AND v.fecha < ?${filtroBoca}`;
  const kpi = await db.get(`SELECT COUNT(*) AS ventas, COALESCE(SUM(v.total), 0) AS total, COALESCE(AVG(v.total), 0) AS promedio,
      COUNT(DISTINCT v.afiliado_id) AS afiliados ${base}`, p);
  const porDia = await db.all(`SELECT SUBSTR(v.fecha, 1, 10) AS dia, COUNT(*) AS ventas, COALESCE(SUM(v.total), 0) AS total ${base} GROUP BY SUBSTR(v.fecha, 1, 10) ORDER BY dia`, p);
  const porForma = await db.all(`SELECT v.forma_pago AS clave, COUNT(*) AS ventas, COALESCE(SUM(v.total), 0) AS total ${base} GROUP BY v.forma_pago ORDER BY total DESC`, p);
  const porBoca = await db.all(
    `SELECT b.nombre AS clave, COUNT(*) AS ventas, COALESCE(SUM(v.total), 0) AS total FROM predio_venta v
     JOIN predio_boca b ON b.predio_id = v.predio_id AND b.id = v.boca_id
     WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA' AND v.fecha >= ? AND v.fecha < ?${filtroBoca} GROUP BY b.nombre ORDER BY total DESC`, p);
  const porHora = await db.all(`SELECT SUBSTR(v.fecha, 12, 2) AS hora, COUNT(*) AS ventas, COALESCE(SUM(v.total), 0) AS total ${base} GROUP BY SUBSTR(v.fecha, 12, 2) ORDER BY hora`, p);
  const topProductos = await db.all(
    `SELECT i.descripcion AS producto, SUM(i.cantidad) AS unidades, SUM(i.subtotal) AS total
     FROM predio_venta_item i JOIN predio_venta v ON v.predio_id = i.predio_id AND v.id = i.venta_id
     WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA' AND v.fecha >= ? AND v.fecha < ?${filtroBoca}
     GROUP BY i.descripcion ORDER BY total DESC LIMIT 10`, p);
  const compras = await db.get(
    `SELECT COUNT(*) AS cantidad, COALESCE(SUM(COALESCE(total_factura, total_items)), 0) AS total FROM predio_compra
     WHERE predio_id = ? AND estado = 'CARGADA' AND COALESCE(fecha_factura, fecha_remito) BETWEEN ? AND ?`, [pid, desde, hasta]);
  const comprasProveedor = await db.all(
    `SELECT pr.razon_social AS clave, COUNT(*) AS compras, COALESCE(SUM(COALESCE(c.total_factura, c.total_items)), 0) AS total FROM predio_compra c
     JOIN predio_proveedor pr ON pr.predio_id = c.predio_id AND pr.id = c.proveedor_id
     WHERE c.predio_id = ? AND c.estado = 'CARGADA' AND COALESCE(c.fecha_factura, c.fecha_remito) BETWEEN ? AND ?
     GROUP BY pr.razon_social ORDER BY total DESC LIMIT 8`, [pid, desde, hasta]);
  const bajas = await db.all(
    `SELECT x.motivo AS clave, COUNT(*) AS cantidad, COALESCE(SUM(x.cantidad * COALESCE(p.precio_compra, 0)), 0) AS total
     FROM predio_baja x JOIN predio_producto p ON p.predio_id = x.predio_id AND p.id = x.producto_id
     WHERE x.predio_id = ? AND x.fecha >= ? AND x.fecha < ? GROUP BY x.motivo ORDER BY total DESC`, [pid, desde, U.sumarDias(hasta, 1)]);
  const ganancia = await db.get(
    `SELECT COALESCE(SUM(i.subtotal - i.cantidad * COALESCE(pr.precio_compra, 0)), 0) AS ganancia
     FROM predio_venta_item i JOIN predio_venta v ON v.predio_id = i.predio_id AND v.id = i.venta_id
     LEFT JOIN predio_producto pr ON pr.predio_id = i.predio_id AND pr.id = i.producto_id
     WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA' AND v.fecha >= ? AND v.fecha < ?${filtroBoca}`, p);
  const stockValor = await db.get(
    `SELECT COALESCE(SUM(s.cantidad * COALESCE(p.precio_compra, 0)), 0) AS valor, COUNT(DISTINCT s.producto_id) AS productos
     FROM predio_stock s JOIN predio_producto p ON p.predio_id = s.predio_id AND p.id = s.producto_id WHERE s.predio_id = ? AND s.cantidad > 0`, [pid]);
  const numeros = (filas) => filas.map((f) => {
    const o = { ...f };
    for (const k of Object.keys(o)) if (k !== "clave" && k !== "dia" && k !== "hora" && k !== "producto") o[k] = U.redondear(Number(o[k] || 0), 2);
    return o;
  });
  return {
    desde, hasta,
    kpi: {
      ventas: Number(kpi.ventas), total: U.redondear(Number(kpi.total)), promedio: U.redondear(Number(kpi.promedio)), afiliados: Number(kpi.afiliados),
      compras: Number(compras.cantidad), compras_total: U.redondear(Number(compras.total)), ganancia: U.redondear(Number(ganancia.ganancia)),
      stock_valor: U.redondear(Number(stockValor.valor)), stock_productos: Number(stockValor.productos),
    },
    por_dia: numeros(porDia), por_forma: numeros(porForma), por_boca: numeros(porBoca), por_hora: numeros(porHora),
    top_productos: numeros(topProductos), compras_proveedor: numeros(comprasProveedor), bajas: numeros(bajas),
  };
}

// Los envíos y las ventas son independientes. Unirlos por boca multiplicaría
// cada ticket por la cantidad de renglones recibidos.
async function resumenBocas(ctx) {
  const { db, pid, query } = ctx;
  const desde = query.desde ?? U.sumarDias(U.hoy(), -1);
  const hasta = query.hasta ?? desde;
  if (!U.esFechaIso(desde) || !U.esFechaIso(hasta) || desde > hasta) throw U.error("Revisá el período del resumen");
  const fin = U.sumarDias(hasta, 1);
  const criterio = query.criterio ?? "despacho";
  if (!["recepcion", "despacho"].includes(criterio)) throw U.error("Elegí mercadería recibida o enviada");
  const corte = query.corte ?? "17:00";
  if (typeof corte !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(corte)) throw U.error("Revisá la hora de inicio de la noche");
  const bocaId = U.id(query.boca_id, "El número de boca", false);
  if (bocaId) exigirBoca(ctx, bocaId);
  const alcance = alcanceCajas(ctx, "b.id");
  const bocas = await db.all(`SELECT b.id, b.nombre, b.activo FROM predio_boca b
    WHERE b.predio_id = ?${alcance.sql} ORDER BY b.orden, b.nombre`, [pid, ...alcance.params]);
  if (bocaId && !bocas.some(b => Number(b.id) === bocaId)) throw U.error("No encontramos esa boca", 404);

  const importes = () => ({ costo: 0, vendido: 0, mediodia: 0, noche: 0, sin_costo: 0, renglones: 0, ventas: 0 });
  const porBoca = new Map();
  for (const b of bocas) {
    const id = Number(b.id);
    if (bocaId && id !== bocaId) continue;
    const comparacion = { enviado: 0, recibido: 0, sin_costo_enviado: 0, sin_costo_recibido: 0, detalle: [] };
    porBoca.set(id, { boca_id: id, boca: b.nombre, cajas: [], productos: [], comparacion, ...importes() });
  }
  if (porBoca.size) {
    const ids = [...porBoca.keys()];
    const lista = db.lista(ids.length);
    const params = [pid, ...ids, desde, fin];
    // Un mismo envío puede aparecer en dos días distintos. Leemos una sola vez
    // cada renglón que interviene en el período y usamos el mismo costo al despacho.
    const envios = await db.all(`SELECT s.id, s.lote, s.boca_destino_id, s.cantidad, s.producto_id,
      p.nombre AS producto, p.unidad, SUBSTR(s.fecha_despacho, 1, 19) AS fecha_despacho,
      CASE WHEN s.estado = 'RECIBIDA' THEN SUBSTR(s.fecha_recepcion, 1, 19) END AS fecha_recepcion,
      (SELECT h.precio_compra FROM predio_precio_historial h
       WHERE h.predio_id = s.predio_id AND h.producto_id = s.producto_id
         AND h.boca_id IS NULL AND h.fecha <= s.fecha_despacho
       ORDER BY h.fecha DESC, h.id DESC LIMIT 1) AS precio
      FROM predio_solicitud s
      LEFT JOIN predio_producto p ON p.predio_id = s.predio_id AND p.id = s.producto_id
      WHERE s.predio_id = ? AND s.boca_destino_id IN (${lista}) AND s.estado IN ('DESPACHADA','RECIBIDA')
        AND ((s.fecha_despacho >= ? AND s.fecha_despacho < ?)
          OR (s.estado = 'RECIBIDA' AND s.fecha_recepcion >= ? AND s.fecha_recepcion < ?))
      ORDER BY s.fecha_despacho, s.id`, [...params, desde, fin]);
    for (const e of envios) {
      const fila = porBoca.get(Number(e.boca_destino_id));
      const c = fila.comparacion;
      const enviado = !!e.fecha_despacho && e.fecha_despacho >= desde && e.fecha_despacho < fin;
      const recibido = !!e.fecha_recepcion && e.fecha_recepcion >= desde && e.fecha_recepcion < fin;
      const costo_unitario = Number(e.precio) > 0 ? Number(e.precio) : null;
      const costo = costo_unitario === null ? null : subtotalCompra(e.cantidad, costo_unitario);
      const centavos = costo === null ? 0 : Math.round(costo * 100);
      if (enviado) {
        c.enviado += centavos;
        if (costo === null) c.sin_costo_enviado++;
      }
      if (recibido) {
        c.recibido += centavos;
        if (costo === null) c.sin_costo_recibido++;
      }
      if (criterio === "despacho" ? enviado : recibido) fila.renglones++;
      // Un solo renglón por producto del envío aunque las dos fechas entren en el período.
      const producto = {
        id: Number(e.id), lote: Number(e.lote || e.id), producto: e.producto || "Producto N° " + e.producto_id,
        cantidad: Number(e.cantidad), unidad: e.unidad, costo_unitario, costo,
        criterio: enviado && recibido ? "ambos" : enviado ? "despacho" : "recepcion",
        fecha_despacho: e.fecha_despacho, fecha_recepcion: e.fecha_recepcion,
      };
      fila.productos.push(producto);
      // Mostramos también cruces que se compensan entre sí o no tienen precio.
      if (enviado !== recibido) c.detalle.push(producto);
    }
    // Una caja puede atender ambos servicios sin un cierre intermedio. El
    // corte se aplica a la hora local de cada ticket, incluso en turnos abiertos.
    const cajas = await db.all(`SELECT id, boca_id, nombre, activo FROM predio_caja
      WHERE predio_id = ? AND boca_id IN (${lista}) ORDER BY nombre, id`, [pid, ...ids]);
    const ventas = await db.all(`SELECT boca_id, caja_id, COUNT(*) AS ventas, SUM(total) AS vendido,
        SUM(CASE WHEN SUBSTR(fecha, 12, 5) < ? THEN total ELSE 0 END) AS mediodia
      FROM predio_venta WHERE predio_id = ? AND boca_id IN (${lista})
        AND estado = 'CONFIRMADA' AND fecha >= ? AND fecha < ? GROUP BY boca_id, caja_id`, [corte, ...params]);
    const porCaja = new Map(cajas.map(c => [Number(c.id), c]));
    for (const v of ventas) {
      const fila = porBoca.get(Number(v.boca_id));
      const caja_id = Number(v.caja_id);
      const caja = porCaja.get(caja_id);
      const vendido = Math.round(Number(v.vendido) * 100);
      const mediodia = Math.round(Number(v.mediodia) * 100);
      fila.ventas += Number(v.ventas);
      fila.vendido += vendido;
      fila.mediodia += mediodia;
      fila.noche += vendido - mediodia;
      const propia = Number(caja?.boca_id) === fila.boca_id;
      fila.cajas.push({ caja_id, caja: propia ? caja.nombre : "Caja " + caja_id,
        vendido: vendido / 100, mediodia: mediodia / 100, noche: (vendido - mediodia) / 100 });
      if (propia) porCaja.delete(caja_id);
    }
    for (const c of porCaja.values()) {
      if (Number(c.activo)) porBoca.get(Number(c.boca_id)).cajas.push({
        caja_id: Number(c.id), caja: c.nombre, vendido: 0, mediodia: 0, noche: 0,
      });
    }
  }
  const totales = importes();
  const filas = [];
  for (const b of bocas) {
    const fila = porBoca.get(Number(b.id));
    if (!fila || (!bocaId && !Number(b.activo) && !fila.renglones && !fila.ventas && !fila.comparacion.detalle.length)) continue;
    const c = fila.comparacion;
    fila.costo = criterio === "despacho" ? c.enviado : c.recibido;
    fila.sin_costo = criterio === "despacho" ? c.sin_costo_enviado : c.sin_costo_recibido;
    c.diferencia = (c.enviado - c.recibido) / 100;
    c.enviado /= 100;
    c.recibido /= 100;
    fila.cajas.sort((a, b) => a.caja.localeCompare(b.caja, "es", { numeric: true }));
    for (const k of Object.keys(totales)) totales[k] += fila[k];
    filas.push(fila);
  }
  for (const f of [...filas, totales]) {
    f.costo /= 100;
    f.vendido /= 100;
    f.mediodia /= 100;
    f.noche /= 100;
  }
  return { desde, hasta, criterio, corte, bocas, filas, totales };
}

// Resumen del día para quienes gestionan cajas, o del turno para un cajero.
async function inicio(ctx) {
  const db = ctx.db;
  const pid = ctx.pid;
  const hoy = U.hoy();
  if (!puedeGestionarCajas(ctx)) {
    const s = exigirPuesto(ctx);
    const r = await db.get("SELECT COUNT(*) AS n FROM predio_venta WHERE predio_id = ? AND turno_id = ? AND estado = 'CONFIRMADA'", [pid, s.turno_id || -1]);
    return { turno: { ventas: Number(r.n) } };
  }
  const alcance = alcanceCajas(ctx, "v.boca_id");
  const alcanceEfectivo = alcanceCajas(ctx, "m.boca_id");
  const ventas = await db.get(
    `SELECT COUNT(*) AS n, COALESCE(SUM(v.total), 0) AS t FROM predio_venta v
     WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA' AND v.fecha >= ?${alcance.sql}`, [pid, hoy, ...alcance.params]);
  const porBoca = await db.all(
    `SELECT b.nombre AS boca, COUNT(*) AS ventas, COALESCE(SUM(v.total), 0) AS total FROM predio_venta v
     JOIN predio_boca b ON b.predio_id = v.predio_id AND b.id = v.boca_id
     WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA' AND v.fecha >= ?${alcance.sql} GROUP BY b.nombre ORDER BY total DESC`,
    [pid, hoy, ...alcance.params]);
  const enPredio = puedeGestionarReservas(ctx.usuario) ? await db.get(
    "SELECT COUNT(DISTINCT afiliado_id) AS n FROM predio_estadia WHERE predio_id = ? AND activo = 1 AND fecha_inicio <= ? AND fecha_fin >= ?", [pid, hoy, hoy]) : null;
  const efectivo = await db.get(
    `SELECT COALESCE(SUM(CASE WHEN m.tipo = 'INGRESO' THEN m.importe ELSE -m.importe END), 0) AS s
     FROM predio_caja_movimiento m WHERE m.predio_id = ?${alcanceEfectivo.sql}`, [pid, ...alcanceEfectivo.params]);
  const ultimas = await db.all(
    `SELECT v.id, ${ticketVenta.numero} AS numero_ticket, v.fecha, v.total, v.forma_pago, v.afiliado_nombre, b.nombre AS boca FROM predio_venta v
     ${ticketVenta.union}
     JOIN predio_boca b ON b.predio_id = v.predio_id AND b.id = v.boca_id
     WHERE v.predio_id = ? AND v.estado = 'CONFIRMADA'${alcance.sql} ORDER BY v.id DESC LIMIT 8`, [pid, ...alcance.params]);
  return {
    hoy: { ventas: Number(ventas.n), total: U.redondear(Number(ventas.t)), por_boca: porBoca.map((b) => ({ ...b, total: U.redondear(Number(b.total)) })) },
    afiliados_en_predio: enPredio ? Number(enPredio.n) : null,
    efectivo_en_cajas: U.redondear(Number(efectivo.s)),
    ultimas_ventas: ultimas,
  };
}

module.exports = {
  rutas: [
    { m: "POST", p: "/permisos", h: pedir, escritura: true },
    { m: "GET", p: "/permisos/:id", h: verPermiso },
    { m: "POST", p: "/permisos/:id/resolver", h: resolver, escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/permisos/presencial", h: aprobarPresencial, escritura: true, soloLocal: true },
    { m: "GET", p: "/avisos", h: avisos },
    { m: "GET", p: "/avisos/historial", h: historialAvisos },
    { m: "POST", p: "/avisos/:id/leer", h: leerAviso, escritura: true },
    { m: "GET", p: "/estadisticas", h: estadisticas, roles: ["ADMIN"] },
    { m: "GET", p: "/estadisticas/resumen-bocas", h: resumenBocas, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/estadisticas/estadias", h: estadisticasEstadias, roles: ["ADMIN"] },
    { m: "GET", p: "/inicio", h: inicio },
  ],
};
