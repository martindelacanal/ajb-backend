"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { armarDestinos, normalizarBusqueda, LUGARES_PROPIOS } = require("../api/services/turismo-destinos");

const SERVICIOS = [
  { nombre: "Parador de la Montaña", lugar: "Córdoba" },
  { nombre: "Hotel Solís", lugar: "Capital Federal" },
  { nombre: "Cabañas", lugar: "Miramar" },
  { nombre: "Camping", lugar: "Miramar" },
];
const CONVENIOS = [
  { nombre: "Hotel Linz", ciudad: "Villa Carlos Paz", provincia: "Córdoba" },
  { nombre: "Hotel del Lago", ciudad: "villa carlos paz", provincia: "" },
  { nombre: "Posada Sur", ciudad: "Bariloche", provincia: "Río Negro" },
];

test("los lugares propios van primero, con su nombre y en el orden pedido", () => {
  const { propios } = armarDestinos({ servicios: SERVICIOS, convenios: CONVENIOS });
  assert.deepEqual(propios.map((propio) => propio.nombre), ["Camping Miramar", "Parador de la Montaña", "Casa Solís"]);
  assert.deepEqual(propios.map((propio) => propio.lugar), ["Miramar", "Córdoba", "Capital Federal"]);
  assert.deepEqual(propios.map((propio) => propio.icono), ["camping", "montana", "casa"]);
  assert.deepEqual(propios[0].servicios, ["Cabañas", "Camping"]);
});

test("cada lugar propio se encuentra por la ciudad a la que pertenece", () => {
  const { propios } = armarDestinos({ servicios: SERVICIOS });
  const encuentra = (texto) => propios
    .filter((propio) => [propio.nombre, ...propio.terminos].some((termino) => normalizarBusqueda(termino).includes(normalizarBusqueda(texto))))
    .map((propio) => propio.clave);
  assert.deepEqual(encuentra("Capital Federal"), ["casa-solis"]);
  assert.deepEqual(encuentra("capital"), ["casa-solis"]);
  // «caba» también es el comienzo de «cabañas»: aparecen los dos, cada uno en su lugar.
  assert.deepEqual(encuentra("CABA"), ["camping-miramar", "casa-solis"]);
  assert.deepEqual(encuentra("buenos aires"), ["casa-solis"]);
  assert.deepEqual(encuentra("solis"), ["casa-solis"]);
  assert.deepEqual(encuentra("miramar"), ["camping-miramar"]);
  assert.deepEqual(encuentra("cordoba"), ["parador-montana"]);
  assert.deepEqual(encuentra("montaña"), ["parador-montana"]);
});

test("los convenios se agrupan por ciudad, sin repetirla y en orden alfabético", () => {
  const { convenios } = armarDestinos({ servicios: SERVICIOS, convenios: CONVENIOS });
  assert.deepEqual(convenios, [
    { ciudad: "Bariloche", provincia: "Río Negro", hoteles: ["Posada Sur"] },
    { ciudad: "Villa Carlos Paz", provincia: "Córdoba", hoteles: ["Hotel Linz", "Hotel del Lago"] },
  ]);
});

test("un lugar propio que no está en el catálogo se muestra igual arriba, con su nombre", () => {
  const { propios } = armarDestinos({ servicios: [...SERVICIOS, { nombre: "Refugio del Lago", lugar: "Bariloche" }] });
  assert.equal(propios.length, 4);
  assert.deepEqual(propios[3], {
    clave: "propio-bariloche",
    nombre: "Refugio del Lago",
    lugar: "Bariloche",
    icono: "sindicato",
    servicios: ["Refugio del Lago"],
    terminos: ["Bariloche", "Refugio del Lago"],
  });
});

test("un lugar propio sin servicios visibles no se ofrece y los datos vacíos no rompen", () => {
  const { propios, convenios } = armarDestinos({ servicios: [{ nombre: "Camping", lugar: "Miramar" }, { nombre: "Sin lugar", lugar: " " }], convenios: [{ nombre: "X", ciudad: null }] });
  assert.deepEqual(propios.map((propio) => propio.clave), ["camping-miramar"]);
  assert.deepEqual(convenios, []);
  assert.deepEqual(armarDestinos(), { propios: [], convenios: [] });
});

test("el parador se reconoce por cualquiera de las ciudades con que puede estar cargado", () => {
  const { propios } = armarDestinos({ servicios: [{ nombre: "Parador de la Montaña", lugar: "Santa Rosa de Calamuchita" }] });
  assert.equal(propios[0].clave, "parador-montana");
  assert.equal(propios[0].lugar, "Santa Rosa de Calamuchita");
  assert.equal(new Set(LUGARES_PROPIOS.flatMap((propio) => propio.lugares)).size, LUGARES_PROPIOS.flatMap((propio) => propio.lugares).length);
});
