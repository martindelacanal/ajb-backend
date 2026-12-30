"use strict";

// La pantalla «Vender» real (vender.js y componentes.js) sobre un DOM mínimo. En el camping se
// trabaja en una caja y se cobra; desde el sistema general la misma pantalla es una vista de
// cualquier caja: consulta lo que ve quien cobra y nunca envía un cobro.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const PUBLICO = path.join(__dirname, "../public/js");
const resolver = async (vueltas = 6) => { for (let i = 0; i < vueltas; i++) await new Promise((r) => setImmediate(r)); };

const BOCAS = [
  { boca_id: 5, boca: "Proveeduría", es_almacen: false, opciones: { transferencia: false, dividir: false, alquileres: false, orden_compra: true },
    cajas: [{ caja_id: 3, caja: "Caja 1", imprimir_comanda: false, ocupante: null, ocupada_desde: null }] },
  { boca_id: 6, boca: "Recepción", es_almacen: false, opciones: { transferencia: true, dividir: true, alquileres: true, recepcion: true },
    cajas: [{ caja_id: 7, caja: "Caja 1", imprimir_comanda: true, ocupante: "Adrián", ocupada_desde: "2026-12-10 08:15:00" }] },
];
const GASEOSA = { id: 11, nombre: "Gaseosa cola", codigo: "7790001000012", precio_venta: 1500, destino: "VENTA_DIRECTA", unidad: null, stock_boca: 6, exacto: true };
const QUESO = { id: 12, nombre: "Queso cremoso", codigo: "2000120", precio_venta: 12900, destino: "VENTA_DIRECTA", unidad: "KG", stock_boca: 6 };
const ETIQUETA_QUESO = "2000120003509"; // 350 g de queso
const AFILIADO_SIN_DNI = { id: 19, dni: null, legajo: "114", nombre: "Pablo Lago", disponible: 1000000, habilitado_descuento: true };

