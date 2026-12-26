"use strict";

const { IMPORTADOR } = require("./importacion");
const { leerConfig } = require("./negocio");
const Balanza = require("../public/js/balanza");
const FORMATO_GTIN = /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/;

function digitoControl(cuerpo) {
  if (!/^\d+$/.test(String(cuerpo || ""))) return null;
  let suma = 0;
  const s = String(cuerpo);
  for (let i = s.length - 1, peso = 3; i >= 0; i--, peso = peso === 3 ? 1 : 3) suma += Number(s[i]) * peso;
  return String((10 - suma % 10) % 10);
}

function gtinValido(codigo) {
  const s = String(codigo || "");
  return FORMATO_GTIN.test(s) && digitoControl(s.slice(0, -1)) === s.slice(-1);
}

// AJBGestion de Miramar guardaba códigos sin el verificador. Se valida la lectura
// completa antes de buscar su cuerpo. Nunca se completa ni se cambia una ficha.
async function resolverLectura(ctx, leido) {
  const literal = { codigo: leido };
  if (!gtinValido(leido)) return literal;
  const miramar = ctx.codigoPredio === "MIRAMAR";
  const cuerpo = leido.slice(0, -1);
  if (leido.length === 13 || (miramar && leido.length === 8)) {
    const config = await leerConfig(ctx.db, ctx);
    const formato = Balanza.formato(config);
    if (formato.activa && leido.startsWith(formato.prefijo)) {
      // Un código de balanza corto no identifica un envase EAN-8.
      if (cuerpo.length === formato.digitos_codigo) return literal;
      if (leido.length === 13) {
        const etiqueta = Balanza.leer(leido, config);
        if (!etiqueta) return literal;
        const exacto = await ctx.db.get(
          "SELECT id FROM predio_producto WHERE predio_id = ? AND activo = 1 AND codigo = ? LIMIT 1", [ctx.pid, leido]);
        if (exacto) return literal;
        return { codigo: etiqueta.codigo, etiqueta };
      }
    }
  }
  if (!miramar) return literal;
  const p = await productoImportadoUnico(ctx, leido);
  if (!p) return literal;
  // Si el código guardado ya es un GTIN (por ejemplo un UPC), son dos lecturas
  // válidas distintas. El cajero debe cotejar el envase antes de usar la ficha.
  return { codigo: cuerpo, idImportado: p.id, confirmar: gtinValido(cuerpo) };
}

// Exclusivo de la ayuda de Gestión. Una lectura con verificador incorrecto
// nunca sirve para identificar un producto en una operación.
async function sugerirCodigoImportado(ctx, leido) {
  if (ctx.codigoPredio !== "MIRAMAR" || !FORMATO_GTIN.test(leido) || gtinValido(leido)) return null;
  if (leido.length === 13 || leido.length === 8) {
    const formato = Balanza.formato(await leerConfig(ctx.db, ctx));
    if (formato.activa && leido.startsWith(formato.prefijo) &&
        (leido.length === 13 || leido.length - 1 === formato.digitos_codigo)) return null;
  }
  return productoImportadoUnico(ctx, leido);
}

async function productoImportadoUnico(ctx, leido) {
  const cuerpo = leido.slice(0, -1);
  // Comprobar la unicidad en todo el catálogo antes de filtrar por boca, precio
  // o stock. Incluso una ficha inactiva con el código completo impide el atajo.
  const filas = await ctx.db.all(
    "SELECT id, codigo, activo, creado_por FROM predio_producto WHERE predio_id = ? AND codigo IN (?, ?) LIMIT 2",
    [ctx.pid, leido, cuerpo]);
  const p = filas[0];
  if (filas.length !== 1 || p.codigo !== cuerpo || !Number(p.activo) || p.creado_por !== IMPORTADOR) return null;
  // La ficha conserva su autor original aun si después le pusieron otro código.
  // Las ediciones y correcciones registran la diferencia en detalle.codigo.
  const cambios = await ctx.db.all(
    `SELECT detalle FROM predio_auditoria WHERE predio_id = ? AND entidad = 'producto' AND entidad_id = ?
     AND detalle LIKE '%"codigo"%'`, [ctx.pid, p.id]);
  for (const { detalle } of cambios) {
    try { if (JSON.parse(detalle)?.codigo) return null; }
    catch { return null; }
  }
  return { id: p.id, codigo: cuerpo };
}

// Distancia de edición acotada a un carácter (incluye transposición contigua).
function diferenciaUnCaracter(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  if (i === Math.min(a.length, b.length)) return true;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1)
      || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i);
}

function proximidadCodigo(guardado, leido) {
  const a = String(guardado || "");
  const b = String(leido || "");
  if (!/^\d{6,60}$/.test(a) || !/^\d{8,60}$/.test(b)) return null;
  if (a === b) return 0;
  // El sistema anterior recortaba el final; se tolera hasta seis dígitos faltantes,
  // sin presentar códigos internos muy cortos como supuestas identidades de producto.
  if (b.startsWith(a) && b.length - a.length <= 6) return b.length - a.length;
  if (diferenciaUnCaracter(a, b)) return 2;
  return null;
}

module.exports = { digitoControl, gtinValido, proximidadCodigo, resolverLectura, sugerirCodigoImportado };
