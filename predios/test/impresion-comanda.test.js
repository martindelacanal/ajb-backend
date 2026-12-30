"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function impresora({ lenta = false } = {}) {
  const trabajos = [];
  let documento;
  class Nodo {
    constructor(nombre) { this.nombre = nombre; this.hijos = []; }
    appendChild(n) { this.hijos.push(n); return n; }
    remove() {}
    cloneNode(profundo) { const n = new Nodo(this.nombre); n.textContent = this.textContent; if (profundo) n.hijos = this.hijos.map(h => h instanceof Nodo ? h.cloneNode(true) : h); return n; }
  }
  function h(nombre, attrs, ...hijos) {
    const n = new Nodo(nombre);
    if (attrs instanceof Nodo || typeof attrs !== "object" || Array.isArray(attrs)) { hijos.unshift(attrs); attrs = {}; }
    for (const x of hijos.flat(Infinity)) if (x !== null && x !== undefined) n.appendChild(x);
    if (nombre === "iframe") {
      const doc = { open() {}, write() {}, close() {}, head: new Nodo("head"), body: new Nodo("body"), createElement: nombre => new Nodo(nombre), importNode: x => x.cloneNode(true) };
      n.contentWindow = { document: doc, focus() { documento.activeElement = n; }, print() { trabajos.push(doc); if (!lenta) n.contentWindow.onafterprint(); } };
      n.blur = () => { documento.activeElement = documento.body; };
    }
    return n;
  }
  documento = { body: new Nodo("body") };
  const P = { h, f: { numero: String, pesos: n => "$ " + Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2 }), fecha: () => "05/11/2026", hora: () => "16:00" } };
  P.f.fechaHora = () => "05/11/2026 16:00";
  P.f.cantidad = (n, unidad) => unidad === "KG" ? n.toFixed(3).replace(".", ",") + " kg" : String(n);
  const contexto = vm.createContext({
    window: { P, focus() {}, print() { throw new Error("No debe abrir un segundo diálogo"); } }, document: documento,
    setTimeout: fn => queueMicrotask(fn),
  });
  for (const archivo of ["impresion.js", "ticketera.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js", archivo), "utf8"), contexto);
  }
  return { P, trabajos, documento };
}
function texto(n) { return typeof n === "object" ? (n.textContent || "") + (n.hijos || []).map(texto).join(" ") : String(n); }
const ticket = {
  venta: { id: 42, fecha: "2026-11-05 16:00:00", boca: "Comedor", caja: "Caja 1", usuario_nombre: "Cajera", total: 2000, forma_pago: "QR", estado: "CONFIRMADA" },
  empresa: { nombre_predio: "Camping" }, ancho: 80,
  items: [{ descripcion: "Milanesa con guarnición", cantidad: 1, precio_unitario: 2000, subtotal: 2000 }],
};

test("comanda imprime cliente y preparación completos en un único trabajo", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, imprimir_comanda: true });
  assert.equal(s.trabajos.length, 1);
  const contenido = texto(s.trabajos[0].body);
  assert.match(contenido, /CLIENTE/);
  assert.match(contenido, /COMANDA - PREPARACION/);
  assert.equal(contenido.split("MILANESA CON GUARNICION").length - 1, 2);
  assert.equal(contenido.split("TICKET NRO: 000042").length - 1, 2);
  assert.match(texto(s.trabajos[0].head), /page-break-before: always/);
});

for (const ancho of [58, 80]) {
  test("cliente, talón y comanda conservan espacio de corte aunque se omitan líneas vacías en " + ancho + " mm", async () => {
    const s = impresora();
    await s.P.imprimirTicket({ ...ticket, ancho, imprimir_comanda: true });
    await s.P.imprimirTicket({ ...ticket, ancho, orden_compra: true, venta: { ...ticket.venta, forma_pago: "ORDEN_COMPRA" } },
      { comanda: true, reimpresion: true });
    assert.equal(s.trabajos.length, 2);
    for (const doc of s.trabajos) {
      assert.match(texto(doc.head), /\/4mm .*white-space: pre/);
      const copias = partes(doc);
      assert.equal(copias.length, doc === s.trabajos[0] ? 2 : 3);
      assert.match(copias.at(-1), /COMANDA - PREPARACION/);
      verificarPapel(copias, ancho === 58 ? 32 : 40);
      const rollo = copias.join("\n").split("\n").filter(linea => linea.trim()).join("\n");
      assert.match(rollo, /^AJB-GESTION/);
      const cortes = rollo.split(/\n(?:- )+-\n?/);
      assert.equal(cortes.length, copias.length + 1);
      assert.equal(cortes.pop(), "");
      for (const [i, parte] of cortes.entries()) {
        if (i > 0) assert.match(parte, /^(?:\.\n){5}AJB-GESTION/);
        assert.match(parte, /(?:\n\.){8}$/);
      }
    }
  });
}

test("con comanda apagada imprime una sola copia del ticket", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, venta: { ...ticket.venta, codigo_pago: "0001" }, imprimir_comanda: false });
  assert.equal(s.trabajos.length, 1);
  const contenido = texto(s.trabajos[0].body);
  assert.match(contenido, /^AJB-GESTION/);
  assert.doesNotMatch(contenido, /COMANDA/);
  assert.match(contenido, /CODIGO DE PAGO: 0001/);
  assert.equal(contenido.split("MILANESA CON GUARNICION").length - 1, 1);
});

function partes(doc) { return doc.body.hijos[0].hijos.map(texto); }

test("la liquidación por QR identifica el pago y reserva la autorización para haberes", async () => {
  const s = impresora();
  s.P.f.pct = n => n + " %";
  const liquidacion = { id: 14, forma_pago: "QR", estado: "PAGADA", total_consumos: 12000, total: 10800,
    porcentaje_descuento: 10, cuotas: 1, valor_cuota: 10800 };
  await s.P.imprimirLiquidacion({ liquidacion });
  const qr = texto(s.trabajos[0].body);
  assert.match(qr, /PAGADA.*Detalle de consumos.*Descuento \(10 %\).*10\.800,00.*Forma de pago QR/);
  assert.doesNotMatch(qr, /haberes|Autorización de descuento|Cuotas/i);
  await s.P.imprimirLiquidacion({ liquidacion: { ...liquidacion, forma_pago: "DESCUENTO_HABERES",
    estado: "PENDIENTE", cuotas: 3, valor_cuota: 3600 } });
  const planilla = texto(s.trabajos[1].body);
  assert.match(planilla, /PENDIENTE DE PAGO.*Forma de pago Descuento de haberes.*Cuotas 3 de.*Autorización de descuento/);
});

