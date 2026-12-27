"use strict";

const PDFDocument = require("pdfkit");
const { formatearFechaConstancia } = require("./coseguro-constancia");

const AZUL = "#0D5482";
const TINTA = "#12344D";
const MARGEN = 26;
const pesos = (centavos) => (centavos / 100).toLocaleString("es-AR", {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const fecha = (valor) => valor ? formatearFechaConstancia(valor) : "";

function generarPdfEmpleados({ grupo, filas, centavos }) {
  const odontologia = grupo === "odontologia";
  const titulo = odontologia ? "Empleados - Odontología y préstamos odontológicos" : "Empleados - Otras prestaciones";
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, info: { Title: titulo } });
  const partes = [];
  const resultado = new Promise((resolve, reject) => {
    doc.on("data", (parte) => partes.push(parte));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(partes)));
  });
  const ancho = doc.page.width - MARGEN * 2;
  const limite = doc.page.height - 38;
  const columnas = [
    ["Legajo", 48, (f) => f.legajo],
    ["Titular", odontologia ? 127 : 151, (f) => f.titular],
    ["Fecha factura", 70, (f) => fecha(f.fechaFactura)],
    ["CUIT factura", 72, (f) => f.cuit],
    ["Emisor", odontologia ? 115 : 139, (f) => f.emisor],
    ["Concepto", odontologia ? 118 : 140, (f) => f.concepto],
    ["Autorizado ($)", 93, (f) => pesos(f.autorizado), "right"],
    ["Autorización", 76, (f) => fecha(f.fechaAutorizacion)],
    ...(odontologia ? [["Imputación", 70, (f) => f.imputacion]] : []),
  ];
  let pagina = 0;
  let y;
  function cabecera() {
    if (pagina++) doc.addPage();
    doc.fillColor(AZUL).font("Helvetica-Bold").fontSize(10).text("AJB   /   COSEGURO MÉDICO", MARGEN, 23);
    doc.fillColor(TINTA).fontSize(16).text(titulo, MARGEN, 41);
    doc.font("Helvetica").fontSize(9).text("Total autorizado", MARGEN, 23, { align: "right", width: ancho });
    doc.font("Helvetica-Bold").fontSize(16).text("$ " + pesos(centavos), MARGEN, 40, { align: "right", width: ancho });
    doc.fontSize(8.5).fillColor("#48627A").font("Helvetica")
      .text("Carga manual de reintegros", MARGEN, limite + 12)
      .text("Página " + pagina, MARGEN, limite + 12, { align: "right", width: ancho });
    y = 70;
    doc.rect(MARGEN, y, ancho, 24).fill(AZUL);
    let x = MARGEN;
    doc.fillColor("white").font("Helvetica-Bold").fontSize(8.5);
    for (const [nombre, anchoCelda, , align] of columnas) {
      doc.text(nombre, x + 4, y + 8, { width: anchoCelda - 8, align: align || "left" });
      x += anchoCelda;
    }
    y += 24;
  }
  cabecera();
  let subtotal = 0;
  let cantidad = 0;
  filas.forEach((fila, indice) => {
    const ultima = filas[indice + 1]?.legajo !== fila.legajo;
    subtotal += fila.autorizado;
    cantidad++;
    const conSubtotal = ultima && cantidad > 1;
    const celdas = columnas.map(([, anchoCelda, leer, align]) => ({
      valor: leer(fila), opciones: { width: anchoCelda - 8, align: align || "left" },
    }));
    doc.font("Helvetica").fontSize(9);
    const alto = 12 + Math.max(...celdas.map(({ valor, opciones }) => doc.heightOfString(valor, opciones)));
    if (y + alto + (conSubtotal ? 20 : 0) > limite) cabecera();
    if (indice % 2) doc.rect(MARGEN, y, ancho, alto).fill("#F4FAFE");
    let x = MARGEN;
    doc.font("Helvetica").fontSize(9).fillColor(TINTA);
    celdas.forEach(({ valor, opciones }, i) => {
      doc.text(valor, x + 4, y + 6, opciones);
      x += columnas[i][1];
    });
    y += alto;
    if (conSubtotal) {
      doc.rect(MARGEN, y, ancho, 20).fill("#E2F1FA");
      doc.font("Helvetica-Bold").fillColor(AZUL)
        .text("Total del legajo " + fila.legajo, MARGEN + 4, y + 6)
        .text("$ " + pesos(subtotal), MARGEN, y + 6, { width: ancho - 6, align: "right" });
      y += 20;
    }
    if (ultima) { subtotal = 0; cantidad = 0; }
  });
  doc.end();
  return resultado;
}

module.exports = { generarPdfEmpleados };
