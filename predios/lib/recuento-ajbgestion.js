"use strict";

// El corte descontó de Almacén la parte cubierta del pedido 7287 a Eventos.
// Cada recuento confirmado se identifica por el envío real a Proveeduría.
const U = require("./util");
const N = require("./negocio");
const { PREFIJO } = require("./compras-ajbgestion");
const { simularInventario, detalleAlta } = require("./inventario-ajbgestion");

const ACCION = "Recuento de Almacén · AJBGestion · pedido 7287";
// Conservar la clave de auditoría original de las dos Coca, ya aplicadas.
// La Fanta tiene un recibo independiente aunque comparta la compra y la salida.
const RECUENTOS = new Map([
  [7291, { accion: ACCION, productos: [
    { ref: 2806, nombre: "COCA COLA X 500ML.", compradas: 120, fisico: 96 },
    { ref: 2808, nombre: "COCA COLA ZERO X 500ML.", compradas: 120, fisico: 96 },
  ] }],
  [7292, { accion: ACCION + " · envío 7292", productos: [
    { ref: 3043, nombre: "FANTA X500ML.", compradas: 72, fisico: 48 },
  ] }],
]);

function exigir(ok, mensaje) {
  if (!ok) throw U.error(mensaje, 409);
}

async function simular(t, datos, pedido = 7291) {
  exigir(RECUENTOS.has(pedido), "No hay un recuento verificado para ese envío a Proveeduría");
  const { accion, productos } = RECUENTOS.get(pedido);
  const corte = await simularInventario(t, datos);
  exigir(corte.aplicado, "Falta el inventario original de diciembre");
  const anterior = await t.get("SELECT detalle FROM predio_auditoria WHERE predio_id=1 AND entidad='stock' AND accion=?", [accion]);
  if (anterior) {
    const recibo = JSON.parse(anterior.detalle);
    exigir(recibo.archivo === corte.archivo, "El recuento corresponde a otro inventario");
    return { ...recibo, accion, aplicado: true, repetido: true };
  }

  const almacen = await N.bocaAlmacen(t, { pid: 1 });
  const doc = await t.get("SELECT valor FROM predio_config WHERE predio_id=1 AND clave=?", [PREFIJO + "1/3803"]);
  const compra = doc && JSON.parse(doc.valor);
  exigir(almacen?.es_origen && compra?.empresa === 1 && compra.codigo === 3803 && compra.boca_id === almacen.id &&
    compra.estado === "CARGADA" && !compra.anulada_fecha && compra.proveedor === "COCA COLA",
    "Revisá la compra 3803 de Almacén");
  exigir(!await t.get("SELECT id FROM predio_conteo WHERE predio_id=1 AND boca_id=? AND estado='PENDIENTE' LIMIT 1", [almacen.id]),
    "Hay un conteo abierto en Almacén");

  const resumen = [];
  for (const { ref, nombre, compradas, fisico } of productos) {
    const ficha = datos.productos.find(p => p.id_anterior === ref);
    const items = compra.detalle.items.filter(i => i.producto === nombre && !i.anulada_fecha);
    const movs = datos.movimientos.filter(m => m.producto_id === ref && m.unidad === "UN" && m.estado === "CONFIRMADO");
    const entradas = movs.filter(m => m.tipo === "INGRESO" && String(m.id).startsWith("C-3803-"));
    const ingreso = entradas[0];
    const envio = movs.find(m => m.id === `S-${pedido}-${ref}`);
    const salida = movs.find(m => m.id === "S-7287-" + ref);
    exigir(ficha?.nombre === nombre && ficha.unidad === "UN" && ficha.codigo && items.length === 1 &&
      entradas.length === 1 && ingreso.destino === almacen.nombre && ingreso.cantidad === compradas && ingreso.cantidad === items[0].cantidad &&
      envio?.tipo === "TRASPASO" && envio.origen === almacen.nombre && envio.destino === "Proveeduría" &&
      salida?.tipo === "SALIDA" && salida.origen === almacen.nombre && salida.cantidad === fisico &&
      ingreso.cantidad - envio.cantidad === fisico, `No cierra la compra con los pedidos ${pedido} y 7287 de ${nombre}`);

    // El alta en Proveeduría vincula la ficha histórica con su ID actual.
    // No usar el saldo actual de esa boca, que puede haber vendido desde entonces.
    const altas = await t.all(`SELECT p.id,p.nombre,p.codigo,p.activo,p.unidad,p.destino,m.cantidad
      FROM predio_movimiento m JOIN predio_producto p ON p.predio_id=m.predio_id AND p.id=m.producto_id
      JOIN predio_boca b ON b.predio_id=m.predio_id AND b.id=m.boca_id
      WHERE m.predio_id=1 AND m.tipo='ALTA_INICIAL' AND m.motivo='IMPORTACION' AND b.nombre=? AND m.detalle=?`,
    [envio.destino, detalleAlta(corte.resumen.hasta, ref)]);
    const p = altas[0];
    exigir(altas.length === 1 && p.cantidad === envio.cantidad && p.nombre === nombre && p.codigo === ficha.codigo &&
      p.activo && !p.unidad && p.destino === "VENTA_DIRECTA" &&
      !await t.get("SELECT id FROM predio_config WHERE predio_id=1 AND clave=?", ["porcion.insumo." + p.id]),
      "Cambió la ficha o el alta de " + nombre);

    // La compra posterior y su envío se compensan. Si alguien ya regularizó
    // el saldo, incluso si luego lo despachó entero, no volver a acreditarlo.
    const locales = await t.all(`SELECT id,fecha,tipo,cantidad FROM predio_movimiento
      WHERE predio_id=1 AND boca_id=? AND producto_id=? ORDER BY id`, [almacen.id, p.id]);
    const previo = await N.stockActual(t, { pid: 1 }, almacen.id, p.id);
    exigir(previo === 0 && locales.every(m => m.fecha < "2026-12-30" && ["COMPRA", "TRASPASO_SALIDA"].includes(m.tipo)) &&
      locales.reduce((s, m) => s + m.cantidad, 0) === 0, "Revisá los movimientos de Almacén para " + nombre);
    resumen.push({ producto_id: p.id, nombre, compra: ingreso.cantidad, enviado: envio.cantidad,
      previo, cantidad: salida.cantidad, fisico, ultimo_movimiento: locales.at(-1)?.id ?? null });
  }
  const revision = U.sha256(JSON.stringify([accion, corte.archivo, compra.huella, almacen.id, resumen]));
  return { aplicado: false, accion, archivo: corte.archivo, revision, boca: almacen.id, resumen };
}

