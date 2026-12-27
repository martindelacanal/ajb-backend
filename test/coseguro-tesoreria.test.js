"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const ExcelJS = require("exceljs");
const { prepararTesoreria } = require("../api/services/coseguro-tesoreria");
const { generarExcel, generarCsvAfiliados } = require("../api/services/coseguro-archivos-tesoreria");
const { generarPdfEmpleados } = require("../api/services/coseguro-pdf-empleados");

const solicitud = (id, legajo, extra) => ({
  id, estado_id: 7, afiliado_legajo: legajo, afiliado_apellido: "Gómez", afiliado_nombre: "María",
  emisor_nombre: "Farmacia", emisor_cuit: "00123456789", fecha_comprobante_civil: "2026-12-11",
  comprobante_pto_venta: "13", comprobante_numero: "185", fecha_aprobacion_central_civil: "2026-12-27",
  importe: "211.34", importe_autorizado: "108.05", cbu: "0140999861000000123452",
  tipo_reintegro: "MEDICAMENTOS AMBULATORIOS", cic_codigo: "631.403", ...extra,
});

test("separa una sola vez por legajo del titular, concepto y catálogo; la odontología de afiliados sigue en afiliados", () => {
  const filas = [
    solicitud(1, " 10000 ", { concepto: "Préstamo odontológico" }),
    solicitud(2, "9999"), solicitud(3, "93", { concepto: "Odontológico" }),
    solicitud(4, "0012", { concepto: "PRESTAMO ODONTOLOGICO" }),
    solicitud(5, "123", { tipo_grupo_codigo: "631.500" }),
    solicitud(6, "81", { tipo_cic_codigo: "631.504" }),
    solicitud(7, "5", { conceptos: [{ nombre: "Consulta" }, { nombre: "Odontología" }] }),
    solicitud(8, "92", { categoria_codigo: "631.500", tipo_cic_codigo: "631.403" }),
    solicitud(9, "123456789", { cic_codigo: "631502" }),
    solicitud(10, "03", { cic_codigo: "631.501" }),
    solicitud(11, "45", { categoria_codigo: "631.500", cbu: null }),
    solicitud(12, "92", { estado_id: 10 }),
  ];
  const { grupos, resumen } = prepararTesoreria(filas, 7);
  assert.deepEqual(grupos.map((g) => g.filas.map((f) => f.id)), [[1, 9], [8, 12, 2], [10, 7, 4, 11, 6, 3, 5]]);
  assert.deepEqual(resumen.grupos.map((g) => g.ids_exportables), [[1, 9], [8, 2], [10, 7, 4, 11, 6, 3, 5]]);
  assert.equal(resumen.grupos.reduce((total, g) => total + g.centavos, 0), filas.length * 10805);
  assert.deepEqual(resumen.revisar, []);
  assert.equal(JSON.stringify(resumen).includes(filas[0].cbu), false);
  assert.deepEqual(prepararTesoreria(filas.reverse(), 7).resumen, resumen);
});

test("identifica legajos, montos y CBU por corregir sin asignarlos a otro grupo ni sumar el importe bruto", () => {
  const { resumen } = prepararTesoreria([
    solicitud(1, ""), solicitud(2, "0000"), solicitud(3, "AB12"), solicitud(4, null),
    solicitud(5, "123456", { cbu: null }), solicitud(6, "123456", { cbu: "0140999861000000123459" }),
    solicitud(7, "852", { importe_autorizado: null }), solicitud(8, "933", { estado_id: 4 }),
  ], 7);
  assert.equal(resumen.revisar.length, 8);
  assert.match(resumen.revisar[2].motivos[0], /Legajo/);
  assert.match(resumen.revisar[5].motivos[0], /CBU/);
  assert.match(resumen.revisar[6].motivos[0], /autorizado/);
  assert.ok(resumen.grupos.every((g) => !g.cantidad && !g.centavos && !g.ids_exportables.length));
});

test("el monto autorizado en cero es distinto de una autorización ausente", () => {
  const { grupos, resumen } = prepararTesoreria([solicitud(1, "12345", { importe_autorizado: "0.00" })], 7);
  assert.equal(grupos[0].filas.length, 1);
  assert.equal(grupos[0].centavos, 0);
  assert.equal(resumen.revisar.length, 0);
  assert.match(generarCsvAfiliados(grupos[0].filas).toString("latin1"), /;0\.00;46383;/);
});

