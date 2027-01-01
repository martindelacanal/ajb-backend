"use strict";

const U = require("../util");
const N = require("../negocio");
const { exigirBoca, bocasDe, esAdmin, ROLES_GESTION_CAJA } = require("./comun");

const PREFIJO = "producto.categoria.";
const cantidad = n => U.redondear(Number(n || 0), 3);

function periodo(q, hoy = U.hoy()) {
  const hasta = q.hasta ?? U.sumarDias(hoy, -1);
  if (!U.esFechaIso(hasta) || hasta > hoy) throw U.error("Elegí una fecha de fin hasta hoy.");
  const desde = q.desde ?? U.sumarDias(hasta, -27);
  if (!U.esFechaIso(desde) || desde > hasta || desde < U.sumarDias(hasta, -365)) {
    throw U.error("Elegí entre 1 y 366 días de ventas anteriores.");
  }
  if (q.dias != null && !/^\d{1,3}$/.test(String(q.dias))) throw U.error("Ingresá días enteros para la proyección.");
  const dias = U.entero(q.dias ?? 7, { min: 1, max: 366, campo: "Los días a proyectar" });
  return { desde, hasta, dias, muestra: 1 + (Date.parse(hasta) - Date.parse(desde)) / 86400000 };
}

function proyectar(f, rango) {
  const kg = f.unidad === "KG";
  const redondear = n => n <= 0 ? 0 : kg ? Math.ceil(n * 1000 - 1e-7) / 1000 : Math.ceil(n - 1e-9);
  const vendido = cantidad(f.vendido);
  const stock = cantidad(f.stock);
  // El consumo de una porción figura en su insumo, no en el producto del ticket.
  const consumo = f.consumo == null && f.destino === "VENTA_DIRECTA" ? vendido : cantidad(f.consumo);
  const estimado = redondear(vendido * rango.dias / rango.muestra);
  const necesario = redondear(consumo * rango.dias / rango.muestra);
  const compra = necesario > 0 && Number(f.activo) ? redondear(Math.max(0, necesario - stock)) : 0;
  return { id: Number(f.id), producto: f.nombre, codigo: f.codigo || "", categoria: f.categoria || "",
    activo: !!Number(f.activo), unidad: kg ? "kg" : "u", vendido, importe: U.redondear(Number(f.importe || 0)),
    consumo, stock, estimado, necesario, compra };
}

