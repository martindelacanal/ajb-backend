"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const api = require("../lib/api");
const navegador = { window: {}, document: { documentElement: { getAttribute() {} }, addEventListener() {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/nucleo.js"), "utf8"), navegador);
const nucleo = navegador.window.P;

const resolver = () => new Promise(resolve => setImmediate(resolve));
// Un campo no se ve si él, o la fila donde está, quedó oculto.
function oculto(raiz, buscado, tapado = false) {
  for (const n of raiz.hijos || []) {
    if (typeof n !== "object") continue;
    const sinVer = tapado || !!n.hidden;
    if (n === buscado) return sinVer;
    const dentro = oculto(n, buscado, sinVer);
    if (dentro !== null) return dentro;
  }
  return null;
}

// Se ejecuta el formulario real; sólo se reemplaza el DOM. Los guardados pasan
// por la API y SQLite para detectar también cambios involuntarios de precios.
async function pantalla(t, { nuevo = false, producto = {}, fechas, base = {}, enSerie = false, supervisorEn } = {}) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  asegurarEsquema(db);
  t.after(() => db.cerrar());
  const ctx = { db, pid: 1, modo: "local", origen: "LOCAL", usuario: { id: 1, nombre: "Administración", rol: "ADMIN", bocas: [] }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, ctx, "MIRAMAR"));
  const llamar = (metodo, ruta, body = {}) => api.ejecutar({ ...ctx, body, query: {} }, metodo, ruta);
  let id;
  if (!nuevo) {
    ({ id } = await llamar("POST", "/productos", {
      nombre: "Producto con precio guardado", codigo: "INTERNO-1", precio_compra: 100, margen: 40,
      precio_venta_manual: 999, destino: "VENTA_DIRECTA", cantidad_almacen: 4, ...producto,
    }));
    await db.run("UPDATE predio_producto SET fecha_revision_precio = '2026-01-01 10:00:00' WHERE id = ?", [id]);
    if (fechas) await db.run("UPDATE predio_producto SET fecha_creacion = ?, fecha_modificacion = ?, creado_por = ?, modificado_por = ? WHERE id = ?",
      [fechas.creacion, fechas.modificacion, "Sistema anterior (importación)", "Sistema actual", id]);
  }

  if (supervisorEn) {
    const bocas = await db.all("SELECT id FROM predio_boca WHERE nombre = ?", [supervisorEn]);
    ctx.usuario = { id: 2, nombre: "Supervisión", rol: "SUPERVISOR", bocas: bocas.map(b => b.id) };
  }
  const campos = new Map(), checks = new Map(), escritos = [], errores = [], guardados = [], avisos = [];
  let modal, enfocado;
  class Nodo {
    constructor(tag, clases = []) {
      this.tag = tag; this.clases = clases; this.hijos = []; this.events = {}; this.style = {};
      this.value = ""; this.checked = false; this.readOnly = false;
      this.classList = {
        add: (...nombres) => this.clases.push(...nombres),
        toggle: (nombre, activo) => {
          this.clases = this.clases.filter(c => c !== nombre);
          if (activo) this.clases.push(nombre);
        },
      };
    }
    appendChild(n) { this.hijos.push(n); return n; }
    addEventListener(tipo, fn) { (this.events[tipo] ||= []).push(fn); }
    disparar(tipo, datos = {}) {
      for (const fn of this.events[tipo] || []) fn({ currentTarget: this, preventDefault() {}, ...datos });
    }
    focus() { enfocado = this; }
    get textContent() { return this.hijos.map(n => n instanceof Nodo ? n.textContent : String(n)).join(""); }
    set textContent(texto) { this.hijos = [texto]; }
    querySelector(tag) {
      for (const n of this.hijos) if (n instanceof Nodo) {
        if (n.tag === tag) return n;
        const encontrado = n.querySelector(tag);
        if (encontrado) return encontrado;
      }
      return null;
    }
  }
  function h(nombre, attrs, ...hijos) {
    const [tag, ...clases] = nombre.split(".");
    const n = new Nodo(tag, clases);
    if (attrs instanceof Nodo || Array.isArray(attrs) || typeof attrs !== "object" || attrs === null) {
      hijos.unshift(attrs); attrs = {};
    }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "style") Object.assign(n.style, v);
      else n[k] = v;
    }
    for (const hijo of hijos.flat(Infinity)) if (hijo !== null && hijo !== undefined && hijo !== false) n.appendChild(hijo);
    return n;
  }
  const numero = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 });
  const P = {
    h,
    puedeVerComprasPorProducto: () => true,
    ruta: { registrar() {} },
    f: {
      costo: nucleo.f.costo,
      numero: v => numero.format(Number(v) || 0), cantidad: (v, unidad) => numero.format(Number(v) || 0) + (unidad === "KG" ? " kg" : ""), pesos: v => "$ " + numero.format(Number(v) || 0), pct: v => numero.format(v) + " %",
      fechaHora(v) {
        if (!v) return "";
        const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(v));
        return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : String(v);
      },
    },
    numeroDe(v) {
      let texto = String(v ?? "").trim();
      if (!texto) return NaN;
      if (texto.includes(",")) texto = texto.replace(/\./g, "").replace(",", ".");
      return Number(texto);
    },
    redondear: v => Math.round((Number(v) + Number.EPSILON) * 100) / 100,
    precioDeVenta: require("../public/js/precio-venta"),
    costoDe: nucleo.costoDe,
    importeDe: nucleo.importeDe,
    cantidadDe(v) { return P.numeroDe(v); },
    input: (op = {}) => h("input", { value: op.valor ?? "", readOnly: !!op.soloLectura, type: op.tipo || "text" }),
    dinero: op => P.input(op),
    select: (_opciones, valor) => h("select", { value: valor }),
    campo(etiqueta, control, opciones = {}) {
      const campo = h("label", etiqueta, control, opciones.ayuda || null);
      campos.set(etiqueta, campo);
      return campo;
    },
    check(texto, marcado, ayuda, alCambiar) {
      const input = h("input", { type: "checkbox", checked: !!marcado });
      if (alCambiar) input.addEventListener("change", () => alCambiar(input.checked));
      checks.set(texto, input);
      const label = h("label", input, texto, ayuda);
      label.input = input;
      return label;
    },
    segmentado: (_opciones, valor) => {
      const el = h("nav");
      el.valor = () => valor;
      el.fijar = (v) => { valor = v; };
      return el;
    },
    balanza: require("../public/js/balanza"),
    btn: (texto, op) => h("button", { onclick: op.onclick }, texto),
    modal(op) { modal = op; return { cerrar() {} }; },
    get: ruta => llamar("GET", ruta),
    opciones: tipo => llamar("GET", "/opciones/" + tipo),
    async put(ruta, body) { escritos.push({ metodo: "PUT", ruta, body }); return llamar("PUT", ruta, body); },
    async post(ruta, body) { escritos.push({ metodo: "POST", ruta, body }); return llamar("POST", ruta, body); },
    ejecutar: (_boton, fn) => Promise.resolve().then(fn).catch(e => { errores.push(e); throw e; }),
    aviso: texto => avisos.push(texto), olvidarOpciones() {}, error: e => errores.push(e),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/pantallas/gestion.js"), "utf8"), { window: { P } });
  P.formProducto(nuevo ? base : { id }, resultado => guardados.push(resultado), null, null, enSerie);
  await resolver();
  assert.deepEqual(errores, []);
  assert.ok(modal, "el formulario abre sin errores");
  const control = etiqueta => {
    const input = campos.get(etiqueta)?.querySelector("input");
    assert.ok(input, etiqueta);
    return input;
  };
  return {
    P, db, id, control, checks, escritos, avisos, campos,
    get modal() { return modal; },
    botones: () => Array.from(modal.acciones).filter(Boolean).map(b => b.textContent),
    async tocar(texto) { modal.acciones.find(b => b && b.textContent === texto).disparar("click"); await resolver(); await resolver(); assert.deepEqual(errores, []); },
    elegirDestino(valor) { const s = campos.get("Destino del producto").querySelector("select"); s.value = valor; s.disparar("change"); },
    escribir(etiqueta, valor) { const input = control(etiqueta); input.value = valor; input.disparar("input"); },
    manual(marcado) { const input = checks.get("Fijar el precio de venta a mano"); input.checked = marcado; input.disparar("change"); },
    get enfocado() { return enfocado; },
    async guardar() {
      modal.acciones.find(b => b && /^(Guardar cambios|Crear producto)$/.test(b.textContent)).disparar("click");
      await resolver();
      assert.deepEqual(errores, []);
      assert.equal(guardados.length, 1, "termina el guardado por la API");
      return escritos.at(-1).body;
    },
    ficha: () => db.get("SELECT * FROM predio_producto WHERE id = ?", [id]),
  };
}