const recepcion = {
  ...ticket, recepcion: true, ancho: 58,
  venta: { ...ticket.venta, boca: "Recepción", observaciones: "Parcela 12", total: 6500, forma_pago: "MIXTO", importe_haberes: 4500, recibido: 3000, vuelto: 1000 },
  pagos: [{ forma: "EFECTIVO", importe: 2000 }, { forma: "DESCUENTO", importe: 4500 }],
  afiliado: { id: 17, nombre: "Pérez, Ana", dni: "32111222", legajo: "10", departamental: "Mar del Plata", disponible: null },
  empresa: { nombre_predio: "Camping Miramar", texto_autorizacion: "Autorizo el descuento de cuatro mil quinientos pesos." },
  items: [
    { descripcion: "Silla", cantidad: 4, unidades: 2, dias: 2, unidad: "DIA", precio_unitario: 1000, subtotal: 4000 },
    { descripcion: "Carbón", cantidad: 1.25, unidad: "KG", precio_unitario: 2000, subtotal: 2500 },
  ],
};

test("Descuento Turismo se indica en ambos ejemplares sin pedir autorización de haberes", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...recepcion, venta: { ...recepcion.venta, importe_haberes: null },
    pagos: [{ forma: "DESCUENTO_TURISMO", importe: 4500 }, { forma: "EFECTIVO", importe: 2000 }] });
  const copias = partes(s.trabajos[0]);
  assert.equal(copias.length, 2);
  for (const copia of copias) {
    assert.match(copia, /Descuento Turismo \$ 4\.?500,00 · Efectivo \$ 2\.?000,00/);
    assert.doesNotMatch(copia, /Autorizo|Descuento por planilla|DESCUENTO_TURISMO/);
  }
});

test("cliente, comanda y copias de Recepción imprimen el correlativo de la boca, aun al reimprimir", async () => {
  for (const datos of [ticket, { ...ticket, ancho: 58 }, recepcion, { ...recepcion, papel_recepcion: "A4" }]) {
    const s = impresora();
    await s.P.imprimirTicket({ ...datos, venta: { ...datos.venta, numero_ticket: 7 } }, { comanda: true, reimpresion: true });
    const copias = partes(s.trabajos[0]).filter(c => c.trim());
    assert.equal(copias.length, datos.recepcion ? 3 : 2);
    for (const copia of copias) {
      assert.match(copia, datos.recepcion ? /Ticket N° 000007/ : /TICKET NRO: 000007/);
      assert.match(copia, datos.recepcion ? /Recepción/ : /COMEDOR/);
      assert.doesNotMatch(copia, /000042/);
    }
  }
});

test("Recepción imprime en un solo trabajo el original para Recepción y el duplicado para la persona en dos A5 por defecto", async () => {
  const s = impresora();
  await s.P.imprimirTicket(recepcion);
  assert.equal(s.trabajos.length, 1);
  const doc = s.trabajos[0];
  assert.match(texto(doc.head), /size: A5 portrait/);
  assert.match(texto(doc.head), /\.copia \+ \.copia.*break-before: page/);
  const copias = partes(doc);
  assert.equal(copias.length, 2);
  assert.match(copias[0], /ORIGINAL para Recepción/);
  assert.match(copias[1], /DUPLICADO para la persona/);
  for (const copia of copias) {
    assert.match(copia, /Ticket N° 000042/);
    assert.match(copia, /Pérez, Ana · DNI 32\.111\.222 · Legajo 10 · Mar del Plata/);
    assert.match(copia, /Silla 2 × 2 días \$ 1\.?000,00\/día/);
    assert.match(copia, /Carbón 1,250 kg \$ 2\.?000,00\/kg/);
    assert.match(copia, /Total \$ 6\.?500,00/);
    assert.match(copia, /Efectivo \$ 2\.?000,00 · Descuento por planilla \$ 4\.?500,00/);
    assert.doesNotMatch(copia, /Recibido|Vuelto/);
    assert.match(copia, /Parcela 12/);
    assert.equal(copia.match(/Descuento por planilla/g).length, 1);
    assert.doesNotMatch(copia, /Orden de compra|Saldo disponible|Autorizo|Firma|Aclaración/);
  }
});

test("el original y el duplicado de Recepción detallan los dos acampes del mismo ticket", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...recepcion,
    venta: { ...recepcion.venta, forma_pago: "EFECTIVO", total: 88200, importe_haberes: null },
    pagos: [{ forma: "EFECTIVO", importe: 88200 }],
    items: [4, 10].map(dias => ({ descripcion: "Acampe afiliado", cantidad: dias, unidades: 1, dias,
      unidad: "DIA", precio_unitario: 6300, subtotal: dias * 6300 })),
  });
  const copias = partes(s.trabajos[0]);
  assert.equal(copias.length, 2);
  for (const copia of copias) {
    assert.match(copia, /Acampe afiliado 1 × 4 días .*25\.200,00 Acampe afiliado 1 × 10 días .*63\.000,00/);
    assert.match(copia, /Total \$ 88\.200,00/);
  }
});

test("Recepción reimprime el descuento por planilla como un medio de pago, sin formulario ni firma", async () => {
  const venta = { ...recepcion.venta, forma_pago: "DESCUENTO", importe_haberes: 6500, recibido: null, vuelto: null };
  for (const [dni, legajo, identificacion] of [["32111222", null, "DNI 32.111.222"], [null, "M-313", "Legajo M-313"]]) {
    const s = impresora();
    const afiliado = { id: null, nombre: "Luz Prado", dni, legajo, departamental: null, disponible: null };
    await s.P.imprimirTicket({ ...recepcion, afiliado, venta, pagos: [{ forma: "DESCUENTO", importe: 6500 }] }, { reimpresion: true });
    const copias = partes(s.trabajos[0]);
    assert.equal(copias.length, 2);
    for (const copia of copias) {
      assert.ok(copia.includes("Luz Prado · " + identificacion));
      assert.doesNotMatch(copia, dni ? /Legajo/ : /DNI/);
      assert.match(copia, /Total \$ 6\.?500,00/);
      assert.match(copia, /REIMPRESIÓN/);
      assert.match(copia, /Pago ·\s+Descuento por planilla/);
      assert.equal(copia.match(/Descuento por planilla/g).length, 1);
      assert.doesNotMatch(copia, /Autorizo|Firma|Aclaración|Saldo disponible|Efectivo|undefined|null/);
    }
  }
});

