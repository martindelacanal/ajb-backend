"use strict";

// Opciones de cobro de cada boca de expendio:
//  - transferencia: sus cajas aceptan «Transferencia» como medio de pago;
//  - dividir: sus cajas pueden dividir un cobro entre dos medios de pago;
//  - alquileres: vende los productos de destino «Alquiler» por día y sin exigir stock
//    (cabañas, dormis, acampes, sillas…). El stock que se les cargue en la boca es sólo
//    la cantidad de unidades que existen, para informar cuántas quedan libres.
// Se guardan en predio_config, una clave por boca: así viajan en las réplicas y en los
// respaldos sin cambiar el modelo de datos. Mientras Administración no las guarde, rige
// el valor por defecto: habilitadas sólo en la boca «Recepción».

const U = require("./util");
const N = require("./negocio");

const PREFIJO = "boca.opciones.";
const CAMPOS = ["transferencia", "dividir", "alquileres"];

function clave(bocaId) {
  return PREFIJO + Number(bocaId);
}

function porDefecto(nombre) {
  const recepcion = /recepcion/.test(U.normalizarBusqueda(nombre));
  return { transferencia: recepcion, dividir: recepcion, alquileres: recepcion };
}

function activo(valor) {
  return valor === true || valor === 1 || valor === "1";
}

// También se usa en los listados que ya traen la configuración de cada boca.
function resolver(ctx, nombre, valor) {
  let guardadas = null;
  if (valor) {
    try { guardadas = JSON.parse(valor); } catch (_e) { guardadas = null; }
  }
  const opciones = porDefecto(nombre);
  opciones.personalizadas = !!guardadas && typeof guardadas === "object" && !Array.isArray(guardadas);
  if (opciones.personalizadas) {
    for (const campo of CAMPOS) opciones[campo] = activo(guardadas[campo]);
  }
  // La identificación y las dos copias corresponden a la boca, aunque no alquile.
  // Se conserva su función al renombrarla. No es una opción editable por la caja.
  if (ctx.codigoPredio === "MIRAMAR" && (guardadas?.recepcion == null
    ? /\brecepcion\b/.test(U.normalizarBusqueda(nombre)) : activo(guardadas.recepcion))) opciones.recepcion = true;
  return opciones;
}

// Usa el stock físico de Porciones.joinStockVenta (el del insumo para una receta).
// Una fila en cero puede ser sólo un bloqueo. Tampoco una venta anterior en
// negativo o su anulación prueban que la boca haya recibido el producto.
function catalogoVentaSql(ctx, opciones) {
  if (ctx.codigoPredio !== "MIRAMAR") return "1";
  const porDia = opciones.alquileres ? "p.destino = 'ALQUILER' OR " : "";
  return `(${porDia}(s.id IS NOT NULL AND (s.cantidad > 0 OR EXISTS (
    SELECT 1 FROM predio_movimiento ingreso
    WHERE ingreso.predio_id = s.predio_id AND ingreso.producto_id = s.producto_id
      AND ingreso.boca_id = s.boca_id AND ingreso.cantidad > 0
      AND ingreso.tipo IN ('TRASPASO_ENTRADA','ALTA_INICIAL','ALTA','COMPRA','AJUSTE','AJUSTE_CONTEO')
  ))))`;
}

// La excepción de saldo sólo se aplica después de comprobar el catálogo de la boca.
function admiteStockNegativo(ctx, producto) {
  return ctx.codigoPredio === "MIRAMAR" && producto.destino === "VENTA_COMPUESTA";
}

// Si la consulta ya trajo el nombre de la boca, evitamos volver a leerlo.
async function leer(db, ctx, bocaId, nombre) {
  const fila = await db.get("SELECT valor FROM predio_config WHERE predio_id = ? AND clave = ?", [ctx.pid, clave(bocaId)]);
  if (nombre === undefined) {
    const boca = await db.get("SELECT nombre FROM predio_boca WHERE predio_id = ? AND id = ?", [ctx.pid, bocaId]);
    nombre = boca?.nombre;
  }
  return resolver(ctx, nombre, fila?.valor);
}

async function paraVenta(db, ctx, bocaId, nombre) {
  const { personalizadas, ...opciones } = await leer(db, ctx, bocaId, nombre);
  if (ctx.codigoPredio === "MIRAMAR") opciones.compuestos_sin_stock = true;
  // El cupo de Gestión es para las demás bocas de Miramar. La planilla
  // de Recepción se firma por separado y nunca consume ese cupo.
  if (ctx.codigoPredio === "MIRAMAR" && !opciones.recepcion) opciones.orden_compra = true;
  return opciones;
}

// Lee las opciones que llegan en un pedido. Devuelve undefined si no vinieron. Trae sólo
// las que se indicaron: las demás conservan el valor que ya tenía la boca.
function validar(valor) {
  if (valor === undefined || valor === null) return undefined;
  if (typeof valor !== "object" || Array.isArray(valor)) throw U.error("Revisá las opciones de cobro de la boca");
  const opciones = {};
  for (const campo of CAMPOS) {
    if (valor[campo] !== undefined && valor[campo] !== null) opciones[campo] = U.bool(valor[campo]) === 1;
  }
  return opciones;
}

async function guardar(t, ctx, bocaId, opciones, nombre) {
  const valor = {};
  for (const campo of CAMPOS) valor[campo] = opciones[campo] ? 1 : 0;
  if (ctx.codigoPredio === "MIRAMAR") valor.recepcion = (nombre ? resolver(ctx, nombre) : opciones).recepcion ? 1 : 0;
  await N.guardarConfig(t, ctx, clave(bocaId), JSON.stringify(valor));
}

// Incluye las bocas deshabilitadas: el papel y la liquidación de una venta anterior
// siguen correspondiendo a la boca de origen.
async function bocasRecepcion(db, ctx) {
  if (ctx.codigoPredio !== "MIRAMAR") return [];
  const bocas = await db.all(`SELECT b.id, b.nombre, o.valor FROM predio_boca b
    LEFT JOIN predio_config o ON o.predio_id = b.predio_id AND o.clave = CONCAT(?, b.id)
    WHERE b.predio_id = ?`, [PREFIJO, ctx.pid]);
  return bocas.filter(b => resolver(ctx, b.nombre, b.valor).recepcion).map(b => Number(b.id));
}

// La primera versión vinculaba algunas planillas de Recepción al afiliado.
// Separarlas también, salvo que ya las haya liquidado Gestión.
function planillaRecepcionSql(ids, prefijo = "") {
  if (!ids.length) return "1 = 0";
  return `${prefijo}boca_id IN (${ids.join(",")}) AND COALESCE(${prefijo}importe_haberes, 0) > 0
    AND ${prefijo}liquidacion_id IS NULL`;
}

module.exports = { PREFIJO, CAMPOS, porDefecto, resolver, catalogoVentaSql, admiteStockNegativo, leer, paraVenta, validar, guardar, bocasRecepcion, planillaRecepcionSql };
