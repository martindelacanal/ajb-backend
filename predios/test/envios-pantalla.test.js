"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const esperar = () => new Promise(resolve => setImmediate(resolve));
const lote = { lote: 45, origen: "Almacén", destino: "Confitería", boca_origen_id: 1, boca_destino_id: 2 };
const lineas = [
  { ...lote, id: 45, producto_id: 3, producto: "Café", cantidad: 0.5, unidad: "KG", baja_automatica: 1 },
  { ...lote, id: 46, producto_id: 4, producto: "Agua", cantidad: 8, unidad: null, baja_automatica: 0 },
];

// Componentes reales con un DOM reducido para verificar las casillas y los clics.
class Nodo extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag; this.hijos = []; this.style = {}; this.classList = { add() {} };
    this.value = ""; this.selectedIndex = 0; this.checked = false;
  }
  setAttribute(k, v) { this[k] = v; }
  get firstChild() { return this.hijos[0]; }
  get options() { return this.hijos; }
  get texto() { return this.hijos.map(h => h.texto ?? h).join(""); }
  appendChild(h) { this.hijos.push(h); if (h.selected) this.value = h.value; return h; }
  removeChild(h) { this.hijos.splice(this.hijos.indexOf(h), 1); }
  buscar(tag) { return this.hijos.flatMap(h => h instanceof Nodo ? [...(h.tag === tag ? [h] : []), ...h.buscar(tag)] : []); }
  click() { this.dispatchEvent(new Event("click")); }
  marcar(estado) { this.checked = estado; this.indeterminate = false; this.dispatchEvent(new Event("change")); }
  focus() { this.foco = true; }
  select() {}
}

function cargarPantalla(nombre) {
  const document = { documentElement: { getAttribute: () => null }, addEventListener() {},
    createElement: tag => new Nodo(tag), createElementNS: (_, tag) => new Nodo(tag), createTextNode: String };
  const entorno = { window: {}, Node: Nodo, document };
  for (const archivo of ["nucleo", "componentes", "pantallas/" + nombre]) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js/" + archivo + ".js"), "utf8"), entorno);
  }
  return entorno.window.P;
}

function pantalla(rol = "SUPERVISOR", bocas = [1, 2], codigo = "MIRAMAR") {
  const s = { consultas: [], envios: [], avisos: [], recargas: 0 };
  const P = s.P = cargarPantalla("stock");
  const puestos = [{ boca_id: 1, boca: "Almacén", es_almacen: true, es_origen: true }, { boca_id: 2, boca: "Confitería", es_destino: true }];
  P.estado.sesion = { usuario: { rol, bocas }, predio: { codigo }, puestos };
  Object.assign(P, {
    tabla(o) { s.tabla = o; return { el: P.h("div") }; }, alSalir() {},
    modal(o) { s.ventana = o; return { cerrar() { s.ventana = null; } }; },
    aviso(texto) { s.avisos.push(texto); }, error(e) { throw e; },
    lectorCodigos: () => () => {},
    comboProducto(o) { s.elegir = dato => o.alElegir({ dato }); return { el: P.h("div"), foco() {}, limpiar() {} }; },
    opciones: async () => puestos.map(p => ({ valor: p.boca_id, texto: p.boca, es_almacen: p.es_almacen })),
    get: async ruta => { s.consultas.push(ruta); return ruta.startsWith("/envios/") ? { ...lote, lineas } : { cantidad: 12 }; },
    post: async (ruta, datos) => { s.envios.push({ ruta, datos: JSON.parse(JSON.stringify(datos)) }); return { mensaje: "Listo" }; },
  });
  P.vistaSolicitudes(P.h("div"));
  s.botones = (estado = "DESPACHADA") => Object.fromEntries(s.tabla.acciones({ ...lineas[1], estado }, () => s.recargas++).map(b => [b.texto, b]));
  return s;
}

test("en un despacho, el origen cancela y el destino recibe según las bocas asignadas", () => {
  assert.deepEqual(Object.keys(pantalla("SUPERVISOR", [1]).botones()), ["Cancelar envío"]);
  assert.deepEqual(Object.keys(pantalla("SUPERVISOR", [2]).botones()), ["Recibir todo", "Solo este"]);
  assert.deepEqual(Object.keys(pantalla("ADMIN", []).botones()), ["Recibir todo", "Solo este", "Cancelar envío"]);
  assert.deepEqual(Object.keys(pantalla("CAJERO").botones()), ["Recibí"]);
  assert.deepEqual(Object.keys(pantalla("SUPERVISOR", [1, 2], "PARADOR").botones()), ["Recibí"]);
  for (const estado of ["RECIBIDA", "ANULADA", "RECHAZADA"]) assert.deepEqual(Object.keys(pantalla().botones(estado)), []);
});

test("Recibir todo muestra cantidades y bajas del envío completo aunque se vea solo la segunda fila", async () => {
  const s = pantalla("SUPERVISOR", [2]);
  s.botones()["Recibir todo"].click();
  await esperar();
  assert.deepEqual(s.consultas, ["/envios/46"]);
  assert.match(s.ventana.titulo, /45/);
  assert.match(s.ventana.contenido.texto, /Café.*Baja automática al recibir.*0,500 kg.*Agua.*8/);
  assert.equal(s.envios.length, 0);
  s.ventana.acciones[1].click();
  await esperar();
  assert.deepEqual(s.envios, [{ ruta: "/envios/46/recibir", datos: { confirmar: true, lineas } }]);
  assert.equal(s.recargas, 1);
});

