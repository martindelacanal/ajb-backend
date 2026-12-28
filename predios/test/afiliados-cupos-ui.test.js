"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const api = require("../lib/api");

// Ejecutar el formato de pesos, los formularios y la API reales con un DOM mínimo.
function pantalla(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL",
    usuario: { id: 1, nombre: "Admin", rol: "ADMIN", bocas: [] }, sesion: {} };
  const entorno = { window: {}, document: { documentElement: { getAttribute: k => k === "data-predio" ? "MIRAMAR" : null }, addEventListener() {} } };
  const cargar = archivo => vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../public/js", archivo), "utf8"), entorno);
  cargar("nucleo.js");
  cargar("componentes.js");
  const P = entorno.window.P;
  async function llamar(metodo, ruta, body = {}) {
    try {
      return await api.ejecutar({ ...ctx, query: {}, body }, metodo, ruta);
    } catch (e) {
      if (!e.status) throw e;
      const { status, name, ...datos } = e;
      throw P.ErrorApi(e.message, status, { mensaje: e.message, ...datos });
    }
  }
  const campos = {}, botones = {}, pedidos = [], errores = [], confirmaciones = [];
  const estado = { abierto: false, ruta: null, confirmar: true };
  const medios = {};
  const nodo = () => ({ appendChild() {}, focus() {}, addEventListener(tipo, fn) { this[tipo] = fn; } });
  const input = o => ({ ...nodo(), style: {}, value: o.valor ?? "", readOnly: o.soloLectura });
  Object.assign(P, {
    h(tag, attrs) {
      if (tag === "input" && attrs.type === "radio") return medios[attrs.value] = { ...nodo(), ...attrs };
      return nodo();
    },
    input, icono: nodo, cifra: nodo, chip: nodo, mensaje: nodo, segmentado: nodo, FORMAS: {},
    campo(etiqueta, control) { if (control.value !== undefined) campos[etiqueta] = control; return control; },
    dinero(o) { return campos[o.placeholder || "Cupo"] = input(o); },
    select(ops, valor) {
      const control = input({ valor });
      if (ops[0]?.texto === "Cualquier límite") campos.comparacion = control;
      return control;
    },
    btn(texto, opciones) { botones[texto] = opciones.onclick; return nodo(); },
    combo: () => ({ el: nodo(), valor: () => null }),
    check(etiqueta, checked, _ayuda, change) { return campos[etiqueta] = { input: { checked }, change }; },
    imprimirLiquidacion(datos) { estado.impresa = datos.liquidacion; },
    modal() { estado.abierto = true; return { cerrar() { estado.abierto = false; } }; },
    opciones: async () => [], documento: String,
    tabla: opts => { estado.tabla = opts; return { el: nodo(), recargar() {} }; },
    reemplazar() {}, solapasGestion() {}, esAdmin: () => true, continuidad: { registrarVentana() {} },
    aviso(texto, tipo) { if (tipo === "error") errores.push(texto); },
    confirmar: async (texto, opciones) => { confirmaciones.push({ texto, ...opciones }); return estado.confirmar; },
    get: ruta => llamar("GET", ruta),
    post(ruta, datos) { pedidos.push(ruta); return llamar("POST", ruta, datos); },
    put(ruta, datos) { pedidos.push(ruta); return llamar("PUT", ruta, datos); },
  });
  P.ruta.ir = ruta => { estado.ruta = ruta; };
  cargar("pantallas/afiliados.js");
  async function abrir(ruta = "/gestion/afiliados") {
    const { patron, pantalla } = P.rutas.find(r => r.patron.test(ruta));
    await pantalla(nodo(), patron.exec(ruta).slice(1), {});
  }
  async function pulsar(texto) {
    await botones[texto]({ currentTarget: nodo() });
    await new Promise(resolve => setImmediate(resolve));
  }
  const crear = (legajo, limite) => llamar("POST", "/afiliados", { nombre: "Ana Pérez", legajo, limite });
  const cupo = async legajo => (await db.get("SELECT limite FROM predio_afiliado WHERE legajo = ?", [legajo]))?.limite;
  function elegir(medio) {
    for (const [clave, radio] of Object.entries(medios)) radio.checked = clave === medio;
    medios[medio].onchange();
  }
  return { db, ctx, abrir, pulsar, elegir, campos, pedidos, errores, confirmaciones, estado, crear, cupo };
}

