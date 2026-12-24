"use strict";

// Al editar una reserva, «Guardar cambios» guarda en un paso si el importe queda igual y lo muestra
// antes de guardar si cambia. Se prueba la decisión real de recepcion.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const fuente = fs.readFileSync(path.join(__dirname, "../public/js/pantallas/recepcion.js"), "utf8");
const cambiaImporte = (r) => vm.runInNewContext(`${/function cambiaImporte\(b, x\) \{[\s\S]*?\n {4}\}\r?\n/.exec(fuente)[0]}; cambiaImporte`, { r });

const persona = (dni, extra) => ({ dni, nombre: "Huésped", ...extra });
const reserva = { personas: [persona("20111222"), persona(30111222)] };
const igual = { diferencia: 0, fecha_fin: "2027-01-12" };
const pedido = (extra) => ({ fecha_fin: "2027-01-12", personas: [persona("30111222"), persona("20111222")], ...extra });

test("un ingreso, un vehículo o una observación se guardan en un paso", () => {
  const cambia = cambiaImporte(reserva);
  assert.equal(cambia(pedido({ observaciones: "Llega tarde" }), igual), false);
  assert.equal(cambia(pedido({ personas: [persona("20111222", { entrada: "2027-01-09" }), persona(30111222)] }), igual), false);
  assert.equal(cambia(pedido(), { ...igual, cupon: { codigo: 5, aplicado: true } }), false);
});

test("si cambia el precio, las personas o el fin de la estadía, primero se muestra el importe", () => {
  const cambia = cambiaImporte(reserva);
  assert.equal(cambia(pedido(), { ...igual, diferencia: 63000 }), true);
  assert.equal(cambia(pedido(), { ...igual, diferencia: "-1500.00" }), true);
  assert.equal(cambia(pedido({ personas: [persona("20111222")] }), igual), true, "una persona menos, aunque no pague");
  assert.equal(cambia(pedido({ personas: [persona("20111222"), persona("40111222")] }), igual), true, "otra persona en su lugar");
  assert.equal(cambia(pedido(), { ...igual, fecha_fin: "2027-01-14" }), true);
  assert.equal(cambia(pedido(), { ...igual, cupon: { codigo: 5, aplicado: false, motivo: "Venció" } }), true);
  assert.equal(cambia(pedido(), { ...igual, salida: { presentes: [] } }), true);
});
