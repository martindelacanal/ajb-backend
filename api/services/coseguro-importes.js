"use strict";

const { decimalACentavos, centavosANumero } = require("./valores-dominio");

// Sólo desde la aprobación de Servicios Sociales el monto deja de ser un borrador.
const ESTADOS_CON_AUTORIZACION = Object.freeze([7, 8, 9, 10]);

// El total fiscal se conserva para ARCA y duplicados. La base del reintegro es el gasto neto.
function importeNeto({ importe, importe_otra_cobertura = 0 }) {
  const total = decimalACentavos(importe);
  const otra = decimalACentavos(importe_otra_cobertura);
  return total === null || otra === null || otra > total ? null : centavosANumero(total - otra);
}

// Los dos alias son internos de las consultas de coseguro, tablero y Mis gestiones.
function sqlImportesCoseguro(alias = "s") {
  if (alias !== "s" && alias !== "cs") throw new Error("Alias de solicitud inválido");
  const autorizado = `CASE WHEN ${alias}.estado_id IN (${ESTADOS_CON_AUTORIZACION.join(", ")}) THEN ${alias}.importe_autorizado END`;
  const neto = `${alias}.importe - ${alias}.importe_otra_cobertura`;
  return {
    SQL_IMPORTE_AUTORIZADO: autorizado,
    SQL_IMPORTE_NETO: neto,
    SQL_IMPORTE_REINTEGRO: `COALESCE(${autorizado}, ${neto})`,
  };
}

module.exports = { ESTADOS_CON_AUTORIZACION, importeNeto, sqlImportesCoseguro };
