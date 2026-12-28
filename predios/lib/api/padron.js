"use strict";

// El padrón aporta identidad, nunca una cuenta, un saldo ni un cupo. En el
// predio se consulta la última copia local. En Mi AJB, el mismo origen MySQL.
const U = require("../util");
const { legajoNumerico } = require("./comun");

function numero(valor) {
  const s = String(valor || "").replace(/[.\s/-]/g, "");
  return /^\d{1,12}$/.test(s) ? String(Number(s)) : null;
}

function detalle(p) {
  return {
    situacion: p.situacion || null, departamental_padron: p.departamental_padron || null,
    afiliado: p.afiliado == null ? null : !!Number(p.afiliado),
  };
}

function persona(p) {
  return {
    padron_id: Number(p.usuario_id), legajo: String(p.legajo), nombre: p.nombre,
    dni: p.documento ? String(p.documento) : null, departamental_id: Number(p.departamental_id) || null,
    ...detalle(p),
  };
}

async function buscar(ctx, t, texto, porNombre = false) {
  if (ctx.codigoPredio !== "MIRAMAR" || !ctx.servicios?.padron) return [];
  const q = String(texto || "").trim().slice(0, 80);
  const n = numero(q);
  if (!n && !(porNombre && q.length >= 3 && /\p{L}/u.test(q))) return [];
  const filas = await ctx.servicios.padron(t, n ? { numero: n } : { nombre: q });
  return filas.map(persona);
}

async function seleccion(ctx, t, datos) {
  const usuario_id = U.id(datos.padron_id, "La persona");
  const legajo = String(datos.legajo || "");
  if (ctx.codigoPredio !== "MIRAMAR" || !ctx.servicios?.padron || !/^\d{1,9}$/.test(legajo)) {
    throw U.error("Revisá la selección del padrón de Mi AJB.");
  }
  const filas = await ctx.servicios.padron(t, { usuario_id, legajo });
  if (filas.length !== 1 || Number(filas[0].usuario_id) !== usuario_id || String(filas[0].legajo) !== legajo) {
    throw U.error("No encontramos ese legajo en la copia actual del padrón. Volvé a buscarlo.", 409);
  }
  return persona(filas[0]);
}

async function enCaja(ctx, t, texto) {
  if (!["ADMIN", "SUPERVISOR", "CAJERO"].includes(ctx.usuario?.rol) ||
      ctx.usuario.rol === "CAJERO" && (!ctx.sesion?.caja_id || !ctx.sesion?.boca_id)) return [];
  return buscar(ctx, t, texto);
}

function mismaPersona(f, p) {
  if (f.usuario_general_id) return Number(f.usuario_general_id) === p.padron_id;
  return numero(f.legajo) === numero(p.legajo) &&
    (p.dni && f.dni ? numero(f.dni) === numero(p.dni) : U.normalizarBusqueda(f.nombre) === U.normalizarBusqueda(p.nombre));
}

function sinFicha(personas, locales, recepcion) {
  // Si el mismo número identifica a varias personas, la caja debe elegir.
  // En Recepción se puede elegir qué legajo imprimir. El cupo de Gestión
  // siempre corresponde a una sola ficha, aun si hay varios legajos.
  return personas.filter(p => !locales.some(f => mismaPersona(f, p) && (!recepcion || numero(f.legajo) === numero(p.legajo))))
    .map(p => ({ padron_id: p.padron_id, legajo: p.legajo, nombre: p.nombre, dni: p.dni, ...detalle(p) }));
}

function fichaEnCaja(f, personas, recepcion) {
  const ficha = { id: f.id, nombre: f.nombre, dni: f.dni, legajo: f.legajo };
  const vinculados = personas.filter(p => mismaPersona(f, p));
  const mismoLegajo = vinculados.find(p => numero(f.legajo) === numero(p.legajo));
  if (mismoLegajo) return { ...ficha, ...detalle(mismoLegajo) };
  // En órdenes de compra un legajo alternativo puede dar con el cupo del
  // titular. Mostrar de qué legajo proviene la situación sin cambiar la ficha.
  if (!recepcion && vinculados.length === 1) {
    return { ...ficha, legajo_padron: vinculados[0].legajo, ...detalle(vinculados[0]) };
  }
  return ficha;
}

async function enGestion(ctx) {
  const personas = await buscar(ctx, ctx.db, ctx.query.q, true);
  if (!personas.length) return [];
  const departamentos = await ctx.db.all("SELECT id, nombre FROM predio_departamental WHERE predio_id = ?", [ctx.pid]);
  const nombres = new Map(departamentos.map(d => [Number(d.id), d.nombre]));
  const lista = ctx.db.lista(personas.length);
  const locales = await ctx.db.all("SELECT a.id, a.usuario_general_id, a.legajo, a.dni, a.nombre FROM predio_afiliado a " +
    "WHERE a.predio_id = ? AND (a.usuario_general_id IN (" + lista + ") OR " + legajoNumerico(ctx.db) + " IN (" + lista + "))",
    [ctx.pid, ...personas.map(p => p.padron_id), ...personas.map(p => numero(p.legajo))]);
  return personas.map(p => {
    const fichas = locales.filter(f => mismaPersona(f, p));
    return { ...p, departamental: nombres.get(p.departamental_id) || null, ficha_id: fichas.length === 1 ? fichas[0].id : null };
  });
}

module.exports = { buscar, seleccion, enCaja, sinFicha, fichaEnCaja, enGestion };
