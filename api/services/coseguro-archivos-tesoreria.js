"use strict";

const archiver = require("archiver");
const ExcelJS = require("exceljs");
const { centavosADecimal, fechaCivilAIndice } = require("./valores-dominio");
const { generarPdfEmpleados } = require("./coseguro-pdf-empleados");

const COLUMNAS = [
  ["ID", 14], ["Legajo", 16, "@"], ["Titular", 36], ["Fecha de Factura", 22, "dd/mm/yyyy"],
  ["Nro Factura", 23, "@"], ["CUIT Factura", 19, "@"], ["Emisor Factura", 37],
  ["Importe", 20, "#,##0.00"], ["Concepto", 43], ["Integrante", 16], ["Solicitante", 36],
  ["Monto Autorizado", 25, "#,##0.00"], ["Fecha Autorizacion", 25, "dd/mm/yyyy"],
  ["Imputacion", 21, "@"], ["CBU", 33, "@"],
];
const TITULOS = {
  afiliados: "Afiliados", empleados: "Empleados", odontologia: "Empleados - Odontología",
};

function fechaExcel(fecha) {
  return fecha ? fechaCivilAIndice(fecha) - fechaCivilAIndice("1899-12-30") : null;
}

function valores(fila) {
  return [
    fila.id, fila.legajo, fila.titular, fechaExcel(fila.fechaFactura), fila.factura, fila.cuit, fila.emisor,
    fila.importe === null ? null : fila.importe / 100, fila.concepto, fila.integrante, fila.solicitante,
    fila.autorizado / 100, fechaExcel(fila.fechaAutorizacion), fila.imputacion, fila.cbu ? "CBU" + fila.cbu : "",
  ];
}

async function generarExcel({ grupo, filas, centavos }) {
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet("Reintegros", {
    views: [{ state: "frozen", ySplit: 3, xSplit: 3, showGridLines: false }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:3" },
  });
  hoja.columns = COLUMNAS.map(([, width, numFmt]) => ({ width, style: numFmt ? { numFmt } : {} }));
  hoja.mergeCells("A1:F1");
  const titulo = hoja.getCell("A1");
  titulo.value = "AJB - Solicitudes de reintegro - " + TITULOS[grupo];
  titulo.font = { bold: true, size: 14, color: { argb: "FF0D5482" } };
  hoja.getRow(1).height = 26;
  const cabecera = hoja.getRow(3);
  cabecera.values = COLUMNAS.map(([nombre]) => nombre);
  cabecera.height = 24;
  cabecera.eachCell((celda) => {
    celda.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0D5482" } };
    celda.font = { bold: true, color: { argb: "FFFFFFFF" } };
    celda.alignment = { vertical: "middle", horizontal: "center" };
  });
  for (const fila of filas) {
    const registro = hoja.addRow(valores(fila));
    for (const indice of [3, 7, 9, 11]) {
      const celda = registro.getCell(indice);
      celda.alignment = { wrapText: true, vertical: "middle" };
    }
  }
  const fin = filas.length + 3;
  hoja.autoFilter = "A3:O" + fin;
  const total = hoja.getRow(fin + 1);
  total.getCell(11).value = "Total autorizado";
  total.getCell(12).value = { formula: `SUBTOTAL(9,L4:L${fin})`, result: centavos / 100 };
  total.font = { bold: true, color: { argb: "FF0D5482" } };
  total.height = 20;
  if (grupo === "afiliados") agregarHojaCsv(libro, filas);
  return libro.xlsx.writeBuffer();
}

// Para guardar como CSV desde Excel aun cuando Windows usa coma decimal.
// Los importes de la primera hoja siguen siendo números que se pueden sumar.
function agregarHojaCsv(libro, filas) {
  const hoja = libro.addWorksheet("Para CSV");
  hoja.columns = COLUMNAS.slice(0, 14).map(([, width]) => ({ width }));
  filas.forEach((fila, indice) => {
    const campos = valoresCsv(fila);
    hoja.addRow(campos.map((resultado, i) => {
      const ref = "Reintegros!" + String.fromCharCode(65 + i) + (indice + 4);
      let valor = i === 7 || i === 11 ? `SUBSTITUTE(FIXED(${ref},2,TRUE),",",".")` : ref;
      if (esFormulaCsv(resultado)) { valor = `"'"&${ref}`; resultado = "'" + resultado; }
      return { formula: `IF(${ref}="","",${valor})`, result: resultado ?? "" };
    }));
  });
}

function esFormulaCsv(valor) {
  return typeof valor === "string" && /^\s*[=+@-]/.test(valor);
}

function campoCsv(valor) {
  // Forzar texto literal incluso si un nombre ingresado comienza como una fórmula.
  let cadena = String(valor ?? "").replace(/[\r\n\t]/g, " ");
  if (esFormulaCsv(cadena)) cadena = "'" + cadena;
  return /[;"]/.test(cadena) ? '"' + cadena.replace(/"/g, '""') + '"' : cadena;
}

function valoresCsv(fila) {
  const campos = valores(fila).slice(0, 14);
  campos[7] = centavosADecimal(fila.importe);
  campos[11] = centavosADecimal(fila.autorizado);
  return campos;
}

function generarCsvAfiliados(filas) {
  // En el archivo de intercambio las fechas son números de Excel y los importes
  // llevan punto. No añadir encabezados, CBU ni filas de totales al lote de pagos.
  const lineas = filas.map((fila) => valoresCsv(fila).map(campoCsv).join(";"));
  // Igual que «Guardar como CSV» en Excel para Windows en español.
  const alfabeto = new TextDecoder("windows-1252").decode(Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
  const csv = (lineas.join("\r\n") + "\r\n").normalize("NFC");
  return Buffer.from(csv.replace(/[^\x00-\x7F]/gu, (letra) => {
    const codigo = alfabeto.indexOf(letra);
    return codigo < 0 ? "?" : String.fromCharCode(codigo);
  }), "latin1");
}

async function generarArchivo(datos, formato) {
  if (formato === "xlsx") return generarExcel(datos);
  return datos.grupo === "afiliados" ? generarCsvAfiliados(datos.filas) : generarPdfEmpleados(datos);
}

function extension(grupo, formato) {
  return formato === "xlsx" ? "xlsx" : grupo === "afiliados" ? "csv" : "pdf";
}

async function enviarArchivos(res, grupos, formato, fecha, comprimir) {
  const nombre = (grupo) => `reintegros_${grupo}_${fecha}.${extension(grupo, formato)}`;
  if (!comprimir) {
    const archivo = await generarArchivo(grupos[0], formato);
    res.attachment(nombre(grupos[0].grupo));
    if (extension(grupos[0].grupo, formato) === "csv") res.set("Content-Type", "text/csv; charset=windows-1252");
    res.send(archivo);
    return;
  }
  const zip = archiver("zip", { zlib: { level: 6 } });
  res.attachment(`reintegros_${formato}_${fecha}.zip`);
  zip.on("error", (error) => res.destroy(error));
  res.on("close", () => { if (!res.writableFinished) zip.abort(); });
  zip.pipe(res);
  for (const datos of grupos) {
    if (res.destroyed) return;
    zip.append(await generarArchivo(datos, formato), { name: nombre(datos.grupo) });
  }
  await zip.finalize();
}

module.exports = { enviarArchivos, generarExcel, generarCsvAfiliados };
