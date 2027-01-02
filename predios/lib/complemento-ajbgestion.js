"use strict";

// Complementos cerrados del corte de Miramar. Los comprobantes y la distribución de
// mercadería se guardan juntas. No se reabren compras, ventas ni solicitudes.
const U = require("./util");
const N = require("./negocio");
const { simularArchivoNoviembre, simularCompras, archivar } = require("./compras-ajbgestion");
const { DESDE, simularInventario, guardarProducto } = require("./inventario-ajbgestion");
const { IMPORTADOR } = require("./importacion");
const { redondearVenta } = require("./precio-boca");

const ACCION = "Complemento de AJBGestion · noviembre 2026";
const BOLETAS = ACCION + " · lote 2";
// El JSON privado incluye el archivo exacto de diciembre, las cinco facturas,
// las fichas cotejadas, las entregas de Access y las altas manuales de Mi AJB.
// La excepción no habilita otra fecha de corte ni una carga libre de saldos.
const HUELLA = "2a1b593cad090e652c5660f4c451893f1f0a7e46b794b1ad53480d36c5c7d2a8";
// El segundo archivo contiene además el remito de control del 01/12 y las
// ventas que pueden consumir mercadería recibida en noviembre.
const HUELLA_BOLETAS = "b7e50479061380537470edea9b2ba547b45b421292086f1fb5096063e71f0882";

function exigir(ok, mensaje) {
  if (!ok) throw U.error(mensaje, 409);
}

function verificarLote(datos) {
  exigir(datos && U.sha256(JSON.stringify(datos)) === (datos.diciembre ? HUELLA_BOLETAS : HUELLA),
    "El archivo no coincide con el complemento de noviembre verificado");
  return datos;
}

const clave = v => U.normalizarBusqueda(v).trim().replace(/\s+/g, " ");
const positivo = v => Number.isSafeInteger(v) && v > 0;