test("el Excel conserva las 15 columnas, fechas, texto literal, familiares y un total autorizado filtrable", async () => {
  const [lote] = prepararTesoreria([
    solicitud(2, "070123", { integrante: 2, familiar_apellido: "Pérez", familiar_nombre: "Ana", importe_autorizado: "35.99",
      conceptos: [{ nombre: "Consulta" }, { nombre: "Laboratorio" }], emisor_nombre: "=1+1" }),
    solicitud(1, "070123", { comprobante_pto_venta: null, comprobante_numero: "0012" }),
  ], 7).grupos;
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(await generarExcel(lote));
  const [hoja, csv] = libro.worksheets;
  assert.deepEqual(hoja.getRow(3).values.slice(1), [
    "ID", "Legajo", "Titular", "Fecha de Factura", "Nro Factura", "CUIT Factura", "Emisor Factura",
    "Importe", "Concepto", "Integrante", "Solicitante", "Monto Autorizado", "Fecha Autorizacion", "Imputacion", "CBU",
  ]);
  assert.equal(hoja.getCell("E4").value, "0012");
  assert.equal(hoja.getCell("J4").value, null);
  assert.equal(hoja.getCell("I4").value, "Medicamentos ambulatorios");
  assert.equal(hoja.getCell("G5").type, ExcelJS.ValueType.String);
  assert.deepEqual(hoja.getRow(5).values.slice(1), [
    2, "070123", "Gómez María", new Date("2026-12-11"), "0013-00000185", "00123456789", "=1+1",
    211.34, "Consulta, Laboratorio", 2, "Pérez Ana", 35.99, new Date("2026-12-27"), "631403", "CBU0140999861000000123452",
  ]);
  assert.equal(hoja.autoFilter, "A3:O5");
  assert.deepEqual(hoja.getCell("L6").value, { formula: "SUBTOTAL(9,L4:L5)", result: 144.04 });
  assert.equal(csv.name, "Para CSV");
  assert.equal(csv.rowCount, 2);
  assert.equal(csv.columnCount, 14);
  assert.equal(csv.getCell("B1").result, "070123");
  assert.equal(csv.getCell("G2").result, "'=1+1");
  assert.equal(csv.getCell("L2").result, "35.99");
  assert.match(csv.getCell("H1").formula, /FIXED\(Reintegros!H4,2,TRUE\)/);
});

test("el CSV respeta fechas en formato General, dos decimales y texto de Excel en Windows, sin cabecera ni totales", () => {
  const [lote] = prepararTesoreria([solicitud(1, "00123", { concepto: "Consultas", emisor_nombre: '=A1;"B"',
    importe: "1000", importe_autorizado: "900.10" })], 7).grupos;
  const csv = new TextDecoder("windows-1252").decode(generarCsvAfiliados(lote.filas));
  assert.equal(csv, `1;00123;Gómez María;46367;0013-00000185;00123456789;"'=A1;""B""";1000.00;Consultas;;;900.10;46383;631403\r\n`);
});

function textoPdf(pdf) {
  const partes = [];
  for (const bloque of pdf.toString("latin1").matchAll(/\/Length (\d+)\s+\/Filter \/FlateDecode\s*>>\s*stream\r?\n/g)) {
    const inicio = bloque.index + bloque[0].length;
    const texto = zlib.inflateSync(pdf.subarray(inicio, inicio + Number(bloque[1]))).toString("latin1");
    for (const [, hex] of texto.matchAll(/<([a-f\d]+)>/gi)) partes.push(Buffer.from(hex, "hex").toString("latin1"));
  }
  return partes.join("");
}

test("los PDF para carga manual omiten datos bancarios, familiares e importe bruto y subtotalizan por legajo", async () => {
  const [, empleados, dental] = prepararTesoreria([
    solicitud(1, "94", { familiar_nombre: "Familiar", concepto: "Consultas" }),
    solicitud(2, "94", { concepto: "Medicamentos" }),
    solicitud(3, "18", { concepto: "Préstamo odontológico", cic_codigo: "112.101" }),
  ], 7).grupos;
  const general = textoPdf(await generarPdfEmpleados(empleados));
  const odonto = textoPdf(await generarPdfEmpleados(dental));
  for (const texto of [general, odonto]) {
    assert.match(texto, /Gómez María/);
    assert.match(texto, /108,05/);
    assert.doesNotMatch(texto, /0013-00000185|0140999861000000123452|CBU|Familiar|211,34|Integrante/);
  }
  assert.match(general, /Total del legajo 94/);
  assert.match(general, /216,10/);
  assert.doesNotMatch(general, /Imputación|odontológico/);
  assert.match(odonto, /Préstamo odontológico/);
  assert.match(odonto, /112101/);
});
