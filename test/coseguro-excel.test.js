const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const ExcelJS = require("exceljs");
const { escribirExcelCoseguro } = require("../api/services/coseguro-excel");

async function exportar(filas) {
  const salida = new PassThrough();
  const partes = [];
  salida.on("data", (bloque) => partes.push(bloque));
  await escribirExcelCoseguro(salida, filas, [7, 8, 9, 10], 10);
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(Buffer.concat(partes));
  return libro;
}

test("Excel del tablero separa los estados, descuenta centavos y omite los borradores y el CBU", async () => {
  const comun = {
    fecha_comprobante: "2026-12-11", afiliado_documento: "00123456", tipo_reintegro: "=1+1",
    cbu: "0000000000000000000000", imputacion_codigo: "631.602", importe: "100.10",
    importe_otra_cobertura: "30.01", importe_autorizado: "50.20",
  };
  const libro = await exportar([
    { ...comun, id: 1, estado_id: 4, estado: "En revisión" },
    { ...comun, id: 2, estado_id: 7, estado: "Aprobado" },
    { ...comun, id: 3, estado_id: 8, estado: "Exportado" },
    { ...comun, id: 4, estado_id: 10, estado: "Liquidado", cic_codigo: "631.609" },
  ]);
  const [estados, cuentas, detalle] = libro.worksheets;
  assert.equal(estados.rowCount, 6);
  assert.deepEqual(estados.getRow(6).values.slice(1), ["Total", 4, 400.40, 120.04, 280.36, 150.60, 50.20]);
  assert.equal(cuentas.getCell("A2").value, "631.602");
  assert.equal(cuentas.getCell("D2").value, 3);
  assert.equal(detalle.rowCount, 5);
  assert.ok(detalle.autoFilter);
  assert.equal(detalle.getCell("F2").value, "00123456");
  assert.equal(detalle.getCell("G2").type, ExcelJS.ValueType.String);
  assert.equal(detalle.getCell("I2").value.toISOString().slice(0, 10), "2026-12-11");
  assert.equal(detalle.getCell("M2").value, 70.09);
  assert.equal(detalle.getCell("N2").value, null);
  assert.equal(detalle.getCell("N3").value, 50.20);
  assert.equal(detalle.getCell("O5").value, 50.20);
  assert.ok(!JSON.stringify(detalle.getSheetValues()).includes(comun.cbu));
});

test("un filtro vacío devuelve las hojas con encabezados y totales en cero", async () => {
  const libro = await exportar([]);
  assert.equal(libro.getWorksheet("Solicitudes").rowCount, 1);
  assert.equal(libro.getWorksheet("Estado actual").getCell("B2").value, 0);
});