test("la ficha de Supervisión guarda cambios y sólo permite ajustar el stock con Almacén asignado", async t => {
  for (const supervisorEn of ["Comedor", "Almacén"]) {
    const s = await pantalla(t, { supervisorEn });
    assert.ok(s.botones().includes("Guardar cambios"));
    const ajuste = "Cantidad en Almacén (ajuste)";
    assert.equal([...s.campos.keys()].some(c => c.startsWith("Cantidad en ")), supervisorEn === "Almacén");
    if (supervisorEn === "Almacén") s.escribir(ajuste, "7");
    s.escribir("Nombre", "Producto editado");
    const body = await s.guardar();
    assert.equal((await s.ficha()).nombre, "Producto editado");
    assert.equal(Object.hasOwn(body, "cantidad_almacen"), supervisorEn === "Almacén");
    const stock = await s.db.get("SELECT cantidad FROM predio_stock WHERE producto_id = ?", [s.id]);
    assert.equal(stock.cantidad, supervisorEn === "Almacén" ? 7 : 4);
  }
});

test("editar sólo el nombre conserva el precio fijado, su revisión y el stock con manual desmarcado", async t => {
  const s = await pantalla(t);
  assert.equal(s.checks.get("Fijar el precio de venta a mano").checked, false);
  assert.equal(s.control("Precio de venta").readOnly, true);
  assert.equal(s.P.numeroDe(s.control("Precio de venta").value), 1000);
  s.escribir("Nombre", "Nombre corregido");
  const body = await s.guardar();
  for (const clave of ["precio_compra", "margen", "precio_venta_manual", "margenes_boca", "cantidad_almacen", "confirmar_revision_precio"]) assert.equal(Object.hasOwn(body, clave), false, clave);
  const p = await s.ficha();
  assert.equal(p.nombre, "Nombre corregido");
  assert.equal(p.precio_venta, 1000);
  assert.equal(p.fecha_revision_precio, "2026-01-01 10:00:00");
  assert.equal((await s.db.get("SELECT COUNT(*) AS n FROM predio_precio_historial WHERE producto_id = ?", [s.id])).n, 1);
  assert.equal((await s.db.get("SELECT cantidad FROM predio_stock WHERE producto_id = ?", [s.id])).cantidad, 4);
});

