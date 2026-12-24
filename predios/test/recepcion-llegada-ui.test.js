"use strict";

// Las pantallas reales de Recepción (recepcion.js y componentes.js) sobre un DOM mínimo: desde la ficha
// de una reserva, «Registrar llegada» y «Registrar salida» piden sólo lo que hace falta en ese momento.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const PUBLICO = path.join(__dirname, "../public/js");
const HOY = "2027-01-09";
const resolver = async (vueltas = 8) => { for (let i = 0; i < vueltas; i++) await new Promise((r) => setImmediate(r)); };
const persona = (dni, apellido, extra) => ({ dni, apellido, nombre: "Huésped", parentesco_id: 1, tipo_persona_id: 2, entrada: null, salida: null, salida_prevista: null, ...extra });
const ANA = persona("20111222", "Acosta"), BETO = persona("30111222", "Benítez"), CELIA = persona("40111222", "Costa");
const OPCIONES = { servicios: [{ id: 1, nombre: "Cabañas" }, { id: 2, nombre: "Camping", tipo_codigo: "CUPO_NUMERADO" }],
  recursos: [{ id: 11, nombre: "Cabaña 1", servicio_id: 1 }, { id: 21, nombre: "Parcela", servicio_id: 2 }],
  regimenes: [{ id: 1, nombre: "Base" }], servicio_regimenes: [], parentescos: [{ id: 1, nombre: "Titular" }, { id: 5, nombre: "Otro" }], adicionales: [] };

