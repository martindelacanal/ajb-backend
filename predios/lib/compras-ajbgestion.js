"use strict";

// Archivo documental. El inventario inicial ya incluye las entradas de estas compras.
// No usar crearCompra, ni vincular el texto de un renglón con un producto vigente.
const U = require("./util");
const N = require("./negocio");
// Un documento por clave del almacén replicado, sin cambiar el modelo del grupo LAN.
const PREFIJO = "ajbgestion.compra.";
// La selección es por fecha de carga en Access. El remito 3767 es del corte
// ordinario de diciembre y se verifica por separado, nunca se vuelve a archivar.
const CARGAS_NOVIEMBRE = new Map([
  [3706, "2026-11-12"], [3717, "2026-11-14"], [3720, "2026-11-16"],
  [3757, "2026-11-27"], [3761, "2026-11-28"],
]);

function origenListado(_query, ctx) {
  const campos = ["codigo", "boca_id", "fecha_carga", "fecha_factura", "fecha_remito", "proveedor",
    "factura", "remito", "estado", "items", "total", "total_items"];
  const proyeccion = campos.map(campo => {
    // Los demás valores de la tabla pueden no ser JSON.
    const valor = `CASE WHEN clave LIKE '${PREFIJO}%' THEN valor ELSE '{}' END`;
    const dato = ctx.db.dialecto === "mysql" ? `JSON_VALUE(${valor}, '$.${campo}')` : `json_extract(${valor}, '$.${campo}')`;
    if (["codigo", "items", "boca_id"].includes(campo)) return `CAST(${dato} AS SIGNED) AS ${campo}`;
    if (campo.startsWith("total")) return `CAST(${dato} AS DECIMAL(14,2)) AS ${campo}`;
    // JSON_VALUE usa cotejo binario. Buscar como en el resto del catálogo
    // y como en SQLite, sin distinguir mayúsculas ni tildes.
    if (ctx.db.dialecto === "mysql" && ["proveedor", "factura", "remito"].includes(campo)) {
      return `${dato} COLLATE utf8mb4_0900_ai_ci AS ${campo}`;
    }
    return `${dato} AS ${campo}`;
  });
  return `(SELECT predio_id, id, ${proyeccion.join(", ")} FROM predio_config
    WHERE predio_id = :pid AND clave LIKE '${PREFIJO}%') c`;
}

function exigir(condicion, mensaje) {
  if (!condicion) throw U.error(mensaje, 409);
}