test("cambiar compra o margen recalcula la venta y persiste una revisión de precio", async t => {
  for (const [etiqueta, valor, esperado] of [["Precio de compra", "200,50", 300], ["Margen de utilidad (%)", "25", 200]]) {
    await t.test(etiqueta, async t => {
      const s = await pantalla(t);
      s.escribir(etiqueta, valor);
      assert.equal(s.P.numeroDe(s.control("Precio de venta").value), esperado);
      assert.equal(s.control("Precio de venta").readOnly, true);
      const body = await s.guardar();
      assert.equal(body.precio_venta_manual, null);
      assert.equal(Object.hasOwn(body, "precio_compra"), true);
      assert.equal(Object.hasOwn(body, "margen"), true);
      const p = await s.ficha();
      assert.equal(p.precio_venta, esperado);
      assert.notEqual(p.fecha_revision_precio, "2026-01-01 10:00:00");
      assert.equal((await s.db.get("SELECT COUNT(*) AS n FROM predio_precio_historial WHERE producto_id = ?", [s.id])).n, 2);
    });
  }
});

test("la ficha conserva el tercer decimal de compra y sólo admite dos al fijar una venta manual", async t => {
  const s = await pantalla(t, { producto: { precio_compra: 1.234, margen: 0 } });
  assert.equal(s.control("Precio de compra").value, "1,234");
  assert.match(s.modal.contenido.textContent, /Compra \$ 1,234/);
  s.escribir("Precio de compra", "100,0012");
  await s.tocar("Guardar cambios");
  assert.equal(s.escritos.length, 0);
  assert.match(s.avisos.at(-1), /tres decimales/);
  s.escribir("Precio de compra", "100,001");
  assert.equal(s.control("Precio de venta").value, "200");
  s.manual(true);
  s.escribir("Precio de venta", "100,001");
  await s.tocar("Guardar cambios");
  assert.equal(s.escritos.length, 0);
  assert.match(s.avisos.at(-1), /dos decimales/);
  s.manual(false);
  assert.equal((await s.guardar()).precio_compra, 100.001);
  assert.equal((await s.ficha()).precio_compra, 100.001);
  assert.equal((await s.ficha()).precio_venta, 200);
});

