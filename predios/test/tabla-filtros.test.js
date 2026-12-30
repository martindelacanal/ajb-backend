"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: esperar } = require("node:timers/promises");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const listados = require("../lib/listados");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { importarCatalogo } = require("../lib/importacion");
const N = require("../lib/negocio");
const api = require("../lib/api");

function pantalla(history) {
  const solicitudes = [], descargas = [], menus = [];
  class Nodo {
    constructor(tag, clases = []) {
      this.tag = tag; this.clases = clases; this.hijos = []; this.attrs = {}; this.events = {}; this.style = {};
      this.value = ""; this.scrollWidth = 0; this.clientWidth = 800;
      this.classList = {
        add: (...nombres) => this.clases.push(...nombres),
        toggle: (nombre, poner) => { this.clases = this.clases.filter(c => c !== nombre).concat(poner ? nombre : []); },
      };
    }
    get childNodes() { return this.hijos; }
    get firstChild() { return this.hijos[0]; }
    get tagName() { return this.tag.toUpperCase(); }
    get type() { return this.attrs.type; }
    get options() { return this.tag === "select" ? this.hijos : undefined; }
    appendChild(n) { if (n instanceof Nodo) n.parentNode = this; this.hijos.push(n); if (this.tag === "select" && n.selected) this.value = n.value; return n; }
    insertBefore(n, antes) { const i = this.hijos.indexOf(antes); n.parentNode = this; this.hijos.splice(i < 0 ? this.hijos.length : i, 0, n); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === "class") this.clases = String(v).split(" "); }
    getAttribute(k) { return this.attrs[k] ?? this[k] ?? null; }
    addEventListener(k, fn) { (this.events[k] ||= []).push(fn); }
    removeEventListener(k, fn) { this.events[k] = (this.events[k] || []).filter(f => f !== fn); }
    dispatchEvent(ev) {
      for (let n = this; n; n = ev.bubbles && n.parentNode) n.disparar(ev.type, this, ev);
    }
    contains(n) { return n === this || this.hijos.some(x => x instanceof Nodo && x.contains(n)); }
    querySelectorAll(selector) {
      const casilla = /^input\[(data-sel(?:-todos)?)\]$/.exec(selector);
      const coincide = n => casilla ? n.tag === "input" && n.getAttribute(casilla[1]) !== null
        : selector[0] === "." ? n.clases.includes(selector.slice(1)) : n.tag === selector;
      return this.hijos.flatMap(n => n instanceof Nodo ? (coincide(n) ? [n] : []).concat(n.querySelectorAll(selector)) : []);
    }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    disparar(tipo, target = this, ev = {}) {
      for (const fn of this.events[tipo] || []) fn({
        target, preventDefault() {}, stopPropagation() {}, key: tipo === "keydown" ? ev.key || "Enter" : undefined,
        data: ev.data, inputType: ev.inputType, timeStamp: ev.timeStamp, clipboardData: ev.clipboardData,
      });
    }
  }
  function h(nombre, attrs, ...hijos) {
    const partes = nombre.split(/(?=[.#])/);
    const n = new Nodo(partes[0], partes.slice(1).filter(p => p[0] === ".").map(p => p.slice(1)));
    const id = partes.find(p => p[0] === "#"); if (id) n.id = id.slice(1);
    if (attrs instanceof Nodo || Array.isArray(attrs) || typeof attrs !== "object" || attrs === null) { hijos.unshift(attrs); attrs = {}; }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "style") Object.assign(n.style, v);
      else if (k === "value" || k === "hidden" || k === "id" || k === "checked") n[k] = v;
      else n.setAttribute(k, v);
    }
    for (const x of hijos.flat(Infinity)) if (x !== undefined && x !== null && x !== false) n.appendChild(x);
    return n;
  }
  const documento = new Nodo("document");
  documento.body = new Nodo("body");
  const P = {
    h, cache: {}, f: { entero: String, numero: String, sinCorte: (t) => t }, numeroDe: Number, importeDe: Number,
    vaciar: n => { n.hijos = []; }, reemplazar(n, ...hijos) { n.hijos = []; hijos.forEach(x => { if (x != null) n.appendChild(x); }); },
    icono: () => h("svg"), btn(texto, opts) { return h("button", { onclick: opts.onclick }, h("svg"), texto); },
    qs: obj => "?" + new URLSearchParams(Object.entries(obj).filter(([, v]) => v != null)),
    get: async ruta => {
      const meta = /^\/listados\/([^/?]+)\/meta$/.exec(ruta);
      if (meta) return listados.meta({ usuario: { rol: "ADMIN" } }, meta[1]);
      solicitudes.push(ruta); return { filas: [], total: 0, pagina: 1, tam: Number(new URL(ruta, "http://fixture").searchParams.get("tam")), paginas: 1 };
    },
    opciones: async () => [{ valor: "7", texto: "Opción de prueba" }],
    descargar: async ruta => { descargas.push(ruta); }, aviso() {}, error(e) { throw e; },
    menuFlotante: (_boton, items) => { menus.push(items); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/componentes.js"), "utf8"), {
    window: { P, addEventListener() {}, removeEventListener() {} }, document: documento, history, setTimeout, clearTimeout, Event,
  });
  P.menuFlotante = (_boton, items) => { menus.push(items); };
  return { P, solicitudes, descargas, menus, documento };
}
const resolver = () => new Promise(resolve => setImmediate(resolve));

test("Ventas combina Boca y N° de ticket al consultar y exportar, y limpia ambos sin dejar demoras", async () => {
  const s = pantalla();
  const tabla = s.P.tabla({ listado: "ventas", filtrosIniciales: { boca: "7" } });
  await resolver();
  const panel = tabla.el.querySelector(".tabla-filtros");
  const campo = panel.querySelectorAll("label").find(n => n.firstChild.hijos.includes("N° de ticket")).querySelector("input");
  assert.equal(campo.attrs.inputmode, "numeric");
  campo.value = "000012";
  campo.disparar("input");
  campo.disparar("keydown");
  await resolver();
  assert.deepEqual({ ...tabla.parametros() }, { f_boca: "7", f_ticket: "000012" });
  assert.equal(s.P.formatoCelda({ tipo: "int", clave: "numero_ticket" }, 12), "000012");
  tabla.el.querySelector(".tabla-exportar").disparar("click");
  s.menus.at(-1)[0].accion();
  assert.match(s.descargas.at(-1), /f_boca=7&f_ticket=000012/);
  campo.value = "14";
  campo.disparar("input");
  tabla.el.querySelectorAll("button").find(b => b.hijos.includes("Limpiar filtros")).disparar("click");
  await esperar(350);
  assert.equal(campo.value, "");
  assert.deepEqual({ ...tabla.parametros() }, {});
  assert.equal(s.solicitudes.length, 3);
});