function recepcion(personas, extra = {}) {
  const rutas = [], envios = [], avisos = [], navegaciones = [];
  class Elemento {
    constructor(tag, clases = []) {
      Object.assign(this, { tag, clases, hijos: [], attrs: {}, events: {}, style: {}, hidden: false, disabled: false, checked: false, type: "", min: "", max: "" });
      const lista = this.classList = { add: (...n) => n.forEach((c) => lista.contains(c) || this.clases.push(c)), remove: (...n) => { this.clases = this.clases.filter((c) => !n.includes(c)); },
        contains: (n) => this.clases.includes(n), toggle: (n, si) => lista[si ? "add" : "remove"](n) };
    }
    get isConnected() { return true; }
    get value() { return this.tag !== "select" ? this._value ?? "" : this._value ?? (this.hijos.find((o) => o.selected) || this.hijos[0] || {}).value ?? ""; }
    set value(v) { this._value = String(v); }
    get textContent() { return this.hijos.map((n) => n instanceof Elemento ? n.textContent : String(n)).join(""); }
    set textContent(v) { this.hijos = [String(v)]; }
    get firstChild() { return this.hijos[0]; }
    appendChild(n) { this.hijos.push(n); return n; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    addEventListener(k, fn) { (this.events[k] ||= []).push(fn); }
    todos() { return this.hijos.flatMap((n) => n instanceof Elemento ? [n, ...n.todos()] : []); }
    querySelectorAll(s) {
      if (s === 'input[type="date"]:not(:disabled)') return this.todos().filter((n) => n.tag === "input" && n.type === "date" && !n.disabled);
      return this.todos().filter((n) => s[0] === "." ? n.clases.includes(s.slice(1)) : n.tag === s);
    }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    checkValidity() { return !!this.value && (!this.min || this.value >= this.min) && (!this.max || this.value <= this.max); }
    reportValidity() {}
    focus() {}
    click() { for (const fn of this.events.click || []) fn({ currentTarget: this, preventDefault() {} }); }
  }
  function h(nombre, attrs, ...hijos) {
    const partes = nombre.split(/(?=[.#])/);
    const n = new Elemento(partes[0], partes.slice(1).filter((p) => p[0] === ".").map((p) => p.slice(1)));
    if (attrs instanceof Elemento || Array.isArray(attrs) || typeof attrs !== "object" || attrs === null) { hijos.unshift(attrs); attrs = {}; }
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (["value", "hidden", "checked", "disabled", "type"].includes(k)) n[k] = v;
      else if (k !== "style") n.setAttribute(k, v);
    }
    for (const x of hijos.flat(Infinity)) if (x !== null && x !== undefined && x !== false) n.appendChild(x);
    return n;
  }
  const reserva = { id: 7, version: 3, titular_dni: "20111222", titular_nombre: "Acosta, Ana", estado: "Aprobada", tipo: "GENERAL", servicio: "Cabañas", servicio_id: 1, recurso: "Cabaña 1",
    recurso_id: 11, regimen_id: 1, fecha_inicio: "2027-01-08", fecha_fin: "2027-01-16", manual: null, precio_total: 90000, cupon: { codigo: 5, importe: 100, nombre: "Verano" }, personas, vehiculos: [], adicionales: [], ...extra };
  const cuenta = { personas: [], movimientos: [], pendiente: 0, neto_consumos: 0, consumos: 0 };
  const P = {
    h, cache: {}, estado: { sesion: { usuario: { gestionar_reservas: 1 } } }, hoy: () => HOY, esAdmin: () => false, puedeGestionarCajas: () => false, puesto: () => null,
    vaciar(n) { n.hijos = []; }, reemplazar(n, ...hijos) { n.hijos = []; for (const x of hijos.flat(Infinity)) if (x !== null && x !== undefined && x !== false) n.appendChild(x); return n; },
    f: { pesos: (v) => "$ " + Number(v), numero: String, saldo: (v) => "$ " + Number(v), fecha: String, fechaHora: String, sinCorte: (t) => t, cuantos: (n, uno, varios) => n + " " + (n === 1 ? uno : varios) },
    ruta: { registrar: (patron, pantalla) => rutas.push({ patron, pantalla }), query: () => P.consulta, ir: (destino) => { navegaciones.push(destino); } }, consulta: {},
    continuidad: { datosPantalla: () => null, guardarPantalla() {}, registrarVentana() {} },
    sumarDias: (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10), redondear: Number, importeDe: Number, qs: () => "",
    get: async (url) => JSON.parse(JSON.stringify(url === "/recepcion/opciones" ? OPCIONES : url === "/recepcion/familia" ? { titular: ANA, personas: [ANA] } :
      { reserva, cuenta, adicionales: [], historial: [], comprobantes: [] })),
    post: async (url, cuerpo) => {
      envios.push({ url, cuerpo: JSON.parse(JSON.stringify(cuerpo)) });
      return url === "/recepcion/cotizar" ? { total: 90000, diferencia: 0, fecha_fin: cuerpo.fecha_fin, personas: [], cuenta, cotizacion_esperada: "x" } : { id: 7, mensaje: "Reserva T-7 guardada" };
    },
    error: (e) => avisos.push(e.message), aviso: (texto) => avisos.push(texto), icono: () => h("svg"), chip: (t) => h("span", t), dato: (t, v) => h("div", t, " ", v), textoTabla: (t) => t,
    contable: { listaReserva: () => null }, btn: (texto, o = {}) => Object.assign(h("button", { onclick: o.onclick }, texto || o.etiqueta || ""), { tipo: o.tipo }),
    ejecutar: (_boton, fn) => Promise.resolve().then(fn).catch((e) => { avisos.push(e.message); }),
  };
  const entorno = { window: { P, crypto: webcrypto, addEventListener() {} }, document: { getElementById: () => null, addEventListener() {} }, location: { hash: "" }, setTimeout };
  for (const archivo of ["componentes.js", "pantallas/recepcion.js"]) {
    const propias = { btn: P.btn, dato: P.dato, chip: P.chip };
    vm.runInNewContext(fs.readFileSync(path.join(PUBLICO, archivo), "utf8"), entorno, { filename: archivo });
    Object.assign(P, propias);
  }
  let pantalla;
  const s = {
    envios, avisos, navegaciones,
    async abrir(destino) {
      const [camino, consulta = ""] = destino.split("?");
      const { patron, pantalla: montar } = rutas.find((r) => r.patron.test(camino));
      P.consulta = Object.fromEntries(new URLSearchParams(consulta));
      pantalla = new Elemento("div");
      await montar(pantalla, patron.exec(camino).slice(1));
      await resolver();
    },
    botones: () => pantalla.todos().filter((n) => n.tag === "button").map((b) => b.textContent),
    boton: (texto) => pantalla.todos().find((n) => n.tag === "button" && n.textContent === texto),
    tocar: async (texto) => { assert.ok(s.boton(texto), "falta el botón " + texto + ": " + s.botones().join(" | ")); s.boton(texto).click(); await resolver(); },
    marcas: () => pantalla.querySelectorAll(".rec-marca").map((fila) => fila.querySelector("input")),
    marcar: (i, si) => { const m = s.marcas()[i]; m.checked = si; m.onchange(); },
    campos: () => pantalla.querySelectorAll(".campo-etiqueta").map((n) => n.textContent),
    texto: () => pantalla.textContent,
  };
  return s;
}
const entradas = (envio) => envio.cuerpo.personas.map((p) => p.entrada || null);
const salidas = (envio) => envio.cuerpo.personas.map((p) => p.salida || null);

test("la ficha ofrece «Registrar llegada» mientras falte alguien y se esté dentro de la estadía", async () => {
  const botones = async (personas, extra) => { const s = recepcion(personas, extra); await s.abrir("/recepcion/7"); return s; };
  const nadie = await botones([ANA, BETO]);
  assert.equal(nadie.boton("Registrar llegada").tipo, "primario");
  assert.ok(!nadie.boton("Registrar salida"));
  await nadie.tocar("Registrar llegada");
  assert.deepEqual(nadie.navegaciones, ["/recepcion/7/editar?accion=llegada"]);

  const uno = await botones([{ ...ANA, entrada: "2027-01-08" }, BETO]);
  assert.equal(uno.boton("Registrar llegada").tipo, "secundario", "con huéspedes presentes, lo principal es la salida");
  assert.equal(uno.boton("Registrar salida").tipo, "primario");

  for (const [motivo, personas, extra] of [
    ["ya llegaron todos", [{ ...ANA, entrada: HOY }, { ...BETO, entrada: HOY }]],
    ["la estadía empieza mañana", [ANA], { fecha_inicio: "2027-01-10" }],
    ["la estadía ya terminó", [ANA], { fecha_fin: "2027-01-08", fecha_inicio: "2027-01-02" }],
    ["la reserva está cancelada", [ANA], { estado: "Cancelada" }],
  ]) assert.ok(!(await botones(personas, extra)).boton("Registrar llegada"), motivo);
});

test("con «Llegaron todos» y «Guardar llegada» ingresa el grupo sin tocar el precio ni el cupón", async () => {
  const s = recepcion([ANA, BETO, CELIA]);
  await s.abrir("/recepcion/7/editar?accion=llegada");
  assert.match(s.texto(), /Registrar llegada · T-7/);
  for (const ajeno of ["Precio acordado ($)", "Cupón de descuento o promoción", "Salida prevista", "Recurso", "Motivo del cambio", "DNI"]) assert.ok(!s.campos().includes(ajeno), ajeno);
  assert.ok(s.boton("Agregar vehículo"), "el auto se carga en la misma pantalla");
  assert.deepEqual(s.marcas().map((m) => m.checked), [false, false, false], "no se da por llegado a nadie");

  await s.tocar("Guardar llegada");
  assert.deepEqual(s.avisos, ["Marcá quiénes llegaron."]);
  assert.equal(s.envios.length, 0);

  await s.tocar("Llegaron todos");
  assert.deepEqual(s.marcas().map((m) => m.checked), [true, true, true]);
  await s.tocar("Guardar llegada");
  assert.deepEqual(s.envios.map((e) => e.url), ["/recepcion/cotizar", "/recepcion/guardar"], "sin cambio de importe se guarda en un paso");
  const guardado = s.envios[1];
  assert.deepEqual(entradas(guardado), [HOY, HOY, HOY]);
  assert.deepEqual(salidas(guardado), [null, null, null]);
  assert.equal(guardado.cuerpo.manual, null);
  assert.ok(!("cupon_codigo" in guardado.cuerpo), "el cupón de la reserva no se vuelve a pedir");
  assert.deepEqual(s.navegaciones, ["/recepcion/7?ingreso=1"]);
});

test("si llega una parte del grupo, ingresa sólo esa parte y quien ya estaba conserva su fecha", async () => {
  const s = recepcion([{ ...ANA, entrada: "2027-01-08" }, BETO, CELIA]);
  await s.abrir("/recepcion/7/editar?accion=llegada");
  assert.equal(s.marcas().length, 2, "quien ya llegó no se vuelve a preguntar");
  s.marcar(0, true); s.marcar(1, true); s.marcar(1, false);
  await s.tocar("Guardar llegada");
  assert.deepEqual(entradas(s.envios[1]), ["2027-01-08", HOY, null]);

  const ultima = recepcion([{ ...ANA, entrada: "2027-01-08" }, BETO]);
  await ultima.abrir("/recepcion/7/editar?accion=llegada");
  assert.deepEqual(ultima.marcas().map((m) => m.checked), [true], "si falta una sola persona, ya viene marcada");
  assert.ok(!ultima.boton("Llegaron todos"));
});

test("en la salida, «Salen todos» marca al grupo y se puede desmarcar a quien se queda", async () => {
  const s = recepcion([{ ...ANA, entrada: "2027-01-08" }, { ...BETO, entrada: "2027-01-08" }, CELIA]);
  await s.abrir("/recepcion/7/editar?accion=salida");
  assert.equal(s.marcas().length, 2, "sólo quienes están en el camping");
  await s.tocar("Revisar importe");
  assert.deepEqual(s.avisos, ["Marcá quiénes se van."]);
  await s.tocar("Salen todos");
  s.marcar(1, false);
  await s.tocar("Revisar importe");
  assert.deepEqual(s.envios.map((e) => e.url), ["/recepcion/cotizar"], "la salida siempre muestra el importe antes de confirmar");
  assert.deepEqual(salidas(s.envios[0]), [HOY, null, null]);
});
