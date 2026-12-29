"use strict";

// Corrección única del corte de Miramar. Las facturas y la distribución de
// mercadería se guardan juntas. No se reabren compras, ventas ni solicitudes.
const U = require("./util");
const N = require("./negocio");
const { simularArchivoNoviembre, archivar } = require("./compras-ajbgestion");
const { DESDE, simularInventario, guardarProducto } = require("./inventario-ajbgestion");
const { IMPORTADOR } = require("./importacion");
const { redondearVenta } = require("./precio-boca");

const ACCION = "Complemento de AJBGestion · noviembre 2026";
// El JSON privado incluye el archivo exacto de diciembre, las cinco facturas,
// las fichas cotejadas, las entregas de Access y las altas manuales de Mi AJB.
// La excepción no habilita otra fecha de corte ni una carga libre de saldos.
const HUELLA = "2a1b593cad090e652c5660f4c451893f1f0a7e46b794b1ad53480d36c5c7d2a8";

function exigir(ok, mensaje) {
  if (!ok) throw U.error(mensaje, 409);
}

function verificarLote(datos) {
  exigir(datos && U.sha256(JSON.stringify(datos)) === HUELLA, "El archivo no coincide con el complemento de noviembre verificado");
  return datos;
}

const clave = v => U.normalizarBusqueda(v).trim().replace(/\s+/g, " ");
const positivo = v => Number.isSafeInteger(v) && v > 0;

// Cada producto físico aparece una sola vez en este lote y se mide por unidad.
// Un flete o ajuste de redondeo sigue en la factura, nunca en el inventario.
function distribuir(datos, facturas, bocas) {
  const almacen = facturas[0].boca_id;
  const articulos = new Map();
  const porNombre = new Map(datos.productos.map(p => [p.nombre, p]));
  const resumen = { comprobantes: facturas.length, renglones: 0, total: 0,
    productos: datos.productos.length, unidades: 0, cubiertas_por_otras_compras: 0,
    ya_recibidas: 0, eventos: 0, manuales: 0 };
  for (const f of facturas) {
    exigir(f.factura && !f.anulada_fecha && f.total > 0 && f.total === f.total_items,
      "Revisá el importe y estado de la compra " + f.codigo);
    resumen.total = U.redondear(resumen.total + f.total);
    resumen.renglones += f.items;
    for (const i of f.detalle.items) {
      exigir(!i.anulada_fecha && positivo(i.cantidad), "Renglón inválido en la compra " + f.codigo);
      if (["FLETE", "AJUSTE POR REDONDEO"].includes(i.producto)) continue;
      const p = porNombre.get(i.producto);
      exigir(p && !articulos.has(p.id_anterior) && i.precio_unitario > 0,
        "Revisá la ficha del renglón " + i.producto);
      articulos.set(p.id_anterior, { ficha: p, compra: f.codigo, factura: f.factura,
        costo: i.precio_unitario, cantidades: new Map([[almacen, i.cantidad]]) });
      resumen.unidades += i.cantidad;
    }
  }
  exigir(articulos.size === datos.productos.length, "Hay fichas sin comprobante");

  const movimientos = new Map(datos.inventario.movimientos.map(m => [m.id, m]));
  const vistos = new Set();
  for (const e of datos.entregas) {
    const id = "S-" + e.pedido + "-" + e.producto_id;
    const a = articulos.get(e.producto_id);
    const boca = bocas.find(b => b.nombre === e.destino && b.activo && !b.es_almacen);
    exigir(a && boca && !vistos.has(id) && positivo(e.cantidad) &&
      e.despacho >= "2026-11-10" && e.despacho <= e.recibo && e.recibo <= datos.inventario.hasta,
      "Revisá la entrega " + id);
    vistos.add(id);
    const cubierto = movimientos.get(id), recibido = movimientos.get(id + "-R");
    const evento = e.destino === "Eventos";
    if (cubierto) {
      // El corte ya descontó esta salida de una compra de diciembre.
      exigir(!recibido && cubierto.estado === "CONFIRMADO" && cubierto.producto_id === e.producto_id &&
        cubierto.cantidad === e.cantidad && cubierto.unidad === "UN" && cubierto.fecha === e.recibo &&
        (evento ? cubierto.tipo === "SALIDA" : cubierto.tipo === "TRASPASO" && cubierto.destino === e.destino),
        "No coincide el despacho ya cubierto " + id);
      resumen.cubiertas_por_otras_compras += e.cantidad;
      continue;
    }
    const saldos = a.cantidades;
    saldos.set(almacen, saldos.get(almacen) - e.cantidad);
    if (recibido) {
      // La boca ya recibió el alta aunque en diciembre faltaba la compra.
      exigir(recibido.tipo === "RECIBO_SIN_COMPRA" && recibido.estado === "CONFIRMADO" &&
        recibido.pedido === e.pedido && recibido.producto_id === e.producto_id && recibido.unidad === "UN" &&
        recibido.destino === e.destino && recibido.cantidad === e.cantidad &&
        recibido.fecha_despacho === e.despacho && recibido.fecha === e.recibo, "No coincide la recepción " + id);
      resumen.ya_recibidas += e.cantidad;
    } else if (evento) {
      // Mismo criterio que el corte original. Nunca se toca el stock actual de Eventos.
      resumen.eventos += e.cantidad;
    } else {
      exigir(e.despacho < DESDE, "Falta conciliar el despacho de diciembre " + id);
      saldos.set(boca.id, (saldos.get(boca.id) || 0) + e.cantidad);
    }
  }
  for (const m of datos.manuales) {
    const saldos = articulos.get(m.producto_id)?.cantidades;
    exigir(saldos && positivo(m.cantidad), "Revisá el alta manual " + m.id);
    saldos.set(almacen, saldos.get(almacen) - m.cantidad);
    resumen.manuales += m.cantidad;
  }
  return { articulos, resumen };
}