test("Recepción en A4 separa las copias con un corte y reimprime el DNI manual sin requerir afiliación", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, recepcion: true, papel_recepcion: "A4",
    venta: { ...ticket.venta, boca: "Recepción", codigo_pago: "0001" }, afiliado: { dni: "32333444" },
  }, { reimpresion: true });
  assert.equal(s.trabajos.length, 1);
  const doc = s.trabajos[0];
  assert.match(texto(doc.head), /size: A4 portrait/);
  assert.match(texto(doc.head), /break-inside: avoid/);
  assert.deepEqual(doc.body.hijos[0].hijos.map(n => n.nombre), ["div.copia", "div.corte", "div.copia"]);
  const [original, , duplicado] = partes(doc);
  assert.match(original, /ORIGINAL para Recepción/);
  assert.match(duplicado, /DUPLICADO para la persona/);
  for (const copia of [original, duplicado]) {
    assert.match(copia, /REIMPRESIÓN/);
    assert.match(copia, /DNI 32\.333\.444/);
    assert.match(copia, /Pago ·\s+QR/);
    assert.doesNotMatch(copia, /Código de pago|0001/);
    assert.doesNotMatch(copia, /Saldo disponible|Firma|Legajo|undefined/);
  }
});

test("Recepción conserva la comanda aparte y una anulación nunca vuelve a autorizar el descuento", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...recepcion, papel_recepcion: "A5", imprimir_comanda: true });
  const [original, duplicado, comanda] = partes(s.trabajos[0]);
  assert.match(original, /ORIGINAL/);
  assert.match(duplicado, /DUPLICADO/);
  assert.match(comanda, /COMANDA · Preparación/);
  assert.doesNotMatch(comanda, /Pérez|DNI|Legajo|Saldo disponible|Autorizo|Firma/);
  await s.P.imprimirTicket({ ...recepcion, reimpresion: true, venta: { ...recepcion.venta, estado: "ANULADA" } });
  for (const copia of partes(s.trabajos[1])) {
    assert.match(copia, /VENTA ANULADA/);
    assert.doesNotMatch(copia, /Autorizo|Firma|Saldo disponible/);
  }
});

function verificarPapel(partes, columnas, cierre = false) {
  for (const copia of partes) {
    assert.doesNotMatch(copia, /[^\x20-\x7e\n]|[a-z]/);
    for (const renglon of copia.split("\n")) assert.ok(renglon.length <= columnas, renglon);
    assert.ok(copia.includes("-".repeat(columnas)));
    const fin = cierre ? "\n".repeat(7) + "-" + " ".repeat(columnas - 2) + "-"
      : "\n.".repeat(8) + "\n" + "- ".repeat(columnas / 2).trimEnd();
    assert.ok(copia.endsWith(fin));
  }
}

test("el rollo de 76 mm conserva las 40 columnas de venta y cierre dentro del ancho imprimible", async () => {
  for (const ancho of [58, 80]) {
    const s = impresora();
    await s.P.imprimirTicket({ ...ticket, ancho, imprimir_comanda: true });
    await s.P.imprimirCierre({ ancho, empresa: ticket.empresa, cierre: {
      id: 1, boca: "Proveeduría", caja: "Caja 1", tipo: "DEFINITIVO", estado: "CERRADO", fecha: ticket.venta.fecha,
      efectivo_contado: 2000, queda_en_caja: 0, retiro: 2000
    } });
    for (const doc of s.trabajos) {
      const estilo = texto(doc.head);
      verificarPapel(partes(doc), ancho === 58 ? 32 : 40, doc === s.trabajos[1]);
      if (ancho === 58) {
        assert.match(estilo, /width: 48mm/);
        assert.doesNotMatch(estilo, /@media print/);
        continue;
      }
      assert.match(estilo, /width: 72mm/);
      const regla = estilo.match(/@media print and \(min-width: 75mm\) and \(max-width: 77mm\)\s*\{\s*pre\s*\{([^}]+)\}/);
      assert.ok(regla, "la adaptación solo se activa en papel de 76 mm o 3 pulgadas");
      assert.match(regla[1], /bold/);
      const anchoTexto = Number(regla[1].match(/width: ([\d.]+)mm/)[1]);
      const paso = Number(regla[1].match(/letter-spacing: calc\(([\d.]+)mm - 1ch\)/)[1]);
      assert.ok(40 * paso <= anchoTexto && anchoTexto <= 63.34);
    }
  }
});

for (const ancho of [58, 80]) {
  test("detalle, columnas y avance de corte en papel de " + ancho + " mm", async () => {
    const s = impresora();
    await s.P.imprimirTicket({ ...ticket, ancho, venta: { ...ticket.venta, forma_pago: "EFECTIVO", recibido: 10000, vuelto: 1600, total: 8400 },
      empresa: { nombre_predio: "Camping Miramar", razon_social: "Asociación Judicial Bonaerense", leyenda: "¡Gracias por tu visita!" },
      items: [{ descripcion: "Champú clásico niño × ½ l.", cantidad: 4, precio_unitario: 2100, subtotal: 8400 }],
    });
    const copias = partes(s.trabajos[0]);
    verificarPapel(copias, ancho === 58 ? 32 : 40);
    assert.equal(copias.length, 1);
    assert.match(copias[0], /FECHA: 05\/11\/2026 +HORA: 16:00/);
    assert.match(copias[0], /CHAMPU CLASICO NINO X 1\/2 L\.\n4 +2\.?100,00 +8\.?400,00/);
    assert.match(copias[0], /VUELTO +\$ 1\.?600,00/);
    assert.doesNotMatch(copias[0], /FIRMA|TALON/);
  });
}

