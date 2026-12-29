"use strict";

// Express 5 ya no admite expresiones regulares dentro de un parámetro de ruta.
// Si no es un ID decimal, continuar buscando una ruta literal (p. ej. "orden")
// antes de autenticar, procesar archivos o consultar la base de datos.
function parametrosNumericos(router, ...nombres) {
  for (const nombre of nombres) {
    router.param(nombre, (_req, _res, next, valor) => {
      if (!/^\d+$/.test(valor)) return next("route");
      next();
    });
  }
}

module.exports = { parametrosNumericos };
