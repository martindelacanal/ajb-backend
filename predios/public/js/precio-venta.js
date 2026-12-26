/* La caja y la vista previa usan el mismo múltiplo de $100.
   El cálculo en milésimos evita que un error decimal suba otro escalón. */
(function () {
  "use strict";
  function precioDeVenta(costo, margen) {
    var milesimos = Math.round(Number(costo || 0) * 1000);
    var factor = 10000 + Math.round((Number(margen || 0) + Number.EPSILON) * 100);
    var unidad = 1000000000;
    // Separar el cociente mantiene exacto el producto con costos DECIMAL(15,3).
    var centenas = Math.floor(milesimos / unidad) * factor + Math.ceil((milesimos % unidad) * factor / unidad);
    return centenas * 100;
  }
  if (typeof module === "object" && module.exports) module.exports = precioDeVenta;
  else if (!window.__SIN_SOPORTE) window.P.precioDeVenta = precioDeVenta;
})();
