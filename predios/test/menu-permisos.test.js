"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const app = fs.readFileSync(require.resolve("../public/js/app.js"), "utf8");

function abrir() {
  const inicial = { id: 2, rol: "CAJERO", bocas: [1, 7] };
  const s = { ruta: "/solicitudes", actual: { ...inicial, rol: "SUPERVISOR" }, consultas: [], avisos: [], ingresos: [] };
  const P = {
    estado: { sesion: { usuario: inicial } }, modo: "local",
    ruta: { registrar() {}, actual: () => s.ruta }, puesto: () => null,
    continuidad: { desmontar() {}, aplicandoCampos: () => !!s.restaurando },
    hayVentana: () => !!s.ventana, hayTrabajoEnCurso: () => !!s.ocupado,
    cargando() {}, reemplazar() {}, esAdmin: () => false, nombreRol: u => u.rol,
    aviso: texto => s.avisos.push(texto),
    get: async ruta => {
      if (ruta === "/estado-publico") return new Promise(() => {});
      s.consultas.push(ruta);
      if (ruta === "/avisos") return { acceso: s.acceso || s.actual };
      if (ruta === "/sesion") return s.responder ? s.responder() : { usuario: s.actual };
      throw new Error(ruta);
    },
  };
  const document = { getElementById() {}, addEventListener() {}, querySelectorAll: () => [] };
  vm.runInNewContext(app, { window: { P, addEventListener() {} }, document, setInterval() {}, clearInterval() {} });
  P.alIngresar = (sesion, clave, opciones) => {
    P.estado.sesion = sesion;
    s.ingresos.push({ usuario: sesion.usuario, conservarPuesto: opciones.conservarPuesto });
  };
  return Object.assign(s, { P, consultar: P.consultarAvisos });
}

test("el menú usa la sesión verificada tras cambiar el rol, los permisos o las bocas", async () => {
  const s = abrir();
  await s.consultar();
  assert.deepEqual(s.consultas, ["/avisos", "/sesion"]);
  assert.deepEqual(s.ingresos, [{ usuario: s.actual, conservarPuesto: true }]);
  s.actual = { ...s.actual, bocas: [7, 1] };
  await s.consultar();
  assert.equal(s.consultas.length, 3);
  for (const cambio of [{ bocas: [7] }, { gestionar_reservas: 1 }, { puede_anular_ticket: true }, { rol: "CAJERO" },
    { puede_enviar_mercaderia: 1 }, { puede_enviar_mercaderia: false }]) {
    s.actual = { ...s.actual, ...cambio };
    await s.consultar();
    assert.equal(s.P.estado.sesion.usuario, s.actual);
  }
});

test("un cambio de permisos espera a que terminen la venta, la carga o la ventana abierta", async () => {
  const s = abrir();
  for (s.ruta of ["/vender", "/compras/nueva"]) await s.consultar();
  s.ruta = "/compras";
  for (const motivo of ["ocupado", "ventana", "restaurando"]) {
    s[motivo] = true;
    await s.consultar();
    s[motivo] = false;
  }
  assert.equal(s.avisos.length, 1);
  assert.ok(s.consultas.every(ruta => ruta === "/avisos"));
  await s.consultar();
  assert.equal(s.ingresos.length, 1);
});

test("no adopta permisos de otra cuenta, una respuesta atrasada ni un aviso sin confirmar", async () => {
  const s = abrir();
  s.acceso = { ...s.actual, id: 9 };
  await s.consultar();
  assert.deepEqual(s.consultas, ["/avisos"]);
  s.acceso = s.actual;
  s.responder = () => ({ usuario: { ...s.actual, id: 9 } });
  await s.consultar();
  s.responder = () => s.P.estado.sesion;
  await s.consultar();
  assert.equal(s.P.estado.avisos.acceso, s.acceso);
  s.responder = () => { s.ventana = true; return { usuario: s.actual }; };
  await s.consultar();
  s.ventana = false;
  s.responder = () => { s.P.estado.sesion = null; return { usuario: s.actual }; };
  await s.consultar();
  assert.equal(s.consultas.length, 9);
  assert.equal(s.ingresos.length, 0);
  assert.equal(s.avisos.length, 0);
});