function pantalla({ modo, rol = "ADMIN", puesto = null, gestionaReservas = false, archivos = [] }) {
  const pedidos = [], escrituras = [], ventanas = [], avisos = [], navegaciones = [], rutas = [], teclado = [];
  const abiertas = [];
  let limpiezas = [], documento, contenedor = null, reloj = 1000;
  class Elemento {
    constructor(tag, clases = []) {
      this.tag = tag; this.clases = clases; this.hijos = []; this.attrs = {}; this.events = {}; this.style = {};
      this.value = ""; this.hidden = false; this.disabled = false; this.offsetParent = {}; this.scrollHeight = 100;
      this.classList = { add: (...n) => this.clases.push(...n), remove: (...n) => { this.clases = this.clases.filter((c) => !n.includes(c)); }, contains: (n) => this.clases.includes(n) };
    }
    get tagName() { return this.tag.toUpperCase(); }
    dispatchEvent(ev) { this.disparar(ev.type); }
    get isConnected() { for (let n = this; n; n = n.padre) if (n === documento.body) return true; return false; }
    get className() { return this.clases.join(" "); }
    set className(v) { this.clases = String(v).split(" ").filter(Boolean); }
    get textContent() { return this.hijos.map((n) => n instanceof Elemento ? n.textContent : String(n)).join(""); }
    set textContent(v) { this.hijos = [String(v)]; }
    get lastChild() { return this.hijos[this.hijos.length - 1]; }
    appendChild(n) { if (n instanceof Elemento) n.padre = this; this.hijos.push(n); return n; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(k, fn) { (this.events[k] ||= []).push(fn); }
    removeEventListener() {}
    remove() { if (this.padre) this.padre.hijos.splice(this.padre.hijos.indexOf(this), 1); this.padre = null; }
    contains(n) { return n === this || this.hijos.some((x) => x instanceof Elemento && x.contains(n)); }
    todos() { return this.hijos.flatMap((n) => n instanceof Elemento ? [n, ...n.todos()] : []); }
    querySelectorAll(s) { return this.todos().filter((n) => s[0] === "." ? n.clases.includes(s.slice(1)) : s[0] === "#" ? n.id === s.slice(1) : s[0] === "[" ? n.attrs["aria-pressed"] === "true" : n.tag === s); }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    getBoundingClientRect() { return { top: 20, bottom: 60, left: 20, width: 400 }; }
    scrollIntoView() {}
    focus() { documento.activeElement = this; this.disparar("focus"); }
    select() {}
    blur() {}
    click() { this.disparar("click"); }
    disparar(tipo, datos = {}) { for (const fn of this.events[tipo] || []) fn({ preventDefault() {}, stopPropagation() {}, currentTarget: this, target: this, ...datos }); }
  }
  documento = {
    body: new Elemento("body"), activeElement: null,
    getElementById: (id) => documento.body.todos().find((n) => n.id === id) || null,
    createElementNS: (_ns, tag) => new Elemento(tag),
    addEventListener(tipo, fn) { if (tipo === "keydown") teclado.push(fn); },
    removeEventListener(tipo, fn) { const i = teclado.indexOf(fn); if (tipo === "keydown" && i >= 0) teclado.splice(i, 1); },
  };
  function h(nombre, attrs, ...hijos) {
    const partes = nombre.split(/(?=[.#])/);
    const n = new Elemento(partes[0], partes.slice(1).filter((p) => p[0] === ".").map((p) => p.slice(1)));
    const id = partes.find((p) => p[0] === "#"); if (id) n.id = id.slice(1);
    if (attrs instanceof Elemento || Array.isArray(attrs) || typeof attrs !== "object" || attrs === null) { hijos.unshift(attrs); attrs = {}; }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "style") Object.assign(n.style, v);
      else if (k === "class") n.clases.push(...String(v).split(" ").filter(Boolean));
      else if (["value", "hidden", "id", "checked", "disabled", "title", "placeholder", "type"].includes(k)) n[k] = v;
      else n.setAttribute(k, v);
    }
    for (const x of hijos.flat(Infinity)) if (x !== null && x !== undefined && x !== false) n.appendChild(x);
    return n;
  }
  const almacen = new Map();
  const sessionStorage = { getItem: (k) => almacen.has(k) ? almacen.get(k) : null, setItem: (k, v) => almacen.set(k, String(v)), removeItem: (k) => almacen.delete(k) };
  const ruta = (clave) => rutas.find((r) => r.patron.test(clave));
  // Como el marco de la aplicación: limpia la pantalla anterior y monta la nueva en un contenedor propio.
  async function abrir(hash = "/vender") {
    limpiezas.splice(0).forEach((fn) => fn());
    if (contenedor) contenedor.remove();
    contenedor = documento.body.appendChild(new Elemento("div", ["pagina"]));
    const [camino, consulta = ""] = hash.split("?");
    await ruta(camino).pantalla(contenedor, [], Object.fromEntries(new URLSearchParams(consulta)));
    await resolver();
    return contenedor;
  }
  const P = {
    h, modo, predioCodigo: modo === "remoto" ? "MIRAMAR" : null, rutas,
    estado: { sesion: { usuario: { id: 1, rol }, puesto } },
    puesto: () => P.estado.sesion.puesto,
    esAdmin: () => rol === "ADMIN", puedeGestionarCajas: () => ["ADMIN", "SUPERVISOR"].includes(rol),
    puedeGestionarReservas: () => rol === "ADMIN" || gestionaReservas,
    ruta: { registrar: (patron, fn, opciones) => rutas.push({ patron, pantalla: fn, ...(opciones || {}) }),
      ir: (destino) => { navegaciones.push(destino); return /^\/vender/.test(destino) ? abrir(destino) : undefined; } },
    continuidad: { datosPantalla: () => null, registrarVentana() {}, guardarPantalla() {}, campoEditado() {} },
    alSalir: (fn) => limpiezas.push(fn), hayVentana: () => false,
    vaciar(n) { n.hijos = []; }, reemplazar(n, ...hijos) { n.hijos = []; for (const x of hijos.flat(Infinity)) if (x !== null && x !== undefined) n.appendChild(x); return n; },
    f: { pesos: (v) => "$ " + Number(v), numero: (v) => String(Number(v)), cantidad: (v) => String(Number(v)), kilos: (v) => Number(v) + " kg", fechaHora: String, sinCorte: (t) => t },
    redondear: (v, d = 2) => Math.round(Number(v) * 10 ** d) / 10 ** d,
    numeroDe: (t) => Number(String(t).replace(",", ".")), cantidadDe: (t) => Number(String(t).replace(",", ".")), importeDe: (t) => t === "" || t == null ? NaN : Number(String(t).replace(",", ".")),
    qs: (obj) => { const q = new URLSearchParams(Object.entries(obj || {}).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString(); return q ? "?" + q : ""; },
    get: async (url) => {
      pedidos.push(url);
      if (url === "/ventas/puestos") return JSON.parse(JSON.stringify(BOCAS));
      if (url.startsWith("/ventas/alquileres")) return { habilitado: true, fecha: "2026-12-10", productos: [{ id: 21, nombre: "Cabaña para 4", codigo: null, precio_venta: 30000, existentes: 2, ocupados: 0, libres: 2 }] };
      if (url.startsWith("/productos/buscar")) {
        const q = new URLSearchParams(url.split("?")[1]).get("q");
        return q === GASEOSA.codigo ? [{ ...GASEOSA }] : q === QUESO.codigo ? [{ ...QUESO, exacto: true }] :
          q === ETIQUETA_QUESO ? [{ ...QUESO, exacto: true, etiqueta: q, peso: 0.35 }] : [];
      }
      if (url === "/afiliados/buscar?q=114&identificacion=1") return { resultados: [{ ...AFILIADO_SIN_DNI }] };
      if (url.startsWith("/afiliados/buscar")) return { resultados: url.includes("q=L-77&") ?
        [{ id: 17, dni: "30111222", legajo: "L-77", nombre: "Ana Pérez", disponible: 2000, habilitado_descuento: true }] : [] };
      if (url.startsWith("/saldos/presentes")) return [{ id: 31, reserva_id: 315, dni: "30111222", legajo: "L-77", nombre: "Ana Pérez", saldo: 5000, exacto: true }];
      throw new Error("Consulta inesperada: " + url);
    },
    post: async (url, cuerpo) => { escrituras.push({ url, cuerpo }); return { id: 9, total: 1500, vuelto: 0, imprimir_comanda: true }; },
    error: (e) => avisos.push("error: " + e.message), aviso: (texto) => avisos.push(texto), icono: () => h("svg"),
    btn(texto, opciones = {}) { const b = h("button", { onclick: opciones.onclick, class: "btn" }, texto || opciones.etiqueta || ""); b.texto = texto || opciones.etiqueta || ""; return b; },
    modal(opciones) {
      const v = { ventana: { contains: (n) => opciones.contenido.contains(n) }, cerrar: (motivo) => {
        if (abiertas.includes(v)) abiertas.splice(abiertas.indexOf(v), 1);
        if (opciones.alCerrar) opciones.alCerrar(motivo);
      } };
      ventanas.push(opciones); abiertas.push(v);
      return v;
    },
    ventanasAbiertas: () => abiertas.slice(),
    confirmar: async () => true,
    ejecutar: (boton, fn) => { if (boton) boton.disabled = true; return Promise.resolve().then(fn).finally(() => { if (boton) boton.disabled = false; }); },
    cerrarCaja() {}, imprimirTicket: async () => {},
  };
  const entorno = { window: { P, innerHeight: 800, innerWidth: 1200, crypto: webcrypto, addEventListener() {}, removeEventListener() {} },
    document: documento, sessionStorage, setTimeout, clearTimeout, Uint8Array, Event: class { constructor(type) { this.type = type; } } };
  for (const archivo of ["componentes.js", "pantallas/vender.js", ...archivos]) vm.runInNewContext(fs.readFileSync(path.join(PUBLICO, archivo), "utf8"), entorno, { filename: archivo });

  const botones = () => contenedor.todos().filter((n) => n.tag === "button").map((b) => b.textContent.trim()).filter(Boolean);
  const boton = (texto, dentro = contenedor) => dentro.todos().find((n) => n.tag === "button" && n.textContent.trim().startsWith(texto));
  const textos = () => contenedor.textContent;
  // El lector escribe el código y presiona Enter: el producto exacto se carga solo.
  async function escanear(codigo) {
    const buscador = contenedor.querySelector(".vender-buscador").querySelector("input");
    buscador.value = codigo; documento.activeElement = buscador;
    buscador.disparar("keydown", { key: "Enter" });
    await resolver();
  }
  // Un lector «escribe» donde haya quedado el cursor, a pocos milisegundos por tecla, y termina con Enter.
  async function lector(codigo, ritmo = 8) {
    reloj += 1000;
    for (const [i, key] of [...codigo, "Enter"].entries()) {
      reloj += typeof ritmo === "function" ? ritmo(i) : ritmo;
      let frenada = false;
      const ev = { key, timeStamp: reloj, preventDefault() {}, stopPropagation() { frenada = true; } };
      teclado.slice().forEach((fn) => fn(ev));
      const campo = documento.activeElement;
      if (frenada || !campo) continue;
      if (key === "Enter") { if (campo.tag === "button") campo.click(); else campo.disparar("keydown", ev); }
      else if (campo.tag === "input" && campo.type !== "checkbox") { campo.value += key; campo.disparar("input"); }
    }
    await resolver();
  }
  const tecla = async (key) => { teclado.slice().forEach((fn) => fn({ key, preventDefault() {} })); await resolver(); };
  return { P, abrir, ruta, pedidos, escrituras, ventanas, avisos, navegaciones, botones, boton, textos, escanear, tecla, lector, almacen, contenedor: () => contenedor, documento, abiertas };
}

test("desde el sistema general «Vender» deja elegir una caja y la muestra sin cobrar", async () => {
  const s = pantalla({ modo: "remoto" });
  assert.ok(!s.ruta("/vender").local, "la ruta ya no es exclusiva de las PCs del camping");

  await s.abrir();
  assert.deepEqual(s.pedidos, ["/ventas/puestos"]);
  assert.match(s.textos(), /Elegí la caja que querés ver/);
  assert.match(s.textos(), /Recepción.*Atiende Adrián/);
  assert.match(s.textos(), /Proveeduría.*Sin turno abierto/);
  assert.equal(s.contenedor().querySelector(".vender"), null, "todavía no hay una caja elegida");

  // Elige Recepción: la pantalla de venta de esa caja, en modo vista.
  const recepcion = s.contenedor().querySelectorAll(".puesto").find((p) => /Recepción/.test(p.textContent));
  s.boton("Caja 1", recepcion).click();
  await resolver();
  assert.deepEqual(s.navegaciones, ["/vender"]);
  assert.equal(s.almacen.get("predio.vista-caja.MIRAMAR"), "7");
  assert.match(s.textos(), /Estás viendo Recepción · Caja 1 desde Mi AJB/);
  assert.match(s.textos(), /Ahora la atiende Adrián/);
  assert.ok(s.pedidos.includes("/ventas/alquileres?vista_caja=7"), "pide los alquileres de la caja que se mira");
  assert.match(s.textos(), /Cabaña para 4/);
  assert.match(s.textos(), /Todavía no hay nada en la venta.*Alquileres por día/);
  for (const ausente of ["Cerrar caja", "Reimprimir último", "¿No aparece el producto?"]) assert.ok(!s.botones().includes(ausente), ausente);
  for (const presente of ["Ver otra caja", "Stock", "Caja", "Transferencia", "Saldo", "Descuento por planilla", "Descuento Turismo", "Cobrar"]) assert.ok(s.botones().some((b) => b.startsWith(presente)), presente);
  assert.equal(s.contenedor().querySelector(".venta-cliente").querySelector("input"), null, "desde la vista no se consulta el padrón del cajero");
  const comanda = s.contenedor().todos().find((n) => n.tag === "label" && /Imprimir comanda/.test(n.textContent)).input;
  assert.equal(comanda.checked, true, "muestra cómo está configurada la caja");
  assert.equal(comanda.disabled, true, "sin permitir cambiarla desde la vista");

  // Arma una venta con el lector: se ve el total, pero no se puede cobrar.
  await s.escanear("7790001000012");
  assert.ok(s.pedidos.includes("/productos/buscar?q=7790001000012&boca_id=6&venta=1&vista_caja=7"), s.pedidos.join(" | "));
  assert.match(s.contenedor().querySelector(".vender-items").textContent, /Gaseosa cola/);
  assert.match(s.contenedor().querySelector(".total").textContent, /\$ 1500/);
  const cobrar = s.boton("Cobrar");
  assert.equal(cobrar.disabled, true);
  assert.equal(cobrar.title, "El cobro se registra en las PCs del camping");
  assert.match(s.textos(), /Vista desde Mi AJB: acá no se cobra/);
  cobrar.click();
  await s.tecla("F9");
  // Ni siquiera con el botón habilitado a mano: la vista no envía el cobro.
  cobrar.disabled = false;
  cobrar.click();
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  assert.deepEqual(s.ventanas, []);
  assert.equal(cobrar.disabled, false, "no hubo un cobro en curso que lo volviera a pintar");

  // Con saldo de la estadía: busca al huésped con la caja que se mira.
  s.boton("Saldo").click();
  await resolver();
  const huesped = s.contenedor().todos().find((n) => n.tag === "input" && /DNI o legajo/.test(n.placeholder || ""));
  huesped.value = "30111222"; huesped.disparar("keydown", { key: "Enter" });
  await resolver();
  assert.ok(s.pedidos.includes("/saldos/presentes?q=30111222&vista_caja=7"), s.pedidos.join(" | "));
  assert.match(s.textos(), /Ana Pérez · T-315/);
  assert.equal(s.boton("Cobrar").disabled, true);

  // El borrador de la vista no se mezcla con el de una caja real.
  assert.ok(s.almacen.has("predio.vista-venta.MIRAMAR.7"));
  assert.ok(![...s.almacen.keys()].some((k) => k.startsWith("predio.venta.")));

  // «Ver otra caja» vuelve a la elección y al volver a «Vender» se conserva la última.
  s.boton("Ver otra caja").click();
  await resolver();
  assert.equal(s.navegaciones.at(-1), "/vender?elegir=1");
  assert.match(s.textos(), /Elegí la caja que querés ver/);
  await s.abrir();
  assert.match(s.textos(), /Estás viendo Recepción · Caja 1 desde Mi AJB/);
  assert.match(s.contenedor().querySelector(".vender-items").textContent, /Gaseosa cola/, "con la venta que estaba armada");
  assert.deepEqual(s.escrituras, []);
});

test("un producto que la boca no vende se explica con un aviso, sin el pedido a Administración", async () => {
  const s = pantalla({ modo: "remoto" });
  s.P.get = async (url) => { s.pedidos.push(url); return url === "/ventas/puestos" ? [BOCAS[0]] : []; };
  await s.abrir();
  // Con una sola caja no hace falta elegir.
  assert.match(s.textos(), /Estás viendo Proveeduría · Caja 1 desde Mi AJB/);
  assert.match(s.textos(), /Ahora no tiene un turno abierto/);
  assert.ok(!s.botones().includes("Ver otra caja"));
  assert.ok(!s.botones().some((b) => b.startsWith("Transferencia")), "Proveeduría no cobra por transferencia");
  s.boton("Orden de compra").click();
  await s.tecla("F4");
  assert.equal(s.contenedor().querySelector(".venta-cliente").querySelector("input"), null);
  assert.ok(!s.pedidos.some((u) => u.startsWith("/afiliados/")), "la vista remota no consulta el cupo");
  assert.ok(!s.pedidos.some((u) => u.startsWith("/ventas/alquileres")), "ni alquila por día");
  await s.escanear("999999");
  assert.deepEqual(s.ventanas, [], "no abre «Producto que no aparece»");
  assert.equal(s.avisos.length, 1);
  assert.match(s.avisos[0], /«999999» no está entre lo que esta boca puede vender/);
  assert.match(s.avisos[0], /ingresó el producto o su insumo en esta boca/);
  assert.deepEqual(s.escrituras, []);
});

test("a distancia, «Saldo» busca huéspedes sólo para quien gestiona reservas y estadías", async () => {
  const campoHuesped = (s) => s.contenedor().todos().find((n) => n.tag === "input" && /DNI o legajo/.test(n.placeholder || ""));
  const supervision = (gestionaReservas) => {
    const s = pantalla({ modo: "remoto", rol: "SUPERVISOR", gestionaReservas });
    s.P.get = async (url) => { s.pedidos.push(url); return url === "/ventas/puestos" ? [BOCAS[0]] : []; };
    return s;
  };
  const sin = supervision(false);
  await sin.abrir();
  sin.boton("Saldo").click();
  await resolver();
  assert.match(sin.textos(), /Desde Mi AJB, el saldo de un huésped lo ve quien tiene el permiso de reservas y estadías/);
  assert.equal(campoHuesped(sin), undefined, "no ofrece el buscador de huéspedes");
  await sin.tecla("F4");
  assert.ok(!sin.pedidos.some((u) => u.startsWith("/saldos/")), sin.pedidos.join(" | "));
  assert.equal(sin.boton("Cobrar").disabled, true);

  const con = supervision(true);
  await con.abrir();
  con.boton("Saldo").click();
  await resolver();
  assert.ok(campoHuesped(con), "con el permiso, el buscador de siempre");
  assert.doesNotMatch(con.textos(), /lo ve quien tiene el permiso/);
});

test("sin cajas para mirar, o sin permiso, la vista lo dice", async () => {
  const sinCajas = pantalla({ modo: "remoto" });
  sinCajas.P.get = async () => [];
  await sinCajas.abrir();
  assert.match(sinCajas.textos(), /Todavía no hay cajas activas en el camping/);
  const supervisor = pantalla({ modo: "remoto", rol: "SUPERVISOR" });
  supervisor.P.get = async () => [];
  await supervisor.abrir();
  assert.match(supervisor.textos(), /No tenés bocas con cajas asignadas/);
  const cajero = pantalla({ modo: "remoto", rol: "CAJERO" });
  await cajero.abrir();
  assert.match(cajero.textos(), /Esta pantalla se usa en las PCs del camping/);
  assert.deepEqual(cajero.pedidos, []);
});

test("Recepción abre en el turno actual, separa los medios y descarta importes al cambiar de caja o pasar al historial", async () => {
  const s = pantalla({ modo: "remoto", archivos: ["impresion.js", "pantallas/caja.js"] }), P = s.P;
  const consultas = [], impresiones = [];
  const cajas = [
    { id: 6, nombre: "Otra", boca: "Confitería", turno: { usuario_nombre: "Luis" } },
    { id: 7, nombre: "Caja 1", boca: "Recepción", recepcion: true },
    { id: 8, nombre: "Caja 2", boca: "Recepción", recepcion: true, turno: { usuario_nombre: "Ana" } },
  ];
  const datos = { turno_actual: { caja: "Caja 2", caja_id: 8, ultimo_cierre_id: 22, turno_id: 42, usuario_nombre: "Ana" },
    ventas: [{ id: 1 }, { id: 2 }], confirmadas: 2, total: 170,
    por_forma: [{ forma: "QR", total: 100 }, { forma: "EFECTIVO", total: 20 }, { forma: "DESCUENTO_TURISMO", total: 50 }] };
  let terminarTardia;
  P.get = async url => {
    if (url === "/caja/panel") return { listado_recepcion: true, cajas, temporales: [] };
    consultas.push(url);
    if (consultas.length === 2) return new Promise(resolver => { terminarTardia = resolver; });
    if (url.endsWith("caja_id=7")) return { turno_actual: { caja_id: 7, caja: "Caja 1", turno_id: null, ultimo_cierre_id: 98 },
      ventas: [], por_forma: [], total: 0, confirmadas: 0 };
    return datos;
  };
  P.cache = {};
  P.hoy = () => "2026-12-14";
  P.f.fecha = P.f.entero = String;
  P.intervalo = () => {};
  P.opciones = async () => [];
  P.tabla = () => ({ el: P.h("div") });
  P.imprimirVentasRecepcion = async resumen => impresiones.push(resumen);
  await s.abrir("/caja");
  s.boton("Ventas de Recepción").click();
  await resolver();
  const { contenido, acciones } = s.ventanas[0];
  assert.deepEqual(consultas, ["/caja/ventas-recepcion?caja_id=8"]);
  assert.match(contenido.textContent, /Turno actual de Ana.*Desde el cierre N° 22.*QR\$ 100.*Efectivo\$ 20.*Descuento Turismo\$ 50.*Total de ventas\$ 170/);
  assert.doesNotMatch(contenido.textContent, /Confitería/);
  const select = contenido.querySelector("select");
  select.value = "7";
  select.disparar("change");
  await resolver();
  s.boton("Historial por fecha", contenido).click();
  terminarTardia(datos);
  await resolver();
  assert.doesNotMatch(contenido.textContent, /\$ 170/);
  assert.match(contenido.textContent, /Incluye todos los turnos/);
  s.boton("Turno actual", contenido).click();
  await resolver();
  assert.match(contenido.textContent, /Sin turno abierto.*Total de ventas\$ 0/);
  assert.doesNotMatch(contenido.textContent, /\$ 170/);
  select.value = "8";
  select.disparar("change");
  await resolver();
  acciones.find(a => a.texto === "Imprimir listado").click();
  await resolver();
  assert.deepEqual(consultas, [8, 7, 7, 8, 8].map(id => "/caja/ventas-recepcion?caja_id=" + id), "se vuelve a consultar antes de imprimir");
  assert.deepEqual(impresiones, [datos]);
  assert.equal(s.escrituras.length, 0);
});

test("Caja permite ver el mes completo sin imprimir, imprimir lo consultado y cambiar de período sin arrastrar totales", async () => {
  const s = pantalla({ modo: "remoto" }), P = s.P;
  for (const archivo of ["impresion.js", "pantallas/caja.js"]) {
    vm.runInNewContext(fs.readFileSync(path.join(PUBLICO, archivo), "utf8"), { window: { P } });
  }
  const consultas = [], impresiones = [];
  const datos = { desde: "2026-12-01", hasta: "2026-12-31", ventas: [{ id: 1 }, { id: 2 }], confirmadas: 2,
    por_forma: [{ forma: "QR", total: 100 }, { forma: "EFECTIVO", total: 20 }, { forma: "DESCUENTO_TURISMO", total: 50 }], total: 170 };
  P.get = async url => {
    if (url === "/caja/panel") return { listado_recepcion: true, cajas: [], temporales: [] };
    consultas.push(url);
    return consultas.length === 1 ? datos : { ventas: [] };
  };
  P.cache = {};
  P.hoy = () => "2026-12-14";
  P.sumarDias = (iso, n) => new Date(Date.parse(iso) + 86400000 * n).toISOString().slice(0, 10);
  P.f.fecha = String;
  P.intervalo = () => {};
  P.opciones = async () => [];
  P.tabla = () => ({ el: P.h("div") });
  P.imprimirVentasRecepcion = async resumen => impresiones.push(resumen);
  await s.abrir("/caja");
  s.boton("Ventas de Recepción").click();
  const { contenido, acciones } = s.ventanas[0];
  const consultar = acciones.find(a => a.texto === "Ver resumen");
  s.boton("Este mes", contenido).click();
  consultar.click();
  await resolver();
  assert.deepEqual(consultas, ["/caja/ventas-recepcion?desde=2026-12-01&hasta=2026-12-31"]);
  assert.match(contenido.textContent, /Efectivo\$ 20Pago electrónico\$ 100Otros\$ 50Total de ventas\$ 170/);
  assert.equal(impresiones.length, 0);
  acciones.find(a => a.texto === "Imprimir listado").click();
  await resolver();
  assert.deepEqual(impresiones, [datos]);
  s.boton("Mes anterior", contenido).click();
  assert.doesNotMatch(contenido.textContent, /\$ 170/);
  consultar.click();
  await resolver();
  assert.equal(consultas[1], "/caja/ventas-recepcion?desde=2026-11-01&hasta=2026-11-30");
  assert.match(contenido.textContent, /No hay ventas/);
  assert.equal(s.escrituras.length, 0);
});

test("en Miramar, Terminar turno libera el puesto sin pedir efectivo, imprimir ni cerrar la caja", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Confitería", turno_id: 40, opciones: {} };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  const P = s.P;
  P.estado.sesion.predio = { codigo: "MIRAMAR" };
  vm.runInNewContext(fs.readFileSync(path.join(PUBLICO, "pantallas/caja.js"), "utf8"), { window: { P } });
  await s.abrir();
  assert.ok(!s.botones().includes("Cerrar caja"));
  P.repintarMarco = () => {};
  P.get = async () => ({ puede_terminar_turno: true, puede_cerrar: false, caja: { nombre: puesto.caja },
    turno: { id: 40 }, revision: "corte", resumen: { ultimo_cierre: { id: 12 } } });
  P.conteoDeCierre = async () => true;
  P.confirmar = async () => false;
  s.boton("Terminar turno").click();
  await resolver();
  assert.equal(s.escrituras.length, 0);
  P.confirmar = async () => true;
  s.boton("Terminar turno").click();
  await resolver();
  assert.deepEqual(s.escrituras.map(p => p.url), ["/caja/fin-turno"]);
  assert.deepEqual({ ...s.escrituras[0].cuerpo }, { caja_id: 3, turno_id: 40, ultimo_cierre_id: 12, revision: "corte" });
  assert.equal(P.puesto(), null);
});

test("fuera de Miramar, el cajero cierra la caja contando a ciegas: coteja QR y planilla, dice cuánto queda y repasa antes de cerrar", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Confitería", turno_id: 40, opciones: {} };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  const P = s.P;
  vm.runInNewContext(fs.readFileSync(path.join(PUBLICO, "pantallas/caja.js"), "utf8"), { window: { P } });
  await s.abrir();
  P.FORMAS = { QR: "QR", DESCUENTO: "Descuento por planilla" };
  P.conteoDeCierre = async () => true;
  P.repintarMarco = () => {};
  const impresos = [], preguntas = [];
  P.imprimirCierre = async (d) => { impresos.push(d.cierre.id); };
  P.confirmar = async (contenido, o) => { preguntas.push({ texto: contenido.textContent, ...o }); return true; };
  P.leerImporte = (campo, siVacio) => campo.value.trim() ? Number(campo.value) : siVacio ?? null;
  P.get = async url => url === "/caja/cierres/9"
    ? { cierre: { id: 9, boca: puesto.boca, caja: puesto.caja, efectivo_contado: 290, retiro: 240, queda_en_caja: 50 } }
    : { puede_cerrar: true, cambio: 50, caja: { id: 3, nombre: puesto.caja }, turno: { id: 40 }, revision: "corte",
      resumen: { ventas_cantidad: 3, ventas_por_forma: [{ forma_pago: "QR", cantidad: 1, total: 100 }, { forma_pago: "DESCUENTO", cantidad: 1, total: 200 }] } };
  s.boton("Cerrar caja").click();
  await resolver();
  const { contenido, acciones } = s.ventanas[0];
  assert.match(contenido.textContent, /QR \(1\).*\$ 100.*Descuento por planilla \(1\).*\$ 200/);
  const [contado, queda] = contenido.querySelectorAll("input");
  contado.value = "290"; contado.disparar("input");
  queda.value = "50"; queda.disparar("input");
  assert.match(contenido.textContent, /Se retira de la caja\$ 240/);
  assert.doesNotMatch(contenido.textContent, /espera|diferencia|faltante|sobrante|bolsa|temporal|NaN/i);
  acciones[1].click();
  await resolver();
  assert.equal(preguntas.length, 1);
  assert.match(preguntas[0].texto, /Efectivo contado\$ 290.*Queda en la caja\$ 50.*Se retira\$ 240.*definitivo/);
  assert.equal(s.escrituras[0].url, "/caja/cierre");
  assert.deepEqual({ ...s.escrituras[0].cuerpo }, { caja_id: 3, turno_id: 40, ultimo_cierre_id: null, revision: "corte", efectivo_contado: 290, queda_en_caja: 50, observaciones: "" });
  assert.match(s.ventanas[1].contenido.textContent, /Se retira de la caja\$ 240.*Queda para el próximo turno\$ 50/);
  assert.deepEqual(impresos, [9]);
});

test("Miramar ofrece avisar por código o nombre sin asociar productos ajenos a la boca", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Proveeduría", turno_id: 41, opciones: { compuestos_sin_stock: true } };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  s.P.estado.sesion.predio = { codigo: "MIRAMAR" };
  s.P.get = async url => {
    s.pedidos.push(url);
    if (url.startsWith("/productos/buscar?")) return [];
    if (url === "/productos/consultar-codigo?codigo=90909") return { estado: "NO_ENCONTRADO", producto: null };
    throw new Error(url);
  };
  await s.abrir();
  await s.escanear("90909");
  const ventana = s.ventanas.at(-1);
  assert.match(ventana.contenido.textContent, /ingresaron en esta boca.*agotados o sin precio.*ingreso del insumo/);
  assert.match(ventana.contenido.textContent, /escribí el nombre o el código.*Enviar aviso/);
  assert.doesNotMatch(ventana.contenido.textContent, /todo el catálogo/);
  assert.deepEqual(s.pedidos, ["/productos/buscar?q=90909&boca_id=5&venta=1", "/productos/consultar-codigo?codigo=90909"]);
  assert.deepEqual(s.escrituras, []);
  ventana.acciones.find(b => b.textContent === "Enviar aviso").click();
  await resolver();
  s.boton("¿No aparece el producto?").click();
  const libre = s.ventanas.at(-1);
  const campo = libre.contenido.querySelector("input");
  assert.doesNotMatch(campo.placeholder, /todos los productos/);
  campo.value = "Agua sin gas";
  campo.disparar("input");
  campo.disparar("keydown", { key: "Enter" });
  await resolver();
  assert.equal(s.pedidos.at(-1), "/productos/buscar?q=Agua+sin+gas&contexto=aviso&boca_id=5");
  libre.acciones.find(b => b.textContent === "Enviar aviso").click();
  await resolver();
  assert.deepEqual(s.escrituras.map(e => ({ url: e.url, cuerpo: { ...e.cuerpo } })), ["90909", "Agua sin gas"].map(busqueda => ({
    url: "/ventas/avisar-sin-stock", cuerpo: { producto_id: null, busqueda, cantidad: 1, confirmar: true },
  })));
  assert.equal(s.boton("Cobrar").disabled, true);
});