async function planificarFichas(t, articulos, datos, almacen) {
  const catalogo = await t.all(`SELECT id,nombre,codigo,destino,unidad,activo,creado_por,fecha_modificacion,
    precio_compra,precio_venta,margen FROM predio_producto WHERE predio_id=1`);
  const porciones = new Set((await t.all("SELECT clave FROM predio_config WHERE predio_id=1 AND clave LIKE 'porcion.insumo.%'"))
    .map(f => f.clave));
  const lista = [];
  const ids = new Map();
  for (const [ref, a] of articulos) {
    const p = a.ficha, actual = p.actual;
    const candidatos = catalogo.filter(c => clave(c.nombre) === clave(p.nombre) || c.codigo === p.codigo ||
      c.codigo?.length === p.codigo.length + 1 && c.codigo.startsWith(p.codigo));
    const precios = { precio_compra: a.costo, precio_venta: redondearVenta(p.precio_venta), margen: p.margen };
    if (!actual) {
      exigir(!candidatos.length, "Ya se creó una ficha para " + p.nombre);
      lista.push({ ref, alta: { nombre: p.nombre, codigo: p.codigo, destino: p.destino, unidad: null, perecedero: 0, ...precios } });
      continue;
    }
    const c = candidatos[0];
    exigir(candidatos.length === 1 && c.id === actual.id && c.nombre === actual.nombre && c.codigo === actual.codigo &&
      c.activo && !c.unidad && c.destino === p.destino && !ids.has(c.id) && !porciones.has("porcion.insumo." + c.id),
      "Cambió la ficha cotejada de " + p.nombre);
    ids.set(c.id, ref);
    lista.push({ ref, id: c.id, cambios: {}, anterior: { precio_compra: c.precio_compra, precio_venta: c.precio_venta,
      margen: c.margen, codigo: c.codigo } });
    // Sólo completar fichas del catálogo viejo sin actividad local. Una compra
    // histórica no debe deshacer una edición ni reemplazar un costo posterior.
    if (c.creado_por === IMPORTADOR && c.fecha_modificacion && c.fecha_modificacion < DESDE &&
        !await t.get("SELECT id FROM predio_movimiento WHERE predio_id=1 AND producto_id=? LIMIT 1", [c.id]) &&
        !await t.get("SELECT id FROM predio_precio_historial WHERE predio_id=1 AND producto_id=? AND origen<>'IMPORTACION' LIMIT 1", [c.id])) {
      const item = lista.at(-1);
      for (const [k, v] of Object.entries(precios)) if (c[k] !== v && (v || k === "margen")) item.cambios[k] = v;
    }
  }

  // Las altas hechas a mano para poder despachar ya aportaron esas unidades.
  // Comparar el movimiento original, nunca el saldo remanente después del envío.
  const manuales = await t.all(`SELECT id,producto_id,cantidad,tipo FROM predio_movimiento
    WHERE predio_id=1 AND boca_id=? AND tipo IN ('ALTA_INICIAL','AJUSTE','AJUSTE_CONTEO')
    AND COALESCE(motivo,'') <> 'IMPORTACION' ORDER BY id`, [almacen]);
  const presentes = manuales.filter(m => ids.has(m.producto_id));
  exigir(presentes.length === datos.manuales.length && presentes.every(m => datos.manuales.some(e =>
    e.id === m.id && e.producto_id === ids.get(m.producto_id) && e.tipo === m.tipo && e.cantidad === m.cantidad)),
    "Cambiaron las cargas manuales de Almacén");
  return lista;
}

