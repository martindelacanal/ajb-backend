"use strict";

// Categorías generales que elige el afiliado al cargar un reintegro.
//
// El afiliado no distingue «bono de consulta» de «honorarios particulares» ni las
// subdivisiones de medicamentos: sólo dice de qué se trata el gasto y adjunta la
// documentación. La clasificación técnica (prestación del plan de cuentas 631 y
// conceptos) la hace después la departamental o la auditoría.
//
// Cada categoría corresponde a un rubro del plan de cuentas: la solicitud nace con la
// cuenta general de ese rubro (la «00») y con `clasificacion_pendiente = 1`.
// `elige_prestacion` marca la excepción: en Subsidios cada trámite pide documentación
// distinta (partida de nacimiento, certificado…), así que el afiliado sí elige cuál.
const { completarAdjuntos } = require("./coseguro-limites-archivos");

const CATEGORIAS = [
  {
    codigo: "631.200",
    nombre: "Servicios médicos",
    descripcion: "Consultas, bonos, honorarios y prácticas médicas",
    icono: "stethoscope",
    adjuntos: [
      { key: "COMPROBANTE", label: "Bono, factura o recibo", requerido: 1 },
      { key: "PRESCRIPCION", label: "Orden o derivación médica", requerido: 0 },
    ],
  },
  {
    codigo: "631.400",
    nombre: "Medicamentos / Farmacia",
    descripcion: "Compras en farmacia con receta",
    icono: "medication",
    adjuntos: [
      { key: "TICKET_FISCAL", label: "Ticket o factura de la farmacia", requerido: 1 },
      { key: "RECETA", label: "Receta médica", requerido: 1 },
      { key: "TROQUEL", label: "Troqueles de los medicamentos", requerido: 0 },
    ],
  },
  {
    codigo: "631.500",
    nombre: "Odontología",
    descripcion: "Tratamientos, prótesis y ortodoncia",
    icono: "dentistry",
    adjuntos: [
      { key: "FACTURA", label: "Factura o recibo del odontólogo", requerido: 1 },
      { key: "INFORME", label: "Informe, presupuesto o ficha odontológica", requerido: 0 },
      { key: "ESTUDIOS", label: "Radiografías o estudios", requerido: 0 },
    ],
  },
  {
    codigo: "631.300",
    nombre: "Análisis y laboratorio",
    descripcion: "Análisis clínicos y prácticas bioquímicas",
    icono: "biotech",
    adjuntos: [
      { key: "COMPROBANTE", label: "Bono, factura o ticket del laboratorio", requerido: 1 },
      { key: "PRESCRIPCION", label: "Orden médica", requerido: 0 },
    ],
  },
  {
    codigo: "631.100",
    nombre: "Internaciones",
    descripcion: "Internación, gastos sanatoriales y acompañante terapéutico",
    icono: "local_hospital",
    adjuntos: [
      { key: "FACTURA", label: "Factura o recibo", requerido: 1 },
      { key: "DOCUMENTACION", label: "Resumen de internación u otra documentación", requerido: 0 },
      { key: "PRESCRIPCION", label: "Indicación médica", requerido: 0 },
    ],
  },
  {
    codigo: "631.600",
    nombre: "Otras prestaciones",
    descripcion: "Psicología, kinesiología, anteojos, ortopedia y más",
    icono: "health_and_safety",
    adjuntos: [
      { key: "FACTURA", label: "Factura o recibo", requerido: 1 },
      { key: "PRESCRIPCION", label: "Orden o derivación médica", requerido: 0 },
      { key: "DOCUMENTACION", label: "Documentación respaldatoria", requerido: 0 },
    ],
  },
  {
    codigo: "511.700",
    nombre: "Subsidios",
    descripcion: "Nacimiento o adopción, celiaquía y fallecimiento",
    icono: "volunteer_activism",
    elige_prestacion: true,
    adjuntos: [],
  },
].map((categoria) => Object.freeze({
  ...categoria,
  elige_prestacion: categoria.elige_prestacion === true,
  adjuntos: Object.freeze(completarAdjuntos(categoria.adjuntos).map((adjunto) => Object.freeze(adjunto))),
}));

const GRUPO_ODONTOLOGIA = "631.500";

function normalizarCodigoCategoria(valor) {
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const codigo = String(valor).trim();
  return codigo === "" ? null : codigo;
}

function categoriaPorCodigo(valor) {
  const codigo = normalizarCodigoCategoria(valor);
  return codigo ? CATEGORIAS.find((categoria) => categoria.codigo === codigo) || null : null;
}

// Casillas de archivos que rigen para una solicitud. Las cargadas por categoría
// conservan las de la categoría aunque después el personal cambie la prestación: así
// reclasificar no deja archivos «huérfanos» ni exige documentos que el afiliado nunca
// tuvo que subir.
function adjuntosEfectivos(categoriaCodigo, adjuntosDelTipo) {
  const categoria = categoriaPorCodigo(categoriaCodigo);
  if (categoria && !categoria.elige_prestacion) return categoria.adjuntos.map((adjunto) => ({ ...adjunto }));
  return completarAdjuntos(adjuntosDelTipo);
}

// Expresión SQL con el nombre que ve el afiliado para un trámite cargado por categoría
// (NULL si no tiene categoría o si en ella el afiliado elige el trámite, como en
// Subsidios). `columna` la escribe el código que arma la consulta, nunca un dato de entrada.
function sqlNombreCategoria(columna) {
  const casos = CATEGORIAS
    .filter((categoria) => !categoria.elige_prestacion)
    .map((categoria) => `WHEN '${categoria.codigo}' THEN '${categoria.nombre.replace(/'/g, "''")}'`)
    .join(" ");
  return `CASE ${columna} ${casos} ELSE NULL END`;
}

module.exports = {
  CATEGORIAS,
  GRUPO_ODONTOLOGIA,
  adjuntosEfectivos,
  categoriaPorCodigo,
  normalizarCodigoCategoria,
  sqlNombreCategoria,
};
