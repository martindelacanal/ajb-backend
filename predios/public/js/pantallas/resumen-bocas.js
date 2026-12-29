/* Resumen de mercadería y ventas por boca para Administración y Supervisión. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P, h = P.h;

  // La pantalla, la impresión y el archivo usan la misma consulta y los mismos importes.
  function informe(d) {
    var enviada = d.criterio === "despacho";
    var unDia = d.desde === d.hasta;
    function fila(f, esCaja) {
      var faltaTodo = f.sin_costo > 0 && f.sin_costo === f.renglones;
      return {
        boca: esCaja ? f.caja : f.boca || "Total",
        esCaja: !!esCaja,
        costo: esCaja ? "" : faltaTodo ? "Sin costo registrado" : P.f.pesos(f.costo),
        faltante: f.sin_costo && !faltaTodo ? "Parcial · " + P.f.entero(f.sin_costo) + " sin costo" : "",
        mediodia: P.f.pesos(f.mediodia),
        noche: P.f.pesos(f.noche),
        vendido: P.f.pesos(f.vendido),
      };
    }
    function actividad(f) { return f.renglones || f.ventas ? 1 : 0; }
    var filas = [];
    d.filas.slice().sort(function (a, b) { return actividad(b) - actividad(a); }).forEach(function (f) {
      filas.push(fila(f));
      if (f.cajas.length > 1) f.cajas.forEach(function (caja) { filas.push(fila(caja, true)); });
    });
    return {
      predio: P.estado.sesion.predio.nombre || "Predio AJB",
      periodo: unDia ? P.f.fecha(d.desde) : "Del " + P.f.fecha(d.desde) + " al " + P.f.fecha(d.hasta),
      archivo: "resumen-bocas-" + d.criterio + "-" + d.desde + (unDia ? "" : "-al-" + d.hasta),
      corte: d.corte,
      tituloCosto: enviada ? "Costo enviado" : "Costo recibido",
      nota: (enviada ? "Incluye los envíos en camino. " : "Solo incluye los envíos recibidos en el período. ") +
        "La mercadería se valúa al costo de compra del despacho. Las ventas confirmadas se suman según la hora del ticket.",
      aviso: d.totales.sin_costo ? "El costo no incluye " + P.f.cuantos(d.totales.sin_costo, "renglón sin precio de compra", "renglones sin precio de compra") + " al despachar." : "",
      filas: filas,
      total: fila(d.totales),
    };
  }

  function tabla(d) {
    function renglon(f) {
      return h(f.esCaja ? "tr.por-caja" : "tr", h("td", f.boca),
        h("td.der.costo", { "data-titulo": d.tituloCosto }, f.costo, f.faltante ? h("div.chico", f.faltante) : null),
        h("td.der", { "data-titulo": "Mediodía · antes de " + d.corte }, f.mediodia),
        h("td.der", { "data-titulo": "Noche · desde " + d.corte }, f.noche),
        h("td.der.vendido", { "data-titulo": "Vendido" }, f.vendido));
    }
    return h("table.tabla.resumen-bocas", { "aria-label": "Resumen por boca · " + d.periodo },
      h("thead", h("tr", h("th", { scope: "col" }, "Boca / Caja"),
        h("th.der", { scope: "col" }, d.tituloCosto),
        h("th.der", { scope: "col" }, "Mediodía", h("div", "Antes de " + d.corte)),
        h("th.der", { scope: "col" }, "Noche", h("div", "Desde las " + d.corte)),
        h("th.der", { scope: "col" }, "Vendido"))),
      h("tbody", d.filas.map(renglon)), h("tfoot", renglon(d.total)));
  }

  function resultado(datos) {
    if (!datos.filas.length) return P.mensaje("No hay bocas asignadas para consultar.");
    var d = informe(datos);
    var listado = tabla(d);
    function accion(fn) {
      return function (ev) { P.ejecutar(ev.currentTarget, fn).catch(function () {}); };
    }
    return h("section.hoja",
      h("div.hoja-cuerpo.fila-separada", h("h2.seccion-titulo", d.periodo),
        h("div.fila",
          P.btn("Descargar PDF", { icono: "descargar", onclick: accion(function () { return P.descargarResumenBocas(d); }) }),
          P.btn("Imprimir", { tipo: "primario", icono: "imprimir", onclick: accion(function () { return P.imprimirResumenBocas(d, listado); }) }))),
      d.aviso ? P.mensaje(d.aviso, "aviso") : null,
      !datos.totales.renglones && !datos.totales.ventas ? P.mensaje("Sin movimientos para esta selección.") : null,
      h("div.tabla-desplazable", listado),
      h("div.hoja-cuerpo.texto-2", d.nota));
  }

  P.ruta.registrar(/^\/inicio\/resumen-bocas$/, function (c) {
    var ayer = P.sumarDias(P.hoy(), -1);
    var desde = P.input({ tipo: "date", valor: ayer, requerido: true });
    var hasta = P.input({ tipo: "date", valor: ayer, requerido: true });
    var boca = P.select([], "", { vacio: "Todas las bocas" });
    var criterio = P.select([{ valor: "despacho", texto: "Enviada" }, { valor: "recepcion", texto: "Recibida" }], "despacho");
    var corte = P.input({ tipo: "time", valor: "17:00", requerido: true });
    var zona = h("div", { "aria-live": "polite" });
    var solicitud = 0;

    function cargar() {
      var actual = ++solicitud;
      if (!desde.value || !hasta.value || desde.value > hasta.value) {
        P.reemplazar(zona, P.mensaje("Elegí un período válido. La fecha de inicio debe ser anterior o igual a la de fin.", "error"));
        return;
      }
      if (!corte.value) {
        P.reemplazar(zona, P.mensaje("Indicá a qué hora empieza la noche.", "error"));
        return;
      }
      P.reemplazar(zona, P.cargando());
      var filtro = { desde: desde.value, hasta: hasta.value, boca_id: boca.value, criterio: criterio.value, corte: corte.value };
      return P.get("/estadisticas/resumen-bocas" + P.qs(filtro)).then(function (d) {
        if (actual !== solicitud) return;
        while (boca.options.length > 1) boca.remove(1);
        d.bocas.forEach(function (b) {
          boca.appendChild(h("option", { value: b.id }, b.nombre + (Number(b.activo) ? "" : " (inactiva)")));
        });
        boca.value = filtro.boca_id;
        P.reemplazar(zona, resultado(d));
      }).catch(function (e) {
        if (actual === solicitud) P.reemplazar(zona, P.mensaje(e.message, "error"), P.btn("Reintentar", { onclick: cargar }));
      });
    }
    function dia(n) {
      desde.value = hasta.value = P.sumarDias(P.hoy(), n);
      cargar();
    }
    var filtros = h("form.tabla-filtros.tabla-periodo-controles.filtros-bocas", { onsubmit: function (ev) { ev.preventDefault(); cargar(); } },
      h("div.filtro-rango-fechas", P.campo("Desde", desde), P.campo("Hasta", hasta)),
      P.campo("Boca", boca, { clase: "campo-boca" }), P.campo("Mercadería", criterio, { clase: "campo-mercaderia" }), P.campo("Noche desde", corte),
      P.btn("Filtrar", { icono: "filtro", tipo: "primario", submit: true }));
    filtros.addEventListener("change", cargar);
    c.appendChild(P.cabeceraConAcciones("Resumen por boca", null, h("div.fila",
      P.btn("Ayer", { onclick: function () { dia(-1); } }), P.btn("Hoy", { onclick: function () { dia(0); } }))));
    c.appendChild(filtros);
    c.appendChild(zona);
    return cargar();
  }, { cajas: true, titulo: "Resumen por boca" });
})();