async function simular(t, datos) {
  exigir(t.predioId === 1, "El complemento corresponde a Miramar");
  const archivo = U.sha256(JSON.stringify(datos));
  const anterior = await t.get("SELECT detalle FROM predio_auditoria WHERE predio_id=1 AND entidad='stock' AND accion=?", [ACCION]);
  const documentos = await simularArchivoNoviembre(t, datos);
  if (anterior) {
    const recibo = JSON.parse(anterior.detalle);
    exigir(recibo.archivo === archivo && documentos.aplicado, "El complemento aplicado no coincide con el archivo");
    return { ...recibo, aplicado: true, repetido: true };
  }
  const corte = await simularInventario(t, datos.inventario);
  exigir(corte.aplicado, "Falta el inventario original de diciembre");
  const facturas = documentos.nuevas;
  exigir(facturas.length === 5, "El lote debe contener las cinco facturas sin archivar");
  const numeros = new Set(facturas.map(f => f.factura.replace(/\D/g, "").slice(-8)));
  const compras = await t.all(`SELECT c.factura,c.remito,p.razon_social FROM predio_compra c
    JOIN predio_proveedor p ON c.predio_id=p.predio_id AND c.proveedor_id=p.id
    WHERE c.predio_id=1 AND c.estado IN ('CARGADA','TEMPORAL')`);
  exigir(!compras.some(c => clave(c.razon_social) === clave(facturas[0].proveedor) &&
    [c.factura, c.remito].some(n => n && numeros.has(n.replace(/\D/g, "").slice(-8).padStart(8, "0")))),
    "Una factura ya figura en las compras del sistema actual");
  const bocas = await t.all("SELECT id,nombre,activo,es_almacen FROM predio_boca WHERE predio_id=1");
  const { articulos, resumen } = distribuir(datos, facturas, bocas);
  const productos = await planificarFichas(t, articulos, datos, facturas[0].boca_id);
  const conteos = await t.all("SELECT boca_id FROM predio_conteo WHERE predio_id=1 AND estado='PENDIENTE'");
  const saldos = [], totales = new Map();
  for (const [ref, a] of articulos) {
    for (const [boca, cantidad] of a.cantidades) {
      if (!cantidad) continue;
      exigir(positivo(cantidad) && !conteos.some(c => c.boca_id === boca),
        "Cantidad negativa o conteo pendiente para " + a.ficha.nombre);
      const id = a.ficha.actual?.id;
      const previo = id ? await N.stockActual(t, { pid: 1 }, boca, id) : 0;
      saldos.push({ ref, boca, cantidad, previo, compra: a.compra, factura: a.factura });
      totales.set(boca, (totales.get(boca) || 0) + cantidad);
    }
  }
  resumen.altas = productos.filter(p => p.alta).length;
  resumen.actualizaciones = productos.filter(p => p.cambios && Object.keys(p.cambios).length).length;
  resumen.movimientos = saldos.length;
  resumen.por_boca = Array.from(totales, ([id, unidades]) => ({ boca: bocas.find(b => b.id === id).nombre, unidades }));
  resumen.incorporadas = saldos.reduce((s, x) => s + x.cantidad, 0);
  exigir(resumen.incorporadas + resumen.eventos + resumen.ya_recibidas + resumen.manuales === resumen.unidades,
    "Las unidades no cierran con los ingresos y entregas");
  const revision = U.sha256(JSON.stringify([archivo, documentos.revision, corte.revision, productos, saldos, resumen]));
  return { aplicado: false, archivo, revision, resumen, productos, saldos, facturas };
}

async function importar(ctx, datos, revision) {
  exigir(ctx.codigoPredio === "MIRAMAR" && ctx.modo === "local" && ctx.origen === "SISTEMA" &&
    ctx.pid === 1 && ctx.db.dialecto === "sqlite" && ctx.usuario?.rol === "ADMIN",
    "El complemento sólo se aplica en la notebook de Miramar");
  return ctx.db.tx(async t => {
    const plan = await simular(t, datos);
    if (plan.aplicado) return plan;
    exigir(revision === plan.revision, "Cambió el complemento desde la simulación");
    const c = { ...ctx, db: t };
    await archivar(t, c, plan.facturas);
    const ids = new Map();
    for (const p of plan.productos) ids.set(p.ref, await guardarProducto(t, c, p));
    for (const s of plan.saldos) {
      const productoId = ids.get(s.ref);
      const saldo = await N.moverStock(t, c, {
        bocaId: s.boca, productoId, cantidad: s.cantidad, tipo: "ALTA_INICIAL",
        referenciaTipo: "producto", referenciaId: productoId, motivo: "IMPORTACION",
        detalle: ACCION + " · compra " + s.compra + " · " + s.factura + " · producto " + s.ref,
      });
      exigir(saldo === U.redondear(s.previo + s.cantidad, 3), "No coincide el nuevo saldo");
    }
    const recibo = { archivo: plan.archivo, revision, resumen: plan.resumen };
    await N.auditar(t, c, ACCION, "stock", null, { ...recibo, fichas: Object.fromEntries(ids) });
    return { ...recibo, aplicado: true, repetido: false };
  });
}

module.exports = { ACCION, verificarLote, simular, importar };