test("Miramar permite enviar un aviso por un producto recibido que se agotó", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Proveeduría", turno_id: 41, opciones: { compuestos_sin_stock: true } };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  s.P.estado.sesion.predio = { codigo: "MIRAMAR" };
  s.P.get = async url => {
    if (url === "/productos/buscar?q=cola&contexto=aviso&boca_id=5") return [{ ...GASEOSA, exacto: false, stock_boca: 0, estado_venta: "SIN_STOCK" }];
    throw new Error(url);
  };
  await s.abrir();
  s.boton("¿No aparece el producto?").click();
  const ventana = s.ventanas.at(-1);
  const campo = ventana.contenido.querySelector("input");
  campo.value = "cola";
  campo.disparar("keydown", { key: "Enter" });
  await resolver();
  s.documento.body.querySelector(".combo-opcion").click();
  await resolver();
  assert.match(ventana.contenido.textContent, /Gaseosa cola.*no tiene stock suficiente/);
  assert.deepEqual(s.escrituras, []);
  ventana.acciones.find(b => b.textContent === "Enviar aviso").click();
  await resolver();
  assert.equal(s.escrituras[0].url, "/ventas/avisar-sin-stock");
  assert.deepEqual({ ...s.escrituras[0].cuerpo }, { producto_id: GASEOSA.id, busqueda: "cola", cantidad: 1, confirmar: true });
});

test("al volver al aviso en Miramar se conserva la búsqueda sin reutilizar la ficha guardada", async () => {
  const puesto = { caja_id: 7, caja: "Caja 1", boca_id: 6, boca: "Recepción", turno_id: 41, opciones: BOCAS[1].opciones };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  s.P.estado.sesion.predio = { codigo: "MIRAMAR" };
  let reanudar;
  s.P.continuidad.registrarVentana = (id, fn) => { if (id === "venta-producto-ausente") reanudar = fn; };
  await s.abrir();
  assert.match(s.textos(), /producto recibido en esta boca o elegí un alquiler.*Cabaña para 4/);
  reanudar({ caja: 7, texto: "Cola", consulta: { producto: GASEOSA, estado: "DISPONIBLE" }, busqueda: "Cola" });
  await resolver();
  const ventana = s.ventanas.at(-1);
  assert.equal(ventana.contenido.querySelector("input").value, "Cola");
  assert.match(ventana.contenido.textContent, /Los alquileres por día no requieren stock/);
  assert.doesNotMatch(ventana.contenido.textContent, /Gaseosa cola/);
  assert.ok(!ventana.acciones.some(b => b.textContent === "Agregar a la venta"));
  assert.deepEqual(s.escrituras, []);
});

test("en los otros predios se conserva la consulta del catálogo completo", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Proveeduría", turno_id: 41, opciones: {} };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  s.P.estado.sesion.predio = { codigo: "OTRO" };
  await s.abrir();
  assert.doesNotMatch(s.textos(), /ingresaron en esta boca|stock negativo/);
  s.boton("¿No aparece el producto?").click();
  assert.match(s.ventanas.at(-1).contenido.textContent, /todo el catálogo/);
});