test("el título y la ayuda de un selector no activan el primer rol ni la primera boca", () => {
  const { P } = pantalla();
  const rol = P.segmentado([{ valor: "CAJERO", texto: "Usuario de boca" }, { valor: "SUPERVISOR", texto: "Supervisor" }], "CAJERO");
  const campo = P.campo("Rol", rol, { ayuda: "Permisos" });
  assert.equal(campo.tag, "div");
  assert.equal(rol.getAttribute("aria-label"), "Rol");
  const supervisor = rol.childNodes[1];
  supervisor.disparar("click");
  assert.equal(rol.valor(), "SUPERVISOR");
  assert.equal(rol.childNodes[1], supervisor);
  assert.equal(supervisor.getAttribute("aria-pressed"), "true");
  assert.equal(rol.childNodes[0].getAttribute("aria-pressed"), "false");
  const bocas = P.campo("Bocas", P.h("div", P.check("Almacén"), P.check("Comedor")), { grupo: true });
  assert.equal(bocas.tag, "div");
  assert.equal(bocas.getAttribute("role"), "group");
  assert.equal(P.campo("Nombre", P.input()).tag, "label");
});

async function fichaUsuario(datos = {}) {
  const { P } = pantalla();
  let abrir, editar, ventana, guardado;
  const casillas = new Map(), check = P.check;
  P.check = (texto, marcado, ...args) => {
    const control = check(texto, marcado, ...args);
    control.input.checked = !!marcado;
    casillas.set(texto, control.input);
    return control;
  };
  P.get = async () => ({ usuario: { id: 2, nombre: "Prueba", rol: "CAJERO", activo: 1, ...datos }, bocas: [1] });
  P.opciones = async () => [{ valor: 1, texto: "Almacén", es_almacen: true, es_origen: true }, { valor: 2, texto: "Comedor" }];
  P.continuidad = { registrarVentana() {}, campoEditado() {} };
  P.ruta = { registrar(patron, fn) { if (patron.test("/usuarios")) abrir = fn; } };
  P.tabla = opts => { editar = opts.alClickFila; return { el: P.h("div"), recargar() {} }; };
  P.modal = opts => { ventana = opts; return { cerrar() {} }; };
  P.ejecutar = (_, fn) => fn();
  P.put = async (ruta, cuerpo) => { guardado = { ruta, ...cuerpo }; return { mensaje: "Usuario actualizado" }; };
  P.nombreRol = u => u.rol;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas/gestion.js"), "utf8"), { window: { P } });
  abrir(P.h("div"));
  editar({ id: 2 });
  await resolver();
  return { ventana, casillas, rol: ventana.contenido.querySelector(".segmentado"),
    guardar() { ventana.acciones.find(b => b.hijos.includes("Guardar")).disparar("click"); return guardado; } };
}

test("Usuarios identifica la cuenta y conserva las bocas y permisos al probar otro rol", async () => {
  const { ventana, casillas, rol, guardar } = await fichaUsuario();
  assert.match(ventana.subtitulo, /Cuenta 2 .*Nunca ingresó/);
  for (const posicion of [1, 0]) {
    rol.childNodes[posicion].disparar("click");
    assert.equal(rol.valor(), posicion ? "SUPERVISOR" : "CAJERO");
    assert.equal(casillas.get("Almacén").checked, true);
    assert.equal(casillas.get("Comedor").checked, false);
    assert.equal(casillas.get("Anular tickets").checked, false);
    assert.equal(casillas.get("Enviar mercadería desde Almacén").checked, false);
  }
  const envio = casillas.get("Enviar mercadería desde Almacén");
  assert.equal(envio.disabled, false);
  envio.checked = true;
  const datos = guardar();
  assert.equal(datos.ruta, "/usuarios/2");
  assert.equal(datos.rol, "CAJERO");
  assert.equal(datos.puede_enviar_mercaderia, true);
  assert.equal(datos.puede_anular_ticket, false);
  assert.equal(datos.gestionar_reservas, false);
  assert.deepEqual(Array.from(datos.bocas), [1]);
});

test("quitar Almacén desmarca el permiso de envío y volver a asignarlo exige marcarlo explícitamente", async () => {
  const { casillas, guardar } = await fichaUsuario({ puede_enviar_mercaderia: 1 });
  const envio = casillas.get("Enviar mercadería desde Almacén"), almacen = casillas.get("Almacén");
  assert.equal(envio.checked, true);
  almacen.checked = false;
  almacen.disparar("change");
  assert.equal(envio.disabled, true);
  assert.equal(envio.checked, false);
  almacen.checked = true;
  almacen.disparar("change");
  assert.equal(envio.disabled, false);
  assert.equal(guardar().puede_enviar_mercaderia, false);
});

test("Solicitudes y Compras permiten enviar sin autorización sólo con permiso y Almacén de origen", () => {
  const { P } = pantalla();
  const rutas = [], acciones = [];
  const usuario = { rol: "CAJERO", bocas: [1] }, almacen = { boca_id: 1, es_almacen: true, es_origen: true };
  P.estado = { sesion: { usuario, puestos: [almacen] } };
  P.ruta = { registrar: (patron, fn) => rutas.push({ patron, fn }) };
  P.esAdmin = () => usuario.rol === "ADMIN";
  P.puedeGestionarCajas = () => P.esAdmin() || usuario.rol === "SUPERVISOR";
  P.tabla = () => ({ el: P.h("div") });
  P.alSalir = () => {};
  P.continuidad = { registrarVentana() {} };
  for (const archivo of ["stock", "compras"]) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas", archivo + ".js"), "utf8"), { window: { P } });
  }
  P.formSolicitud = modo => acciones.push(modo);
  function boton(ruta) {
    const c = P.h("div");
    rutas.find(r => r.patron.test(ruta)).fn(c);
    return c.querySelectorAll("button").find(b => b.hijos.includes("Enviar mercadería"));
  }
  for (const ruta of ["/solicitudes", "/compras"]) {
    usuario.puede_enviar_mercaderia = 0;
    assert.equal(boton(ruta), undefined);
    assert.match(P.ayudaAlmacen(), /Pedir productos/);
    usuario.puede_enviar_mercaderia = true;
    boton(ruta).disparar("click");
    assert.match(P.ayudaAlmacen(), /Enviar mercadería/);
    assert.equal(P.puedeGestionarCajas(), false);
    almacen.es_origen = false;
    assert.equal(boton(ruta), undefined);
    almacen.es_origen = true;
  }
  assert.deepEqual(acciones, ["envio", "envio"]);
  usuario.rol = "SEGURIDAD";
  assert.equal(P.botonEnviarMercaderia(), null);
  usuario.puede_enviar_mercaderia = false;
  for (const rol of ["ADMIN", "SUPERVISOR"]) {
    usuario.rol = rol;
    assert.ok(P.botonEnviarMercaderia());
  }
  P.modo = "remoto";
  P.estado.sesion.puestos = [];
  assert.equal(P.botonEnviarMercaderia(), null);
  usuario.rol = "ADMIN";
  assert.ok(P.botonEnviarMercaderia());
});