test("habilitar manual permite fijar la venta y mantiene su importe al modificar el costo", async t => {
  const s = await pantalla(t);
  s.manual(true);
  assert.equal(s.control("Precio de venta").readOnly, false);
  assert.equal(s.enfocado, s.control("Precio de venta"));
  s.escribir("Precio de venta", "175,25");
  s.escribir("Precio de compra", "120");
  assert.equal(s.control("Precio de venta").value, "175,25");
  const body = await s.guardar();
  assert.equal(body.precio_venta_manual, 200);
  assert.equal((await s.ficha()).precio_venta, 200);
});

test("desactivar manual vuelve al cálculo automático antes de guardar", async t => {
  const s = await pantalla(t);
  s.manual(true);
  s.escribir("Precio de venta", "500");
  s.escribir("Precio de compra", "200");
  s.manual(false);
  assert.equal(s.control("Precio de venta").readOnly, true);
  assert.equal(s.P.numeroDe(s.control("Precio de venta").value), 300);
  const body = await s.guardar();
  assert.equal(body.precio_venta_manual, null);
  assert.equal((await s.ficha()).precio_venta, 300);
});

test("cambiar el margen especial desde la ficha conserva el precio general y deja historial en esa boca", async t => {
  const s = await pantalla(t);
  s.escribir("Comedor", "55");
  const body = await s.guardar();
  assert.equal(body.margenes_boca.length, 1);
  assert.equal(body.margenes_boca[0].margen, 55);
  assert.equal(Object.hasOwn(body, "precio_venta_manual"), false);
  const detalle = await s.P.get("/productos/" + s.id);
  assert.equal(detalle.producto.precio_venta, 1000);
  assert.equal(detalle.margenes_boca.find(b => b.boca === "Comedor").precio_venta, 200);
  assert.ok(detalle.precios.some(f => f.boca === "Comedor" && f.origen === "MARGEN_PRODUCTO" && f.precio_venta === 200));
});

test("un producto nuevo empieza en automático y calcula su venta con los importes ingresados", async t => {
  const s = await pantalla(t, { nuevo: true });
  assert.equal(s.checks.get("Fijar el precio de venta a mano").checked, false);
  assert.equal(s.control("Precio de venta").readOnly, true);
  s.escribir("Nombre", "Producto nuevo");
  s.escribir("Precio de compra", "250");
  s.escribir("Margen de utilidad (%)", "20");
  assert.equal(s.P.numeroDe(s.control("Precio de venta").value), 300);
  const body = await s.guardar();
  assert.equal(s.escritos[0].metodo, "POST");
  assert.equal(body.codigo, null);
  assert.equal(body.precio_venta_manual, null);
  assert.deepEqual(await s.db.get("SELECT codigo, precio_venta FROM predio_producto WHERE nombre = ?", ["Producto nuevo"]), { codigo: null, precio_venta: 300 });
});