test("buscar por legajo precarga la ficha y requiere habilitar la orden expresamente", async t => {
  const s = pantalla(t);
  const persona = { usuario_id: 3, legajo: "2", nombre: "Prueba, Eva", documento: "33123456", departamental_id: null, afiliado: false,
    situacion: "Jubilado", departamental_padron: "La Plata Corte" };
  s.ctx.servicios = { padron: (_t, f) => f.numero === "2" || f.usuario_id === 3 ? [persona] : [] };
  await s.abrir();
  async function buscar() {
    const datos = await api.ejecutar({ ...s.ctx, query: { q: "2" } }, "GET", "/listados/afiliados");
    s.estado.tabla.complemento(datos);
  }
  await buscar();
  await s.pulsar("Asignar cupo");
  assert.equal(s.campos.Nombre.value, persona.nombre);
  assert.equal(s.campos.Legajo.value, persona.legajo);
  assert.equal(s.campos.DNI.value, persona.documento);
  assert.equal(s.campos.Departamental.value, "La Plata Corte");
  assert.equal(s.campos.Nombre.readOnly, true);
  assert.equal(s.campos["Puede comprar con orden de compra"].input.checked, false);
  assert.deepEqual(s.pedidos, []);
  s.campos.Cupo.value = "1.500";
  s.campos["Puede comprar con orden de compra"].input.checked = true;
  await s.pulsar("Guardar");
  assert.deepEqual(s.errores, []);
  const ficha = await s.db.get("SELECT * FROM predio_afiliado WHERE usuario_general_id = 3");
  assert.equal(ficha.limite, 1500);
  assert.equal(ficha.habilitado_descuento, 1);
  await buscar();
  await s.pulsar("Abrir ficha");
  assert.equal(s.estado.ruta, "/afiliados/" + ficha.id);
  assert.deepEqual(s.pedidos, ["/afiliados"]);
});

test("la ficha permite cambiar de efectivo a QR sin enviar una caja y muestra el pago en la liquidación", async t => {
  const s = pantalla(t);
  const { sembrarPredio } = require("../lib/semilla");
  const { insertar } = require("../lib/negocio");
  await s.db.tx(tx => sembrarPredio(tx, s.ctx, s.ctx.codigoPredio));
  const caja = await s.db.get("SELECT c.id caja_id, c.boca_id FROM predio_caja c JOIN predio_boca b ON b.id=c.boca_id WHERE b.nombre='Comedor' LIMIT 1");
  const { id } = await s.crear("114", 300000);
  await insertar(s.db, s.ctx, "predio_venta", { ...caja, turno_id: 1, afiliado_id: id, estado: "CONFIRMADA",
    fecha: "2026-12-12 12:00:00", forma_pago: "ORDEN_COMPRA", total: 1500, importe_haberes: 1500 });
  await s.abrir("/afiliados/" + id);
  const pagada = s.campos["Ya pagó"], cajaSel = s.campos["Cobro en efectivo en la caja"];
  assert.equal(pagada.hidden, true);
  for (const forma of ["QR", "TRANSFERENCIA", "TARJETA_CREDITO", "TARJETA_DEBITO", "EFECTIVO"]) {
    s.elegir(forma);
    assert.equal(pagada.hidden, false);
    pagada.input.checked = true;
    pagada.change();
    assert.equal(cajaSel.hidden, forma !== "EFECTIVO");
  }
  s.elegir("DESCUENTO_HABERES");
  assert.equal(pagada.input.checked, false);
  s.elegir("EFECTIVO");
  pagada.input.checked = true;
  pagada.change();
  cajaSel.value = String(caja.caja_id);
  s.elegir("QR");
  assert.equal(cajaSel.value, "");
  s.campos["Descuento (%)"].value = "101";
  await s.pulsar("Generar e imprimir");
  assert.deepEqual(s.pedidos, []);
  assert.match(s.errores.pop(), /descuento entre 0 y 100/);
  s.campos["Descuento (%)"].value = "10";
  await s.pulsar("Generar e imprimir");
  assert.deepEqual(s.errores, []);
  const l = s.estado.impresa;
  assert.equal(l.forma_pago, "QR");
  assert.equal(l.estado, "PAGADA");
  assert.equal(l.caja_id, null);
  assert.equal(l.total, 1350);
});

test("alta sin DNI y edición conservan los miles del cupo aunque sólo cambien las observaciones", async t => {
  const s = pantalla(t);
  await s.abrir();
  await s.pulsar("Nuevo afiliado");
  s.campos.Legajo.value = "114";
  s.campos.Nombre.value = "Ana Pérez";
  s.campos.Cupo.value = "1.000.000";
  await s.pulsar("Guardar");
  assert.deepEqual(s.errores, []);
  assert.equal(await s.cupo("114"), 1000000);
  const { id } = await s.db.get("SELECT id FROM predio_afiliado WHERE legajo = '114'");
  await s.abrir("/afiliados/" + id);
  await s.pulsar("Editar / límite");
  assert.equal(s.campos.Cupo.value, "1.000.000");
  s.campos.Observaciones.value = "Revisado";
  await s.pulsar("Guardar");
  assert.deepEqual(s.errores, []);
  assert.equal(await s.cupo("114"), 1000000);
  assert.equal((await s.db.get("SELECT observaciones FROM predio_afiliado WHERE id = ?", [id])).observaciones, "Revisado");
  assert.equal((await s.db.get("SELECT COUNT(*) AS n FROM predio_limite_historial")).n, 1);
});