function fecha(v) {
  if (!v) return null;
  exigir(typeof v === "string" && /^\d{4}-\d\d-\d\d( (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.test(v) &&
    U.esFechaIso(v.slice(0, 10)), "Fecha inválida en el archivo de compras");
  return v.length === 10 ? v + " 00:00:00" : v;
}

function texto(v, max = 255) {
  const s = String(v ?? "").trim();
  exigir(s.length <= max, "Un dato de la compra excede la longitud admitida");
  return s || null;
}

function clave(r) {
  exigir(Number.isSafeInteger(r.ID_EMPRESA) && r.ID_EMPRESA > 0 && Number.isSafeInteger(r.CODIGO) && r.CODIGO > 0,
    "Revisá la empresa y el código de la compra anterior");
  return r.ID_EMPRESA + "/" + r.CODIGO;
}

function convertir(datos, almacen, noviembre = false) {
  exigir(Array.isArray(datos?.cabeceras) && datos.cabeceras.length &&
    Array.isArray(datos.renglones), "Faltan los comprobantes o sus renglones");
  const compras = new Map();
  for (const h of datos.cabeceras) {
    const ref = clave(h);
    exigir(!compras.has(ref), "Comprobante duplicado en el origen " + ref);
    const carga = fecha(h.FECHA_CARGA);
    if (noviembre) {
      const dia = datos.diciembre ? CARGAS_NOVIEMBRE.get(h.CODIGO)
        : h.CODIGO >= 3701 && h.CODIGO <= 3705 ? "2026-11-10" : null;
      exigir(dia && carga?.slice(0, 10) === dia && h.ID_EMPRESA === 1,
        "Compra ajena al complemento de noviembre " + ref);
    } else {
      exigir(carga && carga >= "2026-12-01", "Compra fuera del corte de diciembre " + ref);
    }
    const anulacion = fecha(h.FECHA_ANULACION);
    const total = h.IMPORTE_TOTAL;
    exigir(total == null || Number.isFinite(total), "Importe inválido en " + ref);
    const factura = [texto(h.FACTURA_LETRA), texto(h.FACTURA)].filter(Boolean).join(" ");
    const fila = {
      empresa: h.ID_EMPRESA, codigo: h.CODIGO, boca_id: Number(almacen), fecha_carga: carga,
      fecha_factura: fecha(h.FACTURA_FECHA)?.slice(0, 10) || null, fecha_remito: fecha(h.REMITO_FECHA)?.slice(0, 10) || null,
      estado: anulacion ? "ANULADA" : "CARGADA", anulada_fecha: anulacion,
      proveedor: texto(h.PROVEEDOR), factura: texto(factura), remito: texto(h.REMITO),
      total: total == null ? null : U.redondear(total),
    };
    exigir(fila.proveedor && (texto(h.FACTURA) || fila.remito), "Falta el proveedor o el número del comprobante " + ref);
    compras.set(ref, { fila, items: [], observaciones: texto(h.OBSERVACIONES, 4096) });
  }
  for (const d of datos.renglones) {
    const ref = clave(d);
    const c = compras.get(ref);
    exigir(c, "Renglón sin cabecera en " + ref);
    const producto = texto(d.PRODUCTO);
    exigir(producto && Number.isFinite(d.CANTIDAD) && Number.isFinite(d.PRECIO_UNITARIO), "Renglón incompleto en " + ref);
    c.items.push({ producto, cantidad: d.CANTIDAD, precio_unitario: d.PRECIO_UNITARIO,
      subtotal: U.redondear(d.CANTIDAD * d.PRECIO_UNITARIO), anulada_fecha: fecha(d.FECHA_ANULACION) });
  }
  return Array.from(compras.values(), ({ fila, items, observaciones }) => {
    // Access no tiene id de línea. Conservar también los renglones repetidos.
    const ordenados = items.map(i => JSON.stringify(i)).sort();
    fila.items = items.length;
    fila.total_items = U.redondear(items.reduce((s, i) => s + (i.anulada_fecha ? 0 : i.subtotal), 0));
    fila.huella = U.sha256(JSON.stringify([fila, ordenados, observaciones]));
    fila.detalle = { items, observaciones };
    return fila;
  });
}

async function planificarArchivo(t, datos, noviembre) {
  const alm = await t.all("SELECT id FROM predio_boca WHERE predio_id = 1 AND es_almacen = 1 AND activo = 1");
  exigir(alm.length === 1, "Revisá la boca que recibe las compras");
  const filas = convertir(datos, alm[0].id, noviembre);
  const previas = await t.all("SELECT clave, valor FROM predio_config WHERE predio_id = 1 AND clave LIKE ?", [PREFIJO + "%"]);
  const porCodigo = new Map(previas.map(p => [p.clave, JSON.parse(p.valor)]));
  const nuevas = [];
  for (const fila of filas) {
    const ref = fila.empresa + "/" + fila.codigo;
    const previa = porCodigo.get(PREFIJO + ref);
    if (!previa) nuevas.push(fila);
    else exigir(previa.huella === fila.huella, "El comprobante anterior ya existe con otros datos " + ref);
  }
  const resumen = { comprobantes: filas.length, renglones: datos.renglones.length,
    anulados: filas.filter(f => f.anulada_fecha).length, conFactura: filas.filter(f => f.factura).length,
    conRemito: filas.filter(f => f.remito).length, conProveedor: filas.filter(f => f.proveedor).length,
    nuevos: nuevas.length };
  const revision = U.sha256(JSON.stringify([resumen, filas.map(f => f.huella), nuevas.map(f => f.huella)]));
  return { nuevas, resumen, revision, aplicado: !nuevas.length };
}

function simularCompras(t, datos) {
  return planificarArchivo(t, datos, false);
}

function simularArchivoNoviembre(t, datos) {
  return planificarArchivo(t, datos, true);
}

async function archivar(t, ctx, filas) {
  for (const fila of filas) await N.insertar(t, ctx, "predio_config", {
    clave: PREFIJO + fila.empresa + "/" + fila.codigo, valor: JSON.stringify(fila),
  });
}

async function importarCompras(ctx, datos, revision) {
  exigir(ctx.pid === 1 && ctx.codigoPredio === "MIRAMAR" && ctx.modo === "local", "Destino de compras incorrecto");
  return ctx.db.tx(async t => {
    const plan = await simularCompras(t, datos);
    if (plan.aplicado) return { aplicado: true, resumen: plan.resumen };
    exigir(revision === plan.revision, "Cambió el archivo de compras desde la simulación");
    await archivar(t, ctx, plan.nuevas);
    const recibo = { revision, resumen: plan.resumen };
    await N.auditar(t, ctx, "Archivo de compras de AJBGestion desde el 01/12/2026", "compra_anterior", null, recibo);
    return recibo;
  });
}

module.exports = { PREFIJO, origenListado, simularCompras, importarCompras, simularArchivoNoviembre, archivar };