async function proyeccion(ctx) {
  const { db, pid, query } = ctx;
  const rango = periodo(query);
  const boca = U.id(query.boca_id, "La boca", false);
  if (boca) exigirBoca(ctx, boca);
  const visibles = esAdmin(ctx) ? null : bocasDe(ctx);
  const bocas = (await db.all("SELECT id,nombre,activo FROM predio_boca WHERE predio_id=? ORDER BY orden,nombre", [pid]))
    .filter(b => !visibles || visibles.includes(Number(b.id)));
  const ids = bocas.map(b => Number(b.id)).filter(id => !boca || boca === id);
  if (boca && !ids.length) throw U.error("No encontramos esa boca.", 404);
  if (!ids.length) return { ...rango, bocas, filas: [] };
  const filtro = db.lista(ids.length);
  const args = [pid, ...ids, rango.desde + " 00:00:00", U.sumarDias(rango.hasta, 1) + " 00:00:00"];
  // Separar agregaciones evita multiplicar el stock por el número de tickets o de bocas.
  const ventas = `v.predio_id=? AND v.boca_id IN (${filtro}) AND v.fecha>=? AND v.fecha<? AND v.estado='CONFIRMADA'`;
  const concat = db.dialecto === "sqlite" ? "'producto.categoria.' || p.id" : "CONCAT('producto.categoria.',p.id)";
  const filas = await db.all(`SELECT p.id,p.nombre,p.codigo,p.unidad,p.destino,p.activo,c.valor AS categoria,
      e.stock,vta.vendido,vta.importe,mov.consumo
    FROM predio_producto p
    LEFT JOIN predio_config c ON c.predio_id=p.predio_id AND c.clave=${concat}
    LEFT JOIN (SELECT producto_id,SUM(cantidad) AS stock FROM predio_stock
      WHERE predio_id=? AND boca_id IN (${filtro}) GROUP BY producto_id) e ON e.producto_id=p.id
    LEFT JOIN (SELECT i.producto_id,SUM(i.cantidad) AS vendido,SUM(i.subtotal) AS importe
      FROM predio_venta v JOIN predio_venta_item i ON i.predio_id=v.predio_id AND i.venta_id=v.id
      WHERE ${ventas} AND COALESCE(i.destino,'')<>'ALQUILER' AND COALESCE(i.unidad,'')<>'DIA'
      GROUP BY i.producto_id) vta ON vta.producto_id=p.id
    LEFT JOIN (SELECT m.producto_id,-SUM(m.cantidad) AS consumo
      FROM predio_movimiento m JOIN predio_venta v ON v.predio_id=m.predio_id AND v.id=m.referencia_id AND v.boca_id=m.boca_id
      WHERE ${ventas} AND m.tipo='VENTA' AND m.referencia_tipo='venta'
      GROUP BY m.producto_id) mov ON mov.producto_id=p.id
    WHERE p.predio_id=? AND (vta.producto_id IS NOT NULL OR mov.producto_id IS NOT NULL
      OR (e.producto_id IS NOT NULL AND p.activo=1 AND p.destino<>'ALQUILER'))
    ORDER BY p.nombre,p.id`, [pid, ...ids, ...args, ...args, pid]);
  return { ...rango, bocas, filas: filas.map(f => proyectar(f, rango)) };
}

async function categorizar(ctx) {
  const { productos, categoria } = ctx.body;
  if (!Array.isArray(productos) || !productos.length || productos.length > 250 || typeof categoria !== "string") {
    throw U.error("Seleccioná entre 1 y 250 productos para cambiar la categoría.");
  }
  const ids = [...new Set(productos.map(id => U.id(id)))];
  const nombre = U.texto(categoria.replace(/\s+/g, " "), { campo: "La categoría", max: 60 }) || "";
  return ctx.db.tx(async t => {
    const existentes = await t.all(`SELECT id FROM predio_producto WHERE predio_id=? AND id IN (${t.lista(ids.length)}) ORDER BY id${t.forUpdate}`, [ctx.pid, ...ids]);
    if (existentes.length !== ids.length) throw U.error("La selección de productos cambió. Actualizá el informe.", 409);
    const previas = await t.all("SELECT clave,valor FROM predio_config WHERE predio_id=? AND clave LIKE 'producto.categoria.%'", [ctx.pid]);
    const categoriaActual = new Map(previas.map(x => [x.clave, x.valor]));
    const valor = nombre && (previas.find(x => x.valor && U.normalizarBusqueda(x.valor) === U.normalizarBusqueda(nombre))?.valor || nombre);
    const cambios = [];
    for (const id of ids) {
      const clave = PREFIJO + id;
      const antes = categoriaActual.get(clave) || "";
      if (antes === valor) continue;
      await N.guardarConfig(t, ctx, clave, valor);
      cambios.push({ id, antes });
    }
    if (cambios.length) await N.auditar(t, ctx, "Categoría de productos", "producto", null, { categoria: valor, cambios });
    return { mensaje: cambios.length ? "Categoría actualizada" : "Sin cambios", cantidad: cambios.length };
  });
}

module.exports = { periodo, proyectar, proyeccion, rutas: [
  { m: "GET", p: "/estadisticas/proyeccion", h: proyeccion, roles: ROLES_GESTION_CAJA },
  { m: "PUT", p: "/productos/categoria/lote", h: categorizar, roles: ["ADMIN"], escritura: true }
] };