test("cancelar el envío completo exige motivo, volver no mueve stock", async () => {
  const s = pantalla("SUPERVISOR", [1]);
  s.botones()["Cancelar envío"].click();
  await esperar();
  assert.match(s.ventana.contenido.texto, /volverán al stock de Almacén/);
  s.ventana.acciones[0].click();
  assert.equal(s.ventana, null);
  s.botones()["Cancelar envío"].click();
  await esperar();
  const motivo = s.ventana.contenido.buscar("input")[0];
  motivo.value = "  ";
  s.ventana.acciones[1].click();
  assert.equal(motivo.foco, true);
  assert.equal(s.envios.length, 0);
  motivo.value = " Boca incorrecta ";
  s.ventana.acciones[1].click();
  await esperar();
  assert.deepEqual(s.envios, [{ ruta: "/envios/46/cancelar", datos: { confirmar: true, lineas, motivo: "Boca incorrecta" } }]);
  assert.equal(s.recargas, 1);
});

test("Supervisión y Administración pueden marcar solo el café en traspasos y envíos", async () => {
  for (const modo of ["traspaso", "envio"]) for (const rol of ["SUPERVISOR", "ADMIN"]) {
    const s = pantalla(rol);
    s.P.formSolicitud(modo);
    await esperar();
    const { contenido, acciones, subtitulo } = s.ventana;
    if (modo === "traspaso") assert.match(subtitulo, /recibido en el momento/);
    contenido.buscar("select")[1].value = "2";
    const casillas = () => contenido.buscar("input").filter(n => n.type === "checkbox");
    assert.equal(casillas()[0].checked, false);
    for (const l of lineas) {
      s.elegir({ id: l.producto_id, nombre: l.producto, unidad: l.unidad });
      contenido.buscar("button").find(b => b.texto === "Agregar").click();
    }
    casillas()[2].marcar(true);
    assert.ok(casillas().every(n => n.checked));
    casillas()[1].marcar(false);
    assert.ok(casillas()[2].indeterminate);
    acciones[1].click();
    await esperar();
    assert.equal(s.envios[0].ruta, modo === "traspaso" ? "/traspasos" : "/envios");
    assert.equal(s.envios[0].datos.baja_automatica, false);
    assert.deepEqual(s.envios[0].datos.lineas.map(l => [l.producto_id, !!l.baja_automatica]), [[3, true], [4, false]]);
  }
  const cajero = pantalla("CAJERO");
  cajero.P.formSolicitud("envio");
  await esperar();
  assert.equal(cajero.ventana.contenido.buscar("input").some(n => n.type === "checkbox"), false);
});

test("Resumen por boca permite descargar el detalle sin diferencias y respeta el filtro del listado", async () => {
  const P = cargarPantalla("resumen-bocas");
  const cafe = { ...lineas[0], criterio: "ambos", costo_unitario: 1500, costo: 750,
    fecha_despacho: "2026-12-27 10:00:00", fecha_recepcion: "2026-12-27 11:00:00" };
  const agua = { ...lineas[1], criterio: "despacho", costo_unitario: null, costo: null,
    fecha_despacho: "2026-12-27 19:25:00", fecha_recepcion: null };
  const comparacion = { enviado: 750, recibido: 750, diferencia: 0, detalle: [] };
  const fila = { boca: "Confitería", costo: 750, cajas: [], renglones: 1, comparacion, productos: [cafe] };
  P.estado.sesion = { predio: { nombre: "Miramar" } };
  P.get = async () => ({ desde: "2026-12-27", hasta: "2026-12-27", corte: "17:00", criterio: "despacho",
    bocas: [], filas: [fila], totales: { costo: 750, renglones: fila.renglones } });
  let ventana, pdf;
  P.modal = opciones => { ventana = opciones; };
  P.descargarDetalleBoca = datos => { pdf = datos; };
  async function abrir() {
    const vista = P.h("div");
    await P.rutas.find(r => r.patron.test("/inicio/resumen-bocas")).pantalla(vista);
    const botones = vista.buscar("button");
    botones.find(b => b.texto === "Ver detalle").click();
    return botones.find(b => b.texto === "Ver diferencia");
  }
  async function descargar() {
    pdf = null;
    ventana.acciones.find(b => b.texto === "Descargar PDF").click();
    await esperar();
    assert.equal(pdf.filas.length, ventana.contenido.buscar("tbody")[0].buscar("tr").length);
    return Array.from(pdf.filas, f => f.producto);
  }
  assert.equal(await abrir(), undefined);
  assert.deepEqual(await descargar(), ["Café"]);
  assert.equal(pdf.periodo, "27/12/2026");
  assert.match(pdf.titulo, /Confitería/);
  assert.equal(pdf.filas[0].cantidad, "0,500 kg");
  assert.equal(pdf.filas[0].unitario, P.f.costo(1500));
  assert.equal(pdf.filas[0].costo, P.f.pesos(750));
  assert.equal(pdf.filas[0].recepcion, "27/12/2026 11:00");

  fila.productos.push(agua);
  fila.renglones++;
  comparacion.detalle.push(agua);
  comparacion.sin_costo_enviado = 1;
  const diferencia = await abrir();
  assert.deepEqual(await descargar(), ["Café", "Agua"]);
  ventana.contenido.buscar("button").find(b => b.texto === "Recibidos").click();
  assert.deepEqual(await descargar(), ["Café"]);
  diferencia.click();
  assert.deepEqual(await descargar(), ["Agua"]);
  assert.equal(pdf.filas[0].recepcion, "Pendiente");
  assert.equal(pdf.filas[0].costo, "Sin precio");
});
