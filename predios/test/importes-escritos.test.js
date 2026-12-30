"use strict";

// Lo que la persona escribe es lo que se guarda: «20.000» son veinte mil pesos en todas las
// pantallas de caja, y «1.500» unidades son mil quinientas. Un texto que no se entiende no se guarda.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function pantalla({ gestor = true, respuestas = {}, confirmar = async () => true } = {}) {
  const guardado = {};
  const entorno = {
    window: {}, setTimeout, clearTimeout, sessionStorage: { getItem: k => guardado[k] ?? null, setItem(k, v) { guardado[k] = v; }, removeItem(k) { delete guardado[k]; } },
    document: { documentElement: { getAttribute: () => null }, addEventListener() {} },
  };
  const cargar = archivo => vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js", archivo), "utf8"), entorno);
  cargar("nucleo.js");
  cargar("componentes.js");
  cargar("redondeo-compra.js");
  const P = entorno.window.P;
  const campos = {}, botones = {}, envios = [], avisos = [], filas = [];
  class Nodo {
    constructor(datos = {}) { Object.assign(this, { style: {}, value: "", hijos: [], eventos: {}, clases: new Set() }, datos); this.classList = { add: c => this.clases.add(c), remove: c => this.clases.delete(c), toggle() {} }; }
    appendChild(n) { this.hijos.push(n); return n; }
    addEventListener(tipo, fn) { (this.eventos[tipo] ||= []).push(fn); }
    escribir(texto) { this.value = texto; for (const fn of this.eventos.input || []) fn({}); }
    focus() { this.enfocado = true; }
    select() {}
    setAttribute() {}
  }
  const nodo = datos => new Nodo(datos);
  // Los envoltorios (prefijo «$») conservan el campo que tienen adentro.
  const h = (tag, ...hijos) => nodo({ tag, campo: hijos.flat(Infinity).map(x => x && (x.campo || (x.esCampo ? x : null))).find(Boolean) });
  const input = o => nodo({ esCampo: true, value: o?.valor ?? "" });
  Object.assign(P, {
    h, input, dinero: input, marcarAlEntrar: n => n, icono: nodo, chip: nodo, mensaje: nodo, cifra: nodo, check: () => ({ input: { checked: false } }), resumenEfectivoCierre: nodo,
    vaciar(n) { n.hijos = []; }, reemplazar() {}, ejecutar: (_b, fn) => Promise.resolve(fn()),
    select: (ops, valor) => nodo({ value: valor ?? ops[0]?.valor ?? "", options: ops, selectedIndex: 0 }),
    segmentado(_ops, valor, cambio) { let v = valor; return Object.assign(nodo(), { valor: () => v, fijar(x) { v = x; }, elegir(x) { v = x; cambio?.(x); } }); },
    campo(etiqueta, control) { const c = control.campo || control; campos[etiqueta] = c; return nodo({ campo: c }); },
    btn(texto, o) { if (texto) botones[texto] = () => o.onclick({ currentTarget: nodo() }); return nodo(); },
    modal: () => ({ cerrar() {} }), confirmar, aviso(texto, tipo) { avisos.push({ texto, tipo }); }, error(e) { throw e; },
    alSalir() {}, puedeGestionarCajas: () => gestor, esAdmin: () => true, puesto: () => null, continuidad: { registrarVentana() {} },
    opciones: async () => [{ valor: 1, texto: "Caja 1" }], imprimirCierre: async () => {},
    tabla(o) { filas.push(o); return { el: nodo(), recargar() {} }; },
    get: async ruta => { const k = Object.keys(respuestas).find(x => ruta.startsWith(x)); return k ? JSON.parse(JSON.stringify(respuestas[k])) : {}; },
    post: async (ruta, datos) => { envios.push({ ruta, datos: JSON.parse(JSON.stringify(datos)) }); return { mensaje: "Listo", id: 9, diferencia: 0 }; },
  });
  P.estado = { sesion: { usuario: { bocas: [] } }, avisos: {} };
  P.cache = {};
  return { P, campos, botones, envios, avisos, filas, cargar, nodo, guardado };
}

const esperar = () => new Promise(r => setTimeout(r, 5));
const previa = {
  "/caja/cierre/previa": { caja: { id: 1, nombre: "Caja 1" }, turno: null, revision: "r1", puede_cerrar: true, cambio: 20000,
    resumen: { saldo_esperado: 350000, ultimo_cierre: null, ventas_por_forma: [], ventas_cantidad: 0, ventas_anuladas: 0, ventas_total: 0, efectivo: { esperado_cambio: 20000 } } },
};

test("importes y cantidades se leen como los escribe la gente", () => {
  const { P } = pantalla();
  for (const [texto, valor] of [["20.000", 20000], ["1.234.500", 1234500], ["20.000,50", 20000.5], ["20000", 20000], ["20000.50", 20000.5], ["0", 0]]) assert.equal(P.importeDe(texto), valor, texto);
  for (const texto of ["", "abc", "20.00.0", "20 000", "-5"]) assert.ok(Number.isNaN(P.importeDe(texto)), texto);
  assert.equal(P.cantidadDe("1.500", null), 1500);
  assert.equal(P.cantidadDe("1.500", "KG"), 1.5);
  assert.equal(P.cantidadDe("0,5", null), 0.5);
  assert.equal(P.cantidadDe("2,350", "KG"), 2.35);
  assert.ok(Number.isNaN(P.cantidadDe("doce", null)));
  for (const invalido of ["1e3", "0x10", "12a"]) {
    assert.ok(Number.isNaN(P.numeroDe(invalido)));
    assert.ok(Number.isNaN(P.cantidadDe(invalido, "KG")));
  }
});