test("Gestión habilita altas y bajas con una boca propia y traspasos con dos para Supervisión de Miramar", async () => {
  const { P } = pantalla();
  const rutas = [];
  const usuario = { rol: "SUPERVISOR", bocas: [1, 2, 3] };
  const puestos = [
    { boca_id: 1, boca: "Almacén", es_almacen: true, es_origen: true, es_destino: true },
    { boca_id: 2, boca: "Comedor", es_origen: true, es_destino: true },
    { boca_id: 3, boca: "Limpieza", es_origen: false, es_destino: true },
    { boca_id: 4, boca: "Eventos", es_origen: true, es_destino: true },
  ];
  let ventana;
  P.estado = { sesion: { usuario, puestos, predio: { codigo: "MIRAMAR" } } };
  P.ruta = { registrar: (patron, fn) => rutas.push({ patron, fn }) };
  P.esAdmin = () => usuario.rol === "ADMIN";
  P.esSupervisor = () => usuario.rol === "SUPERVISOR";
  P.puedeGestionarCajas = () => P.esAdmin() || P.esSupervisor();
  P.puesto = () => null;
  P.tabla = () => ({ el: P.h("div") });
  P.alSalir = () => {};
  P.lectorCodigos = () => () => {};
  P.continuidad = { registrarVentana() {} };
  P.modal = opts => { ventana = opts; return { cerrar() {} }; };
  for (const archivo of ["stock", "gestion"]) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas", archivo + ".js"), "utf8"), { window: { P } });
  }
  function botones(ruta) {
    const c = P.h("div");
    rutas.find(r => r.patron.test("/gestion/" + ruta)).fn(c);
    return c.querySelectorAll("button").map(b => b.hijos.at(-1));
  }
  function verificar(permitido, ajustes = permitido) {
    const productos = botones("productos"), solicitudes = botones("solicitudes");
    assert.equal(productos.includes("Traspasos entre bocas"), permitido);
    assert.equal(solicitudes.includes("Traspaso directo"), permitido);
    assert.equal(productos.includes("Sumar stock"), ajustes);
    assert.equal(productos.includes("Bajar stock"), ajustes);
    assert.equal(botones("bajas").includes("Bajar stock"), ajustes);
    assert.equal(botones("altas").includes("Sumar stock"), ajustes);
    assert.ok(solicitudes.includes("Pedir productos"));
  }
  verificar(true);
  const c = P.h("div");
  rutas.find(r => r.patron.test("/gestion/solicitudes")).fn(c);
  c.querySelectorAll("button").find(b => b.hijos.includes("Traspaso directo")).disparar("click");
  await resolver();
  assert.equal(ventana.titulo, "Traspaso entre bocas");
  assert.equal(ventana.contenido.querySelector(".check").input.checked, false, "la baja al recibir es opcional para Supervisión");
  const [origen, destino] = ventana.contenido.querySelectorAll("select");
  assert.deepEqual(origen.options.map(o => o.value), [1, 2]);
  assert.deepEqual(destino.options.filter(o => o.value && !o.disabled).map(o => o.value), [2, 3]);
  destino.value = "2";
  origen.value = "2";
  origen.disparar("change");
  assert.equal(destino.value, "");
  assert.deepEqual(destino.options.filter(o => o.value && !o.disabled).map(o => o.value), [1, 3]);
  usuario.bocas = [1];
  verificar(false, true);
  usuario.bocas = [3];
  verificar(false, true);
  usuario.bocas = [];
  verificar(false);
  usuario.bocas = [1, 3];
  verificar(true);
  P.estado.sesion.predio = { nombre: "Camping" };
  P.predioCodigo = "MIRAMAR";
  verificar(true);
  usuario.rol = "CAJERO";
  verificar(false);
  usuario.rol = "SUPERVISOR";
  P.predioCodigo = "PARADOR";
  verificar(false);
  usuario.rol = "ADMIN";
  P.estado.sesion.puestos = [];
  verificar(true);
  P.formSolicitud("traspaso");
  await resolver();
  assert.ok(ventana.contenido.querySelector(".check"), "Administración conserva la baja automática");
});

async function gestionConProductos(t, rol, lectura = "7791813444411", predio = "MIRAMAR") {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", sesion: {},
    usuario: { id: 1, rol: "ADMIN", nombre: "Administración", bocas: [] } };
  await db.tx(async tx => {
    await sembrarPredio(tx, admin, "MIRAMAR");
    for (const boca_id of [1, 2]) await N.insertar(tx, admin, "predio_usuario_boca", { usuario_id: 2, boca_id });
  });
  const ctx = rol === "ADMIN" ? admin : { ...admin, usuario: { id: 2, rol, nombre: "Depósito", bocas: [1, 2] } };
  const codigo = lectura.slice(0, -1);
  await importarCatalogo(admin, { productos: [{ nombre: "Café por taza", codigo, destino: "VENTA_COMPUESTA", precio_venta: 900, precio_compra: 328 }] });
  const { id } = await db.get("SELECT id FROM predio_producto WHERE codigo = ?", [codigo]);
  const insumo = await api.ejecutar({ ...admin, body: { nombre: "Paquete de café", destino: "VENTA_DIRECTA", cantidad_almacen: 4 } }, "POST", "/productos");
  await api.ejecutar({ ...admin, body: { receta: { insumo_id: insumo.id, rendimiento: 20 },
    margenes_boca: [{ boca_id: 2, margen: 50 }] } }, "PUT", "/productos/" + id);

  const { P, documento } = pantalla();
  const salidas = [];
  const s = { id, codigo, db, P, insumo: insumo.id, aperturas: [], salir: () => salidas.splice(0).forEach(fn => fn()) };
  t.after(s.salir);
  let abrir;
  P.estado = { sesion: { usuario: ctx.usuario, predio: { codigo: predio } } };
  P.esAdmin = () => rol === "ADMIN";
  P.esSupervisor = () => rol === "SUPERVISOR";
  P.alSalir = fn => salidas.push(fn);
  P.hayVentana = () => !!s.modal;
  P.ventanasAbiertas = () => s.modal ? [s.modal] : [];
  P.botonEnviarMercaderia = () => null;
  P.puedeTraspasar = P.esAdmin;
  P.puedeAjustarStock = P.esAdmin;
  P.continuidad = { registrarVentana() {} };
  P.ruta = { registrar(patron, fn) { if (patron.test("/gestion/productos")) abrir = fn; } };
  Object.assign(P.f, { pesos: n => "$" + n, costo: n => "$" + n, cantidad: String, pct: String, fecha: String, fechaHora: String });
  P.get = ruta => {
    const url = new URL(ruta, "http://fixture");
    return api.ejecutar({ ...ctx, query: Object.fromEntries(url.searchParams) }, "GET", url.pathname);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas/gestion.js"), "utf8"), {
    window: { P }, document: documento, setTimeout, clearTimeout,
  });
  P.formProducto = (base, guardar, eliminar, reanudar, serie, vigente) => {
    s.editar = base.id;
    s.eliminar = eliminar;
    s.ficha = base.id ? P.get("/productos/" + base.id) : null;
    return s.ficha?.then(detalle => {
      if (!vigente || vigente(detalle)) s.aperturas.push(detalle.producto.id);
    });
  };
  const pagina = P.h("div");
  documento.appendChild(documento.body);
  documento.body.appendChild(pagina);
  abrir(pagina);
  await resolver();
  const buscar = pagina.querySelector(".tabla-buscar").querySelector("input");
  let reloj = 0;
  function insertar(campo, data) {
    campo.value += data;
    campo.dispatchEvent({ type: "input", bubbles: true, data, inputType: "insertText", timeStamp: reloj });
  }
  // El terminador sólo llega al control si el documento no interceptó la ráfaga.
  function tecla(key, campo, ritmo) {
    reloj += ritmo;
    let frenada = false, cancelada = false;
    const ev = { target: campo, key, timeStamp: reloj, preventDefault() { cancelada = true; }, stopPropagation() { frenada = true; } };
    for (const fn of documento.events.keydown || []) fn(ev);
    if (!frenada) campo.disparar("keydown", campo, ev);
    if (!cancelada && key.length === 1 && campo.tag === "input") insertar(campo, key);
  }
  async function teclear(texto, campo = buscar, ritmo = 8, terminador = "Enter") {
    documento.activeElement = campo;
    reloj += 1000;
    for (const key of texto) tecla(key, campo, ritmo);
    if (terminador) tecla(terminador, campo, ritmo);
    await resolver();
  }
  async function enBloque(texto, conEnter) {
    documento.activeElement = buscar;
    reloj += 1000;
    insertar(buscar, texto);
    if (conEnter) tecla("Enter", buscar, 8);
    await resolver();
  }
  return Object.assign(s, { pagina, buscar, teclear, enBloque, documento });
}

