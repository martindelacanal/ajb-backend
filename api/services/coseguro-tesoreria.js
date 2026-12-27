"use strict";

const { createHash } = require("node:crypto");
const { GRUPO_ODONTOLOGIA } = require("../data/coseguro-categorias-afiliado");
const { conGrupoVisual } = require("../data/coseguro-catalogo-631");
const { formatearNumeroComprobante } = require("./coseguro-constancia");
const { nombrePrestacion } = require("./coseguro-nombres");
const { ESTADOS_CON_AUTORIZACION } = require("./coseguro-importes");
const { decimalACentavos, normalizarFechaCivil, validarCbu } = require("./valores-dominio");

const GRUPOS = ["afiliados", "empleados", "odontologia"];
const MAX_SOLICITUDES_TESORERIA = 5000;
const ordenarLegajos = new Intl.Collator("es", { numeric: true });
const texto = (dato) => String(dato ?? "").trim().replace(/\s+/g, " ");
const nombre = (apellido, nombres) => [texto(apellido), texto(nombres)].filter(Boolean).join(" ");
const fecha = (valor) => normalizarFechaCivil(typeof valor === "string" ? valor.slice(0, 10) : valor);

function esOdontologia(fila) {
  // La prestación clasificada por el personal prevalece sobre la categoría inicial
  // elegida por el afiliado. También existen conceptos del catálogo anterior.
  const tipo = conGrupoVisual({
    cic_codigo: fila.tipo_cic_codigo, grupo_codigo: fila.tipo_grupo_codigo,
  });
  const rubro = tipo.grupo_codigo || fila.categoria_codigo;
  const nombres = [fila.tipo_reintegro, fila.concepto, fila.imputacion, fila.imputacion_detalle,
    ...(fila.conceptos || []).map((c) => c.nombre)];
  return rubro === GRUPO_ODONTOLOGIA
    || /^631\.?5\d{2}$/.test(fila.cic_codigo || fila.imputacion_codigo || "")
    || nombres.some((valor) => /\bodontolog(?:ia|ic[oa]s?)\b/i.test(texto(valor).normalize("NFD").replace(/\p{M}/gu, "")));
}

function prepararFila(fila) {
  const legajo = texto(fila.afiliado_legajo);
  const autorizado = decimalACentavos(fila.importe_autorizado);
  const cbu = texto(fila.cbu).replace(/^CBU/i, "").replace(/[\s-]/g, "");
  const motivos = [];
  if (!/^\d+$/.test(legajo) || /^0+$/.test(legajo)) motivos.push("Legajo ausente o inválido");
  if (!ESTADOS_CON_AUTORIZACION.includes(fila.estado_id) || autorizado === null) motivos.push("Sin monto autorizado");
  if (legajo.length > 4 && !validarCbu(cbu)) motivos.push("CBU ausente o inválido");
  if (motivos.length) return { id: fila.id, motivos };

  const grupo = legajo.length > 4 ? "afiliados" : esOdontologia(fila) ? "odontologia" : "empleados";
  const conceptos = (fila.conceptos || []).map((c) => nombrePrestacion(c.nombre)).filter(Boolean);
  const punto = texto(fila.comprobante_pto_venta);
  const numero = texto(fila.comprobante_numero);
  return {
    grupo, id: fila.id, estado: fila.estado_id, legajo,
    titular: nombre(fila.afiliado_apellido, fila.afiliado_nombre),
    fechaFactura: fecha(fila.fecha_comprobante_civil ?? fila.fecha_comprobante),
    factura: punto && numero ? formatearNumeroComprobante(punto, numero) : numero,
    cuit: texto(fila.emisor_cuit),
    emisor: texto(fila.emisor_nombre),
    importe: decimalACentavos(fila.importe),
    concepto: conceptos.join(", ") || nombrePrestacion(fila.concepto) || nombrePrestacion(fila.tipo_reintegro),
    integrante: fila.integrante ?? null,
    solicitante: nombre(fila.familiar_apellido, fila.familiar_nombre),
    autorizado,
    fechaAutorizacion: fecha(fila.fecha_aprobacion_central_civil ?? fila.fecha_aprobacion_central),
    imputacion: texto(fila.cic_codigo || fila.imputacion_codigo || fila.tipo_cic_codigo).replace(/\./g, ""),
    cbu,
  };
}

// Una versión por grupo permite descargar y confirmar sólo los grupos elegidos.
// Incluye importes, legajo y CBU para detectar correcciones entre los tres pasos.
function versionFilas(filas) {
  return createHash("sha256").update(JSON.stringify(filas)).digest("hex");
}

function prepararTesoreria(solicitudes, estadoAprobado) {
  const grupos = GRUPOS.map((grupo) => ({ grupo, filas: [], centavos: 0 }));
  const revisar = [];
  for (const solicitud of solicitudes) {
    const fila = prepararFila(solicitud);
    if (fila.motivos) {
      revisar.push(fila);
      continue;
    }
    const destino = grupos.find((item) => item.grupo === fila.grupo);
    destino.filas.push(fila);
    destino.centavos += fila.autorizado;
  }
  const resumen = grupos.map(({ grupo, filas, centavos }) => {
    filas.sort((a, b) => ordenarLegajos.compare(a.legajo, b.legajo)
      || a.legajo.localeCompare(b.legajo) || a.id - b.id);
    const aprobadas = filas.filter((fila) => fila.estado === estadoAprobado);
    return {
      grupo, cantidad: filas.length, centavos, version: versionFilas(filas),
      ids_exportables: aprobadas.map((fila) => fila.id),
      version_aprobadas: versionFilas(aprobadas),
    };
  });
  return { grupos, resumen: { grupos: resumen, revisar } };
}

module.exports = { prepararTesoreria, MAX_SOLICITUDES_TESORERIA, GRUPOS };