// La boleta conserva todos los renglones, incluso flete y redondeo. Sólo se
// acumulan las cantidades de mercadería para el movimiento de stock.
function distribuir(datos, facturas, bocas) {
  const almacen = facturas[0].boca_id;
  const articulos = new Map();
  const porNombre = new Map(datos.productos.map(p => [p.nombre, p]));
  const resumen = { comprobantes: facturas.length, renglones: 0, total: 0,
    productos: datos.productos.length, unidades: 0, cubiertas_por_otras_compras: 0,
    ya_recibidas: 0, eventos: 0, manuales: 0 };
  if (datos.diciembre) Object.assign(resumen, { kilos: 0, ventas: 0, ya_archivados: [3767] });
  for (const f of facturas) {
    exigir((f.factura || f.remito) && !f.anulada_fecha && f.total > 0 && f.total === f.total_items,
      "Revisá el importe y estado de la compra " + f.codigo);
    resumen.total = U.redondear(resumen.total + f.total);
    resumen.renglones += f.items;
    for (const i of f.detalle.items) {
      exigir(!i.anulada_fecha && positivo(i.cantidad), "Renglón inválido en la compra " + f.codigo);
      if (["FLETE", "AJUSTE POR REDONDEO"].includes(i.producto)) continue;
      const p = porNombre.get(i.producto);
      exigir(p && i.precio_unitario > 0 && (!p.unidad || ["UN", "KG"].includes(p.unidad)),
        "Revisá la ficha del renglón " + i.producto);
      const existente = articulos.get(p.id_anterior);
      if (existente) {
        // Dos precios de la misma bolsa en la 3717. Usar el costo del catálogo
        // de Access si coincide con uno de ellos, independientemente del orden.
        exigir(existente.compra === f.codigo && [existente.costo, i.precio_unitario].includes(p.costo_repetido),
          "Renglón repetido sin conciliar en la compra " + f.codigo);
        existente.costo = p.costo_repetido;
        existente.cantidades.set(almacen, existente.cantidades.get(almacen) + i.cantidad);
      } else {
        articulos.set(p.id_anterior, { ficha: p, compra: f.codigo, factura: f.factura || "Remito " + f.remito,
          costo: i.precio_unitario, cantidades: new Map([[almacen, i.cantidad]]) });
      }
      resumen[p.unidad === "KG" ? "kilos" : "unidades"] += i.cantidad;
    }
  }
  exigir(articulos.size === datos.productos.length, "Hay fichas sin comprobante");

  const movimientos = new Map(datos.inventario.movimientos.map(m => [m.id, m]));
  const vistos = new Set();
  for (const e of datos.entregas) {
    const id = "S-" + e.pedido + "-" + e.producto_id;
    const a = articulos.get(e.producto_id);
    const boca = bocas.find(b => b.nombre === e.destino && b.activo && !b.es_almacen);
    exigir(a && a.ficha.unidad !== "KG" && boca && !vistos.has(id) && positivo(e.cantidad) &&
      e.despacho >= "2026-11-10" && e.despacho <= e.recibo && e.recibo <= datos.inventario.hasta,
      "Revisá la entrega " + id);
    vistos.add(id);
    const cubierto = movimientos.get(id), recibido = movimientos.get(id + "-R");
    const evento = e.destino === "Eventos";
    let pendiente = e.cantidad;
    if (cubierto) {
      // En el pedido 7217 a Eventos el corte sólo pudo descontar los vasos
      // de la 3767. La parte restante corresponde a la 3717.
      exigir(!recibido && cubierto.estado === "CONFIRMADO" && cubierto.producto_id === e.producto_id &&
        (cubierto.cantidad === e.cantidad || (evento && datos.diciembre && positivo(cubierto.cantidad) &&
          cubierto.cantidad < e.cantidad)) && cubierto.unidad === "UN" && cubierto.fecha === e.recibo &&
        (evento ? cubierto.tipo === "SALIDA" : cubierto.tipo === "TRASPASO" && cubierto.destino === e.destino),
        "No coincide el despacho ya cubierto " + id);
      resumen.cubiertas_por_otras_compras += cubierto.cantidad;
      pendiente -= cubierto.cantidad;
      if (!pendiente) continue;
    }
    const saldos = a.cantidades;
    saldos.set(almacen, saldos.get(almacen) - pendiente);
    if (recibido) {
      // La boca ya recibió el alta aunque en diciembre faltaba la compra.
      exigir(recibido.tipo === "RECIBO_SIN_COMPRA" && recibido.estado === "CONFIRMADO" &&
        recibido.pedido === e.pedido && recibido.producto_id === e.producto_id && recibido.unidad === "UN" &&
        recibido.destino === e.destino && recibido.cantidad === e.cantidad &&
        recibido.fecha_despacho === e.despacho && recibido.fecha === e.recibo, "No coincide la recepción " + id);
      resumen.ya_recibidas += e.cantidad;
    } else if (evento) {
      // Mismo criterio que el corte original. Nunca se toca el stock actual de Eventos.
      resumen.eventos += pendiente;
    } else {
      exigir(e.despacho < DESDE, "Falta conciliar el despacho de diciembre " + id);
      saldos.set(boca.id, (saldos.get(boca.id) || 0) + e.cantidad);
    }
  }
  // Igual que en diciembre, cada venta se limita a lo efectivamente recibido
  // hasta entonces. No descontar un faltante de otra boca ni del stock actual.
  const consumidas = new Map();
  for (const v of datos.ventas || []) {
    const a = articulos.get(v.producto_id);
    const boca = bocas.find(b => b.nombre === v.boca && b.activo && !b.es_almacen);
    const id = "V-" + v.boca + "-" + v.id;
    exigir(a && boca && !vistos.has(id) && positivo(v.cantidad) && v.fecha >= "2026-11-10" && v.fecha < DESDE,
      "Revisá la venta " + id);
    vistos.add(id);
    const k = v.producto_id + "/" + boca.id;
    const usadas = consumidas.get(k) || 0;
    const recibidas = datos.entregas.filter(e => e.producto_id === v.producto_id && e.destino === v.boca &&
      e.recibo <= v.fecha).reduce((s, e) => s + e.cantidad, 0);
    const cantidad = Math.min(v.cantidad, recibidas - usadas);
    exigir(cantidad >= 0 && cantidad <= (a.cantidades.get(boca.id) || 0), "Revisá las recepciones para " + id);
    if (!cantidad) continue;
    a.cantidades.set(boca.id, a.cantidades.get(boca.id) - cantidad);
    consumidas.set(k, usadas + cantidad);
    resumen.ventas += cantidad;
  }
  for (const m of datos.manuales) {
    const a = articulos.get(m.producto_id);
    exigir(a && a.ficha.unidad !== "KG" && positivo(m.cantidad), "Revisá el alta manual " + m.id);
    const saldos = a.cantidades;
    saldos.set(almacen, saldos.get(almacen) - m.cantidad);
    resumen.manuales += m.cantidad;
  }
  return { articulos, resumen };
}

