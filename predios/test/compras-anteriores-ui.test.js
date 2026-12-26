"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { insertar } = require("../lib/negocio");
const api = require("../lib/api");

// Usamos la tabla, el filtro, el formato y las consultas reales. La impresión termina en memoria.
const pintar = () => new Promise(resolve => setImmediate(resolve));
class Nodo {
  constructor(tag, texto = "") {
    this.tag = tag; this.textContent = texto; this.childNodes = []; this.eventos = {}; this.style = {};
    this.classList = { add() {}, toggle() {} };
  }
  get firstChild() { return this.childNodes[0]; }
  appendChild(n) { this.childNodes.push(n); return n; }
  removeChild(n) { this.childNodes.splice(this.childNodes.indexOf(n), 1); }
  setAttribute(k, v) { this[k] = String(v); }
  addEventListener(k, fn) { (this.eventos[k] ||= []).push(fn); }
  focus() {}
  get texto() { return [this.textContent, ...this.childNodes.map(n => n.texto)].filter(Boolean).join(" "); }
  buscar(tag) { return this.childNodes.flatMap(n => n.tag === tag ? [n] : n.buscar(tag)); }
  boton(texto) { return this.buscar("button").find(n => n.texto === texto); }
  async emitir(tipo = "click") {
    for (const fn of this.eventos[tipo] || []) fn({ target: this, key: "Enter", preventDefault() {} });
    await pintar();
  }
}

async function pantalla(t, { rol = "SUPERVISOR", almacen = true, codigo = "MIRAMAR", vista, remoto = false, preparar } = {}) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const usuario = { nombre: "Prueba", rol };
  const ctx = { db, usuario, pid: 1, codigoPredio: codigo, modo: "local", origen: "LOCAL", sesion: {} };
  await db.tx(async tx => {
    await sembrarPredio(tx, ctx, codigo);
    usuario.id = await insertar(tx, ctx, "predio_usuario", { ...usuario, usuario: "prueba", activo: 1 });
    if (almacen) await insertar(tx, ctx, "predio_usuario_boca", { usuario_id: usuario.id, boca_id: 1 });
    const compra = { empresa: 1, boca_id: 1, codigo: 305, fecha_carga: "2026-12-01 09:15:00", estado: "ANULADA",
      anulada_fecha: "2026-12-02 10:00:00", proveedor: "Cafetería", factura: "F-002", fecha_factura: "2026-11-30",
      total: 21, total_items: 20.25, items: 2, huella: "a".repeat(64),
      detalle: JSON.stringify({ observaciones: "Nota original", items: [
        { producto: "Café molido", cantidad: 2, precio_unitario: 10.125, subtotal: 20.25 },
        { producto: "Azúcar", cantidad: 4, precio_unitario: 3, subtotal: 12, anulada_fecha: "2026-12-02 08:30:00" },
      ] }) };
    const archivar = f => insertar(tx, ctx, "predio_config", { clave: "ajbgestion.compra.1/" + f.codigo,
      valor: JSON.stringify({ ...f, detalle: JSON.parse(f.detalle) }) });
    ctx.idFactura = await archivar(compra);
    ctx.idRemito = await archivar({ empresa: 1, boca_id: 1, codigo: 308, fecha_carga: "2026-12-03",
      estado: "CARGADA", proveedor: "Tambo", remito: "R-003", fecha_remito: "2026-12-02", total: 100, total_items: 100,
      items: 1, huella: "b".repeat(64), detalle: JSON.stringify({ items: [{ producto: "Leche", cantidad: 2, precio_unitario: 50, subtotal: 100 }] }) });
  });
  const sesion = await api.ejecutar(ctx, "GET", "/sesion");
  ctx.usuario = sesion.usuario;
  if (preparar) await preparar((ruta, body) => api.ejecutar({ ...ctx, body }, "POST", ruta));
  // El sistema general informa el código en el HTML y la sesión local en predio.codigo.
  const atributos = remoto ? { "data-modo": "remoto", "data-predio": codigo } : {};
  const document = { documentElement: { getAttribute: k => atributos[k] || null }, addEventListener() {},
    createElement: tag => new Nodo(tag), createTextNode: txt => new Nodo("#texto", txt) };
  const entorno = vm.createContext({ window: { addEventListener() {} }, document, location: { hash: "#/compras" }, Node: Nodo, setTimeout, clearTimeout });
  for (const archivo of ["nucleo", "componentes", "impresion", "pantallas/stock", "pantallas/compras"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../public/js", archivo + ".js"), "utf8"), entorno);
  }
  const P = entorno.window.P;
  const s = { pagina: new Nodo("main"), consultas: [], ventanas: new Map(), idFactura: ctx.idFactura, idRemito: ctx.idRemito };
  P.estado.sesion = remoto ? { ...sesion, predio: { nombre: sesion.predio.nombre }, puestos: rol === "ADMIN" ? [] : sesion.puestos } : sesion;
  P.cache["compras:vista"] = vista;
  P.continuidad = { campoEditado() {}, registrarVentana: (k, fn) => s.ventanas.set(k, fn) };
  P.icono = () => new Nodo("svg");
  P.opciones = async () => [];
  P.modal = o => { s.modal = o; return { cerrar() {} }; };
  P.imprimirHtml = async (cuerpo, estilo, titulo) => { s.impresion = { cuerpo, estilo, titulo }; };
  P.error = e => { throw e; };
  P.api = (metodo, ruta) => {
    assert.equal(metodo, "GET");
    const url = new URL(ruta, "http://prueba");
    s.consultas.push(url.pathname);
    return api.ejecutar({ ...ctx, query: Object.fromEntries(url.searchParams) }, metodo, url.pathname);
  };
  P.rutas.find(r => r.patron.test("/compras")).pantalla(s.pagina);
  await pintar();
  return s;
}