// La búsqueda manual debe seguir ofreciendo la ficha editable desde la fila.
async function buscarEnGestion(t, rol, lectura = "7791813444411") {
  const s = await gestionConProductos(t, rol, lectura);
  const { pagina } = s;
  await s.teclear(lectura, s.buscar, 170, null);
  await esperar(460);
  if (pagina.querySelector(".tabla-vacia")) return s;
  const filas = pagina.querySelector("tbody").querySelectorAll("tr");
  assert.equal(filas.length, 1);
  assert.equal(s.editar, undefined);
  s.nuevo = pagina.querySelector(".gestion-accion-nueva").querySelector("button");
  s.fila = filas[0];
  return s;
}

test("el lector de Gestión abre directamente la ficha editable y conserva la búsqueda manual para ambos roles", async t => {
  for (const rol of ["SUPERVISOR", "ADMIN"]) {
    const s = await gestionConProductos(t, rol);
    await s.teclear("Paquete", s.buscar, 160);
    assert.equal(s.editar, undefined);
    await s.teclear("7791813444411"); // El importador conservó el código sin el verificador.
    assert.deepEqual(s.aperturas, [s.id]);
    assert.equal(s.buscar.value, "Paquete");
    assert.equal((await s.ficha).producto.codigo, s.codigo);
    assert.equal(typeof s.eliminar === "function", rol === "ADMIN");

    // Código literal cotejado con el envase, aun sin verificador EAN válido.
    await s.db.run("UPDATE predio_producto SET codigo='6924840243475' WHERE id=?", [s.id]);
    const fila = s.pagina.querySelector("tbody").querySelector("tr");
    await s.teclear("6924840243475", fila);
    assert.deepEqual(s.aperturas, [s.id, s.id], "el Enter no activa la fila que tenía el foco");
    assert.equal(s.buscar.value, "Paquete");
  }
});

for (const rol of ["SUPERVISOR", "ADMIN"]) {
  test(`Gestión de Miramar admite lectores lentos, Tab y códigos internos para ${rol}`, async t => {
    const s = await gestionConProductos(t, rol);
    await s.teclear("7791813444411", s.pagina, 65);
    assert.deepEqual(s.aperturas, [s.id], "el lector lento también se reconoce sin foco en el buscador");
    await s.teclear(s.codigo, s.buscar, 8, "Tab");
    assert.deepEqual(s.aperturas, [s.id, s.id]);
    await s.db.run("UPDATE predio_producto SET codigo='0073' WHERE id=?", [s.insumo]);
    await s.teclear("0073", s.pagina);
    assert.deepEqual(s.aperturas, [s.id, s.id, s.insumo]);
    s.buscar.value = "";
    await s.teclear("7791813444411", s.buscar, 170);
    assert.deepEqual(s.aperturas, [s.id, s.id, s.insumo, s.id], "Enter confirma el código completo aunque se haya escrito despacio");
  });

  test(`Gestión abre una sola ficha por lectura sin terminador o en bloque para ${rol}`, async t => {
    const casos = [
      ["sin sufijo sobre el buscador", s => s.teclear(s.codigo, s.buscar, 8, null)],
      ["sin sufijo fuera del buscador", s => s.teclear("7791813444411", s.pagina, 8, null)],
      ["código completo en un solo input", s => s.enBloque("7791813444411", false)],
      ["código completo en un input seguido de Enter", s => s.enBloque("7791813444411", true)],
      ["pegado sin teclas", s => {
        s.documento.activeElement = s.buscar;
        s.buscar.dispatchEvent({ type: "paste", bubbles: true, clipboardData: { getData: () => "7791813444411\r\n" } });
      }],
      ["lector sin foco que pega el código", s => {
        s.documento.activeElement = s.documento.body;
        s.documento.body.dispatchEvent({ type: "paste", bubbles: true, clipboardData: { getData: () => "7791813444411" } });
      }],
      ["eventos input individuales sin keydown", s => {
        s.documento.activeElement = s.buscar;
        for (const data of "7791813444411") {
          s.buscar.value += data;
          s.buscar.dispatchEvent({ type: "input", bubbles: true, data, inputType: "insertText" });
        }
      }],
      ["lector que sólo actualiza el valor del buscador", s => {
        s.documento.activeElement = s.buscar;
        s.buscar.value = "7791813444411";
        s.buscar.dispatchEvent(new Event("input", { bubbles: true }));
      }],
    ];
    await Promise.all(casos.map(async ([nombre, leer]) => {
      const s = await gestionConProductos(t, rol);
      await leer(s);
      await esperar(460);
      assert.deepEqual(s.aperturas, [s.id], nombre);
    }));
  });
}

test("la lectura sin terminador de Gestión se limita a Miramar", async t => {
  const s = await gestionConProductos(t, "ADMIN", "7791813444411", "PARADOR");
  await s.teclear(s.codigo, s.buscar, 8, null);
  await esperar(460);
  assert.deepEqual(s.aperturas, []);
  assert.equal(s.buscar.value, s.codigo);
  await s.teclear(s.codigo, s.pagina);
  assert.deepEqual(s.aperturas, [s.id]);
});

test("Gestión cancela una ráfaga sin sufijo si hay otra interacción o se abandona la pantalla", async t => {
  const casos = [
    ["clic", s => s.pagina.dispatchEvent({ type: "click", bubbles: true })],
    ["navegación por teclado", s => s.teclear("", s.buscar, 8, "ArrowLeft")],
    ["salir de Gestión", s => s.salir()],
  ];
  await Promise.all(casos.map(async ([nombre, cancelar]) => {
    const s = await gestionConProductos(t, "SUPERVISOR");
    await s.teclear(s.codigo, s.buscar, 8, null);
    await cancelar(s);
    await esperar(460);
    assert.deepEqual(s.aperturas, [], nombre);
  }));
});

