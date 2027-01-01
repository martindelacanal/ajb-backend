"use strict";
const U = require("./util");

const BASE = Object.freeze({
  ingreso: "15:00", salida: "10:00",
  tolerancia_ingreso: 0, tolerancia_salida: 0, porcentaje_ingreso: 0, porcentaje_salida: 0
});
const predeterminados = JSON.stringify({ base: BASE, periodos: [] });

function regla(valor) {
  if (!valor || ![valor.ingreso, valor.salida].every(hora => typeof hora === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(hora))) {
    throw U.error("Indicá los horarios de ingreso y salida en horas y minutos.");
  }
  const minutos = v => {
    if (!/^\d{1,4}$/.test(String(v).trim())) throw U.error("La tolerancia debe indicarse en minutos enteros.");
    return U.entero(v, { min: 0, max: 1439, campo: "La tolerancia en minutos" });
  };
  const porcentaje = v => {
    const n = U.numero(v, { min: 0, max: 100, campo: "El porcentaje de recargo" });
    if (n !== Number(String(v).replace(",", "."))) throw U.error("Ingresá el porcentaje con hasta dos decimales.");
    return n;
  };
  return {
    ingreso: valor.ingreso, salida: valor.salida,
    tolerancia_ingreso: minutos(valor.tolerancia_ingreso),
    tolerancia_salida: minutos(valor.tolerancia_salida),
    porcentaje_ingreso: porcentaje(valor.porcentaje_ingreso),
    porcentaje_salida: porcentaje(valor.porcentaje_salida)
  };
}

function leer(valor = predeterminados) {
  let config;
  try { config = typeof valor === "string" ? JSON.parse(valor) : valor; }
  catch (_) { throw U.error("Revisá la configuración de horarios."); }
  if (!Array.isArray(config?.periodos) || config.periodos.length > 100) throw U.error("Indicá hasta 100 períodos de horarios especiales.");
  const base = regla(config.base);
  const periodos = config.periodos.map(p => {
    const desde = U.fecha(p?.desde, { requerido: true, campo: "El inicio del período" });
    const hasta = U.fecha(p?.hasta, { requerido: true, campo: "El fin del período" });
    if (desde > hasta) throw U.error("El período de horarios debe terminar el mismo día o después de su inicio.");
    return { desde, hasta, ...regla(p) };
  }).sort((a, b) => a.desde.localeCompare(b.desde));
  if (periodos.some((p,i) => i && p.desde <= periodos[i-1].hasta)) throw U.error("Los períodos de horarios especiales no se pueden superponer.");
  return { base, periodos };
}

function vigente(config, fecha) {
  return config.periodos.find(p => p.desde <= fecha && fecha <= p.hasta) || config.base;
}

const minutos = h => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
// La primera llegada y la última salida son hechos de la estadía. Se congelan
// aun con importe cero para que una corrección o un cambio de tarifas no los repita.
function calcular({ config, anterior, personas, inicio, fin, acordado, neto, tipo, habilitado = true, ahora = U.fechaHora() }) {
  const registros = [...(anterior?.horarios_registrados || [])];
  const dia = ahora.slice(0, 10), hora = ahora.slice(11, 16);
  const regla = vigente(config, dia);
  const noches = Math.max(1, (Date.parse(fin) - Date.parse(inicio)) / 86400000);
  const base = U.redondear(Math.max(0, neto) / noches);
  const previos = anterior?.personas || [];
  const ingreso = !previos.some(p => p.entrada) && personas.some(p => p.entrada === dia) && dia === inicio;
  const salida = !personas.some(p => p.entrada && !p.salida) &&
    personas.some(p => p.salida === dia && !previos.some(a => String(a.dni) === String(p.dni) && a.salida)
      && dia >= (p.salida_prevista || acordado));
  const nuevos = [];
  if (habilitado && tipo !== "PASA_EL_DIA" && !anterior?.bloque_fecha_id && fin > inicio) {
    for (const [accion, aplica] of [["ingreso", ingreso], ["salida", salida]]) {
      if (!aplica || registros.some(r => r.accion === accion)) continue;
      const limite = regla[accion];
      const diferencia = (minutos(hora) - minutos(limite)) * (accion === "ingreso" ? -1 : 1);
      const tolerancia = regla["tolerancia_" + accion];
      const porcentaje = diferencia > tolerancia ? regla["porcentaje_" + accion] : 0;
      nuevos.push({ accion, dia, hora, limite, tolerancia, porcentaje, base, importe: U.redondear(base * porcentaje / 100) });
    }
  }
  registros.push(...nuevos);
  return { registros, requiereRevision: nuevos.some(r => r.importe > 0),
    total: U.redondear(registros.reduce((s,r) => s + r.importe, 0)) };
}
module.exports = { BASE, predeterminados, leer, vigente, calcular };