async function aplicar(ctx, datos, revision, pedido = 7291) {
  exigir(ctx.codigoPredio === "MIRAMAR" && ctx.pid === 1 && ctx.origen === "SISTEMA" && ctx.modo === "local" &&
    ctx.db.dialecto === "sqlite" && ctx.usuario?.rol === "ADMIN", "El recuento sólo se aplica en la notebook de Miramar");
  return ctx.db.tx(async t => {
    const plan = await simular(t, datos, pedido);
    exigir(plan.revision === revision, "Cambió el recuento desde la simulación");
    if (plan.aplicado) return plan;
    const body = {
      boca_id: plan.boca, motivo: "RECUENTO", lineas: plan.resumen.map(({ producto_id, cantidad }) => ({ producto_id, cantidad })),
      observaciones: `Recuento físico del 30/12/2026 · AJBGestion · compra 3803 · envío ${pedido} · descuento a Eventos 7287`,
    };
    await require("./api").ejecutar({ ...ctx, db: t, body }, "POST", "/altas");
    for (const p of plan.resumen) {
      exigir(await N.stockActual(t, ctx, plan.boca, p.producto_id) === p.fisico, "No coincide el saldo de " + p.nombre);
    }
    const recibo = { archivo: plan.archivo, revision, boca: plan.boca, resumen: plan.resumen };
    await N.auditar(t, ctx, plan.accion, "stock", null, recibo);
    return { ...recibo, aplicado: true, repetido: false };
  });
}

module.exports = { ACCION, simular, aplicar };