test("el lector de Gestión deja en la tabla las lecturas dudosas, inexistentes, repetidas o dadas de baja", async t => {
  const s = await gestionConProductos(t, "SUPERVISOR", "6924840243475");
  await s.teclear("6924840243475");
  assert.equal(s.buscar.value, "6924840243475");
  assert.ok(s.pagina.querySelector(".tabla-vacia").querySelector(".seccion-titulo").hijos.includes("Posible coincidencia"));
  await s.teclear("1111111111111");
  assert.equal(s.buscar.value, "1111111111111");
  assert.ok(s.pagina.querySelector(".tabla-vacia"));
  await s.db.run("UPDATE predio_producto SET codigo=? WHERE id=?", [s.codigo, s.insumo]);
  await s.teclear(s.codigo);
  assert.equal(s.buscar.value, s.codigo);
  assert.equal(s.pagina.querySelector("tbody").querySelectorAll("tr").length, 2);
  await s.db.run("UPDATE predio_producto SET activo=0, codigo='0012345' WHERE id=?", [s.id]);
  await s.teclear("0012345");
  assert.equal(s.buscar.value, "0012345");
  assert.equal(s.editar, undefined);
  assert.deepEqual(s.aperturas, []);

  const upc = await gestionConProductos(t, "ADMIN", "0360002914522");
  await upc.teclear("0360002914522");
  assert.equal(upc.buscar.value, "0360002914522");
  assert.equal(upc.pagina.querySelector("tbody").querySelectorAll("tr").length, 1);
  assert.equal(upc.editar, undefined, "si el código guardado ya era un UPC válido se exige cotejar el envase");
});

test("el lector de Gestión no interfiere en las ventanas ni se queda activo al salir de Productos", async t => {
  const s = await gestionConProductos(t, "ADMIN");
  const campo = s.P.input();
  s.modal = true;
  await s.teclear(s.codigo, campo);
  assert.equal(campo.value, s.codigo);
  const nombre = s.P.input({ valor: "Café" });
  s.modal = { admiteCodigoProducto: input => input === campo };
  await s.teclear("0012345", nombre);
  assert.equal(nombre.value, "Café");
  campo.value = "";
  await s.teclear("0012345", campo);
  assert.equal(campo.value, "0012345");
  s.modal = false;
  s.salir();
  await s.teclear(s.codigo, s.pagina);
  assert.equal(s.buscar.value, "");
  assert.equal(s.editar, undefined);
});

test("Gestión descarta búsquedas y fichas tardías al escanear un segundo código", async t => {
  for (const demorar of ["busqueda", "ficha"]) {
    const s = await gestionConProductos(t, "SUPERVISOR");
    await s.db.run("UPDATE predio_producto SET codigo='0012345' WHERE id=?", [s.insumo]);
    const get = s.P.get;
    let completar;
    s.P.get = ruta => {
      const pendiente = demorar === "busqueda" ? ruta.startsWith("/productos/buscar?") && ruta.includes(s.codigo)
        : ruta === "/productos/" + s.id;
      if (pendiente) return new Promise(resolve => { completar = () => resolve(get(ruta)); });
      return get(ruta);
    };
    await s.teclear(s.codigo);
    assert.equal(typeof completar, "function");
    await s.teclear("0012345");
    completar();
    await resolver();
    assert.deepEqual(s.aperturas, [s.insumo]);
    assert.equal(s.buscar.value, "");
  }
});

test("Gestión evita abrir una ficha si el código cambió entre la lectura y la edición", async t => {
  const s = await gestionConProductos(t, "SUPERVISOR");
  const get = s.P.get;
  s.P.get = async ruta => {
    if (ruta === "/productos/" + s.id) await s.db.run("UPDATE predio_producto SET codigo='12345' WHERE id=?", [s.id]);
    return get(ruta);
  };
  await s.teclear(s.codigo);
  assert.equal(s.editar, s.id);
  assert.deepEqual(s.aperturas, []);
  assert.equal(s.buscar.value, s.codigo);
});

test("Gestión ofrece revisar una lectura dudosa sin seleccionarla ni editarla automáticamente", async t => {
  for (const rol of ["SUPERVISOR", "ADMIN"]) {
    const s = await buscarEnGestion(t, rol, "6924840243475");
    const ayuda = s.pagina.querySelector(".tabla-vacia");
    assert.equal(s.editar, undefined);
    assert.equal(s.pagina.querySelector("tbody"), null);
    assert.equal(s.pagina.querySelector("input[data-sel]"), null);
    assert.ok(ayuda.querySelector(".seccion-titulo").hijos.includes("Posible coincidencia"));
    assert.ok(ayuda.querySelector("strong").hijos.includes("Café por taza"));
    const boton = ayuda.querySelector("button");
    assert.ok(boton.hijos.includes("Revisar producto"));
    boton.disparar("click");
    assert.equal(s.editar, s.id);
    assert.equal((await s.ficha).producto.codigo, "692484024347");
    s.buscar.value = "producto inexistente";
    s.buscar.disparar("input");
    s.buscar.disparar("keydown");
    await resolver();
    assert.equal(s.pagina.querySelector(".tabla-vacia").querySelector("button"), null);
  }
});

test("Gestión abre la edición del producto buscado a Supervisión desde la fila y el nombre", async t => {
  const s = await buscarEnGestion(t, "SUPERVISOR");
  s.fila.disparar("click", { closest: () => null });
  assert.equal(s.editar, s.id);
  assert.equal(s.eliminar, null);
  const ficha = await s.ficha;
  assert.equal(ficha.producto.codigo, s.codigo);
  assert.equal(ficha.producto.precio_compra, 328);
  assert.deepEqual(ficha.stock.map(f => [f.boca, f.porciones_disponibles]), [["Almacén", 80], ["Comedor", 0]]);
  assert.deepEqual(ficha.margenes_boca.map(f => f.precio_venta), [900, 500]);
  const nombre = s.fila.querySelector(".consultar-producto");
  assert.equal(nombre.getAttribute("aria-haspopup"), "dialog");
  s.editar = null;
  nombre.disparar("click");
  assert.equal(s.editar, s.id);
  await s.ficha;
  s.nuevo.disparar("click");
  assert.equal(s.editar, undefined);
  assert.equal(s.eliminar, null);
});

test("Gestión conserva la edición y eliminación con Enter en la fila para Administración", async t => {
  const s = await buscarEnGestion(t, "ADMIN");
  s.fila.disparar("keydown");
  assert.equal(s.editar, s.id);
  assert.equal(typeof s.eliminar, "function");
  await s.ficha;
});

test("todas las secciones comparten buscador y exportación fuera del panel cerrado con controles accesibles únicos", async () => {
  const s = pantalla();
  const ids = new Set();
  for (const listado of Object.keys(listados.LISTADOS)) {
    const t = s.P.tabla({ listado }); await resolver();
    const barra = t.el.querySelector(".tabla-barra"), panel = t.el.querySelector(".tabla-filtros"), boton = t.el.querySelector(".tabla-boton-filtros");
    assert.equal(barra.querySelectorAll("button").filter(b => b.hijos.includes("Limpiar filtros")).length, 1, listado);
    assert.equal(panel.hidden, true, listado);
    assert.equal(boton.getAttribute("aria-expanded"), "false", listado);
    assert.equal(boton.getAttribute("aria-controls"), panel.id, listado);
    const request = new URL(s.solicitudes.at(-1), "http://fixture");
    assert.equal(request.searchParams.get("tam"), "10", listado);
    assert.equal([...request.searchParams.keys()].some(k => k.startsWith("f_")), false, listado);
    assert.equal(t.el.querySelector(".tabla-filtros-numero").hidden, true, listado);
    if (listados.meta({ usuario: { rol: "ADMIN" } }, listado).buscador) {
      const campo = t.el.querySelector(".tabla-buscar");
      assert.ok(barra.contains(campo), listado);
      assert.equal(campo.querySelector(".campo-etiqueta"), null, listado);
      assert.match(campo.querySelector("input").getAttribute("aria-label"), /^Buscar en /);
    }
    assert.ok(barra.contains(t.el.querySelector(".tabla-exportar")), listado);
    assert.equal(panel.contains(t.el.querySelector(".tabla-exportar")), false, listado);
    assert.equal(ids.has(panel.id), false); ids.add(panel.id);
  }
});

