"use strict";

// Destinos del buscador de turismo del afiliado.
//
// Los lugares propios del sindicato se ofrecen con su nombre («Camping Miramar»,
// «Parador de la Montaña», «Casa Solís») y no con la ciudad donde están; los convenios
// hoteleros, en cambio, se ofrecen por ciudad. La búsqueda sigue viajando por `lugar`
// (la ciudad cargada en el servicio): acá sólo se decide cómo se presenta cada opción
// y con qué palabras se la encuentra.

function normalizarBusqueda(texto) {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// `lugares`: valores de servicio.lugar (normalizados) que corresponden a cada lugar
// propio. `terminos`: otras formas en que la gente lo busca. El orden es el del listado.
const LUGARES_PROPIOS = Object.freeze([
  {
    clave: "camping-miramar",
    nombre: "Camping Miramar",
    icono: "camping",
    lugares: ["miramar"],
    terminos: ["camping", "cabañas", "costa atlántica", "playa", "mar"],
  },
  {
    clave: "parador-montana",
    nombre: "Parador de la Montaña",
    icono: "montana",
    lugares: ["cordoba", "santa rosa de calamuchita", "calamuchita"],
    terminos: ["parador", "montaña", "sierras", "Santa Rosa de Calamuchita", "Córdoba"],
  },
  {
    clave: "casa-solis",
    nombre: "Casa Solís",
    icono: "casa",
    lugares: ["capital federal", "caba", "ciudad autonoma de buenos aires", "ciudad de buenos aires", "buenos aires"],
    terminos: ["Solís", "Hotel Solís", "Capital Federal", "CABA", "Ciudad Autónoma de Buenos Aires", "Buenos Aires"],
  },
]);

function unicos(valores) {
  const vistos = new Set();
  const salida = [];
  for (const valor of valores) {
    const texto = String(valor ?? "").trim();
    const clave = normalizarBusqueda(texto);
    if (!clave || vistos.has(clave)) continue;
    vistos.add(clave);
    salida.push(texto);
  }
  return salida;
}

function slug(texto) {
  return normalizarBusqueda(texto).replace(/\s+/g, "-") || "lugar";
}

// servicios: [{ nombre, lugar }] propios y visibles (sin convenios hoteleros).
// convenios: [{ nombre, ciudad, provincia }] activos y visibles.
function armarDestinos({ servicios = [], convenios = [] } = {}) {
  const porLugar = new Map();
  for (const servicio of servicios) {
    const lugar = String(servicio?.lugar ?? "").trim();
    const clave = normalizarBusqueda(lugar);
    if (!clave) continue;
    if (!porLugar.has(clave)) porLugar.set(clave, { lugar, servicios: [] });
    porLugar.get(clave).servicios.push(String(servicio.nombre ?? "").trim());
  }

  const propios = [];
  const usados = new Set();
  for (const propio of LUGARES_PROPIOS) {
    // Un lugar propio puede figurar con más de una ciudad cargada (alias): se toma la
    // primera con servicios y esa es la que viaja en la búsqueda.
    const claveLugar = propio.lugares.find((lugar) => porLugar.has(lugar));
    if (!claveLugar) continue;
    usados.add(claveLugar);
    const grupo = porLugar.get(claveLugar);
    propios.push({
      clave: propio.clave,
      nombre: propio.nombre,
      lugar: grupo.lugar,
      icono: propio.icono,
      servicios: unicos(grupo.servicios),
      terminos: unicos([grupo.lugar, ...propio.terminos, ...grupo.servicios]),
    });
  }
  // Un lugar propio que todavía no está en el catálogo: se muestra igual arriba, con el
  // nombre de su servicio (o la ciudad si hay varios).
  const otros = [...porLugar.entries()]
    .filter(([clave]) => !usados.has(clave))
    .map(([, grupo]) => {
      const nombres = unicos(grupo.servicios);
      return {
        clave: `propio-${slug(grupo.lugar)}`,
        nombre: nombres.length === 1 ? nombres[0] : grupo.lugar,
        lugar: grupo.lugar,
        icono: "sindicato",
        servicios: nombres,
        terminos: unicos([grupo.lugar, ...nombres]),
      };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  propios.push(...otros);

  const porCiudad = new Map();
  for (const convenio of convenios) {
    const ciudad = String(convenio?.ciudad ?? "").trim();
    const clave = normalizarBusqueda(ciudad);
    if (!clave) continue;
    if (!porCiudad.has(clave)) porCiudad.set(clave, { ciudad, provincia: null, hoteles: [] });
    const grupo = porCiudad.get(clave);
    const provincia = String(convenio.provincia ?? "").trim();
    if (!grupo.provincia && provincia) grupo.provincia = provincia;
    grupo.hoteles.push(String(convenio.nombre ?? "").trim());
  }
  const ciudades = [...porCiudad.values()]
    .map((grupo) => ({ ciudad: grupo.ciudad, provincia: grupo.provincia, hoteles: unicos(grupo.hoteles) }))
    .sort((a, b) => a.ciudad.localeCompare(b.ciudad, "es"));

  return { propios, convenios: ciudades };
}

module.exports = { LUGARES_PROPIOS, armarDestinos, normalizarBusqueda };
