"use strict";

const ExcelJS = require("exceljs");
const moment = require("moment");
const { decimalACentavos } = require("./valores-dominio");

const PESOS = '"$" #,##0.00';
const FECHA = "dd/mm/yyyy";
const dinero = (valor) => decimalACentavos(valor) ?? 0;

// La fecha del comprobante es civil. Excel guarda días, sin huso horario.
function fecha(valor) {
  if (!valor) return null;
  const dia = moment(valor);
  return dia.isValid() ? new Date(Date.UTC(dia.year(), dia.month(), dia.date())) : null;
}

function hoja(libro, nombre, columnas, filas) {
  const pagina = libro.addWorksheet(nombre, {
    views: [{ state: "frozen", ySplit: 1, xSplit: 1 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  pagina.columns = columnas.map(([header, width, numFmt]) => ({
    header, width, style: numFmt ? { numFmt } : {},
  }));
  const cabecera = pagina.getRow(1);
  cabecera.height = 26;
  cabecera.eachCell((celda) => {
    celda.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0D5482" } };
    celda.font = { bold: true, color: { argb: "FFFFFFFF" } };
    celda.alignment = { vertical: "middle" };
  });
  if (filas) pagina.autoFilter = { from: { row: 1, column: 1 }, to: { row: filas + 1, column: columnas.length } };
  cabecera.commit();
  return pagina;
}

function agrupar(mapa, etiquetas, montos) {
  const clave = JSON.stringify(etiquetas);
  if (!mapa.has(clave)) mapa.set(clave, { etiquetas, cantidad: 0, centavos: montos.map(() => 0) });
  const grupo = mapa.get(clave);
  grupo.cantidad++;
  montos.forEach((monto, indice) => { grupo.centavos[indice] += monto; });
}

function resumen(libro, titulo, columnas, grupos) {
  const tabla = hoja(libro, titulo, [
    ...columnas, ["Solicitudes", 16], ["Comprobantes", 22, PESOS], ["Otras coberturas", 23, PESOS],
    ["Neto solicitado", 22, PESOS], ["Autorizado AJB", 22, PESOS], ["Liquidado", 22, PESOS],
  ], grupos.size);
  const total = { etiquetas: ["Total", ...columnas.slice(1).map(() => "")], cantidad: 0, centavos: [0, 0, 0, 0, 0] };
  const valores = (fila) => [...fila.etiquetas, fila.cantidad, ...fila.centavos.map((n) => n / 100)];
  for (const grupo of grupos.values()) {
    tabla.addRow(valores(grupo)).commit();
    total.cantidad += grupo.cantidad;
    grupo.centavos.forEach((monto, i) => { total.centavos[i] += monto; });
  }
  const cierre = tabla.addRow(valores(total));
  cierre.font = { bold: true, color: { argb: "FF0D5482" } };
  cierre.commit();
  tabla.commit();
}

// Informe de consulta. Nunca incluye datos bancarios ni cambia estados de Tesorería.
async function escribirExcelCoseguro(salida, solicitudes, estadosAutorizados, liquidado) {
  const libro = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: salida, useStyles: true });
  const porEstado = new Map();
  const porCuenta = new Map();
  const montos = (fila) => {
    const bruto = dinero(fila.importe);
    const otra = dinero(fila.importe_otra_cobertura);
    const neto = bruto - otra;
    const autorizado = estadosAutorizados.includes(fila.estado_id) ? dinero(fila.importe_autorizado) : 0;
    return [bruto, otra, neto, autorizado, fila.estado_id === liquidado ? (fila.importe_autorizado == null ? neto : autorizado) : 0];
  };
  const cuenta = (fila) => [fila.cic_codigo || fila.imputacion_codigo || "Sin imputar", fila.imputacion || "", fila.imputacion_detalle || ""];
  for (const fila of solicitudes) {
    const importes = montos(fila);
    agrupar(porEstado, [fila.estado], importes);
    agrupar(porCuenta, cuenta(fila), importes);
  }
  resumen(libro, "Estado actual", [["Estado actual", 44]], porEstado);
  resumen(libro, "Imputaciones", [["C.I.C.", 18], ["Imputación", 42], ["Detalle", 36]], porCuenta);
  const detalle = hoja(libro, "Solicitudes", [
    ["Solicitud", 15], ["Estado actual", 40], ["Fecha de solicitud", 23, FECHA], ["Departamental", 26],
    ["Afiliado", 36], ["DNI", 16, "@"], ["Tipo de reintegro", 30], ["Conceptos", 40],
    ["Fecha del comprobante", 27, FECHA], ["Comprobante", 22, "@"],
    ["Total comprobante", 23, PESOS], ["Otra cobertura", 22, PESOS], ["Neto solicitado", 22, PESOS],
    ["Autorizado AJB", 22, PESOS], ["Liquidado", 22, PESOS], ["C.I.C.", 17, "@"], ["Imputación", 40],
    ["Detalle", 36], ["Sesiones", 14], ["Fecha de pago", 21, FECHA],
  ], solicitudes.length);
  for (const fila of solicitudes) {
    const importes = montos(fila).map((n) => n / 100);
    if (!estadosAutorizados.includes(fila.estado_id) || fila.importe_autorizado == null) importes[3] = null;
    if (fila.estado_id !== liquidado) importes[4] = null;
    detalle.addRow([
      fila.id, fila.estado, fecha(fila.fecha_creacion), fila.departamental_nombre,
      [fila.afiliado_apellido, fila.afiliado_nombre].filter(Boolean).join(", "), String(fila.afiliado_documento ?? ""),
      fila.tipo_reintegro, fila.conceptos?.map((c) => c.nombre).join(", ") || fila.concepto,
      fecha(fila.fecha_comprobante), [fila.comprobante_pto_venta, fila.comprobante_numero].filter((v) => v != null).join("-"),
      ...importes, ...cuenta(fila), fila.cantidad_sesiones, fecha(fila.fecha_pago),
    ]).commit();
  }
  detalle.commit();
  await libro.commit();
}

module.exports = { escribirExcelCoseguro };