test("un importe inválido no da de alta ni reemplaza el cupo existente por cero", async t => {
  const s = pantalla(t);
  await s.abrir();
  await s.pulsar("Nuevo afiliado");
  s.campos.Cupo.value = "1.000.0";
  await s.pulsar("Guardar");
  const { id } = await s.crear("114", 100000);
  await s.db.run("UPDATE predio_afiliado SET origen = 'SISTEMA' WHERE id = ?", [id]);
  await s.abrir("/afiliados/" + id);
  await s.pulsar("Editar / límite");
  assert.equal(s.campos.Cupo.value, "100.000");
  for (const valor of ["", "abc", "-1", "100.000.000"]) {
    s.campos.Cupo.value = valor;
    await s.pulsar("Guardar");
  }
  assert.equal(s.errores.length, 5);
  assert.deepEqual(s.pedidos, []);
  assert.equal(await s.cupo("114"), 100000);
  s.campos.Cupo.value = "0";
  await s.pulsar("Guardar");
  assert.equal(await s.cupo("114"), 0);
});

test("limpiar la selección de límites no aplica cambios ni borra el nuevo importe", async t => {
  const s = pantalla(t);
  await s.abrir();
  await s.pulsar("Modificar límites");
  s.campos["Nuevo límite"].value = "3000";
  const filtros = ["comparacion", "Monto actual", "Ubicación", "Con estadía desde", "Hasta", "Origen", "Departamental"];
  filtros.forEach(k => { s.campos[k].value = "1"; });
  await s.pulsar("Limpiar filtros");
  assert.ok(filtros.every(k => s.campos[k].value === ""));
  assert.equal(s.campos["Nuevo límite"].value, "3000");
  assert.deepEqual(s.pedidos, []);
});

test("el cambio masivo exige filtros completos y confirma el importe que se guarda", async t => {
  const s = pantalla(t);
  await s.crear("114", 100000);
  await s.crear("115", 100);
  await s.abrir();
  await s.pulsar("Modificar límites");
  const actual = s.campos["Monto actual"], nuevo = s.campos["Nuevo límite"];
  nuevo.value = "1.250.000,50";
  s.campos.comparacion.value = "eq";
  await s.pulsar("Ver a quiénes afecta");
  await s.pulsar("Aplicar");
  actual.value = "mal";
  await s.pulsar("Aplicar");
  actual.value = "100.000";
  s.campos.comparacion.value = "";
  await s.pulsar("Aplicar");
  s.campos.comparacion.value = "eq";
  nuevo.value = "1.2,3";
  await s.pulsar("Aplicar");
  assert.equal(s.errores.length, 5);
  assert.deepEqual(s.pedidos, []);
  assert.deepEqual(s.confirmaciones, []);
  s.estado.confirmar = false;
  nuevo.value = "1.250.000,50";
  await s.pulsar("Aplicar");
  assert.deepEqual(s.pedidos, ["/afiliados/limites/previa"]);
  assert.equal(await s.cupo("114"), 100000);
  s.estado.confirmar = true;
  await s.pulsar("Aplicar");
  assert.deepEqual(s.pedidos, ["/afiliados/limites/previa", "/afiliados/limites/previa", "/afiliados/limites/masivo"]);
  assert.match(s.confirmaciones[0].texto, /1 afiliado.*1\.250\.000,50/);
  assert.equal(await s.cupo("114"), 1250000.5);
  assert.equal(await s.cupo("115"), 100);
});

test("un legajo duplicado permite volver al alta o abrir la ficha sin alterar sus datos", async t => {
  const s = pantalla(t);
  const { id } = await s.crear("114", 100000);
  const fichas = () => s.db.all("SELECT * FROM predio_afiliado ORDER BY id");
  const antes = await fichas();
  await s.abrir();
  await s.pulsar("Nuevo afiliado");
  s.campos.Legajo.value = "114";
  s.campos.Nombre.value = "Andrea López";
  s.campos.DNI.value = "32123456";
  s.campos.Cupo.value = "50.000";
  s.estado.confirmar = false;
  await s.pulsar("Guardar");
  assert.equal(s.confirmaciones.length, 1);
  assert.equal(s.confirmaciones[0].aceptar, "Abrir ficha");
  assert.equal(s.confirmaciones[0].cancelar, "Revisar datos");
  assert.equal(s.estado.abierto, true);
  assert.equal(s.estado.ruta, null);
  assert.equal(s.campos.Cupo.value, "50.000");
  assert.deepEqual(await fichas(), antes);
  s.estado.confirmar = true;
  await s.pulsar("Guardar");
  assert.equal(s.confirmaciones.length, 2);
  assert.equal(s.estado.abierto, false);
  assert.equal(s.estado.ruta, "/afiliados/" + id);
  assert.deepEqual(await fichas(), antes);
  assert.deepEqual(s.errores, []);
});