test("Proveeduría agrega por lector y por consulta un compuesto con saldo negativo y lo cobra sin avisos ni excepciones", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Proveeduría", turno_id: 41, impresion_automatica: 0, opciones: { compuestos_sin_stock: true } };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  s.P.estado.sesion.predio = { codigo: "MIRAMAR" };
  const plato = { id: 21, nombre: "Ravioles", codigo: "90001", exacto: true, destino: "VENTA_COMPUESTA", precio_venta: 1500, stock_boca: -3, sin_control_stock: true };
  s.P.get = async url => {
    if (url.startsWith("/productos/buscar?")) return [plato];
    if (url.startsWith("/productos/consultar-codigo?")) return { estado: "DISPONIBLE", producto: plato };
    throw new Error(url);
  };
  await s.abrir();
  assert.match(s.textos(), /Escaneá el primer producto.*venta compuesta admiten stock negativo desde el primer ingreso.*ingreso del insumo/);
  await s.escanear(plato.codigo);
  const items = s.contenedor().querySelector(".vender-items");
  assert.match(items.textContent, /Ravioles.*Stock en la boca: -3 · Admite stock negativo/);
  s.contenedor().querySelector(".vender-buscador").querySelector("input").value = plato.codigo;
  s.boton("¿No aparece el producto?").click();
  await resolver();
  const ventana = s.ventanas.at(-1);
  assert.match(ventana.contenido.textContent, /Stock en la boca-3.*Admite stock negativo/);
  assert.doesNotMatch(ventana.contenido.textContent, /stock suficiente/);
  ventana.acciones.find(b => b.textContent === "Agregar a la venta").click();
  await resolver();
  await s.tecla("F9");
  assert.deepEqual(s.escrituras.map(x => x.url), ["/ventas"]);
  assert.deepEqual(JSON.parse(JSON.stringify(s.escrituras[0].cuerpo.items)), [{ producto_id: 21, cantidad: 2, precio_unitario: 1500 }]);
});

test("durante el conteo a ciegas la consulta y el carrito informan la regla del compuesto sin revelar stock", async () => {
  const puesto = { caja_id: 4, caja: "Caja 1", boca_id: 8, boca: "Comedor", turno_id: 41, opciones: { compuestos_sin_stock: true } };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  const producto = { id: 21, nombre: "Café", codigo: "90002", destino: "VENTA_COMPUESTA", precio_venta: 1500, stock_boca: null, stock_oculto: true, sin_control_stock: true };
  s.P.get = async () => ({ estado: "DISPONIBLE", producto });
  await s.abrir();
  s.contenedor().querySelector(".vender-buscador").querySelector("input").value = producto.codigo;
  s.boton("¿No aparece el producto?").click();
  await resolver();
  const ventana = s.ventanas.at(-1);
  assert.match(ventana.contenido.textContent, /Admite stock negativo/);
  assert.doesNotMatch(ventana.contenido.textContent, /Stock en la boca|stock suficiente/);
  ventana.acciones.find(b => b.textContent === "Agregar a la venta").click();
  await resolver();
  const items = s.contenedor().querySelector(".vender-items");
  assert.match(items.textContent, /Café.*Admite stock negativo/);
  assert.doesNotMatch(items.textContent, /Stock en la boca/);
  assert.deepEqual(s.escrituras, []);
});

test("en el camping la venta sigue igual: se trabaja en la caja y se cobra", async () => {
  const puesto = { caja_id: 3, caja: "Caja 1", boca_id: 5, boca: "Proveeduría", turno_id: 40, imprimir_comanda: false, impresion_automatica: 0,
    opciones: { transferencia: false, dividir: false, alquileres: true } };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  await s.abrir();
  assert.deepEqual(s.pedidos, ["/ventas/alquileres"], "sin el parámetro de la vista y sin pedir la lista de cajas");
  assert.doesNotMatch(s.textos(), /desde Mi AJB/);
  for (const presente of ["Cerrar caja", "Reimprimir último", "¿No aparece el producto?", "Cobrar"]) assert.ok(s.botones().some((b) => b.startsWith(presente)), presente);
  for (const repetido of ["Stock", "Caja"]) assert.ok(!s.botones().includes(repetido), repetido + " ya está en el menú de quien atiende la caja");
  assert.ok(!s.botones().includes("Ver otra caja"));
  assert.ok(!s.boton("Descuento por planilla"), "alquilar por día no convierte a Proveeduría en Recepción");
  assert.ok(!s.boton("Orden de compra"), "no ofrece órdenes si la boca no las habilitó");
  assert.match(s.textos(), /Alquileres por día.*Escaneá el primer producto/);
  const comanda = s.contenedor().todos().find((n) => n.tag === "label" && /Imprimir comanda/.test(n.textContent)).input;
  assert.equal(comanda.disabled, false);

  await s.escanear("7790001000012");
  assert.deepEqual(s.pedidos.slice(1), ["/productos/buscar?q=7790001000012&boca_id=5&venta=1"]);
  const cobrar = s.boton("Cobrar");
  assert.equal(cobrar.disabled, false);
  assert.equal(cobrar.title || "", "");
  await s.tecla("F9");
  assert.equal(s.escrituras.length, 1);
  assert.equal(s.escrituras[0].url, "/ventas");
  assert.deepEqual(JSON.parse(JSON.stringify(s.escrituras[0].cuerpo.items)), [{ producto_id: 11, cantidad: 1, precio_unitario: 1500 }]);
  assert.equal(s.escrituras[0].cuerpo.forma_pago, "EFECTIVO");
  assert.match(s.escrituras[0].cuerpo.operacion, /^[0-9a-f]{32}$/);
  assert.equal(s.ventanas.length, 1);
  assert.equal(s.ventanas[0].titulo, "Venta N° 9 registrada");
  assert.equal(s.contenedor().querySelector(".vender-items").querySelectorAll("tr").length, 0, "queda lista para la venta siguiente");
  assert.ok(s.almacen.has("predio.venta.3"));
  assert.ok(![...s.almacen.keys()].some((k) => k.startsWith("predio.vista-")));

  // Cobrar con el saldo de la estadía: quien cobra busca al huésped como siempre, tenga o no
  // el permiso de reservas.
  s.boton("Saldo").click();
  await resolver();
  const huesped = s.contenedor().todos().find((n) => n.tag === "input" && /DNI o legajo/.test(n.placeholder || ""));
  assert.ok(huesped, "el buscador de huéspedes");
  huesped.value = "30111222"; huesped.disparar("keydown", { key: "Enter" });
  await resolver();
  assert.equal(s.pedidos.at(-1), "/saldos/presentes?q=30111222");
  assert.match(s.textos(), /Ana Pérez · T-315/);
});

const abrirRecepcion = () => abrirCaja(BOCAS[1]);
const abrirComedor = (dividir = true) => abrirCaja({
  boca_id: 2, boca: "Comedor", opciones: { transferencia: false, dividir, alquileres: false, orden_compra: true },
  cajas: [{ caja_id: 2, caja: "Caja 1", imprimir_comanda: false }],
});

async function abrirCaja(boca) {
  const puesto = { ...boca, ...boca.cajas[0], turno_id: 41, impresion_automatica: 0 };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  await s.abrir();
  await s.escanear(GASEOSA.codigo);
  s.identificar = async (texto) => {
    const buscador = s.contenedor().querySelector(".venta-cliente").querySelector("input");
    buscador.value = texto;
    buscador.disparar("input");
    buscador.disparar("keydown", { key: "Enter" });
    await resolver();
  };
  return s;
}

test("en Recepción los alquileres quedan debajo del detalle de la venta", async () => {
  const s = await abrirRecepcion();
  assert.match(s.textos(), /Gaseosa cola.*Alquileres por día/);
  s.contenedor().querySelector(".alquiler").click();
  await resolver();
  assert.match(s.contenedor().querySelector(".vender-items").textContent, /Cabaña para 4/);
  assert.match(s.textos(), /Cabaña para 4.*Alquileres por día/);
});

test("Administración, que no tiene Stock ni Mi caja en el menú, los encuentra en «Vender»", async () => {
  const s = pantalla({ modo: "local", puesto: { ...BOCAS[0], ...BOCAS[0].cajas[0], turno_id: 41, impresion_automatica: 0 } });
  await s.abrir();
  for (const presente of ["Stock", "Caja", "Cerrar caja", "Reimprimir último"]) assert.ok(s.botones().includes(presente), presente);
});

// Como lo carga un predio: un artículo por tarifa, con el nombre completo y sin una escritura pareja.
const TARIFARIO = ["acampar afiliados diciembre", "acampar invitados diciembre", "Mesas", "mesa y dos bancos",
  "cabaña 14 afiliados diciembre", "cabañas 4 afiliados diciembre", "cabañas 4 invitados diciembre", "dormi afiliados diciembre", "dormis invitados diciembre", "dormis particulares diciembre",
  "pasar el día afiliados", "pasar el dia invitados", "sillas", "tráiler afiliados diciembre"]
  .map((nombre, i) => ({ id: 100 + i, nombre, codigo: String(1001 + i), precio_venta: 1000 * (i + 1), existentes: null, ocupados: 0, libres: null }));

async function conTarifario(productos) {
  const puesto = { ...BOCAS[1], ...BOCAS[1].cajas[0], turno_id: 41, impresion_automatica: 0 };
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto });
  const get = s.P.get;
  s.P.get = (url) => url.startsWith("/ventas/alquileres") ? Promise.resolve({ habilitado: true, fecha: "2026-12-24", productos }) : get(url);
  await s.abrir();
  s.grupos = () => s.contenedor().querySelectorAll(".alquiler-grupo").map((b) => b.textContent);
  s.tarifas = () => s.contenedor().querySelectorAll(".alquiler").map((b) => b.querySelector("strong").textContent);
  return s;
}

test("un tarifario largo se elige en dos toques: qué se alquila y la tarifa, con su nombre completo", async () => {
  const s = await conTarifario(TARIFARIO);
  assert.deepEqual(s.grupos(), ["Acampar", "Cabañas", "Dormis", "Mesas", "Pasar el día", "Sillas", "Tráiler"],
    "junta singular y plural, con y sin tilde, y usa la forma más escrita");
  assert.deepEqual(s.tarifas(), []);
  assert.match(s.textos(), /Tocá qué se alquila y después elegí la tarifa/);

  s.boton("Cabañas").click();
  assert.deepEqual(s.tarifas(), ["cabaña 14 afiliados diciembre", "cabañas 4 afiliados diciembre", "cabañas 4 invitados diciembre"]);
  assert.deepEqual(s.contenedor().querySelectorAll("[aria-pressed]").filter((b) => b.clases.includes("alquiler-grupo")).map((b) => b.textContent), ["Cabañas"]);
  assert.doesNotMatch(s.textos(), /Sin cantidad cargada/, "si no se cuentan las unidades, no hace falta decirlo en cada tarifa");
  s.contenedor().querySelectorAll(".alquiler")[1].click();
  await resolver();
  assert.match(s.contenedor().querySelector(".vender-items").textContent, /cabañas 4 afiliados diciembre/);
  assert.equal(s.tarifas().length, 3, "el grupo sigue abierto para sumar otra tarifa");
});

test("con pocos alquileres se ven todos de entrada, sin grupos", async () => {
  const s = await conTarifario(TARIFARIO.slice(0, 12));
  assert.deepEqual(s.grupos(), []);
  assert.equal(s.tarifas().length, 12);
});