test("un alquiler se carga con su nombre, su código y el precio por día, sin costo ni margen", async t => {
  const s = await pantalla(t, { nuevo: true, enSerie: true });
  s.elegirDestino("ALQUILER");
  for (const ausente of ["Se vende", "Precio de compra", "Margen de utilidad (%)", "Precio de venta", "Stock mínimo para avisos"]) {
    const fila = s.campos.get(ausente);
    assert.ok(oculto(s.modal.contenido, fila), ausente);
  }
  assert.ok(!oculto(s.modal.contenido, s.campos.get("Precio por día")));
  s.escribir("Nombre", "Cabaña 4 afiliados temporada alta");
  s.escribir("Código de barras o interno (opcional)", "1060");
  await s.tocar("Crear producto");
  assert.match(s.avisos.at(-1), /Ingresá el precio por día/);
  assert.equal(s.enfocado, s.control("Precio por día"));
  s.escribir("Precio por día", "85050");
  assert.match(s.campos.get("Precio por día").textContent, /En la caja se cobra \$ 85\.100: los precios se redondean a \$100/);
  await s.tocar("Crear y cargar otro");
  assert.deepEqual({ ...await s.db.get("SELECT codigo, destino, precio_compra, margen, precio_venta FROM predio_producto WHERE nombre LIKE 'Cabaña 4%'") },
    { codigo: "1060", destino: "ALQUILER", precio_compra: 0, margen: 0, precio_venta: 85100 });

  // El siguiente arranca como alquiler y con el código que sigue: falta sólo el nombre y el precio.
  assert.equal(s.modal.titulo, "Nuevo producto");
  assert.equal(s.control("Nombre").value, "");
  assert.equal(s.control("Código de barras o interno (opcional)").value, "1061");
  assert.equal(s.campos.get("Destino del producto").querySelector("select").value, "ALQUILER");
  assert.equal(s.control("Precio por día").value, "");
  s.escribir("Nombre", "Cabaña 4 invitados temporada alta");
  s.escribir("Precio por día", "120000");
  await s.tocar("Crear producto");
  assert.equal((await s.db.get("SELECT precio_venta FROM predio_producto WHERE codigo = '1061'")).precio_venta, 120000);
});

test("copiar un producto lleva sus datos a uno nuevo y no toca el original", async t => {
  const s = await pantalla(t, { producto: { destino: "ALQUILER", codigo: "1040", precio_venta_manual: 30000, precio_compra: 0, margen: 0 }, enSerie: true });
  assert.deepEqual(s.botones(), ["Cancelar", "Copiar", "Guardar cambios"]);
  await s.tocar("Copiar");
  assert.equal(s.modal.titulo, "Nuevo producto");
  assert.match(s.modal.subtitulo, /Copia de «Producto con precio guardado»/);
  assert.equal(s.control("Código de barras o interno (opcional)").value, "1041");
  assert.equal(s.P.numeroDe(s.control("Precio por día").value), 30000);
  s.escribir("Nombre", "El mismo, para invitados");
  s.escribir("Precio por día", "45000");
  await s.tocar("Crear producto");
  const { nombre, precio_venta } = await s.ficha();
  assert.deepEqual({ nombre, precio_venta }, { nombre: "Producto con precio guardado", precio_venta: 30000 });
  assert.equal((await s.db.get("SELECT precio_venta FROM predio_producto WHERE codigo = '1041'")).precio_venta, 45000);
});

test("cambiar el nombre de un alquiler no toca su precio, y cambiar el precio deja una revisión", async t => {
  const alquiler = { destino: "ALQUILER", precio_compra: 30000, margen: 0, precio_venta_manual: null };
  const s = await pantalla(t, { producto: alquiler });
  s.escribir("Nombre", "Cabaña 3");
  const body = await s.guardar();
  for (const clave of ["precio_compra", "margen", "precio_venta_manual"]) assert.equal(Object.hasOwn(body, clave), false, clave);
  assert.equal((await s.ficha()).precio_venta, 30000);
  const otro = await pantalla(t, { producto: alquiler });
  otro.escribir("Precio por día", "36000");
  await otro.guardar();
  const p = await otro.ficha();
  assert.deepEqual([p.precio_venta, p.precio_compra, p.margen], [36000, 0, 0], "el precio cargado como costo pasa a ser el precio");
  assert.notEqual(p.fecha_revision_precio, "2026-01-01 10:00:00");
});