test("la orden de compra de Comedor imprime comprobante y talón con el disponible, y mantiene la comanda sin datos personales", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, ancho: 58, imprimir_comanda: true, orden_compra: true,
    venta: { ...ticket.venta, forma_pago: "ORDEN_COMPRA" },
    empresa: { ...ticket.empresa, texto_autorizacion: "Autorizo la retención de dos mil pesos." },
    afiliado: { ...recepcion.afiliado, disponible: 0 } });
  assert.equal(s.trabajos.length, 1);
  const copias = partes(s.trabajos[0]);
  assert.equal(copias.length, 3);
  verificarPapel(copias, 32);
  const [cliente, talon, comanda] = copias;
  for (const copia of copias) {
    assert.match(copia, /ORDEN DE COMPRA/);
    assert.match(copia, /TICKET NRO: 000042/);
    assert.doesNotMatch(copia, /PLANILLA|DESCUENTO/);
  }
  for (const copia of [cliente, talon]) {
    assert.match(copia, /AFILIADO: PEREZ, ANA\nLEGAJO: 10\nDNI: 32.111.222/);
    assert.match(copia, /SALDO DISPONIBLE +\$ 0,00/);
  }
  assert.match(cliente, /PAGO: ORDEN DE COMPRA/);
  assert.match(talon, /IMPORTE +\$ 2\.?000,00/);
  assert.match(talon, /AUTORIZO LA RETENCION/);
  assert.match(talon, /FIRMA: _/);
  assert.doesNotMatch(cliente, /AUTORIZO|FIRMA/);
  assert.doesNotMatch(comanda, /PEREZ|LEGAJO|DNI|SALDO DISPONIBLE|AUTORIZO|FIRMA/);
});

test("al reimprimir un pago mixto sólo se firma el importe de la orden y una anulación no vuelve a autorizarlo", async () => {
  const s = impresora();
  const datos = { ...ticket, orden_compra: true, venta: { ...ticket.venta, forma_pago: "MIXTO" },
    pagos: [{ forma: "EFECTIVO", importe: 500 }, { forma: "ORDEN_COMPRA", importe: 1500 }],
    empresa: { ...ticket.empresa, texto_autorizacion: "Autorizo mil quinientos pesos." },
    afiliado: { ...recepcion.afiliado, disponible: 7500 } };
  await s.P.imprimirTicket(datos, { reimpresion: true });
  const [cliente, talon] = partes(s.trabajos[0]);
  verificarPapel([cliente, talon], 40);
  assert.match(cliente, /IMPORTE TOTAL +\$ 2\.?000,00/);
  assert.match(cliente, /EFECTIVO +\$ 500,00\nORDEN DE COMPRA +\$ 1\.?500,00/);
  for (const copia of [cliente, talon]) {
    assert.match(copia, /REIMPRESION/);
    assert.match(copia, /SALDO DISPONIBLE +\$ 7\.?500,00/);
  }
  assert.match(talon, /IMPORTE +\$ 1\.?500,00/);
  assert.match(talon, /AUTORIZO MIL QUINIENTOS PESOS/);
  assert.match(talon, /FIRMA: _/);
  assert.doesNotMatch(talon, /2\.?000,00|PLANILLA/);
  await s.P.imprimirTicket({ ...datos, venta: { ...datos.venta, estado: "ANULADA" }, reimpresion: true });
  const [anulada, orden] = partes(s.trabajos[1]);
  assert.match(orden, /ORDEN DE COMPRA ANULADA/);
  for (const copia of [anulada, orden]) {
    assert.match(copia, /VENTA ANULADA/);
    assert.doesNotMatch(copia, /AUTORIZO|FIRMA|SALDO DISPONIBLE/);
  }
});

test("descuento y comanda comparten trabajo con un único talón firmable y el saldo cero", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, imprimir_comanda: true, reimpresion: true, venta: { ...ticket.venta, forma_pago: "DESCUENTO", total: 3021.25 },
    empresa: { ...ticket.empresa, texto_autorizacion: "Autorizo a retener de mi sueldo la suma de tres mil veintiún pesos con 25/100." },
    afiliado: { nombre: "Pérez, José", dni: "32111222", legajo: "10", departamental: "Mar del Plata", disponible: 0 } });
  assert.equal(s.trabajos.length, 1);
  const [cliente, talon, comanda] = partes(s.trabajos[0]);
  verificarPapel([cliente, talon, comanda], 40);
  for (const copia of [cliente, talon, comanda]) assert.match(copia, /REIMPRESION/);
  for (const copia of [cliente, comanda]) assert.doesNotMatch(copia, /RETENER|FIRMA:/);
  assert.match(talon, /SALDO DISPONIBLE +\$ 0,00/);
  assert.match(talon.replace(/\n/g, " "), /TRES MIL VEINTIUN PESOS CON 25\/100/);
  assert.match(talon, /PEREZ, JOSE\nLEGAJO: 10\nDNI: 32.111.222\nDEPARTAMENTAL: MAR DEL PLATA\n\n\n\nFIRMA: _/);
});

test("el talón conserva la autorización personalizada y omite un saldo histórico desconocido", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, venta: { ...ticket.venta, forma_pago: "DESCUENTO_HABERES" },
    empresa: { texto_autorizacion: "Autorización del predio" }, afiliado: { nombre: "Ana", disponible: null } });
  const talon = partes(s.trabajos[0])[1];
  assert.match(talon, /AUTORIZACION DEL PREDIO/);
  assert.doesNotMatch(talon, /SALDO DISPONIBLE/);
});

test("reimprimir una venta anulada conserva su referencia sin volver a autorizar el descuento", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, venta: { ...ticket.venta, estado: "ANULADA", forma_pago: "DESCUENTO" },
    reimpresion: true, afiliado: { nombre: "Ana", legajo: "10" }, empresa: { texto_autorizacion: "Autorizo a retener de mi sueldo" } });
  const [cliente, talon] = partes(s.trabajos[0]);
  for (const copia of [cliente, talon]) assert.match(copia, /VENTA ANULADA/);
  assert.match(talon, /DESCUENTO ANULADO/);
  assert.match(talon, /TICKET NRO: 000042/);
  assert.match(talon, /AFILIADO: ANA\nLEGAJO: 10/);
  assert.doesNotMatch(talon, /AUTORIZO|RETENER|FIRMA:/);
});

test("el papel angosto corta por palabra y conserva los tres valores cuando exceden una fila", async () => {
  const s = impresora();
  await s.P.imprimirTicket({ ...ticket, ancho: 58, items: [{ descripcion: "Acondicionador Sedal Balance Sachet",
    cantidad: 88888.125, precio_unitario: 12345678.99, subtotal: 1097380353935.74 }] });
  const [cliente] = partes(s.trabajos[0]);
  verificarPapel([cliente], 32);
  assert.match(cliente, /ACONDICIONADOR SEDAL BALANCE\nSACHET\nCANTIDAD +88888\.125\nIMP\.UNIT\. +12\.345\.678,99\nIMP\.TOTAL +1\.097\.380\.353\.935,74/);
});