// ------------------------------------------------------------------ volver a cobrar una venta anulada
const ANULADA = {
  venta: { id: 35, caja_id: 7, estado: "ANULADA", observaciones: "Cabaña 3" }, recepcion: true,
  afiliado: { id: 17, nombre: "Ana Pérez", dni: "30111222", legajo: "L-77" }, pagos: [{ forma: "EFECTIVO", importe: 61500 }],
  items: [
    { producto_id: 21, descripcion: "Cabaña para 4", codigo: null, destino: "ALQUILER", unidad: "DIA", unidades: 1, dias: 2, cantidad: 2, precio_unitario: 30000 },
    { producto_id: 11, descripcion: "Gaseosa cola", codigo: GASEOSA.codigo, destino: "VENTA_DIRECTA", unidad: null, cantidad: 1, precio_unitario: 1500 },
  ],
};
// La hora de una anulación, como la guarda el sistema: `horas` antes de ahora.
const haceHoras = (horas) => { const d = new Date(Date.now() - horas * 3600000), dos = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:00`; };
const enRecepcion = () => pantalla({ modo: "local", rol: "CAJERO", puesto: { ...BOCAS[1], ...BOCAS[1].cajas[0], turno_id: 41, impresion_automatica: 0 } });

test("una venta anulada se vuelve a cobrar sin cargar los productos ni el cliente otra vez", async () => {
  const s = enRecepcion();
  assert.equal(s.P.puedeCobrarDeNuevo(ANULADA.venta), true);
  await s.P.cobrarDeNuevo(ANULADA);
  await resolver();
  assert.deepEqual(s.navegaciones, ["/vender"]);
  assert.match(s.avisos.at(-1), /Ya están cargados los productos de la venta N° 35/);
  assert.match(s.contenedor().querySelector(".vender-items").textContent, /Cabaña para 4.*Gaseosa cola/);
  assert.match(s.contenedor().querySelector(".total").textContent, /\$ 61500/);
  s.boton("QR").click();
  await s.tecla("F9");
  const { url, cuerpo } = JSON.parse(JSON.stringify(s.escrituras[0]));
  assert.equal(url, "/ventas");
  assert.deepEqual(cuerpo.items, [{ producto_id: 21, cantidad: 1, dias: 2, precio_unitario: 30000 }, { producto_id: 11, cantidad: 1, precio_unitario: 1500 }]);
  assert.equal(cuerpo.forma_pago, "QR");
  assert.deepEqual(cuerpo.cliente, { afiliado_id: 17 });
  assert.equal(cuerpo.observaciones, "Cabaña 3");
});

test("lo pesado vuelve con sus etiquetas de la balanza y lo escrito a mano aparte", async () => {
  const s = pantalla({ modo: "local", rol: "CAJERO", puesto: { ...BOCAS[0], ...BOCAS[0].cajas[0], turno_id: 40, impresion_automatica: 0 } });
  await s.P.cobrarDeNuevo({ venta: { id: 36, caja_id: 3 }, pagos: [], items: [
    { producto_id: 12, descripcion: QUESO.nombre, codigo: QUESO.codigo, destino: "VENTA_DIRECTA", unidad: "KG", cantidad: 0.85, precio_unitario: 12900, etiquetas: JSON.stringify([{ codigo: ETIQUETA_QUESO, kg: 0.35 }]) },
  ] });
  await resolver();
  await s.tecla("F9");
  assert.deepEqual(JSON.parse(JSON.stringify(s.escrituras[0].cuerpo.items)), [
    { producto_id: 12, cantidad: 0.35, etiqueta: ETIQUETA_QUESO, precio_unitario: 12900 }, { producto_id: 12, cantidad: 0.5, precio_unitario: 12900 }]);
});

test("volver a cobrar no pisa una venta sin terminar sin preguntar, y sólo se ofrece en la caja de esa venta", async () => {
  const s = enRecepcion();
  await s.abrir();
  await s.escanear(GASEOSA.codigo);
  const preguntas = [];
  s.P.confirmar = async (texto) => { preguntas.push(texto); return false; };
  assert.equal(await s.P.cobrarDeNuevo(ANULADA), false);
  assert.match(preguntas[0], /hay una venta sin cobrar.*la reemplazan los productos de la venta N° 35/);
  assert.deepEqual(s.navegaciones, []);
  assert.equal(JSON.parse(s.almacen.get("predio.venta.7")).items.length, 1, "la venta en curso queda como estaba");
  assert.equal(s.P.puedeCobrarDeNuevo({ caja_id: 3 }), false, "es de otra caja");
  assert.equal(s.P.puedeCobrarDeNuevo({ caja_id: 7, anulada_fecha: haceHoras(3) }), true);
  assert.equal(s.P.puedeCobrarDeNuevo({ caja_id: 7, anulada_fecha: haceHoras(30) }), false, "lo de ayer ya se resolvió: sería cobrarla dos veces");
  assert.equal(pantalla({ modo: "remoto" }).P.puedeCobrarDeNuevo(ANULADA.venta), false, "desde el sistema general no se cobra");
});

// Ficha de una venta (stock.js): anular, pedirlo o confirmarlo.
async function fichaDeVenta({ usuario = {}, rol = "CAJERO", venta = {}, respuesta = {} }) {
  const s = pantalla({ modo: "local", rol, puesto: { ...BOCAS[1], ...BOCAS[1].cajas[0], turno_id: 41 }, archivos: ["pantallas/stock.js"] });
  Object.assign(s.P.estado.sesion.usuario, usuario);
  const textos = [];
  Object.assign(s.P, {
    FORMAS: { EFECTIVO: "Efectivo", QR: "QR" }, dato: (t, v) => s.P.h("div", t, v), mensaje: (t) => s.P.h("div", t),
    pedirTexto: async (titulo, opciones) => { textos.push({ titulo, ...opciones }); return "Se cobró en efectivo y era QR"; },
    get: async () => ({ ...ANULADA, venta: { ...ANULADA.venta, boca: "Recepción", caja: "Caja 1", usuario_nombre: "Quien cobra", fecha: "2026-12-24 10:00:00", total: 61500, forma_pago: "EFECTIVO", estado: "CONFIRMADA", ...venta } }),
    post: async (url, cuerpo) => { s.escrituras.push({ url, cuerpo: { ...cuerpo } }); return respuesta; },
  });
  s.P.verVenta(35);
  await resolver();
  s.textosPedidos = textos;
  s.accion = async (texto) => { s.ventanas.at(-1).acciones.find((b) => b && b.texto === texto).click(); await resolver(); };
  s.acciones = () => Array.from(s.ventanas.at(-1).acciones).filter(Boolean).map((b) => b.texto);
  return s;
}

test("Administración confirma un pedido de anulación con un toque: el motivo ya está en el pedido", async () => {
  const s = await fichaDeVenta({ rol: "ADMIN", venta: { caja_id: 9, solicitud_anulacion: { id: 4, detalle: "Era por QR", usuario_nombre: "Quien cobra" } },
    respuesta: { mensaje: "Venta N° 35 anulada", devolver_efectivo: 61500 } });
  await s.accion("Confirmar anulación");
  assert.deepEqual(s.textosPedidos, []);
  assert.deepEqual(s.escrituras, [{ url: "/ventas/35/anular", cuerpo: { motivo: "Era por QR", solicitud_id: 4 } }]);
  assert.match(s.avisos.at(-1), /Venta N° 35 anulada\. Corresponde devolver \$ 61500 en efectivo/);
});

test("quien atiende la caja y puede anular ve cuánto devolver y vuelve a cobrar desde ahí", async () => {
  const s = await fichaDeVenta({ usuario: { puede_anular_ticket: 1 }, respuesta: { mensaje: "Venta N° 35 anulada", devolver_efectivo: 61500 } });
  await s.accion("Anular ticket");
  assert.equal(s.textosPedidos.length, 1, "sin un pedido previo, se escribe el motivo");
  assert.match(s.ventanas.at(-1).contenido.textContent, /Devolvé en efectivo\$ 61500/);
  await s.accion("Cobrar de nuevo");
  assert.deepEqual(s.navegaciones, ["/vender"]);
  assert.equal(JSON.parse(s.almacen.get("predio.venta.7")).items.length, 2);
});

test("sin permiso para anular se manda el pedido y se avisa que la respuesta llega sola", async () => {
  const s = await fichaDeVenta({ venta: { numero_ticket: 4 }, respuesta: { mensaje: "Pedido enviado." } });
  assert.equal(s.ventanas[0].titulo, "Ticket N° 4");
  assert.ok(!s.acciones().includes("Cobrar de nuevo"), "la venta sigue cobrada");
  await s.accion("Solicitar anulación");
  assert.equal(s.textosPedidos[0].titulo, "Solicitar anulación de la venta N° 4 · Recepción");
  assert.deepEqual(s.escrituras, [{ url: "/permisos", cuerpo: { tipo: "ANULAR_VENTA", referencia_id: 35, detalle: "Se cobró en efectivo y era QR" } }]);
  assert.match(s.avisos.at(-1), /Te avisamos acá cuando responda/);
});

test("una venta ya anulada dice cuánto se devuelve y ofrece cobrarla de nuevo", async () => {
  const s = await fichaDeVenta({ venta: { estado: "ANULADA", anulada_por: "Administración", anulada_fecha: haceHoras(1), anulacion_motivo: "Era por QR" } });
  assert.match(s.ventanas[0].contenido.textContent, /Anulada por Administración.*Era por QR\. Se devuelve en efectivo: \$ 61500/);
  assert.deepEqual(s.acciones(), ["Imprimir ticket", "Cobrar de nuevo"]);
});

test("quien pidió anular una venta recibe la respuesta una sola vez, esté en la pantalla que esté", () => {
  const fuente = fs.readFileSync(path.join(PUBLICO, "app.js"), "utf8");
  const bloque = /function ticketDelPedido[\s\S]*?\n {2}\}\r?\n/.exec(fuente)[0]
    + /var CLAVE_PEDIDOS[\s\S]*?\n {2}\}\r?\n/.exec(fuente)[0];
  const avisos = [], almacen = new Map(), vistas = [];
  const P = { f: { pesos: (v) => "$ " + v }, verVenta: (id) => vistas.push(id), aviso: (texto, tipo, _ms, accion) => avisos.push({ texto, tipo, accion }) };
  const avisar = vm.runInNewContext(`${bloque}; avisarAnulaciones`, { P, sessionStorage: { getItem: (k) => almacen.get(k) ?? null, setItem: (k, v) => almacen.set(k, v) } });
  const pedido = (id, estado, extra) => ({ id, tipo: "ANULAR_VENTA", estado, referencia_id: 30 + id, ...extra });
  avisar([pedido(9, "USADO", { devolver_efectivo: 500 })]);
  assert.deepEqual(avisos, [], "una respuesta anterior a esta sesión no se vuelve a anunciar");
  avisar([pedido(1, "PENDIENTE"), pedido(2, "PENDIENTE")]);
  assert.deepEqual(avisos, []);
  avisar([pedido(1, "USADO", { devolver_efectivo: 47200, numero_ticket: 2, boca: "Comedor" }), pedido(2, "RECHAZADO")]);
  assert.deepEqual(avisos.map((a) => a.texto), ["Venta N° 2 (Comedor) anulada. Devolvé $ 47200 en efectivo.", "No autorizaron anular la venta N° 32: sigue cobrada."]);
  avisos[0].accion.onclick();
  assert.deepEqual(vistas, [31]);
  avisar([pedido(1, "USADO", { devolver_efectivo: 47200 }), pedido(2, "RECHAZADO")]);
  assert.equal(avisos.length, 2);
});

test("en Recepción se pueden editar, quitar y cobrar por separado dos alquileres del mismo artículo", async () => {
  const s = await abrirRecepcion();
  s.boton("Quitar").click();
  const elegir = () => s.contenedor().querySelector(".alquiler").click();
  const filas = () => s.contenedor().querySelectorAll(".item-por-dia");
  function cambiar(i, campo, valor) {
    const input = filas()[i].querySelectorAll("input")[campo];
    input.value = String(valor);
    input.disparar("change");
  }
  elegir();
  cambiar(0, 1, 4);
  elegir();
  assert.equal(filas().length, 2);
  assert.deepEqual(filas().map(f => f.querySelectorAll("input").map(i => i.value)), [["1", "4"], ["1", "1"]]);
  cambiar(1, 1, 10);
  cambiar(1, 0, 2);
  assert.match(s.textos(), /Hoy quedan 2 libres/, "compara las unidades de todos los renglones con las libres");
  elegir();
  s.boton("Quitar", filas()[1]).click();
  cambiar(1, 1, 10);
  await s.abrir();
  assert.deepEqual(filas().map(f => f.querySelectorAll("input").map(i => i.value)), [["1", "4"], ["1", "10"]]);
  assert.doesNotMatch(s.textos(), /Hoy quedan 2 libres/);
  await s.identificar("L-77");
  await s.tecla("F9");
  const ventas = s.escrituras.filter(e => e.url === "/ventas");
  assert.equal(ventas.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(ventas[0].cuerpo.items)), [
    { producto_id: 21, cantidad: 1, dias: 4, precio_unitario: 30000 },
    { producto_id: 21, cantidad: 1, dias: 10, precio_unitario: 30000 },
  ]);
  assert.equal(ventas[0].cuerpo.pagos[0].importe, 420000);
});

test("al corregir un número se conservan los otros casilleros de la lista y sus botones", async () => {
  const s = await abrirRecepcion();
  s.boton("Quitar").click();
  s.contenedor().querySelector(".alquiler").click();
  const casilleros = () => s.contenedor().querySelector(".item-por-dia").querySelectorAll("input");
  const [cantidad, dias] = casilleros();
  const cambiar = (n, valor) => { n.value = valor; n.disparar("change"); };
  // Escribir los días y pasar a la cantidad con un clic: lo que se escribe después entra.
  cambiar(dias, "3");
  assert.equal(casilleros()[0], cantidad, "es el mismo casillero, no uno nuevo sin cursor");
  cambiar(cantidad, "2");
  assert.equal(casilleros()[1], dias);
  assert.match(s.contenedor().querySelector(".item-por-dia").textContent, /días.*\$ 180000/);
  assert.match(s.textos(), /Total\$ 180000/);
  cambiar(dias, "1");
  assert.match(s.contenedor().querySelector(".item-por-dia").textContent, /×día(?!s).*\$ 60000/);
  // Con cantidades comunes, el clic en «+» que sigue a lo escrito suma sobre eso.
  await s.escanear(GASEOSA.codigo);
  const gaseosa = s.contenedor().querySelectorAll("tr").find(f => /Gaseosa/.test(f.textContent));
  const mas = s.boton("Sumar uno", gaseosa);
  cambiar(gaseosa.querySelectorAll("input")[0], "7");
  assert.match(gaseosa.textContent, /Stock en la boca: 6.*\$ 10500/, "avisa que no alcanza y corrige el importe");
  assert.equal(s.boton("Sumar uno", gaseosa), mas, "el botón sigue siendo el mismo entre que se aprieta y se suelta");
  mas.click();
  assert.match(s.textos(), /Total\$ 72000/);
});

test("al entrar a un número con un clic queda marcado entero, y un segundo clic permite corregir una cifra", async () => {
  const s = await abrirCaja(BOCAS[0]);
  const campo = s.contenedor().querySelector(".vender-items").querySelector("input");
  let marcas = 0;
  campo.select = () => { marcas++; };
  const clic = () => { campo.disparar("mousedown"); if (s.documento.activeElement !== campo) campo.focus(); campo.disparar("mouseup"); };
  clic();
  assert.equal(marcas, 2, "al recibir el cursor y al soltar el botón");
  clic();
  assert.equal(marcas, 2);
});

test("F9 valida y toma los días que se están escribiendo en el segundo renglón de Recepción", async () => {
  const s = await abrirRecepcion();
  s.boton("Quitar").click();
  let guardar;
  s.P.continuidad.guardarPantalla = fn => { guardar = fn; };
  await s.abrir();
  await s.identificar("L-77");
  const elegir = () => s.contenedor().querySelector(".alquiler").click();
  const dias = i => s.contenedor().querySelectorAll(".item-por-dia")[i].querySelectorAll("input")[1];
  elegir();
  dias(0).value = "4";
  dias(0).disparar("change");
  elegir();
  dias(1).focus();
  dias(1).value = "366";
  await s.tecla("F9");
  assert.equal(s.escrituras.length, 0);
  assert.match(s.textos(), /1 a 365/);
  dias(1).value = "10";
  assert.deepEqual(Array.from(guardar().venta.items, it => it.dias), [4, 10]);
  await s.tecla("F9");
  const ventas = s.escrituras.filter(e => e.url === "/ventas");
  assert.equal(ventas.length, 1);
  assert.deepEqual(Array.from(ventas[0].cuerpo.items, it => it.dias), [4, 10]);
  assert.equal(ventas[0].cuerpo.pagos[0].importe, 420000);
});

test("un dato inválido queda en su renglón sin agregar otro alquiler ni tapar el botón Cobrar", async () => {
  const s = await abrirRecepcion();
  s.boton("Quitar").click();
  await s.identificar("L-77");
  const elegir = () => s.contenedor().querySelector(".alquiler").click();
  const filas = () => s.contenedor().querySelectorAll(".item-por-dia");
  const dias = () => filas()[0].querySelectorAll("input")[1];
  elegir();
  dias().value = "0";
  dias().disparar("change");
  s.boton("Cobrar").click();
  elegir();
  await resolver();
  assert.equal(s.escrituras.length, 0);
  assert.equal(filas().length, 1);
  assert.equal(dias().value, "0");
  assert.equal(s.avisos.length, 0);
  assert.equal((filas()[0].textContent.match(/1 a 365/g) || []).length, 1);
  dias().value = "4";
  elegir();
  assert.equal(filas().length, 2);
  assert.equal(dias().value, "4");
  assert.doesNotMatch(s.textos(), /1 a 365/);
});

test("escanear dos veces crea dos renglones en Recepción y suma las unidades en Comedor", async () => {
  for (const [abrir, cantidades] of [[abrirRecepcion, [1, 1]], [abrirComedor, [2]]]) {
    const s = await abrir();
    await s.escanear(GASEOSA.codigo);
    const detalle = s.contenedor().querySelector(".vender-items");
    assert.deepEqual(detalle.querySelectorAll("input").map(n => Number(n.value)), cantidades);
    assert.equal(detalle.querySelectorAll(".nuevo").length, 1);
  }
});

test("Recepción exige identificación y admite un cliente fuera del padrón. Imprime las dos copias al cobrar", async () => {
  const s = await abrirRecepcion();
  const cobrar = s.boton("Cobrar");
  assert.equal(cobrar.disabled, true);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  for (const invalido of ["Legajo", "A-1$"]) {
    await s.identificar(invalido);
    assert.equal(s.contenedor().querySelector("#nombre-cliente"), null);
    assert.equal(cobrar.disabled, true);
  }
  await s.identificar("34.567.891");
  assert.ok(s.pedidos.includes("/afiliados/buscar?q=34.567.891&identificacion=1&recepcion=1"));
  const nombre = s.contenedor().querySelector("#nombre-cliente");
  assert.equal(cobrar.disabled, true);
  for (const incompleto of ["   ", "Paz", "777 1234", "Paz 123"]) {
    nombre.value = incompleto; nombre.disparar("input");
    assert.equal(cobrar.disabled, true);
  }
  nombre.value = "María Lago";
  nombre.disparar("input");
  assert.equal(cobrar.disabled, false);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras.map((e) => e.url), ["/ventas", "/ventas/9/impresion"]);
  assert.deepEqual({ ...s.escrituras[0].cuerpo.cliente }, { dni: "34567891", nombre: "María Lago" });
  assert.match(s.ventanas[0].contenido.textContent, /original y el duplicado/);
  assert.doesNotMatch(s.almacen.get("predio.venta.7"), /María Lago|34567891/);
  await s.escanear(GASEOSA.codigo);
  assert.equal(cobrar.disabled, true, "la venta siguiente pide identificar otra vez");
});

test("un legajo del padrón completa Recepción y no habilita órdenes de compra en otras bocas", async () => {
  const buscar = async () => ({ resultados: [], padron: [{ padron_id: 42, legajo: "2", nombre: "Prueba, Ana", dni: null,
    afiliado: false, situacion: "Empleado de obra social", departamental_padron: "La Plata Corte" }] });
  const s = await abrirRecepcion();
  s.P.get = buscar;
  await s.identificar("2");
  assert.match(s.textos(), /Prueba, Ana.*Legajo 2/);
  assert.match(s.textos(), /Empleado de obra social · La Plata Corte · Sin afiliación/);
  assert.equal(s.contenedor().querySelector("#nombre-cliente"), null);
  assert.equal(s.boton("Cobrar").disabled, false);
  await s.tecla("F9");
  assert.deepEqual({ ...s.escrituras[0].cuerpo.cliente }, { padron_id: 42, legajo: "2" });
  const otra = await abrirComedor(false);
  otra.P.get = buscar;
  otra.boton("Orden de compra").click();
  await otra.identificar("2");
  assert.match(otra.textos(), /Prueba, Ana.*Legajo 2.*Sin orden de compra habilitada/);
  assert.match(otra.textos(), /Empleado de obra social · La Plata Corte · Sin afiliación/);
  assert.equal(otra.boton("Cobrar").disabled, true);
  await otra.tecla("F9");
  assert.deepEqual(otra.escrituras, []);
});

test("Recepción distingue el legajo manual del DNI y conserva el borrador", async () => {
  const s = await abrirRecepcion();
  await s.identificar("123456");
  const tipo = s.contenedor().querySelector("#tipo-cliente");
  tipo.value = "legajo"; tipo.disparar("change");
  const nombre = s.contenedor().querySelector("#nombre-cliente");
  nombre.value = "Paz Ríos"; nombre.disparar("input");
  s.boton("Descuento por planilla").click();
  assert.equal(s.boton("Cobrar").disabled, false);
  await s.abrir();
  assert.equal(s.contenedor().querySelector("#nombre-cliente").value, "Paz Ríos");
  assert.match(s.textos(), /planilla a mano/);
  assert.doesNotMatch(s.textos(), /firme el original/);
  s.boton("Transferencia").click();
  assert.doesNotMatch(s.textos(), /planilla a mano/);
  await s.tecla("F9");
  assert.deepEqual({ ...s.escrituras[0].cuerpo.cliente }, { legajo: "123456", nombre: "Paz Ríos" });
});

test("Recepción cobra por planilla con DNI fuera del padrón al completar el nombre y apellido", async () => {
  const s = await abrirRecepcion();
  s.boton("Descuento por planilla").click();
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  await s.identificar("34.567.890");
  s.boton("Cambiar").click();
  assert.equal(s.contenedor().querySelector(".venta-cliente").querySelector("input").value, "34.567.890");
  await s.identificar("34.567.891");
  assert.match(s.textos(), /Verificá el DNI o legajo.*planilla a mano.*solo en Recepción, fuera del padrón/);
  const nombre = s.contenedor().querySelector("#nombre-cliente");
  nombre.value = "María"; nombre.disparar("input");
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  nombre.value = "María Lago"; nombre.disparar("input");
  assert.equal(s.boton("Cobrar").disabled, false);
  assert.doesNotMatch(s.textos(), /Disponible por planilla/);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras.map((e) => e.url), ["/ventas", "/ventas/9/impresion"]);
  const { cliente, pagos, forma_pago } = s.escrituras[0].cuerpo;
  assert.deepEqual({ ...cliente }, { dni: "34567891", nombre: "María Lago" });
  assert.equal(forma_pago, "DESCUENTO");
  assert.deepEqual(Array.from(pagos, (p) => [p.forma, p.importe]), [["DESCUENTO", 1500]]);
});

test("Recepción permite una parte por planilla con un legajo fuera del padrón", async () => {
  const s = await abrirRecepcion();
  await s.identificar("L-84/1");
  const nombre = s.contenedor().querySelector("#nombre-cliente");
  nombre.value = "Paz Ríos"; nombre.disparar("input");
  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  const segundo = s.contenedor().querySelector("#segundo-pago");
  segundo.value = "DESCUENTO"; segundo.disparar("change");
  assert.match(s.textos(), /planilla a mano/);
  assert.equal(s.boton("Cobrar").disabled, true, "falta distribuir los importes");
  const parte = s.contenedor().querySelector("#parte-pago");
  parte.value = "400"; parte.disparar("input");
  await s.tecla("F9");
  const { cliente, pagos, forma_pago } = s.escrituras[0].cuerpo;
  assert.deepEqual({ ...cliente }, { legajo: "L-84/1", nombre: "Paz Ríos" });
  assert.equal(forma_pago, "MIXTO");
  assert.deepEqual(Array.from(pagos, (p) => [p.forma, p.importe]), [["EFECTIVO", 400], ["DESCUENTO", 1100]]);
});

test("el resto y el vuelto se leen junto al total y a «Cobrar», que están siempre a la vista", async () => {
  const s = await abrirRecepcion();
  await s.identificar("L-77");
  const franja = () => s.contenedor().querySelector(".cuenta-cobro").textContent;
  const recibido = () => s.contenedor().todos().find((n) => n.placeholder === "Monto recibido");
  recibido().value = "2000"; recibido().disparar("input");
  assert.match(franja(), /Total\$ 1500.*Vuelto\$ 500.*Cobrar/);
  assert.equal(s.boton("Cobrar").disabled, false);
  recibido().value = "1000"; recibido().disparar("input");
  assert.match(franja(), /Falta\$ 500/);
  assert.equal(s.boton("Cobrar").disabled, true, "no alcanza lo recibido");

  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  assert.match(franja(), /Escribí cuánto paga con Efectivo\./);
  assert.doesNotMatch(franja(), /Vuelto|Falta|Resto/, "todavía no hay nada para calcular");
  const parte = s.contenedor().querySelector("#parte-pago");
  parte.value = "5000"; parte.disparar("input");
  assert.match(franja(), /menor que el total/);
  assert.doesNotMatch(franja(), /Resto/);
  parte.value = "600"; parte.disparar("input");
  assert.match(franja(), /Resto con QR\$ 900/);
  recibido().value = "1000"; recibido().disparar("input");
  assert.match(franja(), /Resto con QR\$ 900.*Vuelto\$ 400.*Cobrar/, "el vuelto es de la parte en efectivo");
  assert.equal(s.contenedor().todos().filter((n) => n.id === "vuelto").length, 1);
  assert.equal(s.boton("Cobrar").disabled, false);
});

test("la planilla de Recepción usa los datos del afiliado sin exigirle cupo ni habilitación de Gestión", async () => {
  const s = await abrirRecepcion();
  assert.ok(!s.boton("Orden de compra"));
  s.P.get = async () => ({ resultados: [{ id: 18, dni: "33456789", nombre: "Sol Paz", habilitado_descuento: false, disponible: 2500 }] });
  await s.identificar("33456789");
  s.boton("Descuento por planilla").click();
  assert.equal(s.contenedor().querySelector("#nombre-cliente"), null);
  assert.equal(s.boton("Cobrar").disabled, false);
  assert.match(s.textos(), /Sol Paz.*planilla a mano.*no consume el cupo de Gestión/i);
  assert.doesNotMatch(s.textos(), /firme el original/);
  assert.doesNotMatch(s.textos(), /Disponible|habilitada/);
  assert.doesNotMatch(s.almacen.get("predio.venta.7"), /habilitado_descuento|disponible/);
  await s.tecla("F9");
  assert.deepEqual({ ...s.escrituras[0].cuerpo.cliente }, { afiliado_id: 18 });
  assert.equal(s.escrituras[0].cuerpo.forma_pago, "DESCUENTO");
});

test("Recepción distingue Turismo de la planilla local y permite dividir el pago", async () => {
  const s = await abrirRecepcion();
  s.boton("Descuento Turismo").click();
  assert.equal(s.boton("Cobrar").disabled, true);
  await s.identificar("L-77");
  assert.match(s.textos(), /pagado en otra departamental/);
  assert.doesNotMatch(s.textos(), /planilla a mano|Código de pago|Efectivo recibido/);
  assert.equal(s.boton("Cobrar").disabled, false);
  await s.abrir();
  assert.match(s.textos(), /pagado en otra departamental/);
  s.boton("Efectivo").click();
  assert.doesNotMatch(s.textos(), /pagado en otra departamental/);
  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  const segundo = s.contenedor().querySelector("#segundo-pago");
  assert.match(segundo.textContent, /Descuento Turismo/);
  segundo.value = "DESCUENTO_TURISMO"; segundo.disparar("change");
  assert.match(s.textos(), /pagado en otra departamental/);
  const parte = s.contenedor().querySelector("#parte-pago");
  parte.value = "300"; parte.disparar("input");
  await s.tecla("F9");
  const { cliente, pagos } = s.escrituras[0].cuerpo;
  assert.deepEqual({ ...cliente }, { afiliado_id: 17 });
  assert.deepEqual(Array.from(pagos, p => [p.forma, p.importe]), [["EFECTIVO", 300], ["DESCUENTO_TURISMO", 1200]]);
});

test("Comedor exige una ficha y una orden de compra habilitada, sin carga manual", async () => {
  const s = await abrirComedor(false);
  assert.ok(!s.boton("Descuento por planilla"));
  assert.ok(!s.boton("Descuento Turismo"));
  assert.equal(s.contenedor().querySelector("#dividir-pago"), null);
  s.boton("Orden de compra").click();
  await s.identificar("99999999");
  assert.ok(s.pedidos.includes("/afiliados/buscar?q=99999999&identificacion=1"));
  assert.equal(s.contenedor().querySelector("#nombre-cliente"), null);
  assert.match(s.avisos.at(-1), /Gestión > Afiliados/);
  assert.equal(s.boton("Cobrar").disabled, true);
  s.P.get = async () => ({ resultados: [{ id: 18, dni: "33456789", nombre: "Sol Paz", habilitado_descuento: false, disponible: 2500 }] });
  await s.identificar("33456789");
  assert.equal(s.boton("Cobrar").disabled, true);
  assert.match(s.textos(), /Orden de compra no habilitada/);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  s.boton("Efectivo").click();
  assert.equal(s.boton("Cobrar").disabled, false);
  await s.tecla("F9");
  assert.equal(s.escrituras[0].cuerpo.cliente, undefined);
});

test("Comedor permite pagar el total con una orden de compra y sin estadía", async () => {
  const s = await abrirComedor(false);
  s.boton("Orden de compra").click();
  await s.identificar("L-77");
  await s.tecla("F9");
  const { cliente, pagos, forma_pago } = s.escrituras[0].cuerpo;
  assert.deepEqual({ ...cliente }, { afiliado_id: 17 });
  assert.equal(forma_pago, "ORDEN_COMPRA");
  assert.deepEqual(Array.from(pagos, (p) => [p.forma, p.importe]), [["ORDEN_COMPRA", 1500]]);
  assert.ok(!s.pedidos.some((u) => u.startsWith("/saldos/")));
});

test("Saldo orienta al cajero de Comedor a buscar el cupo por Orden de compra con un legajo corto", async () => {
  const s = await abrirComedor(false);
  s.boton("Saldo").click();
  assert.match(s.textos(), /Para usar el cupo de Gestión, elegí Orden de compra/);
  s.boton("Orden de compra").click();
  await s.identificar("114");
  assert.ok(s.pedidos.includes("/afiliados/buscar?q=114&identificacion=1"));
  assert.match(s.textos(), /Pablo Lago.*Legajo 114.*Disponible para la orden \$ 1000000/);
  assert.equal(s.boton("Cobrar").disabled, false);
});

test("al volver a Vender, la orden del borrador toma el cupo y la habilitación que actualizó Gestión", async () => {
  const s = await abrirComedor(false);
  const get = s.P.get;
  s.P.get = async () => ({ resultados: [{ ...AFILIADO_SIN_DNI, disponible: 0, habilitado_descuento: false }] });
  s.boton("Orden de compra").click();
  await s.identificar("114");
  assert.equal(s.boton("Cobrar").disabled, true);
  s.P.get = get;
  await s.abrir();
  assert.ok(s.pedidos.includes("/afiliados/buscar?q=114&identificacion=1"));
  assert.match(s.textos(), /Pablo Lago.*Disponible para la orden \$ 1000000/);
  assert.equal(s.boton("Cobrar").disabled, false);
  await s.tecla("F9");
  assert.deepEqual({ ...s.escrituras[0].cuerpo.cliente }, { afiliado_id: AFILIADO_SIN_DNI.id });
  assert.equal(s.escrituras[0].cuerpo.forma_pago, "ORDEN_COMPRA");
});

test("una orden del borrador no se cobra mientras se verifica el cupo ni si el legajo devuelve otra ficha", async () => {
  const s = await abrirComedor(false);
  s.boton("Orden de compra").click();
  await s.identificar("114");
  assert.equal(s.boton("Cobrar").disabled, false);
  let responder;
  s.P.get = () => new Promise((resolve) => { responder = resolve; });
  const apertura = s.abrir();
  await resolver();
  assert.equal(s.boton("Cobrar").disabled, true);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  responder({ resultados: [{ ...AFILIADO_SIN_DNI, id: 20, nombre: "Otra Persona" }] });
  await apertura;
  await resolver();
  assert.equal(s.boton("Cobrar").disabled, true);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
});

test("Actualizar cupo permite reintentar tras un fallo sin usar el importe viejo ni cambiar el carrito", async () => {
  const s = await abrirComedor(false);
  s.boton("Orden de compra").click();
  await s.identificar("114");
  s.P.get = async () => { throw new Error("Sin conexión"); };
  s.boton("Actualizar cupo").click();
  await resolver();
  assert.match(s.textos(), /No se pudo verificar el cupo/);
  assert.doesNotMatch(s.textos(), /Disponible para la orden/);
  await s.tecla("F9");
  assert.deepEqual(s.escrituras, []);
  s.P.get = async () => ({ resultados: [{ ...AFILIADO_SIN_DNI, disponible: 300000 }] });
  s.boton("Actualizar cupo").click();
  await resolver();
  assert.match(s.textos(), /Gaseosa cola.*Disponible para la orden \$ 300000/);
  assert.equal(s.boton("Cobrar").disabled, false);
});

test("una respuesta tardía al actualizar el cupo no reemplaza al afiliado que eligió el cajero", async () => {
  const s = await abrirComedor(false);
  s.boton("Orden de compra").click();
  await s.identificar("114");
  const get = s.P.get;
  let responder;
  s.P.get = () => new Promise((resolve) => { responder = resolve; });
  s.boton("Actualizar cupo").click();
  s.boton("Cambiar").click();
  s.P.get = get;
  await s.identificar("L-77");
  responder({ resultados: [{ ...AFILIADO_SIN_DNI }] });
  await resolver();
  assert.match(s.textos(), /Ana Pérez.*Disponible para la orden \$ 2000/);
  assert.doesNotMatch(s.textos(), /Pablo Lago/);
  await s.tecla("F9");
  assert.deepEqual({ ...s.escrituras[0].cuerpo.cliente }, { afiliado_id: 17 });
});

test("la orden permite dividir el pago hasta el disponible y no se combina con saldo", async () => {
  const s = await abrirComedor();
  s.boton("Orden de compra").click();
  await s.identificar("L-77");
  assert.match(s.textos(), /Ana Pérez.*Disponible para la orden/);
  assert.equal(s.boton("Cobrar").disabled, false);
  await s.abrir();
  await s.escanear(GASEOSA.codigo);
  assert.equal(s.boton("Cobrar").disabled, true);
  assert.match(s.textos(), /supera el disponible/);
  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  assert.doesNotMatch(s.contenedor().querySelector("#segundo-pago").textContent, /Saldo|Transferencia/);
  assert.match(s.textos(), /Importe con Orden de compra/);
  const parte = s.contenedor().querySelector("#parte-pago");
  parte.value = "2000"; parte.disparar("input");
  await s.tecla("F9");
  const { cliente, pagos, forma_pago } = s.escrituras[0].cuerpo;
  assert.deepEqual({ ...cliente }, { afiliado_id: 17 });
  assert.equal(forma_pago, "MIXTO");
  assert.deepEqual(Array.from(pagos, (p) => [p.forma, p.importe]), [["ORDEN_COMPRA", 2000], ["EFECTIVO", 1000]]);
});

test("si cambia el disponible, Comedor permite ajustar lo que va por orden como segundo medio", async () => {
  const s = await abrirComedor();
  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  const segundo = s.contenedor().querySelector("#segundo-pago");
  segundo.value = "ORDEN_COMPRA"; segundo.disparar("change");
  await s.identificar("L-77");
  const ingresarEfectivo = (importe) => {
    const parte = s.contenedor().querySelector("#parte-pago");
    parte.value = importe; parte.disparar("input");
  };
  ingresarEfectivo("300");
  assert.match(s.textos(), /Resto con Orden de compra/);
  const post = s.P.post;
  s.P.post = async () => { throw Object.assign(new Error("Disponible insuficiente"), { codigo: "SIN_DISPONIBLE", datos: { disponible: 800 } }); };
  await s.tecla("F9");
  assert.match(s.textos(), /supera el disponible de \$ 800/);
  assert.equal(s.boton("Cobrar").disabled, true);
  s.P.post = post;
  ingresarEfectivo("700");
  await s.tecla("F9");
  assert.deepEqual(Array.from(s.escrituras[0].cuerpo.pagos, (p) => [p.forma, p.importe]), [["EFECTIVO", 700], ["ORDEN_COMPRA", 800]]);
});

test("al cambiar a Saldo, Recepción usa el huésped elegido en vez de otro cliente", async () => {
  const s = await abrirRecepcion();
  await s.identificar("L-12");
  s.boton("Saldo").click();
  await s.identificar("30111222");
  await s.tecla("F9");
  const venta = s.escrituras[0].cuerpo;
  assert.equal(venta.cliente, undefined);
  assert.equal(venta.pagos[0].huesped_id, 31);
});

test("Recepción combina planilla y Saldo con la identidad del huésped, sin consultar el cupo", async () => {
  const s = await abrirRecepcion();
  s.boton("Saldo").click();
  await s.identificar("30111222");
  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  const segundo = s.contenedor().querySelector("#segundo-pago");
  assert.match(segundo.textContent, /Descuento por planilla/);
  segundo.value = "DESCUENTO"; segundo.disparar("change");
  const parte = s.contenedor().querySelector("#parte-pago");
  parte.value = "300"; parte.disparar("input");
  assert.match(s.textos(), /Ana Pérez.*planilla a mano/);
  assert.ok(!s.pedidos.some((u) => u.startsWith("/afiliados/")));
  await s.tecla("F9");
  const venta = s.escrituras[0].cuerpo;
  assert.equal(venta.cliente, undefined);
  assert.deepEqual(Array.from(venta.pagos, (p) => [p.forma, p.importe, p.huesped_id]), [["SALDO", 300, 31], ["DESCUENTO", 1200, undefined]]);
});

test("cambiar a Saldo en Comedor descarta la orden y evita cobrar a dos personas", async () => {
  const s = await abrirComedor();
  const dividir = s.contenedor().querySelector("#dividir-pago");
  dividir.checked = true; dividir.disparar("change");
  const segundo = s.contenedor().querySelector("#segundo-pago");
  segundo.value = "ORDEN_COMPRA"; segundo.disparar("change");
  await s.identificar("L-77");
  s.boton("Saldo").click();
  assert.equal(dividir.checked, false);
  assert.equal(s.boton("Cobrar").disabled, true);
  assert.doesNotMatch(s.textos(), /Ana Pérez/);
  dividir.checked = true; dividir.disparar("change");
  assert.doesNotMatch(s.contenedor().querySelector("#segundo-pago").textContent, /Orden de compra/);
  assert.doesNotMatch(s.almacen.get("predio.venta.2"), /afiliado_id|L-77/);
});

test("en el camping, sin caja elegida, «Vender» pide elegirla y no ofrece la vista", async () => {
  const s = pantalla({ modo: "local", rol: "ADMIN" });
  await s.abrir();
  assert.match(s.textos(), /Elegí una caja para vender/);
  assert.deepEqual(s.pedidos, []);
  s.boton("Elegir caja").click();
  assert.deepEqual(s.navegaciones, ["/puesto"]);
});

test("el menú de gestión ofrece «Vender» en el camping y desde el sistema general", () => {
  const fuente = fs.readFileSync(path.join(PUBLICO, "app.js"), "utf8");
  const itemsGestion = /function itemsGestion\(\) \{[\s\S]*?\n {2}\}\r?\n/.exec(fuente)[0];
  for (const modo of ["local", "remoto"]) {
    for (const admin of [true, false]) {
      const P = { modo, esAdmin: () => admin, puedeGestionarReservas: () => admin };
      const items = Array.from(vm.runInNewContext(`${itemsGestion}; itemsGestion()`, { P, itemVehiculos: { ruta: "/vehiculos", texto: "Vehículos en el predio" } }));
      assert.deepEqual(items.slice(0, 3).map((i) => i.texto), ["Inicio", "Vender", "Caja"], `${modo} · ${admin ? "Administración" : "Supervisión"}`);
      assert.equal(items.filter((i) => i.ruta === "/vender").length, 1);
    }
  }
});

// ------------------------------------------------------------------ el lector, esté donde esté el cursor
const renglones = (s) => s.contenedor().querySelector(".vender-items").querySelectorAll("tr").slice(1)
  .map((tr) => (tr.querySelector("input") ? tr.querySelector("input").value : tr.querySelector(".numero").textContent) + " " + tr.querySelectorAll("strong").at(-1).textContent);
const buscador = (s) => s.contenedor().querySelector(".vender-buscador").querySelector("input");
const campoDe = (s, placeholder) => s.contenedor().todos().find((n) => n.tag === "input" && placeholder.test(n.placeholder || ""));

test("el lector carga el producto aunque el cursor haya quedado en otro campo o en un botón", async () => {
  const s = await abrirCaja(BOCAS[0]);
  assert.deepEqual(renglones(s), ["1 Gaseosa cola"]);

  s.boton("Efectivo").click();
  const recibido = s.documento.activeElement;
  assert.match(recibido.placeholder, /Monto recibido/);
  recibido.value = "5000"; recibido.disparar("input");
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["2 Gaseosa cola"]);
  assert.equal(recibido.value, "5000", "el código no queda como dinero recibido");
  assert.equal(s.documento.activeElement, buscador(s), "el cursor queda listo para el siguiente");

  s.boton("QR").click();
  assert.equal(s.documento.activeElement.tag, "button");
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["3 Gaseosa cola"]);
  assert.equal(s.boton("QR").getAttribute("aria-pressed"), "true", "sigue la forma de pago elegida");

  s.documento.activeElement = s.documento.body;
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["4 Gaseosa cola"]);

  s.contenedor().querySelector(".vender-items").querySelector("input").focus();
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["5 Gaseosa cola"], "el código no queda como cantidad");

  const codigo = campoDe(s, /número de operación/);
  codigo.focus(); codigo.value = "778"; codigo.disparar("input");
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["6 Gaseosa cola"]);
  assert.equal(codigo.value, "778");

  buscador(s).focus(); buscador(s).value = "gas";
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["7 Gaseosa cola"], "lo que había a medio escribir no estorba");
  assert.equal(buscador(s).value, "");
  await s.lector(GASEOSA.codigo, (i) => (i === 5 ? 250 : 8));
  assert.deepEqual(renglones(s), ["8 Gaseosa cola"], "una lectura que llegó cortada se lee entera en el buscador");
  assert.deepEqual(s.escrituras, [], "una lectura nunca cobra");
  assert.deepEqual(s.avisos, []);
});

test("un código que no es de un producto se lee como lo que pide el campo, sin cobrar", async () => {
  const s = await abrirRecepcion();
  const cliente = s.contenedor().querySelector(".venta-cliente").querySelector("input");
  cliente.focus(); cliente.value = "20"; cliente.disparar("input");
  await s.lector(GASEOSA.codigo);
  assert.deepEqual(renglones(s), ["1 Gaseosa cola", "1 Gaseosa cola"]);
  assert.equal(cliente.value, "20", "el DNI a medio escribir queda como estaba");
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!s.pedidos.some((u) => u.startsWith("/afiliados/buscar?q=" + GASEOSA.codigo)), "no busca una persona con el código del producto");

  // Un DNI o un legajo leído de un carnet sigue buscando a la persona.
  cliente.focus(); cliente.value = "";
  await s.lector("30111222");
  assert.ok(s.pedidos.some((u) => u.startsWith("/afiliados/buscar?q=30111222")), s.pedidos.join(" | "));
  assert.deepEqual(renglones(s), ["1 Gaseosa cola", "1 Gaseosa cola"]);

  const nota = campoDe(s, /cabaña, parcela/);
  nota.focus();
  await s.lector("CAB-12-B");
  assert.equal(nota.value, "CAB-12-B");
  assert.deepEqual(s.escrituras, []);
});

test("la lectura importada agrega el producto sin corregirlo y respeta el campo DNI", async () => {
  const s = await abrirRecepcion();
  const get = s.P.get;
  s.P.get = async (url) => {
    if (url.startsWith("/productos/buscar?q=77982735&")) {
      return [{ ...GASEOSA, exacto: true, codigo: "7798273", coincidencia: "GTIN_IMPORTADO" }];
    }
    return get(url);
  };
  const cliente = s.contenedor().querySelector(".venta-cliente").querySelector("input");
  cliente.focus();
  await s.lector("77982735");
  assert.ok(s.pedidos.some(u => u.startsWith("/afiliados/buscar?q=77982735")));
  assert.deepEqual(renglones(s), ["1 Gaseosa cola"]);
  buscador(s).focus();
  await s.lector("77982735");
  assert.deepEqual(renglones(s), ["1 Gaseosa cola", "1 Gaseosa cola"]);
  assert.deepEqual(s.escrituras, []);
  assert.deepEqual(s.abiertas, []);
});

test("escribir a mano y presionar Enter sigue cobrando como siempre", async () => {
  const s = await abrirCaja(BOCAS[0]);
  s.boton("Efectivo").click();
  await s.lector("20000", 160);
  assert.equal(s.escrituras.length, 1);
  assert.equal(s.escrituras[0].cuerpo.recibido, 20000);
});

test("con la venta registrada a la vista, la lectura empieza la venta siguiente", async () => {
  const s = await abrirCaja(BOCAS[0]);
  await s.tecla("F9");
  assert.equal(s.abiertas.length, 1);
  await s.lector(GASEOSA.codigo);
  assert.equal(s.abiertas.length, 0, "la ventana de la venta anterior se cierra");
  assert.deepEqual(renglones(s), ["1 Gaseosa cola"]);
  assert.equal(s.escrituras.length, 1);
});

test("una lectura no contesta otras ventanas ni se pierde sin aviso", async () => {
  const s = await abrirCaja(BOCAS[0]);
  s.boton("¿No aparece el producto?").click();
  await resolver();
  s.documento.activeElement = s.documento.body;
  await s.lector(GASEOSA.codigo);
  assert.equal(s.abiertas.length, 1);
  assert.deepEqual(renglones(s), ["1 Gaseosa cola"]);
  assert.match(s.avisos.at(-1), /no se cargó.*respondé la ventana/);
  s.abiertas[0].cerrar();

  // Mientras el servidor registra la venta anterior.
  let responder;
  s.P.post = (url, cuerpo) => { s.escrituras.push({ url, cuerpo }); return new Promise((r) => { responder = r; }); };
  await s.tecla("F9");
  s.documento.activeElement = s.documento.body;
  await s.lector(GASEOSA.codigo);
  assert.match(s.avisos.at(-1), /todavía se está registrando la venta anterior/);
  responder({ id: 10, total: 1500, vuelto: 0 });
  await resolver();
  assert.deepEqual(renglones(s), []);
  assert.equal(s.escrituras.length, 1);
});

test("la etiqueta de la balanza completa el peso que está pidiendo la ventana", async () => {
  const s = await abrirCaja(BOCAS[0]);
  await s.escanear(QUESO.codigo);
  assert.equal(s.ventanas.at(-1).titulo, "¿Cuánto pesa?");
  const peso = s.ventanas.at(-1).contenido.querySelector("input");
  peso.focus();
  await s.lector(GASEOSA.codigo);
  assert.equal(peso.value, "", "otro código no queda como peso");
  assert.match(s.avisos.at(-1), /Primero escribí el peso de «Queso cremoso»/);
  await s.lector(ETIQUETA_QUESO);
  assert.equal(s.abiertas.length, 0);
  assert.deepEqual(renglones(s), ["1 Gaseosa cola", "0.35 kg Queso cremoso"]);
});

test("sólo se toma como lectura una ráfaga de al menos cinco teclas seguida de Enter", async () => {
  const s = await abrirCaja(BOCAS[0]);
  const leidos = [], escuchas = [];
  s.documento.addEventListener = (_tipo, fn, captura) => { assert.equal(captura, true, "antes que el campo o el botón"); escuchas.push(fn); };
  s.P.lectorCodigos((codigo) => { leidos.push(codigo); return true; });
  let hora = 5000;
  const teclear = (teclas, ritmo = 8, pausaEnter = ritmo, corte = -1) => {
    hora += 1000;
    const eventos = teclas.map((t) => (typeof t === "string" ? { key: t } : t));
    let frenada = false;
    eventos.concat({ key: "Enter" }).forEach((ev, i) => escuchas[0]({ timeStamp: hora += i === eventos.length ? pausaEnter : i === corte ? 200 : typeof ritmo === "function" ? ritmo(i) : ritmo, preventDefault() { frenada = true; }, stopPropagation() {}, ...ev }));
    return frenada;
  };
  assert.equal(teclear([..."7790001"]), true);
  assert.equal(teclear(["Shift", "C", "Shift", "O", "M", "0", "1"], 12), true);
  assert.deepEqual(leidos, ["7790001", "COM01"]);
  assert.equal(teclear([..."1234"]), false, "muy corto");
  assert.equal(teclear([..."20000"], 90), false, "escrito a mano");
  assert.equal(teclear([..."20000"], 8, 400), false, "el Enter vino después");
  assert.equal(teclear([..."7790001000012"], 8, 8, 5), false, "llegó cortado: no se toma la mitad");
  assert.equal(teclear([..."200007790001"], (i) => (i <= 5 ? 160 : 8), 8), true, "escribir un importe y escanear enseguida");
  assert.equal(leidos.pop(), "7790001");
  assert.equal(teclear([..."20000"].map((key, i) => ({ key, repeat: i > 1 })), 30), false, "una tecla sostenida");
  assert.equal(teclear([{ key: "v", ctrlKey: true }, ..."12345"]), false, "un atajo de teclado");
  assert.equal(leidos.length, 2);
});
