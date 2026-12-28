"use strict";

// Códigos del maestro de AJB. Son independientes de la afiliación y de los
// permisos de acceso. Una baja pertenece al legajo, no a los demás del titular.
const SITUACION = Object.freeze({
  1: "Activo", 2: "Jubilado", 3: "Empleado del gremio", 4: "Fallecido",
  5: "Pensionado", 6: "Empleado de obra social",
});
const DEPARTAMENTALES = Object.freeze([null, "La Plata Corte", "La Plata", "Mercedes", "San Nicolás", "Dolores",
  "Bahía Blanca", "Azul", "Mar del Plata", "Junín", "San Isidro", "Trenque Lauquen",
  "Morón", "Gral. San Martín", "Lomas de Zamora", "Necochea", "Pergamino", "Quilmes",
  "Zárate-Campana", "La Matanza", "Moreno-Gral. Rodríguez", "Avellaneda-Lanús"]);

function sedeDtal(codigo) {
  const n = Number(codigo);
  return Number.isInteger(n) && n > 0 && n < DEPARTAMENTALES.length ? DEPARTAMENTALES[n] : null;
}

function sedeMiAjb(codigo) {
  // Corte y La Plata son dos entradas en el legado y una sede en Mi AJB.
  return Number(codigo) === 1 ? "La Plata" : sedeDtal(codigo);
}

function datosPadron({ cod_sit, dtal, afiliado }) {
  return {
    situacion: Object.hasOwn(SITUACION, cod_sit) ? SITUACION[cod_sit] : null,
    departamental_padron: sedeDtal(dtal),
    afiliado: afiliado == null ? null : !!Number(afiliado),
  };
}

module.exports = { SITUACION, sedeMiAjb, datosPadron };