test("las compras actuales también conservan los milésimos en la tabla, la consulta y la impresión", async t => {
  const s = await pantalla(t, { rol: "ADMIN", vista: "productos", preparar: async crear => {
    const proveedor = await crear("/proveedores", { razon_social: "Proveedor" });
    const producto = await crear("/productos", { nombre: "Fiambre", precio_compra: 10.011, destino: "VENTA_DIRECTA" });
    await crear("/compras", { proveedor_id: proveedor.id, factura: "F-3", fecha_factura: "2026-12-23", total_factura: 1007.5,
      items: [{ producto_id: producto.id, cantidad: 100, precio_unitario: 10.075 }] });
  } });
  const fila = s.pagina.buscar("tbody")[0].buscar("tr")[0];
  await fila.emitir("keydown");
  await s.modal.acciones.find(a => a && a.texto === "Imprimir").emitir();
  for (const n of [fila, s.modal.contenido, s.impresion.cuerpo]) {
    assert.match(n.texto, /Fiambre.*10,075.*10,011.*1\.007,50/);
  }
});

test("Supervisor de Almacén accede desde Compras vacías a una factura sin remito e imprime todos sus renglones", async t => {
  const s = await pantalla(t);
  assert.match(s.pagina.texto, /Todavía no hay compras.*Sistema anterior/);
  assert.equal(s.pagina.boton("Compras por producto"), undefined);
  await s.pagina.boton("Sistema anterior").emitir();
  assert.ok(s.pagina.buscar("input").some(n => n.placeholder === "Proveedor, factura o remito"));
  assert.equal(s.pagina.boton("Cargar compra"), undefined);
  const filas = s.pagina.buscar("tbody")[0].buscar("tr");
  await filas.find(n => n.texto.includes("Cafetería")).emitir("keydown");
  assert.equal(s.consultas.at(-1), "/compras-anteriores/" + s.idFactura);
  const { titulo, contenido, acciones } = s.modal;
  assert.match(titulo, /305.*Sistema anterior/);
  assert.match(contenido.texto, /Compra anulada el 02\/12\/2026 10:00/);
  assert.match(contenido.texto, /F-002.*30\/11\/2026.*Total original.*21,00.*Remito Sin dato.*Fecha de remito Sin dato/);
  assert.match(contenido.texto, /10,125.*Azúcar.*Anulado el 02\/12\/2026 08:30.*sin anular.*20,25/);
  assert.deepEqual(Array.from(acciones, n => n.texto), ["Imprimir compra completa"]);
  const filtro = contenido.buscar("input")[0];
  filtro.value = "cafe";
  await filtro.emitir("input");
  assert.doesNotMatch(contenido.texto, /Azúcar/);
  await acciones[0].emitir();
  assert.match(s.impresion.estilo, /size: A4/);
  assert.match(s.impresion.cuerpo.texto, /Factura F-002.*Remito Sin dato/);
  assert.match(s.impresion.cuerpo.texto, /Sistema anterior.*Compra anulada.*10,125.*Azúcar.*Anulado el.*20,25.*Nota original/);
  assert.doesNotMatch(s.impresion.cuerpo.texto, /margen|precio anterior|redondeo|stock/i);
  await contenido.boton("Limpiar filtros").emitir();
  assert.match(contenido.texto, /Azúcar/);
  await s.pagina.boton("Compras").emitir();
  assert.ok(s.pagina.boton("Cargar compra"));
});

test("Administración consulta e imprime desde el sistema general un remito sin factura", async t => {
  const s = await pantalla(t, { rol: "ADMIN", almacen: false, vista: "anteriores", remoto: true });
  assert.ok(s.pagina.boton("Compras por producto"));
  assert.match(s.pagina.texto, /308.*Tambo.*R-003.*100,00/);
  await s.ventanas.get("compra-anterior")({ id: s.idRemito });
  assert.match(s.modal.titulo, /308.*Sistema anterior/);
  assert.match(s.modal.subtitulo, /Tambo.*Solo lectura/);
  assert.equal(s.modal.acciones.length, 1);
  await s.modal.acciones[0].emitir();
  for (const n of [s.modal.contenido, s.impresion.cuerpo]) {
    assert.match(n.texto, /03\/12\/2026.*Factura Sin dato.*Fecha de factura Sin dato.*Total original.*100,00/);
    assert.match(n.texto, /Remito R-003.*Fecha de remito 02\/12\/2026.*Leche 2.*50,00.*100,00/);
    assert.doesNotMatch(n.texto, /Anular compra|Editar|00:00|\$\s*0,00/);
  }
});

test("el histórico respeta la boca y el predio aunque quede guardada la selección de otra cuenta", async t => {
  const conAcceso = await pantalla(t, { rol: "CAJERO", vista: "anteriores" });
  assert.ok(conAcceso.consultas.includes("/listados/compras_anteriores"));
  const supervisorRemoto = await pantalla(t, { remoto: true, vista: "anteriores" });
  assert.ok(supervisorRemoto.consultas.includes("/listados/compras_anteriores"));
  for (const opciones of [{ almacen: false }, { rol: "ADMIN", codigo: "PARADOR" }]) {
    const s = await pantalla(t, { ...opciones, vista: "anteriores" });
    assert.equal(s.pagina.boton("Sistema anterior"), undefined);
    assert.equal(s.ventanas.has("compra-anterior"), false);
    assert.ok(s.consultas.includes("/listados/compras"));
    assert.ok(!s.consultas.includes("/listados/compras_anteriores"));
  }
});