test("Recepción suma QR, transferencias y ambas tarjetas como pago electrónico y los descuentos y saldos en Otros", () => {
  const { P } = impresora();
  const formas = [
    { forma: "EFECTIVO", importe: 50.25 }, { forma: "QR", importe: 0.10 },
    { forma: "TRANSFERENCIA", importe: 0.20 }, { forma: "TARJETA_DEBITO", importe: 170 },
    { forma: "TARJETA_CREDITO", importe: 350 }, { forma: "DESCUENTO_TURISMO", importe: 400 },
    { forma: "DESCUENTO", importe: 40 }, { forma: "SALDO", importe: 4 },
  ];
  const totales = { efectivo: 50.25, electronico: 520.30, otros: 444 };
  assert.deepEqual({ ...P.importesVentasRecepcion(formas) }, totales);
  assert.deepEqual({ ...P.importesVentasRecepcion(formas.map(p => ({ forma: p.forma, total: p.importe }))) }, totales);
});

test("la hoja A4 de Recepción separa los medios en un renglón por ticket y deja las anuladas en cero", async () => {
  const { P, trabajos } = impresora();
  const datos = {
    empresa: ticket.empresa, cierre: { id: 47, fecha: ticket.venta.fecha, caja: "Caja 1" }, confirmadas: 2, total: 1600,
    ventas: [
      { id: 13, nombre: "Ruiz Fernández Lucía Alejandra", fecha: ticket.venta.fecha, legajo: "L-44", total: 1000,
        pagos: [{ forma: "EFECTIVO", importe: 200 }, { forma: "DESCUENTO_TURISMO", importe: 800 }] },
      { id: 14, nombre: "José Sol", fecha: ticket.venta.fecha, dni: "30111444", total: 1777, anulada: true,
        pagos: [{ forma: "QR", importe: 1777 }] },
      { id: 15, nombre: "Ana Paz", fecha: ticket.venta.fecha, legajo: "M-55", total: 600,
        pagos: [{ forma: "QR", importe: 350.10 }, { forma: "DESCUENTO", importe: 249.90 }] },
    ],
    por_forma: [{ forma: "EFECTIVO", total: 200 }, { forma: "DESCUENTO_TURISMO", total: 800 },
      { forma: "QR", total: 350.10 }, { forma: "DESCUENTO", total: 249.90 }],
  };
  await P.imprimirVentasRecepcion(datos);
  assert.equal(trabajos.length, 1);
  const estilo = texto(trabajos[0].head);
  assert.match(estilo, /size: A4 portrait/);
  assert.doesNotMatch(estilo, /\.ticket::before/);
  const anchoNombre = /\.nombre\s*\{\s*width:\s*(\d+)%/.exec(estilo);
  assert.ok(anchoNombre && Number(anchoNombre[1]) >= 20, "Se reserva al menos un quinto de la tabla para apellido y nombre");
  const tabla = trabajos[0].body.hijos[0].hijos.find(n => n.nombre === "table");
  assert.equal(tabla.hijos[1].hijos[0].hijos[3].nombre, "td.nombre");
  const hoja = texto(trabajos[0].body);
  assert.match(hoja, /Ventas de Recepción Caja 1 · Cierre N° 47/);
  assert.match(hoja, /Legajo \/ DNI Apellido y nombre Forma de pago/);
  assert.match(hoja, /Efectivo Pago electrónico Otros Total \(\$\)/);
  assert.match(hoja, /000013 .*L-44 Ruiz Fernández Lucía Alejandra Efectivo 200,00 Descuento Turismo 800,00 200,00 0,00 800,00 1\.000,00/);
  assert.match(hoja, /000014 .*30\.111\.444 José Sol ANULADA QR 0,00 0,00 0,00 0,00/);
  assert.match(hoja, /000015 .*QR 350,10 Descuento por planilla 249,90 0,00 350,10 249,90 600,00/);
  assert.match(hoja, /2 confirmadas · 1 anulada 200,00 350,10 1\.049,90 1\.600,00/);
  assert.doesNotMatch(hoja, /1\.777|Efectivo esperado/);
  await P.imprimirVentasRecepcion({ ...datos, cierre: null, desde: "2026-11-05", hasta: "2026-11-05" });
  assert.match(texto(trabajos[1].body), /Del 05\/11\/2026 al 05\/11\/2026/);
  assert.doesNotMatch(hoja + texto(trabajos[1].body), /Reemplaza al cierre/);
  await P.imprimirVentasRecepcion({ ...datos, cierre: { ...datos.cierre, reemplaza: 25 } });
  assert.match(texto(trabajos[2].body), /Cierre N° 47 .*Reemplaza al cierre N° 25, que quedó anulado\. Se conservaron las ventas del turno\./);
});

test("el cierre respeta el ancho de la caja y conserva importes, observaciones y firmas", async () => {
  const s = impresora();
  await s.P.imprimirCierre({ ancho: 58, empresa: ticket.empresa,
    cierre: { id: 1, boca: "Confitería", caja: "Caja 1", fecha: ticket.venta.fecha, usuario_nombre: "José García", saldo_inicial: 0,
      ingresos: 4, egresos: 0, saldo_esperado: 4, efectivo_contado: 4, diferencia: 0, retiro: 4, queda_en_caja: 0,
      ventas_cantidad: 2, ventas_total: 804, observaciones: "Reposición mañana" },
    ventas_por_forma: [{ forma_pago: "EFECTIVO", cantidad: 1, total: 4 }, { forma_pago: "ORDEN_COMPRA", cantidad: 1, total: 800 }] });
  const [cierre] = partes(s.trabajos[0]);
  verificarPapel([cierre], 32, true);
  assert.match(cierre, /EFECTIVO ESPERADO +\$ 4,00/);
  assert.match(cierre, /EFECTIVO \(1\) +\$ 4,00/);
  assert.match(cierre, /ORDEN DE COMPRA \(1\) +\$ 800,00/);
  assert.match(cierre, /OBSERVACIONES: REPOSICION MANANA/);
  assert.match(cierre, /SE RETIRA +\$ 4,00/);
  assert.match(cierre, /QUEDA EN CAJA +\$ 0,00/);
  assert.match(cierre, /FIRMA DE QUIEN CIERRA: _/);
  assert.match(cierre, /FIRMA DE QUIEN RECIBE: _/);
});

test("el cierre sale en un solo ticket: el del cajero, sin lo que esperaba el sistema, y marcado si se anuló o se hizo de nuevo", async () => {
  for (const ancho of [58, 80]) {
    const columnas = ancho === 58 ? 32 : 40;
    const s = impresora();
    s.P.f.fechaHora = () => "05/11/2026 08:00";
    const formas = [{ forma_pago: "EFECTIVO", cantidad: 1, total: 300 }, { forma_pago: "QR", cantidad: 1, total: 100 }];
    const comun = { id: 7, tipo: "DEFINITIVO", estado: "CERRADO", boca: "Proveeduria", caja: "Caja 1", fecha: ticket.venta.fecha, usuario_nombre: "Ana",
      turno_usuario_nombre: "Ana", turno_inicio: "2026-11-05 08:00:00", efectivo_contado: 1440, retiro: 440, queda_en_caja: 1000, ventas_cantidad: 2, definitivo_usuario_nombre: "Ana" };
    // Lo que recibe el cajero trae sólo lo que contó.
    await s.P.imprimirCierre({ ancho, empresa: ticket.empresa, cierre: { ...comun, autorizacion: "CAJERO" }, ventas_por_forma: [formas[1]] });
    assert.equal(s.trabajos[0].body.hijos[0].hijos.length, 1, "un solo papel");
    assert.equal(s.trabajos[0].title, "Cierre 7");
    const [cajero] = partes(s.trabajos[0]);
    verificarPapel([cajero], columnas, true);
    assert.match(cajero, /CIERRE DE CAJA NRO: 000007/);
    assert.match(cajero, /CERRO: ANA/);
    assert.match(cajero, /TURNO DESDE: 05\/11\/2026 08:00/);
    assert.match(cajero, /EFECTIVO CONTADO +\$ 1\.440,00/);
    assert.match(cajero, /SE RETIRA +\$ 440,00/);
    assert.match(cajero, /QUEDA EN CAJA +\$ 1\.000,00/);
    assert.match(cajero, /QR \(1\) +\$ 100,00/);
    assert.doesNotMatch(cajero, /BOLSA|TEMPORAL|DEFINITIVO|ESPERADO|FALTANTE|SOBRANTE|DIFERENCIA|SALDO INICIAL|EFECTIVO \(1\)|TURNO DE:/);

    // El de gestión agrega el desglose y la diferencia.
    const gestion = { ancho, empresa: ticket.empresa, correcciones: [],
      cierre: { ...comun, autorizacion: "CAJERO", saldo_inicial: 1000, ingresos: 500, egresos: 50, saldo_esperado: 1450, diferencia: -10, ventas_total: 400 },
      efectivo: { saldo_inicial: 1000, agregados: 200, cambio: 1200, ventas: 300, anulaciones: 0, otros_cobros: 0, cobros: 300, retiros: 50, esperado_ventas: 250, esperado_cambio: 1200 },
      ventas_por_forma: formas };
    await s.P.imprimirCierre(gestion);
    const [completo] = partes(s.trabajos[1]);
    verificarPapel([completo], columnas, true);
    assert.match(completo, /EFECTIVO ESPERADO +\$ 1\.450,00/);
    assert.match(completo, /TOTAL VENTAS Y COBROS +\$ 300,00/);
    assert.match(completo, /FALTANTE +\$ 10,00/);
    assert.match(completo, /VENTAS \(2\) +\$ 400,00/);

    const firma = { definitivo_usuario_nombre: "Adrián", definitivo_fecha: "2026-11-05 09:00:00", observaciones_definitivo: "Faltó un fajo" };
    await s.P.imprimirCierre({ ...gestion, cierre: { ...gestion.cierre, ...firma }, correcciones: [{ contado: 440 }] });
    const [corregido] = partes(s.trabajos[2]);
    assert.match(corregido, /\*\*\* CIERRE CORREGIDO \*\*\*/);
    assert.match(corregido, /CORREGIDO POR: ADRIAN/);
    assert.match(corregido.replace(/\s+/g, " "), /SIGUE CERRADO CON EL MISMO NUMERO/);
    assert.match(corregido, /MOTIVO: FALTO UN FAJO/);
    await s.P.imprimirCierre({ ...gestion, cierre: { ...gestion.cierre, ...firma, estado: "ANULADO" } });
    const [anulado] = partes(s.trabajos[3]);
    assert.match(anulado, /\*\*\* CIERRE ANULADO \*\*\*/);
    assert.match(anulado, /ANULADO POR: ADRIAN/);
    assert.doesNotMatch(anulado, /FIRMA/, "un cierre anulado no se firma");
    // El anulado dice cuál vale en su lugar, y el que lo reemplaza, a cuál reemplazó.
    await s.P.imprimirCierre({ ...gestion, reemplazado_por: 8, cierre: { ...gestion.cierre, ...firma, estado: "ANULADO" } });
    await s.P.imprimirCierre({ ...gestion, reemplaza: 7, cierre: { ...gestion.cierre, ...firma, id: 8, usuario_nombre: "Adrián", autorizacion: "ADMIN" } });
    await s.P.imprimirCierre({ ...gestion, pendiente_id: 8, cierre: { ...gestion.cierre, ...firma, estado: "ANULADO" } });
    const deUna = (doc) => { const [papel] = partes(doc); verificarPapel([papel], columnas, true); return papel.replace(/\s+/g, " "); };
    const [reemplazado, rehecho, porRehacer] = s.trabajos.splice(4).map(deUna);
    assert.match(porRehacer, /FALTA HACER DE NUEVO EL CIERRE NRO 8 LAS VENTAS SIGUEN REGISTRADAS/);
    assert.doesNotMatch(reemplazado, /FALTA HACER/);
    assert.match(reemplazado, /EN SU LUGAR VALE EL CIERRE NRO 8/);
    assert.match(rehecho, /CIERRE DE CAJA NRO: 000008 .*TURNO DE: ANA LO HIZO DE NUEVO: ADRIAN EL 05\/11\/2026 08:00 .*REEMPLAZA AL CIERRE NRO 7, QUE QUEDO ANULADO MOTIVO: FALTO UN FAJO/);
    assert.match(rehecho, /FIRMA DE QUIEN CIERRA/);
    assert.doesNotMatch(rehecho, /CORREGIDO|\*\*\*|CERRO:/);

    // Quien tomó la caja que otro dejó abierta contó el efectivo de ese turno.
    await s.P.imprimirCierre({ ancho, empresa: ticket.empresa, ventas_por_forma: [], cierre: { ...comun, autorizacion: "RELEVO", usuario_nombre: "Beto", retiro: 0, queda_en_caja: 1440 } });
    const [tomada] = partes(s.trabajos[4]);
    verificarPapel([tomada], columnas, true);
    assert.match(tomada, /TURNO DE: ANA/);
    assert.match(tomada, /CONTO AL TOMAR LA CAJA: BETO/);
    assert.match(tomada, /FIRMA DE QUIEN TOMO LA CAJA/);

    // Los temporales de antes se siguen pudiendo reimprimir.
    const viejo = { ...gestion.cierre, tipo: "TEMPORAL", retiro: 1440, queda_en_caja: 0, efectivo_ventas: 240, efectivo_cambio: 1200 };
    await s.P.imprimirCierre({ ...gestion, cierre: { ...viejo, estado: "PENDIENTE" } });
    assert.match(partes(s.trabajos[5])[0], /FALTA ANOTAR EL EFECTIVO\s+RECIBIDO[\s\S]*DECLARADO AL CERRAR +\$ 1\.440,00/);
    await s.P.imprimirCierre({ ...gestion, cierre: { ...viejo, recibido_ventas: 1430, recibido_cambio: 0, diferencia_recepcion: -10 } });
    assert.match(deUna(s.trabajos[6]), /EFECTIVO RECIBIDO \$ 1\.430,00 RECIBIDO - DECLARADO - \$ 10,00 RECIBIDO - ESPERADO - \$ 20,00/);
    await s.P.imprimirCierre({ ...gestion, cierre: { ...viejo, efectivo_contado: 2000, saldo_esperado: 1000, diferencia: 1000,
      recibido_ventas: 1000, recibido_cambio: 0, diferencia_recepcion: -1000 },
      anulaciones_efectivo: [{ venta_id: 35, ingreso_id: 46, egreso_id: 47, importe: 500 }] });
    const temporal = deUna(s.trabajos[7]);
    assert.match(temporal, /DECLARADO - ESPERADO \$ 1\.000,00/);
    assert.match(temporal, /RECIBIDO - DECLARADO - \$ 1\.000,00 RECIBIDO - ESPERADO \$ 0,00/);
    assert.match(temporal, /VENTA NRO 35 ANULADA. LOS MOVIMIENTOS 46 Y 47 SE COMPENSAN/);
    assert.doesNotMatch(temporal, /FALTANTE|SOBRANTE/);
  }
});

test("al imprimir, el foco vuelve al botón o al campo donde estaba", async () => {
  for (const lenta of [false, true]) {
    const s = impresora({ lenta });
    const nuevaVenta = { isConnected: true, focus() { s.documento.activeElement = this; } };
    s.documento.activeElement = nuevaVenta;
    s.P.imprimirTicket(ticket);
    await new Promise((r) => setImmediate(r));
    assert.equal(s.trabajos.length, 1);
    assert.equal(s.documento.activeElement, nuevaVenta, lenta ? "aunque el navegador no avise que terminó" : "");

    // Un desplegable recupera el foco sin abrir la lista, y si el botón ya no está no se fuerza nada.
    const combo = { isConnected: true, restaurarFocoCombo(abierto) { assert.equal(abierto, false); s.documento.activeElement = this; } };
    s.documento.activeElement = combo;
    s.P.imprimirTicket(ticket);
    await new Promise((r) => setImmediate(r));
    assert.equal(s.documento.activeElement, combo);
    s.documento.activeElement = { isConnected: false, focus() { assert.fail("ya no está en la pantalla"); } };
    s.P.imprimirTicket(ticket);
    await new Promise((r) => setImmediate(r));
    assert.equal(s.documento.activeElement, s.documento.body);
  }
});

test("el ticket de gestión incluye las ventas de los turnos anteriores aunque el último corte esté vacío", async () => {
  for (const ancho of [58, 80]) {
    const { P, trabajos } = impresora();
    await P.imprimirCierre({
      ancho, empresa: ticket.empresa,
      cierre: { id: 48, fecha: ticket.venta.fecha, boca: "Confitería", caja: "Caja 1", autorizacion: "ADMIN",
        saldo_inicial: 0, ingresos: 0, egresos: 0, saldo_esperado: 0, efectivo_contado: 0,
        diferencia: 0, retiro: 0, queda_en_caja: 0, ventas_cantidad: 0, ventas_total: 0 },
      jornada: { completo: true, cierres: [45, 46, 48], ventas_total: 20400, ventas_cantidad: 3,
        ventas_por_forma: [{ forma_pago: "EFECTIVO", cantidad: 2, total: 16400 }, { forma_pago: "QR", cantidad: 1, total: 4000 }] },
    });
    const [papel] = partes(trabajos[0]);
    verificarPapel([papel], ancho === 58 ? 32 : 40, true);
    const recibo = papel.replace(/\s+/g, " ");
    assert.match(recibo, /INCLUYE CIERRES NRO 45, 46, 48/);
    assert.match(recibo, /EFECTIVO DE VENTAS \$ 16\.400,00 PAGO ELECTRONICO \$ 4\.000,00 - QR \$ 4\.000,00/);
    assert.match(recibo, /TOTAL VENDIDO \(3\) \$ 20\.400,00/);
  }
});

test("la hoja del cierre identifica la boca y muestra el pago electrónico con QR, planilla y orden por separado", async () => {
  const { P, trabajos } = impresora();
  const datos = {
    empresa: ticket.empresa, cierre: { id: 55, cierres: [52, 55], fecha: ticket.venta.fecha, caja: "Caja 1", boca: "Confitería" },
    confirmadas: 2, total: 800, ventas: [
      { id: 15, fecha: ticket.venta.fecha, total: 600, pagos: [{ forma: "QR", importe: 350.10 }, { forma: "ORDEN_COMPRA", importe: 249.90 }] },
      { id: 16, fecha: ticket.venta.fecha, total: 200, pagos: [{ forma: "TARJETA_DEBITO", importe: 200 }] },
    ],
    por_forma: [{ forma: "QR", total: 350.10 }, { forma: "ORDEN_COMPRA", total: 249.90 }, { forma: "TARJETA_DEBITO", total: 200 }],
  };
  await P.imprimirVentasRecepcion(datos);
  assert.equal(trabajos[0].title, "Ventas de Confitería cierre 55");
  const hoja = texto(trabajos[0].body).replace(/\s+/g, " ");
  assert.match(hoja, /Ventas de Confitería Caja 1 · Cierre N° 55 .*Incluye los cierres N° 52, 55/);
  assert.match(hoja, /Efectivo \$ 0,00 Pago electrónico \$ 550,10 QR \$ 350,10 Tarjeta de débito \$ 200,00/);
  assert.match(hoja, /Orden de compra \$ 249,90 Descuento por planilla \$ 0,00 Total vendido \$ 800,00/);
  assert.doesNotMatch(hoja, /Recepción/);
});

test("el cierre definitivo A4 muestra los turnos, las ventas y los movimientos sin sumar dos veces el fondo de caja", async () => {
  const { P, trabajos } = impresora();
  P.f.fechaHora = s => s.slice(0, 16);
  const inicio = "2026-12-28 09:00:00", relevo = "2026-12-28 15:30:00", fecha = "2026-12-29 08:00:00";
  const datos = {
    empresa: ticket.empresa, cierre: { id: 48, cierres: [45, 48], fecha, caja: "Caja 1", boca: "Confitería" },
    confirmadas: 2, total: 20400,
    ventas: [
      { id: 1, fecha: inicio, usuario_nombre: "Ana", total: 4000, pagos: [{ forma: "QR", importe: 4000 }] },
      { id: 72, numero_ticket: 2, fecha: relevo, usuario_nombre: "Juan", total: 16400, pagos: [{ forma: "EFECTIVO", importe: 16400 }] },
      { id: 84, numero_ticket: 3, fecha: relevo, usuario_nombre: "Juan", total: 100, anulada: true, pagos: [{ forma: "EFECTIVO", importe: 100 }] },
    ],
    por_forma: [{ forma: "QR", total: 4000 }, { forma: "EFECTIVO", total: 16400 }],
    arqueo: {
      turnos: [{ id: 21, usuario_nombre: "Ana", inicio, fin: relevo }, { id: 22, usuario_nombre: "Juan", inicio: relevo, fin: fecha }],
      cierres: [
        { id: 45, fecha: relevo, usuario_nombre: "Juan", saldo_inicial: 0, ingresos: 30000, egresos: 0, saldo_esperado: 30000,
          efectivo_contado: 30000, diferencia: 0, retiro: 0, queda_en_caja: 30000 },
        { id: 48, fecha, usuario_nombre: "Adrián", saldo_inicial: 30000, ingresos: 16500, egresos: 2100, saldo_esperado: 44400,
          efectivo_contado: 44300, diferencia: -100, retiro: 14300, queda_en_caja: 30000, observaciones: "Revisar faltante" },
      ],
      movimientos: [
        { id: 10, fecha: inicio, cierre_id: 45, usuario_nombre: "Ana", concepto: "SALDO_APERTURA", tipo: "INGRESO", importe: 30000 },
        { id: 11, fecha: relevo, cierre_id: 48, usuario_nombre: "Juan", concepto: "VENTA", tipo: "INGRESO", venta_id: 72, numero_ticket: 2, importe: 16400 },
        { id: 12, fecha: relevo, cierre_id: 48, usuario_nombre: "Juan", concepto: "VENTA", tipo: "INGRESO", venta_id: 84, numero_ticket: 3, importe: 100 },
        { id: 13, fecha: relevo, cierre_id: 48, usuario_nombre: "Juan", concepto: "ANULACION_VENTA", tipo: "EGRESO", venta_id: 84, numero_ticket: 3, importe: 100 },
        { id: 14, fecha, cierre_id: 48, usuario_nombre: "Adrián", concepto: "RETIRO_DINERO", tipo: "EGRESO", importe: 2000, recibo: "R-12" },
        { id: 15, fecha, cierre_id: 48, usuario_nombre: "Adrián", concepto: "OTROS", tipo: "EGRESO", importe: 100, observaciones: "Faltante en el cierre N° 48" },
        { id: 16, fecha, cierre_id: 48, usuario_nombre: "Adrián", concepto: "CIERRE_CAJA", tipo: "EGRESO", importe: 14300 },
      ],
    },
  };
  await P.imprimirVentasRecepcion(datos);
  const hoja = texto(trabajos[0].body).replace(/\s+/g, " ");
  assert.match(hoja, /Cierre definitivo · Confitería Caja 1 · Cierre N° 48 · 2026-12-29 08:00 Cerró Adrián Incluye los cierres N° 45, 48/);
  assert.match(hoja, /Total vendido \$ 20\.400,00/);
  assert.match(hoja, /Ana 2026-12-28 09:00 2026-12-28 15:30 .*Juan 2026-12-28 15:30 2026-12-29 08:00/);
  assert.match(hoja, /Saldo anterior Efectivo esperado Contado Diferencia Retiro al cerrar Saldo final/);
  assert.match(hoja, /N° 48 2026-12-29 08:00 30\.000,00 44\.400,00 44\.300,00 -100,00 14\.300,00 30\.000,00 .*Revisar faltante/);
  assert.match(hoja, /Atendió Ana QR .*Atendió Juan Efectivo/);
  assert.match(hoja, /000002 .*000003/);
  assert.doesNotMatch(hoja, /000072|000084/);
  assert.match(hoja, /Venta en efectivo N° 2 .*Anulación de venta N° 3 .*Retiro de dinero Recibo R-12 .*Ajuste Faltante en el cierre N° 48 .*Retiro al cerrar Adrián/);
  assert.match(hoja, /Total de movimientos 46\.500,00 16\.500,00 Diferencia neta \$ -100,00 .*Total de retiros \$ 16\.300,00/);
  assert.match(texto(trabajos[0].head), /thead \{ display: table-header-group/);
  await P.imprimirVentasRecepcion({ ...datos, arqueo: { cierres: [datos.arqueo.cierres[0]], turnos: [], movimientos: [] } });
  assert.match(texto(trabajos[1].body), /Sin movimientos de efectivo/);
});
