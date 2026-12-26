/* Cálculo compartido por el formulario y el servidor. */
(function () {
  "use strict";
  // Milésimos de cantidad por milésimos de peso dan diezmilésimos de centavo.
  // Separar los enteros evita perder precisión cuando el producto excede 2^53.
  function subtotalCompra(cantidad, precio) {
    var q = Math.round(cantidad * 1000);
    var p = Math.round(precio * 1000);
    var centavos = Math.floor(q / 10000) * p + (q % 10000) * Math.floor(p / 10000)
      + Math.round((q % 10000) * (p % 10000) / 10000);
    return centavos / 100;
  }

  // Margen por redondear cada unitario (o renglón) y el total al peso más cercano.
  function limiteRedondeoCompra(lineas) {
    var unidades = lineas.reduce(function (suma, linea) {
      return suma + Math.max(1, Number(linea.cantidad));
    }, 0);
    return Math.ceil((1 + unidades) * 50) / 100;
  }
  // La diferencia ya está expresada en pesos y redondeada a centavos.
  // El resumen, la revisión y la validación de la factura usan el mismo criterio.
  function evaluarRedondeoCompra(lineas, diferencia) {
    var limite = limiteRedondeoCompra(lineas);
    var importe = Math.abs(diferencia);
    return { limite: limite, excede: importe > limite, requiereConfirmacion: importe > 0.05 && importe <= limite };
  }
  if (typeof module === "object" && module.exports) module.exports = { limiteRedondeoCompra, subtotalCompra, evaluarRedondeoCompra };
  else if (!window.__SIN_SOPORTE) {
    window.P.limiteRedondeoCompra = limiteRedondeoCompra;
    window.P.subtotalCompra = subtotalCompra;
    window.P.evaluarRedondeoCompra = evaluarRedondeoCompra;
  }
})();