async function planificarFichas(t, articulos, datos, almacen) {
  const catalogo = await t.all(`SELECT id,nombre,codigo,destino,unidad,activo,creado_por,fecha_modificacion,
    precio_compra,precio_venta,margen,stock_minimo,perecedero FROM predio_producto WHERE predio_id=1`);
  const recetas = await t.all("SELECT clave,valor FROM predio_config WHERE predio_id=1 AND clave LIKE 'porcion.insumo.%'");
  const porciones = new Set(recetas.map(f => f.clave));
  const insumos = new Set(recetas.map(f => Number(f.valor)));
  const lista = [];
  const ids = new Map();
  for (const [ref, a] of articulos) {
    const p = a.ficha, actual = p.actual;
    // Los códigos internos cortos son literales. Sólo un código de barras
    // puede corresponder a la misma ficha con un dígito verificador adicional.
    const candidatos = catalogo.filter(c => clave(c.nombre) === clave(p.nombre) || c.codigo === p.codigo ||
      [7, 11, 12, 13].includes(p.codigo.length) && c.codigo?.length === p.codigo.length + 1 && c.codigo.startsWith(p.codigo));
    const unidad = p.unidad === "KG" ? "KG" : null;
    const precios = { precio_compra: a.costo, precio_venta: redondearVenta(p.precio_venta), margen: p.margen };
    if (!actual) {
      exigir(!candidatos.length, "Ya se creó una ficha para " + p.nombre);
      lista.push({ ref, alta: { nombre: p.nombre, codigo: p.codigo, destino: p.destino, unidad, perecedero: 0, ...precios } });
      continue;
    }
    const c = candidatos[0];
    exigir(candidatos.length === 1 && c.id === actual.id && c.nombre === actual.nombre && c.codigo === actual.codigo &&
      c.activo && !c.unidad && c.destino === (actual.destino || p.destino) && !ids.has(c.id) && !porciones.has("porcion.insumo." + c.id),
      "Cambió la ficha cotejada de " + p.nombre);
    ids.set(c.id, ref);
    lista.push({ ref, id: c.id, cambios: {}, anterior: { precio_compra: c.precio_compra, precio_venta: c.precio_venta,
      margen: c.margen, codigo: c.codigo } });
    // Sólo completar fichas del catálogo viejo sin actividad local. Una compra
    // histórica no debe deshacer una edición ni reemplazar un costo posterior.
    const intacta = c.creado_por === IMPORTADOR && c.fecha_modificacion && c.fecha_modificacion < DESDE &&
      !await t.get("SELECT id FROM predio_movimiento WHERE predio_id=1 AND producto_id=? LIMIT 1", [c.id]) &&
      !await t.get("SELECT id FROM predio_precio_historial WHERE predio_id=1 AND producto_id=? AND origen<>'IMPORTACION' LIMIT 1", [c.id]);
    const redefinir = datos.diciembre && (c.nombre !== p.nombre || c.destino !== p.destino || unidad !== c.unidad);
    if (redefinir) {
      // Fichas de la temporada pasada aún sin uso, algunas rotuladas por
      // bulto. El origen ya expresa la cantidad y el costo en unidades o kg.
      exigir(intacta && c.codigo === p.codigo && !insumos.has(c.id) && !c.stock_minimo && !c.perecedero &&
        p.destino === "USO_INTERNO", "No se puede cambiar la presentación de " + c.nombre);
      for (const tabla of ["predio_stock", "predio_solicitud", "predio_venta_item", "predio_compra_item"]) {
        exigir(!await t.get("SELECT id FROM " + tabla + " WHERE predio_id=1 AND producto_id=? LIMIT 1", [c.id]),
          "La ficha ya tiene actividad local " + c.nombre);
      }
      const item = lista.at(-1);
      for (const [k, v] of Object.entries({ nombre: p.nombre, destino: p.destino, unidad })) {
        item.anterior[k] = c[k];
        if (v !== c[k]) item.cambios[k] = v;
      }
    }
    if (intacta) {
      const item = lista.at(-1);
      for (const [k, v] of Object.entries(precios)) if (c[k] !== v && (v || k === "margen" || redefinir)) item.cambios[k] = v;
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
  const accion = datos.diciembre ? BOLETAS : ACCION;
  const auditoria = nombre => t.get("SELECT detalle FROM predio_auditoria WHERE predio_id=1 AND entidad='stock' AND accion=?", [nombre]);
  if (datos.diciembre) {
    // La distribución de la 3705 ya incluyó dos entregas de esponjas. El
    // remito 3767 y sus ingresos son parte del corte original de diciembre.
    const previo = await auditoria(ACCION);
    exigir(previo && JSON.parse(previo.detalle).archivo === HUELLA, "Falta el primer complemento de noviembre");
    exigir(datos.diciembre.cabeceras?.length === 1 && datos.diciembre.cabeceras[0].CODIGO === 3767 &&
      (await simularCompras(t, datos.diciembre)).aplicado, "Falta el remito 3767 del corte de diciembre");
  }
  const anterior = await auditoria(accion);
  const documentos = await simularArchivoNoviembre(t, datos);
  if (anterior) {
    const recibo = JSON.parse(anterior.detalle);
    exigir(recibo.archivo === archivo && documentos.aplicado, "El complemento aplicado no coincide con el archivo");
    return { ...recibo, accion, aplicado: true, repetido: true };
  }
  const corte = await simularInventario(t, datos.inventario);
  exigir(corte.aplicado, "Falta el inventario original de diciembre");
  const facturas = documentos.nuevas;
  exigir(facturas.length === 5, "El lote debe contener los cinco comprobantes sin archivar");
  const numero = n => n.replace(/\D/g, "").slice(-8).padStart(8, "0");
  const identidad = (proveedor, n) => clave(proveedor).replace(/[^a-z0-9]/gi, "") + "/" + numero(n);
  const numeros = new Set(facturas.map(f => identidad(f.proveedor, f.factura || f.remito)));
  exigir(numeros.size === facturas.length, "Hay comprobantes repetidos para el mismo proveedor");
  const compras = await t.all(`SELECT c.factura,c.remito,p.razon_social FROM predio_compra c
    JOIN predio_proveedor p ON c.predio_id=p.predio_id AND c.proveedor_id=p.id
    WHERE c.predio_id=1 AND c.estado IN ('CARGADA','TEMPORAL')`);
  exigir(!compras.some(c => [c.factura, c.remito].some(n => n && numeros.has(identidad(c.razon_social, n)))),
    "Un comprobante ya figura en las compras del sistema actual");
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
      if (!totales.has(boca)) totales.set(boca, { unidades: 0, ...(datos.diciembre ? { kilos: 0 } : {}) });
      totales.get(boca)[a.ficha.unidad === "KG" ? "kilos" : "unidades"] += cantidad;
    }
  }
  resumen.altas = productos.filter(p => p.alta).length;
  resumen.actualizaciones = productos.filter(p => p.cambios && Object.keys(p.cambios).length).length;
  resumen.movimientos = saldos.length;
  resumen.por_boca = Array.from(totales, ([id, cantidades]) => ({ boca: bocas.find(b => b.id === id).nombre, ...cantidades }));
  resumen.incorporadas = resumen.por_boca.reduce((s, x) => s + x.unidades, 0);
  if (datos.diciembre) {
    resumen.kilos_incorporados = resumen.por_boca.reduce((s, x) => s + x.kilos, 0);
    exigir(resumen.kilos_incorporados === resumen.kilos, "Los kilos no cierran con los ingresos");
  }
  exigir(resumen.incorporadas + resumen.eventos + resumen.ya_recibidas + resumen.manuales + (resumen.ventas || 0) === resumen.unidades,
    "Las unidades no cierran con los ingresos y entregas");
  const revision = U.sha256(JSON.stringify([archivo, documentos.revision, corte.revision, productos, saldos, resumen]));
  return { aplicado: false, accion, archivo, revision, resumen, productos, saldos, facturas };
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
        detalle: plan.accion + " · compra " + s.compra + " · " + s.factura + " · producto " + s.ref,
      });
      exigir(saldo === U.redondear(s.previo + s.cantidad, 3), "No coincide el nuevo saldo");
    }
    const recibo = { archivo: plan.archivo, revision, resumen: plan.resumen };
    await N.auditar(t, c, plan.accion, "stock", null, { ...recibo, fichas: Object.fromEntries(ids) });
    return { ...recibo, aplicado: true, repetido: false };
  });
}

module.exports = { ACCION, BOLETAS, verificarLote, simular, importar };