test("Limpiar filtros cancela búsquedas y montos pendientes, olvida los filtros y conserva el orden y tamaño", async () => {
  const s = pantalla();
  const clave = "tabla:afiliados";
  s.P.cache[clave] = { q: "Ejemplo", tam: 25, pagina: 3, orden: "nombre", dir: "desc",
    filtros: { limite: "lte:450", departamental: "7", estadia_desde: "2026-11-02", estadia_hasta: "2026-11-03", origen: "MANUAL" } };
  let completar;
  s.P.opciones = () => new Promise(resolve => { completar = resolve; });
  const t = s.P.tabla({ listado: "afiliados" });
  await resolver();
  const panel = t.el.querySelector(".tabla-filtros"), barra = t.el.querySelector(".tabla-barra");
  const buscar = barra.querySelector("input"), monto = panel.querySelectorAll("input").find(el => el.value === "450");
  assert.equal(buscar.value, "Ejemplo");
  assert.equal(panel.hidden, true);
  assert.equal(t.parametros().f_departamental, "7");
  buscar.value = "Otra"; buscar.disparar("input");
  monto.value = "500"; monto.disparar("input");
  barra.querySelectorAll("button").find(b => b.hijos.includes("Limpiar filtros")).disparar("click");
  completar([{ valor: "7", texto: "Opción atrasada" }]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.equal(s.solicitudes.length, 2);
  assert.equal(buscar.value, "");
  assert.ok(panel.querySelectorAll("input").every(i => i.value === ""));
  assert.ok(panel.querySelectorAll("select").every(i => i.value === "" || i.value === "gte"));
  assert.equal(t.el.querySelector(".tabla-filtros-numero").hidden, true);
  assert.equal(panel.hidden, true);
  assert.equal(s.P.cache[clave].q, "");
  assert.deepEqual(Object.keys(s.P.cache[clave].filtros), []);
  assert.deepEqual(Object.fromEntries(new URL(s.solicitudes.at(-1), "http://fixture").searchParams),
    { pagina: "1", tam: "25", orden: "nombre", dir: "desc" });
  t.el.querySelector(".tabla-exportar").disparar("click"); s.menus.at(-1)[0].accion(); await resolver();
  assert.deepEqual(Object.fromEntries(new URL(s.descargas.at(-1), "http://fixture").searchParams),
    { orden: "nombre", dir: "desc", formato: "csv", modo: "completo" });
  const otra = s.P.tabla({ listado: "afiliados", filtrosIniciales: { origen: "MANUAL" } });
  await resolver();
  assert.deepEqual({ ...otra.parametros() }, { orden: "nombre", dir: "desc" });
});

test("Limpiar filtros en una tabla local elimina la búsqueda y conserva el contexto y el panel abierto", async () => {
  const { P } = pantalla();
  const tabla = P.tabla({ claveEstado: "dialogo-reservas", filtrosFijos: { f_ocupacion: "VENCIDA" },
    filtrosIniciales: { servicio: "2" }, fuente: P.fuenteLocal({
      meta: { titulo: "Estadías", buscador: true, columnas: [{ clave: "nombre", titulo: "Nombre" }],
        filtros: [{ clave: "servicio", tipo: "opciones", titulo: "Servicio", opciones: [{ valor: "2", texto: "Cabaña" }] }] },
      filas: [{ nombre: "Una", servicio: "1", ocupacion: "VENCIDA" }, { nombre: "Otra", servicio: "2", ocupacion: "VENCIDA" },
        { nombre: "Actual", servicio: "2", ocupacion: "PRESENTE" }],
    }) });
  await resolver();
  const barra = tabla.el.querySelector(".tabla-barra");
  barra.querySelector(".tabla-boton-filtros").disparar("click");
  const buscar = barra.querySelector("input");
  buscar.value = "ausente"; buscar.disparar("input"); buscar.disparar("keydown"); await resolver();
  assert.equal(tabla.el.querySelector("tbody"), null);
  barra.querySelectorAll("button").find(b => b.hijos.includes("Limpiar filtros")).disparar("click");
  await resolver();
  assert.equal(tabla.el.querySelector(".tabla-filtros").hidden, false);
  assert.equal(tabla.el.querySelector("tbody").querySelectorAll("tr").length, 2);
  assert.deepEqual({ ...tabla.parametros() }, { f_ocupacion: "VENCIDA" });
});

test("limpiar un filtro de un enlace conserva el identificador del conteo sin volver a navegar", async () => {
  const cambios = [];
  const { P } = pantalla({ replaceState: (_estado, _titulo, url) => cambios.push(url) });
  P.ruta = { actual: () => "/gestion/conteos", query: () => ({ estado: "CON_DIFERENCIAS", id: "7" }) };
  const tabla = P.tabla({ listado: "conteos", filtroEnRuta: "estado", filtrosIniciales: { estado: "CON_DIFERENCIAS" } });
  await resolver();
  assert.equal(tabla.parametros().f_estado, "CON_DIFERENCIAS");
  tabla.el.querySelectorAll("button").find(b => b.hijos.includes("Limpiar filtros")).disparar("click");
  await resolver();
  assert.deepEqual(cambios, ["#/gestion/conteos?id=7"]);
  assert.deepEqual({ ...tabla.parametros() }, {});
});

test("limpiar en Notificaciones restaura Todas y la primera página", async () => {
  const { P } = pantalla();
  const pedidos = [];
  let abrir;
  P.alSalir = () => {};
  P.ruta = { registrar: (_ruta, fn) => { abrir = fn; } };
  P.f.cuantos = String;
  P.get = async ruta => {
    const p = new URL(ruta, "http://fixture").searchParams;
    pedidos.push([p.get("estado"), p.get("pagina")]);
    return { filas: [], pagina: Number(p.get("pagina")), total: 60, paginas: 3 };
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas/notificaciones.js"), "utf8"), { window: { P } });
  const c = P.h("div");
  await abrir(c);
  const filtro = c.querySelector("select");
  filtro.value = "no_leidos"; filtro.disparar("change"); await resolver();
  c.querySelectorAll("button").find(b => b.hijos.includes("Siguiente")).disparar("click"); await resolver();
  c.querySelectorAll("button").find(b => b.hijos.includes("Limpiar filtros")).disparar("click"); await resolver();
  assert.equal(filtro.value, "todos");
  assert.deepEqual(pedidos, [["todos", "1"], ["no_leidos", "1"], ["no_leidos", "2"], ["todos", "1"]]);
});

test("cada rango de fechas es un grupo indivisible y conserva los dos extremos al consultar y exportar", async () => {
  const s = pantalla();
  for (const listado of Object.keys(listados.LISTADOS)) {
    const meta = listados.meta({ usuario: { rol: "ADMIN" } }, listado);
    const fechas = meta.filtros.filter(f => ["desde", "hasta", "personalizado"].includes(f.tipo));
    if (!fechas.length) continue;
    const t = s.P.tabla({ listado }); await resolver();
    const grupos = t.el.querySelectorAll(".filtro-rango-fechas");
    assert.equal(grupos.length, 1, listado);
    assert.equal(grupos[0].getAttribute("role"), "group", listado);
    const controles = grupos[0].querySelectorAll("input");
    assert.equal(controles.length, 2, listado);
    controles[0].value = "2026-11-01"; controles[0].disparar("change"); await resolver();
    controles[1].value = "2026-11-06"; controles[1].disparar("change"); await resolver();
    t.el.querySelector(".tabla-exportar").disparar("click"); s.menus.at(-1)[0].accion(); await resolver();
    for (const ruta of [s.solicitudes.at(-1), s.descargas.at(-1)]) {
      const params = new URL(ruta, "http://fixture").searchParams;
      assert.equal(params.get("f_" + fechas[0].clave), "2026-11-01", listado);
      assert.equal(params.get("f_" + fechas[1].clave), "2026-11-06", listado);
    }
  }
});

test("Origen ya no aparece ni se aplica desde preferencias antiguas en Productos y stock general", async () => {
  const s = pantalla();
  s.P.cache["tabla:productos"] = { filtros: { origen: "importado", destino: "VENTA_DIRECTA" } };
  const t = s.P.tabla({ listado: "productos" }); await resolver();
  const meta = listados.meta({ usuario: { rol: "ADMIN" } }, "productos");
  assert.equal(meta.filtros.some(f => f.clave === "origen"), false);
  assert.equal(meta.columnas.some(c => c.clave === "almacen"), false);
  assert.equal(listados.meta({ usuario: { rol: "ADMIN" } }, "bocas").columnas.find(c => c.clave === "es_almacen").titulo, "Recibe las compras");
  assert.equal(t.el.querySelector(".tabla-filtros-numero").textContent, "1");
  t.el.querySelector(".tabla-exportar").disparar("click"); s.menus.at(-1)[0].accion(); await resolver();
  for (const ruta of [s.solicitudes.at(-1), s.descargas.at(-1)]) {
    const params = new URL(ruta, "http://fixture").searchParams;
    assert.equal(params.has("f_origen"), false);
    assert.equal(params.get("f_destino"), "VENTA_DIRECTA");
  }
});

test("cerrar filtros conserva valores, aplicación, contador y exportación CSV; volver a la tabla conserva filtros pero empieza plegada", async () => {
  const s = pantalla();
  const t = s.P.tabla({ listado: "usuarios" }); await resolver();
  const panel = t.el.querySelector(".tabla-filtros"), boton = t.el.querySelector(".tabla-boton-filtros");
  assert.equal(t.el.querySelector(".tabla-filtros-numero").textContent, "0");
  const consultas = s.solicitudes.length;
  boton.disparar("click");
  assert.equal(panel.hidden, false);
  assert.equal(boton.getAttribute("aria-expanded"), "true");
  const rol = panel.querySelector("select"); rol.value = "ADMIN"; rol.disparar("change"); await resolver();
  assert.equal(t.el.querySelector(".tabla-filtros-numero").textContent, "1");
  boton.disparar("click");
  assert.equal(panel.hidden, true);
  assert.equal(s.solicitudes.length, consultas + 1, "plegar no dispara consultas ni modifica la búsqueda");
  t.el.querySelector(".tabla-exportar").disparar("click");
  s.menus.at(-1)[0].accion(); await resolver();
  const csv = new URL(s.descargas[0], "http://fixture");
  assert.equal(csv.searchParams.get("f_rol"), "ADMIN");
  assert.equal(csv.searchParams.has("f_activo"), false);
  assert.equal(csv.searchParams.get("formato"), "csv");
  const otra = s.P.tabla({ listado: "usuarios" }); await resolver();
  assert.equal(otra.el.querySelector(".tabla-filtros").hidden, true);
  assert.equal(otra.el.querySelector(".tabla-filtros").querySelector("select").value, "ADMIN");
  assert.equal(otra.parametros().f_rol, "ADMIN");
});

test("la cantidad de filas que se elige se conserva para ese listado al volver", async () => {
  const s = pantalla();
  const tabla = s.P.tabla({ listado: "usuarios" }); await resolver();
  const tam = tabla.el.querySelector(".paginador").querySelector("select");
  tam.value = "25"; tam.disparar("change"); await resolver();
  s.P.tabla({ listado: "usuarios" }); await resolver();
  assert.equal(new URL(s.solicitudes.at(-1), "http://fixture").searchParams.get("tam"), "25");
  s.P.tabla({ listado: "stock" }); await resolver();
  assert.equal(new URL(s.solicitudes.at(-1), "http://fixture").searchParams.get("tam"), "10");
});

test("los filtros recordados no cambian la caja fija ni introducen un cajero oculto al consultar o exportar", async () => {
  const s = pantalla();
  s.P.cache["tabla:ventas-caja-7"] = { filtros: { caja: "9", usuario: "2", estado: "ANULADA" } };
  const t = s.P.tabla({ listado: "ventas", claveEstado: "ventas-caja-7", filtrosFijos: { f_caja: "7" }, filtrosOcultos: ["caja", "usuario"] });
  await resolver();
  t.el.querySelector(".tabla-exportar").disparar("click"); s.menus.at(-1)[0].accion(); await resolver();
  for (const ruta of [s.solicitudes.at(-1), s.descargas.at(-1)]) {
    const params = new URL(ruta, "http://fixture").searchParams;
    assert.equal(params.get("f_caja"), "7");
    assert.equal(params.get("f_estado"), "ANULADA");
    assert.equal(params.has("f_usuario"), false);
  }
});

test("al filtrar planillas de Recepción se ven los identificadores y el importe a descontar separado del total", async () => {
  const s = pantalla();
  s.P.get = async ruta => {
    if (ruta.endsWith("/meta")) return listados.meta({ usuario: { rol: "ADMIN" }, codigoPredio: "MIRAMAR" }, "ventas");
    return { filas: [{ id: 7, afiliado_legajo: "114", total: 1000, importe_haberes: 700 }],
      total: 1, totales: { total: 1000, importe_haberes: 700 }, pagina: 1, paginas: 1, tam: 10 };
  };
  s.P.formatoCelda = (_, valor) => String(valor ?? "");
  s.P.textoTabla = valor => valor;
  const tabla = s.P.tabla({ listado: "ventas" });
  const titulos = () => tabla.el.querySelectorAll("th").map(c => c.hijos[0]);
  await resolver();
  const originales = titulos();
  assert.ok(originales.includes("Importe"));
  tabla.fijarFiltro("afiliado", "planilla_recepcion"); await resolver();
  assert.deepEqual(titulos().filter(t => !originales.includes(t)), ["Legajo", "DNI", "Planilla de Recepción"]);
  const totales = tabla.el.querySelector("tfoot").querySelectorAll("td").map(c => c.hijos[0]);
  assert.equal(totales[titulos().indexOf("Planilla de Recepción")], "700");
  tabla.fijarFiltro("afiliado", ""); await resolver();
  assert.deepEqual(titulos(), originales);
});

test("si cambia el rol en la misma PC, el cajero no hereda el filtro de planilla del administrador", async () => {
  const s = pantalla();
  const usuario = { rol: "ADMIN" };
  s.P.estado = { sesion: { usuario } };
  const get = s.P.get;
  s.P.get = async ruta => ruta.endsWith("/meta") ? listados.meta({ usuario, codigoPredio: "MIRAMAR" }, "ventas") : get(ruta);
  const admin = s.P.tabla({ listado: "ventas" }); await resolver();
  admin.fijarFiltro("afiliado", "planilla_recepcion"); await resolver();
  assert.equal(admin.parametros().f_afiliado, "planilla_recepcion");
  usuario.rol = "CAJERO";
  const cajero = s.P.tabla({ listado: "ventas" }); await resolver();
  assert.equal(cajero.parametros().f_afiliado, undefined);
  assert.ok(!cajero.el.querySelectorAll("option").some(op => op.value === "planilla_recepcion"));
});

test("los filtros programáticos se aplican plegados y Enter busca el texto actual sin perderlo al exportar", async () => {
  const s = pantalla();
  const t = s.P.tabla({ listado: "productos" }); await resolver();
  t.fijarFiltro("destino", "VENTA_DIRECTA"); await resolver();
  assert.equal(t.el.querySelector(".tabla-filtros").hidden, true);
  assert.equal(t.parametros().f_destino, "VENTA_DIRECTA");
  const buscar = t.el.querySelector(".tabla-buscar").querySelector("input");
  buscar.value = "Coca Zero"; buscar.disparar("input"); buscar.disparar("keydown"); await resolver();
  assert.equal(new URL(s.solicitudes.at(-1), "http://fixture").searchParams.get("q"), "Coca Zero");
  t.el.querySelector(".tabla-exportar").disparar("click"); s.menus.at(-1)[0].accion(); await resolver();
  assert.equal(new URL(s.descargas.at(-1), "http://fixture").searchParams.get("q"), "Coca Zero");
});

test("si la tabla no entra a lo ancho, los botones de cada renglón quedan fijos a la vista", async () => {
  const s = pantalla();
  s.P.get = async ruta => ruta.endsWith("/meta")
    ? listados.meta({ usuario: { rol: "ADMIN" }, codigoPredio: "MIRAMAR" }, "ventas")
    : { filas: [{ id: 7, total: 1000 }], total: 1, totales: { total: 1000 }, pagina: 1, paginas: 1, tam: 10 };
  s.P.formatoCelda = (_, valor) => String(valor ?? "");
  s.P.textoTabla = valor => valor;
  const t = s.P.tabla({ listado: "ventas", acciones: () => s.P.btn("Despachar", {}) }); await resolver();
  const cuerpo = t.el.querySelector(".tabla-desplazable");
  assert.equal(cuerpo.clases.includes("se-desliza"), false, "entra entera: nada queda fijo");
  cuerpo.scrollWidth = 1200; t.recargar(); await resolver();
  assert.equal(cuerpo.clases.includes("se-desliza"), true);
  // Encabezado, renglón y total llevan la misma marca: la columna se mueve junta.
  for (const parte of ["thead", "tbody", "tfoot"]) assert.equal(cuerpo.querySelector(parte).querySelectorAll(".acciones").length, 1, parte);
  cuerpo.scrollWidth = 800; t.recargar(); await resolver();
  assert.equal(cuerpo.clases.includes("se-desliza"), false);
});

test("Para recibir permite elegir los visibles de un destino y quitar diferencias antes de confirmar", async () => {
  const { P } = pantalla();
  const envios = [];
  let modal;
  const fila = { estado: "DESPACHADA", producto: "Agua", cantidad: 4, unidad: null, producto_id: 15,
    origen: "Almacén", boca_origen_id: 1, destino: "Comedor", boca_destino_id: 2, baja_automatica: 0 };
  let filas = [{ ...fila, id: 1 }, { ...fila, id: 2, destino: "Recepción", boca_destino_id: 3 },
    { ...fila, id: 3, cantidad: 0.25, unidad: "KG", producto: "Queso", producto_id: 18 }];
  P.cache["solicitudes:vista"] = "recibir";
  P.f.cantidad = String;
  Object.assign(P, {
    ruta: { registrar() {} }, alSalir() {}, esAdmin: () => false,
    estado: { sesion: { usuario: { rol: "CAJERO", bocas: [2, 3] } } },
    formatoCelda: (_, v) => String(v ?? ""), textoTabla: v => v,
    get: async ruta => ruta.endsWith("/meta") ? listados.meta({ usuario: { rol: "CAJERO" } }, "solicitudes")
      : { filas, total: 21, pagina: 1, tam: 10, paginas: 3 },
    modal: opciones => { modal = opciones; return { cerrar() { modal = null; } }; },
    ejecutar: (_boton, trabajo) => trabajo(),
    post: async (ruta, cuerpo) => { envios.push({ ruta, cuerpo }); return { mensaje: "Listo" }; },
  });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas/stock.js"), "utf8"), { window: { P } });
  const vista = P.h("div");
  const tabla = P.vistaSolicitudes(vista);
  await resolver();
  const casillas = () => vista.querySelectorAll("input[data-sel]");
  const todos = () => vista.querySelector("input[data-sel-todos]");
  const cambiar = (c, si) => { assert.ok(!c.disabled); c.checked = si; c.disparar("change"); };
  const boton = texto => vista.querySelectorAll("button").find(b => b.hijos.includes(texto));
  assert.ok(boton("Recibí"), "la recepción individual sigue disponible");
  assert.equal(todos().disabled, true, "primero debe indicar el destino");
  cambiar(casillas()[0], true);
  assert.equal(casillas()[1].disabled, true);
  cambiar(todos(), true);
  assert.deepEqual(casillas().map(c => c.checked), [true, false, true]);
  boton("Recibir seleccionados").disparar("click");
  assert.equal(modal.titulo, "Recibir en Comedor");
  assert.equal(envios.length, 0);
  modal.acciones[0].disparar("click");
  assert.equal(envios.length, 0);
  boton("Recibir seleccionados").disparar("click");
  const revisar = modal.contenido.querySelectorAll("input");
  assert.equal(revisar.length, 2);
  cambiar(revisar[0], false);
  cambiar(revisar[1], false);
  assert.equal(modal.acciones[1].disabled, true);
  cambiar(revisar[1], true);
  modal.acciones[1].disparar("click");
  await resolver();
  assert.equal(envios.length, 1);
  assert.equal(envios[0].ruta, "/solicitudes/recibir");
  assert.equal(envios[0].cuerpo.confirmar, true);
  assert.equal(envios[0].cuerpo.boca_destino_id, 2);
  assert.deepEqual(Array.from(envios[0].cuerpo.lineas, f => [f.id, f.cantidad, f.unidad]), [[3, 0.25, "KG"]]);
  assert.equal(boton("Recibir seleccionados"), undefined);
  filas = [filas[0], filas[2]];
  tabla.recargar(); await resolver();
  cambiar(todos(), true);
  assert.equal(boton("Elegir los 21 que coinciden"), undefined, "nunca se eligen páginas ocultas");
  filas = [{ ...fila, id: 80 }];
  tabla.recargar(); await resolver();
  assert.equal(boton("Recibir seleccionados"), undefined, "los cambios de página no arrastran la selección");
});
