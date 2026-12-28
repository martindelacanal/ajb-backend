"use strict";

// Formato del sistema anterior. No pasa por la importación web de altas con
// email y fecha de nacimiento: estos datos no constan en el archivo MAESTRO.
const ExcelJS = require("exceljs");
const { createHash } = require("node:crypto");
const { esDniValido } = require("../api/security/dni");

const COLUMNAS = ["legajo", "apeynom", "domicilio", "telefono", "localidad", "nro_doc",
  "cod_sit", "fec_ing", "sexo", "dtal", "fec_afi"];
// El catálogo anterior tiene su propia numeración. Nunca usar dtal como FK.
const SEDES = [null, "La Plata", "Provincia", "Mercedes", "San Nicolás", "Dolores",
  "Bahía Blanca", "Azul", "Mar del Plata", "Junín", "San Isidro", "Trenque Lauquen",
  "Morón", "Gral. San Martín", "Lomas de Zamora", "Necochea", "Pergamino", "Quilmes",
  "Zárate-Campana", "La Matanza", "Moreno-Gral. Rodríguez", "Avellaneda-Lanús"];

const texto = v => v == null ? "" : String(v).trim().replace(/\s+/g, " ");
const clave = v => texto(v).normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const error = mensaje => Object.assign(new Error(mensaje), { esPadron: true });

async function leerMaestro(buffer) {
  if (buffer.length > 20 * 1024 * 1024) throw error("El maestro excede 20 MB");
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(buffer);
  const hoja = libro.getWorksheet("MAESTRO");
  if (!hoja || hoja.columnCount !== COLUMNAS.length || hoja.rowCount < 2 || hoja.rowCount > 100001 ||
      COLUMNAS.some((k, i) => texto(hoja.getCell(1, i + 1).value).toLowerCase() !== k)) {
    throw error("Revisá los encabezados y el tamaño de la hoja MAESTRO");
  }
  const vistos = new Set(), filas = [];
  hoja.eachRow((r, numero) => {
    if (numero === 1) return;
    const original = {};
    for (const [i, k] of COLUMNAS.entries()) {
      const v = r.getCell(i + 1).value;
      if (v != null && typeof v !== "string" && typeof v !== "number" && !(v instanceof Date)) {
        throw error(`Fórmula u objeto en la fila ${numero}`);
      }
      // Algunas fechas de Excel son teléfonos o códigos autoconvertidos.
      // Preservar el dato de origen, sin adivinar la fecha de nacimiento.
      original[k] = v instanceof Date ? v.toISOString().slice(0, 10) : v;
    }
    const legajo = texto(original.legajo);
    if (!/^[1-9]\d{0,8}$/.test(legajo) || vistos.has(legajo)) throw error(`Legajo inválido o repetido en fila ${numero}`);
    vistos.add(legajo);
    filas.push({ numero, legajo, original });
  });
  if (!filas.length) throw error("El maestro está vacío");
  return { filas, huella: createHash("sha256").update(buffer).digest("hex") };
}

function separarNombre(apeynom) {
  const completo = texto(apeynom);
  if (!/\p{L}/u.test(completo)) return null;
  const coma = completo.indexOf(",");
  if (coma > 0) return { apellido: completo.slice(0, coma).trim(), nombre: texto(completo.slice(coma + 1)) };
  const partes = completo.split(" ");
  let corte = 1;
  while (corte < partes.length && /^(DE|DEL|LA|LOS|LAS|SAN|SANTA|DA|DOS|DI|VAN|VON)$/i.test(partes[corte - 1])) corte++;
  return { apellido: partes.slice(0, corte).join(" "), nombre: partes.slice(corte).join(" ") };
}

function documentoValido(valor) {
  const dni = texto(valor).replace(/[.\s]/g, "");
  return esDniValido(dni) && Number(dni) >= 100000 && !/^(\d)\1+$|^123456(?:7(?:8)?)?$/.test(dni)
    ? Number(dni) : null;
}

// Sin coincidencia de identidad, un DNI repetido no se atribuye a ninguna
// persona. No unir por similitud de nombre ni por el legajo de otro usuario.
function preparar(filas, existentes, departamentales) {
  const sedes = new Map(departamentales.map(d => [clave(d.nombre), d.id]));
  const porDni = new Map(existentes.filter(u => u.documento).map(u => [Number(u.documento), u]));
  const porLegajo = new Map(existentes.filter(u => u.legajo).map(u => [texto(u.legajo), u]));
  const grupos = new Map(), nombresPorDni = new Map(), sinNombre = [];
  for (const f of filas) {
    const persona = separarNombre(f.original.apeynom);
    if (!persona) { sinNombre.push(f); continue; }
    if (persona.nombre.length > 45 || persona.apellido.length > 45) throw error(`Nombre demasiado largo en fila ${f.numero}`);
    const dni = documentoValido(f.original.nro_doc);
    const nombre = clave(persona.apellido + persona.nombre);
    const id = dni ? `${dni}:${nombre}` : `legajo:${f.legajo}`;
    if (dni) {
      if (!nombresPorDni.has(dni)) nombresPorDni.set(dni, new Set());
      nombresPorDni.get(dni).add(nombre);
    }
    if (!grupos.has(id)) grupos.set(id, { dni, nombre, persona, registros: [] });
    grupos.get(id).registros.push(f);
  }
  const usuarios = [];
  for (const { dni, nombre, persona, registros } of grupos.values()) {
    const existente = porDni.get(dni);
    const coincide = existente && clave(texto(existente.apellido) + texto(existente.nombre)) === nombre;
    if (coincide && !registros.some(r => r.legajo === texto(existente.legajo))) {
      throw error(`Revisá la fila ${registros[0].numero}: ya existe el mismo nombre y DNI con legajo distinto`);
    }
    const motivos = [];
    if (!dni) motivos.push("sin_dni_valido");
    if (dni && nombresPorDni.get(dni).size > 1) motivos.push("dni_varios_nombres");
    if (existente && !coincide) motivos.push("dni_ocupado");
    if (registros.some(r => porLegajo.has(r.legajo) && (!coincide || porLegajo.get(r.legajo).id !== existente.id))) {
      motivos.push("legajo_ocupado");
    }
    // Sin una prioridad documentada en el legado, elegir el menor legajo
    // como principal. Todos los demás siguen identificando al mismo usuario.
    registros.sort((a, b) => Number(a.legajo) - Number(b.legajo));
    const principal = coincide ? registros.find(r => r.legajo === texto(existente.legajo)) : registros[0];
    const o = principal.original;
    const departamental_id = sedes.get(clave(SEDES[texto(o.dtal)])) || null;
    if (!departamental_id) motivos.push("departamental_desconocida");
    if (!persona.nombre) motivos.push("nombre_incompleto");
    const direccion = texto(o.domicilio);
    const telefono = texto(o.telefono);
    usuarios.push({
      ...persona, documento: coincide || (!existente && nombresPorDni.get(dni)?.size === 1) ? dni : null,
      usuario_id: coincide ? existente.id : null, creado: !coincide, legajo: principal.legajo,
      departamental_id, direccion: direccion.length <= 50 && !/^\d{4}-\d\d-\d\d$/.test(direccion) ? direccion || null : null,
      telefono: telefono.length <= 15 && !/^\d{4}-\d\d-\d\d$/.test(telefono) ? telefono || null : null,
      registros, revision: motivos.join(",") || null,
    });
  }
  return { usuarios, sinNombre };
}

module.exports = { leerMaestro, preparar, error, separarNombre, documentoValido };