test("los campos numéricos bloquean letras antes de editar y conservan el valor ante un pegado inválido", () => {
  class Campo extends EventTarget {
    constructor() { super(); this.value = ""; this.classList = { add() {} }; this.style = {}; }
    setAttribute(k, v) { this[k] = v; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  }
  const documento = { documentElement: { getAttribute: () => null }, addEventListener() {}, createElement: () => new Campo() };
  const entorno = vm.createContext({ window: {}, Node: Campo, document: documento });
  for (const archivo of ["nucleo", "componentes"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js", archivo + ".js"), "utf8"), entorno);
  }
  const P = entorno.window.P;
  let avisos = 0;
  P.aviso = () => { avisos++; };
  const enviar = (campo, tipo, datos) => campo.dispatchEvent(Object.assign(new Event(tipo, { cancelable: true }), datos));
  for (const campo of [P.dinero(), P.input({ inputmode: "decimal" }), P.h("input", { inputmode: "decimal" })]) {
    campo.value = "1.234,567";
    campo.setSelectionRange(1, 4);
    enviar(campo, "focus");
    for (const data of ["a", "E", "ñ", "3e4", "x3", "€"]) assert.equal(enviar(campo, "beforeinput", { data }), false);
    for (const data of ["1", ",", ".", "-", null]) assert.equal(enviar(campo, "beforeinput", { data }), true);
    assert.equal(enviar(campo, "paste", { clipboardData: { getData: () => "25,75" } }), true);
    assert.equal(enviar(campo, "paste", { clipboardData: { getData: () => "1e2" } }), false);
    assert.equal(enviar(campo, "drop", { dataTransfer: { getData: () => "5abc" } }), false);
    campo.value = "1letras,567";
    enviar(campo, "input");
    assert.equal(campo.value, "1.234,567");
    assert.deepEqual([campo.selectionStart, campo.selectionEnd], [1, 4]);
    campo.value = "-2,5";
    enviar(campo, "input");
    assert.equal(campo.value, "-2,5");
  }
  assert.equal(avisos, 6);
  for (const campo of [P.input({ inputmode: "numeric" }), P.input({ tipo: "number" })]) {
    for (const data of ["a", "e", ",", "."]) assert.equal(enviar(campo, "beforeinput", { data }), false);
    assert.equal(enviar(campo, "beforeinput", { data: "003" }), true);
  }
  const documentoFiscal = P.input({ inputmode: "numeric", documento: true });
  assert.equal(enviar(documentoFiscal, "beforeinput", { data: "20-12345678-9" }), true);
  assert.equal(enviar(documentoFiscal, "beforeinput", { data: "A" }), false);
  for (const libre of [P.input({}), P.input({ tipo: "search" })]) {
    assert.equal(enviar(libre, "beforeinput", { data: "ABC-123" }), true);
  }
});

test("sólo los costos admiten milésimos y siguen reconociendo los puntos de miles", () => {
  const { P } = pantalla();
  for (const [texto, costo] of [["1,234", 1.234], ["1.234", 1234], ["1.234,567", 1234.567], ["12.34", 12.34], [",001", 0.001], ["0.001", 0.001]]) {
    assert.equal(P.costoDe(texto), costo, texto);
    assert.equal(P.costoDe(P.f.numero(costo)), costo);
  }
  for (const texto of ["1,2345", "1.23,456", "1,2,345", "-2", "", "abc"]) assert.ok(Number.isNaN(P.costoDe(texto)), texto);
  assert.ok(Number.isNaN(P.importeDe("1,234")));
  assert.equal(P.f.costo(1234.567), "$ 1.234,567");
  assert.equal(P.f.costo(1234.5), "$ 1.234,50");
  assert.equal(P.f.pesos(1234.567), "$ 1.234,57");
});

test("una cuenta con plata a favor no se lee como una deuda", () => {
  const { P } = pantalla();
  assert.equal(P.f.saldo(-90000), "$ 90.000,00 a favor");
  assert.equal(P.f.saldo("-1250.5"), "$ 1.250,50 a favor");
  assert.equal(P.f.saldo(8000), "$ 8.000,00");
  assert.equal(P.f.saldo(0), "$ 0,00");
});

test("saldo de apertura y ajuste guardan veinte mil pesos cuando se escribe 20.000", async () => {
  const s = pantalla();
  s.cargar("pantallas/caja.js");
  await s.P.cargarApertura(1);
  s.campos.Importe.value = "20.000";
  s.botones.Guardar();
  await esperar();
  assert.equal(s.envios.at(-1).ruta, "/caja/apertura");
  assert.equal(s.envios.at(-1).datos.importe, 20000);
  s.campos.Importe.value = "veinte";
  s.botones.Guardar();
  await esperar();
  assert.equal(s.envios.length, 1, "un texto que no es un importe no se envía");
  assert.ok(s.campos.Importe.clases.has("invalido") && s.campos.Importe.enfocado);
  assert.match(s.avisos.at(-1).texto, /Revisá el importe/);
});

const CONTADO = "Efectivo contado", QUEDA = "Queda en la caja para el próximo turno", CERRAR = "Cerrar la caja e imprimir";

test("el cierre lee lo contado y lo que queda con punto de miles, y no cierra si no se entienden", async () => {
  const preguntas = [];
  const s = pantalla({ respuestas: previa, confirmar: async (_c, o) => { preguntas.push(o.titulo); return preguntas.length > 1; } });
  s.cargar("pantallas/caja.js");
  await s.P.cerrarCaja(1);
  s.campos[CONTADO].escribir("350.000");
  s.campos[QUEDA].value = "veinte mil";
  s.botones[CERRAR]();
  await esperar();
  assert.equal(s.envios.length, 0, "no se cierra dejando $ 0 cuando no se entendió cuánto queda");
  s.campos[QUEDA].value = "400.000";
  s.botones[CERRAR]();
  await esperar();
  assert.equal(s.envios.length, 0);
  assert.match(s.avisos.at(-1).texto, /no puede ser más que lo contado/);
  s.campos[QUEDA].value = "20.000";
  s.botones[CERRAR]();
  await esperar();
  assert.deepEqual([s.envios[0].ruta, s.envios[0].datos.efectivo_contado, s.envios[0].datos.queda_en_caja], ["/caja/cierre", 350000, 20000]);
  assert.deepEqual(preguntas, [], "sin diferencia, Administración cierra sin más preguntas");
  // Con diferencia se pregunta antes de cerrar; si dice que no, sigue en la misma ventana.
  await s.P.cerrarCaja(1);
  s.campos[CONTADO].escribir("1.234.500");
  s.campos[QUEDA].value = "";
  s.botones[CERRAR]();
  await esperar();
  assert.equal(s.envios.length, 1);
  s.botones[CERRAR]();
  await esperar();
  assert.deepEqual(preguntas, ["¿Cerrar con esta diferencia?", "¿Cerrar con esta diferencia?"]);
  assert.deepEqual([s.envios[1].datos.efectivo_contado, s.envios[1].datos.queda_en_caja], [1234500, 0]);
});

test("el cajero repasa los importes antes de cerrar y puede dejar el cambio con un toque", async () => {
  const preguntas = [];
  const s = pantalla({ gestor: false, respuestas: { "/caja/cierre/previa": { caja: { id: 1, nombre: "Caja 1" }, turno: { id: 3 }, revision: "r1", puede_cerrar: true, cambio: 20000,
    resumen: { ultimo_cierre: null, ventas_por_forma: [], ventas_cantidad: 4, ventas_anuladas: 0 } },
  "/caja/cierres/9": { cierre: { id: 9, boca: "Proveeduría", caja: "Caja 1", efectivo_contado: 120000, retiro: 100000, queda_en_caja: 20000 } } },
  confirmar: async (_c, o) => { preguntas.push(o.titulo); return true; } });
  s.P.puesto = () => ({ caja_id: 1, caja: "Caja 1", boca: "Proveeduría", turno_id: 3 });
  s.P.conteoDeCierre = async () => true;
  s.P.repintarMarco = () => {};
  s.cargar("pantallas/caja.js");
  await s.P.cerrarCaja(1);
  await esperar();
  s.campos[CONTADO].escribir("120.000");
  s.botones[Object.keys(s.botones).find(b => b.startsWith("Dejar el cambio en la caja"))]();
  s.botones[CERRAR]();
  await esperar();
  assert.deepEqual(preguntas, ["¿Están bien los importes?"]);
  assert.deepEqual({ ...s.envios[0].datos }, { efectivo_contado: 120000, queda_en_caja: 20000, observaciones: "", caja_id: 1, turno_id: 3, ultimo_cierre_id: null, revision: "r1" });
  assert.equal(s.avisos.length, 0);
});

test("hacer de nuevo un cierre manda lo que se escribió y muestra el que quedó, aunque a distancia tarde en llegar", async () => {
  const cierre = { id: 12, tipo: "DEFINITIVO", estado: "CERRADO", boca: "Recepción", caja: "Caja 1", caja_id: 5, usuario_nombre: "Mica", turno_usuario_nombre: "Mica", fecha: "2026-12-23 20:00:00",
    efectivo_contado: 15000, queda_en_caja: 5000, retiro: 10000, diferencia: -135000, saldo_esperado: 150000, ventas_cantidad: 3, ventas_total: 150000 };
  const respuestas = { "/caja/cierres/12": { cierre, ventas_por_forma: [], efectivo: { cambio: 30000 }, correcciones: [], anulacion: { revision: "abc", contar: true, reabrir: true, queda_fija: false } } };
  const preguntas = [];
  const s = pantalla({ respuestas, confirmar: async (_c, o) => { preguntas.push(o.titulo); return true; } });
  const impresos = [], abiertas = [];
  s.P.imprimirCierre = async (d) => { impresos.push(d.cierre.id); };
  s.P.modal = (o) => { abiertas.push(o.titulo); return { cerrar() {} }; };
  s.cargar("pantallas/caja.js");
  const REHACER = "Cerrar de nuevo e imprimir", MOTIVO = "¿Por qué lo anulás?";
  await s.P.verCierre(12);
  s.botones["Anular y hacer de nuevo"]();
  assert.equal(abiertas.at(-1), "Hacer de nuevo el cierre N° 12");
  assert.equal(s.campos[CONTADO].value, "", "se cuenta de cero");
  s.campos[CONTADO].escribir("150.000");
  s.campos[QUEDA].value = "30.000";
  s.botones[REHACER]();
  await esperar();
  assert.equal(s.envios.length, 0, "falta decir por qué");
  assert.match(s.avisos.at(-1).texto, /por qué/);
  s.campos[MOTIVO].value = "Faltó contar un fajo";
  // Al camping el pedido llega enseguida, pero la copia que se consulta puede tardar un segundo.
  s.P.modo = "remoto";
  const leer = s.P.get;
  let faltan = 2;
  s.P.get = async (ruta) => {
    if (!ruta.startsWith("/caja/cierres/9")) return leer(ruta);
    if (faltan-- > 0) throw Object.assign(new Error("No encontramos el cierre"), { status: 404 });
    return { cierre: { ...cierre, id: 9, efectivo_contado: 150000, queda_en_caja: 30000, retiro: 120000, autorizacion: "ADMIN" }, reemplaza: 12 };
  };
  s.botones[REHACER]();
  await new Promise(r => setTimeout(r, 1100));
  assert.equal(s.envios[0].ruta, "/caja/cierres/12/anular");
  assert.deepEqual({ ...s.envios[0].datos }, { modo: "CONTAR", motivo: "Faltó contar un fajo", revision: "abc", efectivo_contado: 150000, queda_en_caja: 30000 });
  assert.deepEqual(preguntas, [], "sin diferencia no pregunta nada más");
  assert.equal(abiertas.at(-1), "Listo: ahora vale el cierre N° 9");
  assert.deepEqual(impresos, [9]);
});

test("hacer de nuevo un cierre con diferencia pregunta antes, y con la caja ya en uso no toca lo que quedó", async () => {
  const cierre = { id: 12, tipo: "DEFINITIVO", estado: "CERRADO", boca: "Recepción", caja: "Caja 1", caja_id: 5, fecha: "2026-12-23 20:00:00", efectivo_contado: 15000, queda_en_caja: 5000, saldo_esperado: 150000 };
  const s = pantalla({ respuestas: { "/caja/cierres/12": { cierre, ventas_por_forma: [], correcciones: [], anulacion: { revision: "abc", contar: true, reabrir: false, impide_reabrir: "Beto ya está atendiendo la caja", queda_fija: true } },
    "/caja/cierres/9": { cierre: { ...cierre, id: 9 } } }, confirmar: async (_c, o) => { assert.equal(o.titulo, "¿Cerrar con esta diferencia?"); return true; } });
  s.cargar("pantallas/caja.js");
  await s.P.verCierre(12);
  assert.ok(!s.botones["Volver a abrir la caja"], "no se ofrece lo que no se puede hacer");
  s.botones["Anular y hacer de nuevo"]();
  s.campos["¿Por qué lo anulás?"].value = "Contó mal";
  s.campos[CONTADO].escribir("4.000");
  s.botones["Cerrar de nuevo e imprimir"]();
  await esperar();
  assert.equal(s.envios.length, 0);
  assert.match(s.avisos.at(-1).texto, /al menos lo que quedó en la caja/);
  s.campos[CONTADO].escribir("149.000");
  s.botones["Cerrar de nuevo e imprimir"]();
  await esperar();
  assert.deepEqual([s.envios[0].datos.efectivo_contado, s.envios[0].datos.queda_en_caja], [149000, 5000]);
});

test("volver a abrir la caja pide el motivo, no manda importes y ofrece cerrarla de nuevo", async () => {
  const cierre = { id: 12, tipo: "DEFINITIVO", estado: "CERRADO", boca: "Recepción", caja: "Caja 1", caja_id: 5, fecha: "2026-12-23 20:00:00", efectivo_contado: 15000, queda_en_caja: 5000, saldo_esperado: 150000 };
  const s = pantalla({ respuestas: { ...previa, "/caja/cierre/previa": { ...previa["/caja/cierre/previa"], por_rehacer: { id: 12 } }, "/caja/cierres/9": { cierre: { ...cierre, id: 9 } },
    "/caja/cierres/12": { cierre, ventas_por_forma: [], correcciones: [], anulacion: { revision: "abc", contar: true, reabrir: true } } } });
  const abiertas = [];
  s.P.modal = (o) => { abiertas.push(o.titulo); return { cerrar() {} }; };
  s.cargar("pantallas/caja.js");
  await s.P.verCierre(12);
  s.botones["Volver a abrir la caja"]();
  s.botones["Volver a abrir"]();
  await esperar();
  assert.equal(s.envios.length, 0);
  s.campos["¿Por qué lo anulás?"].value = "Falta anular una venta";
  s.botones["Volver a abrir"]();
  await esperar();
  assert.deepEqual({ ...s.envios[0].datos }, { modo: "REABRIR", motivo: "Falta anular una venta", revision: "abc" });
  s.botones["Hacer de nuevo el cierre"]();
  await esperar();
  assert.equal(abiertas.at(-1), "Hacer de nuevo el cierre N° 12 · Caja 1", "la pantalla de cierre dice cuál reemplaza");
  s.campos[CONTADO].escribir("350.000");
  s.botones[CERRAR]();
  await esperar();
  assert.equal(s.envios[1].ruta, "/caja/cierre");
  assert.equal(s.envios[1].datos.por_rehacer_id, 12);
  assert.equal(abiertas.at(-1), "Listo: ahora vale el cierre N° 9");
});

test("el botón de rehacer de una pantalla vieja nunca abre un cierre para otro turno", async () => {
  const s = pantalla({ respuestas: previa });
  s.cargar("pantallas/caja.js");
  let recargas = 0;
  await s.P.cerrarCaja(1, () => { recargas++; }, 25);
  assert.equal(recargas, 1);
  assert.match(s.avisos[0].texto, /N° 25 ya no está pendiente/);
  assert.equal(s.campos[CONTADO], undefined);
  assert.equal(s.envios.length, 0);
});

test("completar un cierre temporal anterior respeta el punto de miles", async () => {
  const s = pantalla();
  s.cargar("pantallas/caja.js");
  s.P.recibirTemporal({ id: 4, boca: "Proveeduría", caja: "Caja 1", usuario_nombre: "Ana", fecha: "2026-12-23 20:00:00", efectivo: {}, efectivo_ventas: 180000, efectivo_cambio: 20000, saldo_esperado: 200000, diferencia: 0 });
  s.campos["Efectivo recibido"].escribir("199.500");
  s.botones["Completar e imprimir"]();
  await esperar();
  assert.equal(s.envios[0].ruta, "/caja/cierres/4/definitivo");
  assert.deepEqual([s.envios[0].datos.recibido_ventas, s.envios[0].datos.recibido_cambio], [199500, 0]);
  s.botones[Object.keys(s.botones).find(b => b.startsWith("Recibí"))]();
  s.botones["Completar e imprimir"]();
  await esperar();
  assert.deepEqual([s.envios[1].datos.recibido_ventas, s.envios[1].datos.recibido_cambio], [200000, 0]);
});

test("el cajero que informa un saldo distinto manda lo que contó", async () => {
  const s = pantalla({ gestor: false, respuestas: { "/caja/estado": { apertura: { id: 7, importe: 30000, fecha: "2026-12-23", verificacion: "PENDIENTE" }, cambio_inicial: 0 } } });
  s.P.puesto = () => ({ caja_id: 1, caja: "Caja 1", boca: "Proveeduría", turno_id: 3 });
  s.cargar("pantallas/caja.js");
  await s.P.verificarApertura(true);
  await esperar();
  s.botones["No coincide"]();
  s.campos["Efectivo que hay en la caja"].value = "25.000";
  s.botones["No coincide"]();
  await esperar();
  assert.equal(s.envios.at(-1).datos.efectivo_encontrado, 25000);
});

test("despachar un pedido de 1.500 unidades manda 1.500, y en kilos conserva los gramos", async () => {
  const s = pantalla();
  s.cargar("pantallas/stock.js");
  s.P.vistaSolicitudes(s.nodo());
  const { acciones, celdas } = s.filas.at(-1);
  const pedido = { id: 5, producto: "Vasos", origen: "Almacén", destino: "Comedor", estado: "PENDIENTE", boca_origen_id: 1, boca_destino_id: 2, cantidad: 1500, unidad: null };
  const despachar = async (fila, texto) => {
    acciones(fila, () => {});
    s.botones.Despachar();                                  // abre la ventana
    const campo = s.campos["Cantidad que despachás"];
    const propuesto = campo.value;
    if (texto !== undefined) campo.value = texto;
    s.botones.Despachar();                                  // confirma
    await esperar();
    return [propuesto, s.envios.at(-1).datos.cantidad];
  };
  assert.deepEqual(await despachar(pedido), ["1500", 1500]);
  assert.deepEqual(await despachar(pedido, "1.200"), ["1500", 1200]);
  const queso = { ...pedido, producto: "Queso", cantidad: 1.5, unidad: "KG" };
  assert.deepEqual(await despachar(queso), ["1,5", 1.5]);
  assert.deepEqual(await despachar(queso, "1.250"), ["1,5", 1.25]);
  assert.equal(celdas.cantidad(1.5, queso), "1,500 kg");
});

// Un lector escribe donde está el cursor: el código del producto siguiente no puede quedar como
// cantidad ni como precio del anterior.
function conLector(s) {
  const leidos = [], lector = {};
  let ventana = null;
  Object.assign(s.P, {
    lectorCodigos: fn => { lector.leer = fn; return () => { lector.leer = null; }; },
    comboProducto: o => { lector.contexto = o.contexto; lector.elegir = producto => o.alElegir({ dato: producto }); return { el: s.nodo(), limpiar() {}, foco() {}, leer: c => leidos.push(c) }; },
    modal: o => (ventana = { cerrar() { ventana = null; o.alCerrar?.(); } }),
    ventanasAbiertas: () => (ventana ? [ventana] : []), hayVentana: () => !!ventana,
  });
  // Lo que escribió el lector ya está en el campo; deshacer lo devuelve a lo que tenía.
  lector.en = (campo, codigo, admiteTexto = false) => {
    const antes = campo?.value;
    if (campo) campo.value += codigo;
    return lector.leer(codigo, { campo, admiteTexto, deshacer() { if (campo) campo.value = antes; } });
  };
  return { leidos, lector, cerrarVentana: () => ventana.cerrar() };
}

test("en «Pedir productos», leer el siguiente suma el que estaba con la cantidad escrita", async () => {
  const s = pantalla();
  const { leidos, lector, cerrarVentana } = conLector(s);
  s.cargar("pantallas/stock.js");
  s.P.formSolicitud("pedido");
  await esperar();
  assert.equal(lector.contexto, "pedido", "se busca en la boca de origen aunque el cajero no la tenga asignada");
  const cantidad = s.campos.Cantidad;
  assert.equal(lector.en(null, "7790001000012"), true);
  assert.deepEqual(leidos, ["7790001000012"], "sin un producto a medio cargar, la lectura busca el producto");
  lector.elegir({ id: 7, nombre: "Agua", unidad: null });
  cantidad.value = "6";
  assert.equal(lector.en(cantidad, "7790001000029"), true);
  assert.deepEqual(leidos.slice(1), ["7790001000029"]);
  lector.elegir({ id: 8, nombre: "Yerba", unidad: null });
  assert.equal(cantidad.value, "1", "el siguiente empieza en uno");
  cantidad.value = "";
  assert.equal(lector.en(cantidad, "7790001000036"), true);
  assert.equal(leidos.length, 2, "con la cantidad vacía no sigue: pide revisarla");
  assert.match(s.avisos.at(-1).texto, /Revisá la cantidad/);
  cantidad.value = "2";
  assert.equal(lector.en(s.nodo({ value: "" }), "PEDIDO-12", true), false, "en Observaciones el Enter sigue su camino");
  s.botones["Enviar solicitud"]();
  await esperar();
  assert.deepEqual(s.envios.at(-1).datos.lineas, [{ producto_id: 7, cantidad: 6 }, { producto_id: 8, cantidad: 2 }]);
  assert.equal(lector.leer, null, "al cerrar la ventana deja de escuchar");
  s.P.formAjusteStock(false);
  await esperar();
  lector.elegir({ id: 9, nombre: "Pan", unidad: null, stock_boca: 4 });
  s.campos.Cantidad.value = "3";
  assert.equal(lector.en(s.campos.Cantidad, "7790001000043"), true);
  assert.equal(s.campos.Cantidad.value, "3");
  assert.equal(leidos.at(-1), "7790001000043");
  cerrarVentana();
  assert.equal(lector.leer, null);
});

test("Sumar stock desde Mi AJB ofrece a Supervisión sólo su boca asignada, aun sin Almacén", async () => {
  const s = pantalla();
  const { lector } = conLector(s);
  s.P.esAdmin = () => false;
  s.P.predioCodigo = "MIRAMAR";
  s.P.estado.sesion = {
    usuario: { rol: "SUPERVISOR", bocas: [3] },
    puestos: [{ boca_id: 1, boca: "Almacén", es_almacen: true }, { boca_id: 3, boca: "Eventos" }],
  };
  s.cargar("pantallas/stock.js");
  s.P.formAjusteStock(true);
  await esperar();
  assert.deepEqual(Array.from(s.campos.Boca.options, o => o.valor), [3]);
  lector.elegir({ id: 8, nombre: "Queso", unidad: "KG", stock_boca: 2 });
  s.campos.Cantidad.value = "0,325";
  s.campos.Motivo.value = "RECUENTO";
  s.botones["Registrar alta"]();
  await esperar();
  assert.deepEqual(s.envios, [{ ruta: "/altas", datos: { boca_id: 3, producto_id: 8, cantidad: 0.325, motivo: "RECUENTO", observaciones: "" } }]);
  s.P.estado.sesion.usuario.bocas = [];
  s.P.formAjusteStock(true);
  await esperar();
  assert.equal(s.P.hayVentana(), false);
});

test("Bajar stock ofrece sólo bocas propias de Supervisión y descuenta en la elegida", async () => {
  const s = pantalla();
  const { lector } = conLector(s);
  s.P.esAdmin = () => false;
  s.P.estado.sesion = {
    usuario: { rol: "SUPERVISOR", bocas: [1, 3] }, predio: { codigo: "MIRAMAR" },
    puestos: [{ boca_id: 1, boca: "Almacén", es_almacen: true }, { boca_id: 2, boca: "Comedor" }, { boca_id: 3, boca: "Eventos" }],
  };
  s.cargar("pantallas/stock.js");
  s.P.formAjusteStock(false);
  await esperar();
  assert.deepEqual(Array.from(s.campos.Boca.options, o => o.valor), [1, 3]);
  assert.equal(s.campos.Boca.value, 1);
  lector.elegir({ id: 7, nombre: "Agua", stock_boca: 6 });
  s.campos.Boca.value = "3";
  s.campos.Boca.eventos.change[0]();
  s.botones["Dar de baja"]();
  assert.equal(s.envios.length, 0, "al cambiar de boca se vuelve a elegir el producto");
  lector.elegir({ id: 8, nombre: "Queso", unidad: "KG", stock_boca: 2 });
  s.campos.Cantidad.value = "0,325";
  s.campos.Motivo.value = "INSUMO";
  s.campos.Observaciones.value = "Cocina";
  s.botones["Dar de baja"]();
  await esperar();
  assert.deepEqual(s.envios, [{ ruta: "/bajas", datos: { boca_id: 3, producto_id: 8, cantidad: 0.325, motivo: "INSUMO", observaciones: "Cocina" } }]);
});

test("Supervisión registra un traspaso directo entre sus bocas de Miramar sin dar de baja el producto", async () => {
  const s = pantalla();
  const { lector } = conLector(s);
  s.P.esAdmin = () => false;
  s.P.estado.sesion = {
    usuario: { rol: "SUPERVISOR", bocas: [2, 3] }, predio: { codigo: "MIRAMAR" },
    puestos: [{ boca_id: 2, boca: "Comedor", es_origen: true }, { boca_id: 3, boca: "Eventos", es_destino: true }],
  };
  s.cargar("pantallas/stock.js");
  s.P.formSolicitud("traspaso");
  await esperar();
  s.campos["Llega a (boca de destino)"].value = "3";
  lector.elegir({ id: 7, nombre: "Agua", unidad: null });
  s.campos.Cantidad.value = "6";
  s.botones["Registrar traspaso"]();
  await esperar();
  assert.deepEqual(s.envios, [{ ruta: "/traspasos", datos: { boca_origen_id: 2, boca_destino_id: 3,
    observaciones: "", baja_automatica: false, confirmar_fraccionado: false, lineas: [{ producto_id: 7, cantidad: 6 }] } }]);
});

test("limpiar la búsqueda de un envío conserva los productos agregados, las bocas y la observación", async () => {
  const s = pantalla();
  const { lector } = conLector(s);
  s.P.opciones = async () => [{ valor: 1, texto: "Almacén", es_almacen: true }, { valor: 2, texto: "Comedor" }];
  s.cargar("pantallas/stock.js");
  s.P.formSolicitud("envio");
  await esperar();
  s.campos["Llega a (boca de destino)"].value = "2";
  s.campos.Observaciones.value = "Para el viernes";
  lector.elegir({ id: 7, nombre: "Agua", unidad: null });
  s.campos.Cantidad.value = "6";
  s.botones.Agregar();
  lector.elegir({ id: 9, nombre: "Yerba", unidad: null });
  s.botones["Limpiar filtros"]();
  assert.equal(s.envios.length, 0);
  s.botones.Despachar();
  await esperar();
  assert.deepEqual(s.envios, [{ ruta: "/envios", datos: { boca_origen_id: 1, boca_destino_id: 2,
    observaciones: "Para el viernes", baja_automatica: false, lineas: [{ producto_id: 7, cantidad: 6 }] } }]);
});

test("en Compras, Supervisión con Almacén puede crear el producto leído y seguir la compra, sin dar de alta proveedores", async () => {
  function abrir(rol, almacen) {
    const producto = { id: 19, nombre: "Agua", codigo: "7790001000029", precio_compra: 1100, precio_venta: 1700 };
    const s = pantalla({ respuestas: { "/productos/19": { producto } } });
    const ventanas = new Map(), altas = [];
    let abrirCompra, proveedor, combo;
    s.P.estado.sesion = { usuario: { rol }, puestos: [{ es_almacen: almacen }] };
    s.P.esAdmin = () => rol === "ADMIN";
    s.P.ruta = { registrar(patron, fn) { if (patron.test("/compras/nueva")) abrirCompra = fn; } };
    s.P.continuidad = { registrarVentana: (k, fn) => ventanas.set(k, fn), datosPantalla: () => null, guardarPantalla() {} };
    s.P.vacio = s.nodo;
    s.P.combo = o => { proveedor = o; return { el: s.nodo() }; };
    s.P.comboProducto = o => { combo = o; return { el: s.nodo(), fijar() {}, limpiar() {}, foco() {} }; };
    s.P.lectorCodigos = () => () => {};
    s.P.formProducto = (base, alGuardar) => { altas.push(base); alGuardar({ id: producto.id }); };
    s.cargar("pantallas/compras.js");
    abrirCompra(s.nodo());
    return { ...s, producto, ventanas, altas, proveedor, combo };
  }
  const s = abrir("SUPERVISOR", true);
  assert.equal(s.proveedor.accionExtra, null);
  assert.equal(s.ventanas.has("compra-proveedor-nuevo"), false);
  assert.ok(s.ventanas.has("compra-producto-nuevo"));
  s.combo.alEnterSinCoincidencia(s.producto.codigo);
  await esperar();
  assert.equal(s.altas[0].codigo, s.producto.codigo);
  assert.ok(s.campos.Cantidad.enfocado);
  s.botones.Agregar();
  const [linea] = JSON.parse(s.guardado["predio.compra-borrador"]).lineas;
  assert.equal(linea.producto.id, s.producto.id);
  assert.equal(linea.precio_unitario, s.producto.precio_compra);
  s.botones["Nuevo producto"]();
  assert.equal(s.altas.length, 2);

  const sinAlmacen = abrir("SUPERVISOR", false);
  assert.equal(sinAlmacen.combo, undefined);
  assert.equal(sinAlmacen.ventanas.size, 0);
  const cajero = abrir("CAJERO", true);
  assert.equal(cajero.botones["Nuevo producto"], undefined);
  assert.equal(cajero.ventanas.has("compra-producto-nuevo"), false);
  cajero.combo.alEnterSinCoincidencia(s.producto.codigo);
  assert.match(cajero.avisos.at(-1).texto, /Supervisión o Administración/);
  const admin = abrir("ADMIN", false);
  assert.ok(admin.botones["Nuevo producto"]);
  assert.ok(admin.proveedor.accionExtra);
  assert.ok(admin.ventanas.has("compra-proveedor-nuevo"));
});

test("al cargar una compra, leer el siguiente no cambia la cantidad ni el precio del anterior", async () => {
  const s = pantalla();
  const { leidos, lector } = conLector(s);
  const rutas = [];
  s.P.ruta = { registrar: (_patron, fn, o) => rutas.push({ fn, titulo: o?.titulo }), ir() {} };
  s.P.hoy = () => "2026-12-23";
  s.P.combo = () => ({ el: s.nodo(), fijar() {}, limpiar() {}, foco() {} });
  s.P.continuidad = { registrarVentana() {}, datosPantalla: () => null, guardarPantalla() {} };
  s.cargar("pantallas/compras.js");
  rutas.find(r => r.titulo === "Cargar compra").fn(s.nodo());
  lector.elegir({ id: 7, nombre: "Agua", codigo: "1", precio_compra: 900, precio_venta: 1600 });
  const cantidad = s.campos.Cantidad, precio = s.campos["Precio unitario"];
  cantidad.value = "24";
  assert.equal(lector.en(cantidad, "7790001000029"), true);
  assert.deepEqual(leidos, ["7790001000029"]);
  lector.elegir({ id: 8, nombre: "Yerba", codigo: "2", precio_compra: 3900, precio_venta: 5800 });
  precio.value = "4.100";
  assert.equal(lector.en(precio, "7790001000036"), true);
  lector.elegir({ id: 9, nombre: "Pan", codigo: "3", precio_compra: 2100, precio_venta: 3200 });
  precio.value = "";
  assert.equal(lector.en(precio, "7790001000043"), true);
  assert.equal(leidos.length, 2, "sin precio no sigue");
  assert.match(s.avisos.at(-1).texto, /Cargá el precio unitario/);
  const lineas = JSON.parse(s.guardado["predio.compra-borrador"]).lineas.map(l => [l.producto.id, l.cantidad, l.precio_unitario]);
  assert.deepEqual(lineas, [[7, 24, 900], [8, 1, 4100]]);
  const borrador = s.guardado["predio.compra-borrador"];
  s.campos["Filtrar productos"].escribir("agua");
  s.botones["Limpiar filtros"]();
  assert.equal(s.campos["Filtrar productos"].value, "");
  assert.equal(s.guardado["predio.compra-borrador"], borrador);
  assert.equal(s.envios.length, 0);
});

function cargarCompra(opciones) {
  const s = pantalla(opciones);
  const { lector } = conLector(s);
  const rutas = [];
  s.P.estado.sesion = { usuario: { rol: "SUPERVISOR" }, puestos: [{ es_almacen: true }] };
  s.P.esAdmin = () => false;
  s.P.ruta = { registrar: (patron, abrir) => rutas.push({ patron, abrir }),
    ir(ruta) {
      if (ruta === "/compras") return;
      const r = rutas.find(r => r.patron.test(ruta));
      return r.abrir(s.nodo(), ruta.match(r.patron).slice(1));
    } };
  s.P.combo = o => { s.proveedor = o; return { el: s.nodo() }; };
  s.P.continuidad = { registrarVentana() {}, datosPantalla: () => null, guardarPantalla() {} };
  s.cargar("precio-venta.js");
  s.cargar("pantallas/compras.js");
  s.lector = lector;
  return s;
}

test("Supervisión borra sólo la fecha de factura, recupera el borrador y confirma con remito", async () => {
  const s = cargarCompra();
  s.P.ruta.ir("/compras/nueva");
  assert.equal(s.campos["Fecha de la factura"].value, "");
  s.proveedor.alElegir({ valor: 1, texto: "Proveedor" });
  s.campos.Factura.escribir("A-1");
  assert.equal(s.campos["Fecha de la factura"].value, s.P.hoy());
  s.campos["Fecha de la factura"].escribir("2026-12-20");
  s.campos.Remito.escribir("R-1");
  s.campos["Fecha del remito"].escribir("2026-12-21");
  s.lector.elegir({ id: 7, nombre: "Agua", precio_compra: 900 });
  s.botones.Agregar();
  s.campos["Total de la factura"].escribir("900");
  s.botones["Borrar fecha"]();
  s.P.ruta.ir("/compras/nueva");
  assert.equal(s.campos["Fecha de la factura"].value, "");
  assert.equal(s.campos.Factura.value, "A-1");
  s.botones["Revisar compra"]();
  assert.equal(s.botones["Confirmar compra"], undefined, "si hay factura todavía hace falta su fecha");
  s.campos.Factura.escribir("");
  s.botones["Revisar compra"]();
  s.botones["Confirmar compra"]();
  await esperar();
  const { datos } = s.envios[0];
  assert.deepEqual([datos.proveedor_id, datos.factura, datos.fecha_factura, datos.remito, datos.fecha_remito, datos.items[0].producto_id],
    [1, "", null, "R-1", "2026-12-21", 7]);
  assert.equal(s.guardado["predio.compra-borrador"], undefined);
});

test("Limpiar compra requiere confirmación y sólo descarta la carga nueva de esta pestaña", async () => {
  let aceptar = false;
  const s = cargarCompra({ confirmar: async (_texto, o) => { assert.equal(o.peligro, true); return aceptar; } });
  const clave = "predio.compra-borrador";
  s.guardado[clave] = JSON.stringify({ operacion: "a".repeat(32), lineas: [] });
  s.guardado.otro = "conservar";
  s.P.ruta.ir("/compras/nueva");
  s.proveedor.alElegir({ valor: 1, texto: "Proveedor" });
  s.campos.Factura.escribir("A-1");
  s.campos.Observaciones.escribir("Nota");
  s.lector.elegir({ id: 7, nombre: "Agua", precio_compra: 900 });
  s.botones.Agregar();
  s.campos["Filtrar productos"].escribir("agua");
  const antes = s.guardado[clave];
  await s.botones["Limpiar compra"]();
  assert.equal(s.guardado[clave], antes);
  assert.equal(s.campos["Filtrar productos"].value, "agua");
  aceptar = true;
  await s.botones["Limpiar compra"]();
  assert.deepEqual(s.guardado, { otro: "conservar" });
  assert.equal(s.proveedor.valor, null);
  for (const campo of ["Factura", "Fecha de la factura", "Filtrar productos", "Observaciones"]) assert.equal(s.campos[campo].value, "");
  s.campos.Remito.escribir("R-2");
  const nuevo = JSON.parse(s.guardado[clave]);
  assert.deepEqual(nuevo.lineas, []);
  assert.equal(nuevo.operacion, undefined);
  assert.equal(s.envios.length, 0);
});

test("una compra temporal ya recibida no permite limpiar el borrador de otra compra", async () => {
  const compra = { id: 2, estado: "TEMPORAL", proveedor_id: 1, proveedor: "Proveedor", fecha_factura: "2026-12-20" };
  const s = cargarCompra({ respuestas: { "/compras/2": { compra, items: [], revision: 3 } } });
  s.guardado["predio.compra-borrador"] = "otro borrador";
  await s.P.ruta.ir("/compras/2/editar");
  assert.equal(s.botones["Limpiar compra"], undefined);
  s.botones["Borrar fecha"]();
  assert.equal(s.campos["Fecha de la factura"].value, "");
  assert.equal(s.guardado["predio.compra-borrador"], "otro borrador");
  assert.equal(s.envios.length, 0);
});

test("Compras conserva milésimos al sugerir, agregar, editar y confirmar, y suma renglones en centavos", async () => {
  const s = pantalla();
  const { lector } = conLector(s);
  let abrir, proveedor;
  const numeros = [];
  s.P.ruta = { registrar(patron, fn) { if (patron.test("/compras/nueva")) abrir = fn; }, ir() {} };
  s.P.combo = o => { proveedor = o; return { el: s.nodo() }; };
  s.P.continuidad = { registrarVentana() {}, datosPantalla: () => null, guardarPantalla() {} };
  s.P.marcarAlEntrar = n => { numeros.push(n); return n; };
  s.cargar("precio-venta.js");
  s.cargar("pantallas/compras.js");
  abrir(s.nodo());
  proveedor.alElegir({ valor: 1, texto: "Proveedor" });
  s.campos.Factura.escribir("A-1");
  lector.elegir({ id: 7, nombre: "Fiambre", precio_compra: 13.001, ultimo_costo: 1.234 });
  assert.equal(s.campos["Precio unitario"].value, "1,234");
  s.campos.Cantidad.value = "3.750";
  s.campos["Precio unitario"].value = "12,3456";
  s.botones.Agregar();
  assert.equal(numeros.length, 0);
  s.campos["Precio unitario"].value = "12,345";
  s.botones.Agregar();
  assert.equal(JSON.parse(s.guardado["predio.compra-borrador"]).lineas[0].precio_unitario, 12.345);
  const costo = numeros.at(-1);
  costo.value = "12,347";
  for (const fn of costo.eventos.change) fn({});
  assert.equal(costo.value, "12,347");
  lector.elegir({ id: 8, nombre: "Otro", precio_compra: 10.075 });
  s.botones.Agregar();
  s.campos["Total de la factura"].escribir("46.311,33"); // 3.750 × 12,347 + 10,08
  s.botones["Revisar compra"]();
  s.botones["Confirmar compra"]();
  await esperar();
  const { datos } = s.envios[0];
  assert.equal(datos.redondeo_confirmado, 0);
  assert.equal(datos.total_factura, 46311.33);
  assert.deepEqual(datos.items.map(i => [i.cantidad, i.precio_unitario, i.costo_referencia]), [[3750, 12.347, 13.001], [1, 10.075, 10.075]]);
});

function revisarRedondeo(total, productos = [[1, 100]]) {
  const s = pantalla();
  const { lector } = conLector(s);
  const { P, nodo } = s;
  let abrir, proveedor;
  P.estado.sesion = { usuario: { rol: "SUPERVISOR" }, puestos: [{ es_almacen: true }] };
  P.esAdmin = () => false;
  P.ruta = { registrar(patron, fn) { if (patron.test("/compras/nueva")) abrir = fn; }, ir() {} };
  P.combo = o => { proveedor = o; return { el: nodo() }; };
  P.continuidad = { registrarVentana() {}, datosPantalla: () => null, guardarPantalla() {} };
  const { h, check } = P;
  P.h = (tag, ...hijos) => Object.assign(h(tag, ...hijos), { hijos });
  P.reemplazar = (_destino, contenido) => {
    if (contenido.tag === "div.resumen-cuentas") s.resumen = contenido.hijos.at(-1);
    if (contenido.tipo === "error") s.error = contenido.texto;
  };
  P.mensaje = (texto, tipo) => ({ texto, tipo });
  P.check = (texto, marcado, ayuda, cambio) => {
    const control = check(texto, marcado, ayuda, cambio);
    if (texto.startsWith("Aplicar redondeo")) s.casilla = { texto, marcar(valor) { control.input.checked = valor; cambio(valor); } };
    return control;
  };
  P.modal = o => {
    s.mensaje = o.contenido.hijos[0];
    s.confirmar = o.acciones.at(-1);
    return { cerrar() {} };
  };
  s.cargar("precio-venta.js");
  s.cargar("pantallas/compras.js");
  abrir(nodo());
  proveedor.alElegir({ valor: 1, texto: "Proveedor" });
  s.campos.Factura.escribir("A-1");
  productos.forEach(([cantidad, precio_compra], i) => {
    lector.elegir({ id: i + 1, nombre: "Producto " + i, precio_compra, precio_venta: 8000, margen: 30 });
    s.campos.Cantidad.value = String(cantidad);
    s.botones.Agregar();
  });
  s.campos["Total de la factura"].escribir(total);
  s.botones["Revisar compra"]();
  return s;
}

test("Compras muestra el centavo de diferencia como redondeo automático y respeta el total facturado", async () => {
  const productos = [[30, 5535.288], [30, 4942.22], [30, 3953.757], ...Array(10).fill([30, 5000]), [1, 62138.01]];
  const s = revisarRedondeo("1.995.075,95", productos); // Los 14 renglones suman 1.995.075,96.
  assert.equal(s.resumen.tag, "div.fuerte.cuadra");
  assert.deepEqual(s.resumen.hijos.map(n => n.hijos[0]), ["Redondeo automático", "-$ 0,01"]);
  assert.equal(s.mensaje.tipo, "ok");
  assert.match(s.mensaje.texto, /Se aplicará un redondeo de -\$ 0,01.*\$ 1\.995\.075,95/);
  assert.equal(s.casilla, undefined);
  assert.equal(s.confirmar.disabled, false);
  s.botones["Confirmar compra"]();
  await esperar();
  const { ruta, datos } = s.envios[0];
  assert.equal(ruta, "/compras");
  assert.equal(datos.redondeo_confirmado, -0.01);
  assert.equal(datos.total_factura, 1995075.95);
  assert.deepEqual(datos.items.map(i => [i.cantidad, i.precio_unitario]), productos);
  assert.ok(datos.items.every(i => !i.actualizar_precio));
});

test("Compras admite hasta cinco centavos en ambos sentidos y pide confirmar los redondeos mayores admisibles", () => {
  for (const total of ["99,95", "100,05"]) {
    const s = revisarRedondeo(total);
    assert.equal(s.resumen.tag, "div.fuerte.cuadra");
    assert.equal(s.mensaje.tipo, "ok");
    assert.equal(s.casilla, undefined);
    assert.equal(s.confirmar.disabled, false);
  }
  for (const [total, ajuste] of [["99,94", "-$ 0,06"], ["100,06", "$ 0,06"]]) {
    const s = revisarRedondeo(total);
    assert.deepEqual(s.resumen.hijos.map(n => n.hijos[0]), ["Redondeo a confirmar", ajuste]);
    assert.equal(s.mensaje.tipo, "aviso");
    assert.equal(s.casilla.texto, "Aplicar redondeo de " + ajuste);
    assert.equal(s.confirmar.disabled, true);
    s.casilla.marcar(true);
    assert.equal(s.confirmar.disabled, false);
    s.casilla.marcar(false);
    assert.equal(s.confirmar.disabled, true);
  }
});

test("Compras destaca y bloquea las diferencias que exceden el redondeo admisible", () => {
  for (const total of ["98,99", "101,01"]) {
    const s = revisarRedondeo(total);
    assert.equal(s.resumen.tag, "div.fuerte.no-cuadra");
    assert.equal(s.resumen.hijos[0].hijos[0], "Diferencia de factura");
    assert.match(s.error, /supera el redondeo admisible de \$ 1,00/);
    assert.equal(s.botones["Confirmar compra"], undefined);
    assert.equal(s.envios.length, 0);
  }
});

test("al corregir la cantidad de una compra, el costo del mismo renglón conserva el cursor", async () => {
  const s = pantalla();
  const { lector } = conLector(s);
  const rutas = [];
  s.P.ruta = { registrar: (_patron, fn, o) => rutas.push({ fn, titulo: o?.titulo }), ir() {} };
  s.P.hoy = () => "2026-12-23";
  s.P.combo = () => ({ el: s.nodo(), fijar() {}, limpiar() {}, foco() {} });
  s.P.continuidad = { registrarVentana() {}, datosPantalla: () => null, guardarPantalla() {} };
  const numeros = [];
  s.P.marcarAlEntrar = n => { numeros.push(n); return n; };
  s.cargar("pantallas/compras.js");
  rutas.find(r => r.titulo === "Cargar compra").fn(s.nodo());
  lector.elegir({ id: 7, nombre: "Agua", codigo: "1", precio_compra: 900, precio_venta: 1600 });
  s.campos.Cantidad.value = "24";
  assert.equal(lector.en(s.campos.Cantidad, "7790001000029"), true);
  const [cantidad, costo] = numeros.slice(-2), dibujados = numeros.length;
  const cambiar = (n, texto) => { n.value = texto; for (const fn of n.eventos.change) fn({}); };
  cambiar(cantidad, "1.200");
  assert.equal(numeros.length, dibujados, "la lista no se vuelve a dibujar");
  assert.equal(cantidad.value, "1200", "queda el número que se entendió");
  cambiar(costo, "850,50");
  cambiar(cantidad, "nada");
  assert.equal(cantidad.value, "1200", "un texto que no se entiende no cambia lo cargado");
  const lineas = JSON.parse(s.guardado["predio.compra-borrador"]).lineas.map(l => [l.producto.id, l.cantidad, l.precio_unitario]);
  assert.deepEqual(lineas, [[7, 1200, 850.5]]);
});