test("desde una compra se crea un solo producto: no ofrece cargar otro", async t => {
  const s = await pantalla(t, { nuevo: true });
  assert.deepEqual(s.botones(), ["Cancelar", "Crear producto"]);
});

test("se puede quitar el código de un producto y buscarlo por nombre aunque haya otros sin código", async t => {
  const s = await pantalla(t);
  await s.P.post("/productos", { nombre: "Otro sin código" });
  s.escribir("Código de barras o interno (opcional)", "  ");
  await s.guardar();
  assert.equal((await s.ficha()).codigo, null);
  const encontrado = await api.ejecutar({ db: s.db, pid: 1, usuario: { rol: "ADMIN" }, query: { q: "guardado" } }, "GET", "/productos/buscar");
  assert.deepEqual(encontrado.map(p => p.id), [s.id]);
});

test("stock de un producto incluye bocas en cero y respeta el alcance del cajero", async t => {
  const s = await pantalla(t);
  const consultar = (rol, bocas, query = {}) => api.ejecutar({ db: s.db, pid: 1, usuario: { rol, bocas }, query }, "GET", "/listados/stock");
  const detalle = await s.P.get("/productos/" + s.id);
  const bocaCero = detalle.stock.find(b => b.boca === "Comedor");
  assert.equal(bocaCero.cantidad, 0);
  assert.ok(s.modal.contenido.querySelector("ul").textContent.includes("Comedor0"));
  const elegida = { f_producto: String(s.id) };
  const general = await consultar("ADMIN", [], elegida);
  assert.equal(general.total, detalle.stock.length);
  assert.equal(general.totales.cantidad, 4);
  assert.ok(general.filas.every(f => f.producto_id === s.id));
  const caja = await consultar("CAJERO", [bocaCero.boca_id], { ...elegida, f_estado: "sin" });
  assert.deepEqual(caja.filas.map(f => [f.boca, f.cantidad]), [["Comedor", 0]]);
  assert.equal((await consultar("CAJERO", [bocaCero.boca_id], { ...elegida, f_boca: detalle.stock.find(b => b.es_almacen).boca_id })).total, 0);
  assert.equal((await consultar("ADMIN", [])).total, 1);
  const taza = await s.P.post("/productos", { nombre: "Taza de café", destino: "VENTA_COMPUESTA", receta: { insumo_id: s.id, rendimiento: 20 } });
  const enAlmacen = detalle.stock.find(b => b.es_almacen).boca_id;
  const porBoca = await consultar("CAJERO", [enAlmacen], { f_producto: taza.id });
  assert.equal(porBoca.total, 1);
  assert.equal(porBoca.filas[0].cantidad, 0);
  assert.equal(porBoca.filas[0].porciones_disponibles, 80);
  assert.equal(porBoca.totales.cantidad, 0);
  const fichaTaza = await s.P.get("/productos/" + taza.id);
  assert.equal(fichaTaza.stock.find(b => b.es_almacen).porciones_disponibles, 80);
  assert.equal(fichaTaza.stock.find(b => b.boca_id === bocaCero.boca_id).porciones_disponibles, 0);
});

test("el pie evita fechas duplicadas al minuto y no expone actores heredados", async t => {
  const s = await pantalla(t, { fechas: { creacion: "2026-11-01 10:30:00", modificacion: "2026-11-01 10:30:59" } });
  const texto = s.modal.contenido.querySelector("p").textContent;
  assert.match(texto, /Creado el 01\/11\/2026 10:30/);
  assert.doesNotMatch(texto, /Modificado el|Sistema anterior|Sistema actual/i);
  assert.equal(texto.split("01/11/2026 10:30").length - 1, 1);
});

test("el pie muestra la modificación cuando cambia el minuto visible", async t => {
  const s = await pantalla(t, { fechas: { creacion: "2026-11-01 10:30:00", modificacion: "2026-11-02 11:31:00" } });
  const texto = s.modal.contenido.querySelector("p").textContent;
  assert.match(texto, /Creado el 01\/11\/2026 10:30 · Modificado el 02\/11\/2026 11:31/);
  assert.doesNotMatch(texto, /Sistema anterior|Sistema actual/i);
});
