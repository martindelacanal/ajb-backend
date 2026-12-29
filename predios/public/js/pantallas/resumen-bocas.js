/* Resumen de mercadería y ventas por boca para Administración y Supervisión. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P, h = P.h;

  // La pantalla, la impresión y el archivo usan la misma consulta y los mismos importes.
  function informe(d) {
    var enviada = d.criterio === "despacho";
    var unDia = d.desde === d.hasta;
    var fechas = d.desde + (unDia ? "" : "-al-" + d.hasta);
    function fila(f, esCaja) {
      var faltaTodo = f.sin_costo > 0 && f.sin_costo === f.renglones;
      return {
        boca: esCaja ? f.caja : f.boca || "Total",
        esCaja: !!esCaja,
        comparacion: f.comparacion,
        productos: f.productos,
        costo: esCaja ? "" : faltaTodo ? "Sin costo registrado" : P.f.pesos(f.costo),
        faltante: f.sin_costo && !faltaTodo ? "Parcial · " + P.f.entero(f.sin_costo) + " sin costo" : "",
        mediodia: P.f.pesos(f.mediodia),
        noche: P.f.pesos(f.noche),
        vendido: P.f.pesos(f.vendido),
      };
    }
    function actividad(f) { return f.renglones || f.ventas || f.comparacion?.detalle.length ? 1 : 0; }
    var filas = [];
    d.filas.slice().sort(function (a, b) { return actividad(b) - actividad(a); }).forEach(function (f) {
      filas.push(fila(f));
      if (f.cajas.length > 1) f.cajas.forEach(function (caja) { filas.push(fila(caja, true)); });
    });
    return {
      predio: P.estado.sesion.predio.nombre || "Predio AJB",
      periodo: unDia ? P.f.fecha(d.desde) : "Del " + P.f.fecha(d.desde) + " al " + P.f.fecha(d.hasta),
      fechas: fechas,
      archivo: "resumen-bocas-" + d.criterio + "-" + fechas,
      corte: d.corte,
      tituloCosto: enviada ? "Costo enviado" : "Costo recibido",
      nota: (enviada ? "Incluye los envíos en camino. " : "Solo incluye los envíos recibidos en el período. ") +
        "La mercadería se valúa al costo de compra del despacho. Las ventas confirmadas se suman según la hora del ticket.",
      aviso: d.totales.sin_costo ? "El costo no incluye " + P.f.cuantos(d.totales.sin_costo, "renglón sin precio de compra", "renglones sin precio de compra") + " al despachar." : "",
      filas: filas,
      total: fila(d.totales),
    };
  }

  function accion(fn) {
    return function (ev) { P.ejecutar(ev.currentTarget, fn).catch(function () {}); };
  }

  function producto(e) {
    var motivo = e.criterio === "ambos" ? "" : e.criterio === "recepcion" ? "Enviado antes del período" :
      e.fecha_recepcion ? "Recibido después del período" : "En camino";
    return {
      producto: e.producto,
      referencia: "Envío N° " + e.lote + (motivo ? " · " + motivo : ""),
      cantidad: P.f.cantidad(e.cantidad, e.unidad) + (e.unidad === "KG" ? "" : " un."),
      envio: P.f.fechaHora(e.fecha_despacho),
      recepcion: e.fecha_recepcion ? P.f.fechaHora(e.fecha_recepcion) : "Pendiente",
      unitario: e.costo_unitario == null ? "Sin precio" : P.f.costo(e.costo_unitario),
      costo: e.costo === null ? "Sin precio" : P.f.pesos(e.costo),
    };
  }

  function tablaProductos(datos) {
    function renglon(e) {
      return h("tr",
        h("td", h("strong", e.producto), h("div", e.referencia)),
        h("td.der", { "data-titulo": "Cantidad" }, e.cantidad),
        h("td.numero", { "data-titulo": "Envío" }, e.envio),
        h("td.numero", { "data-titulo": "Recepción" }, e.recepcion === "Pendiente" ? h("strong.pendiente", e.recepcion) : e.recepcion),
        h("td.der", { "data-titulo": "Costo unitario" }, e.unitario),
        h("td.der", { "data-titulo": "Costo total" }, h("strong", e.costo)));
    }
    return h("table.tabla.detalle-envios", { "aria-label": datos.titulo + " · " + datos.filtro },
      h("thead", h("tr", h("th", "Producto"), h("th.der", "Cantidad"), h("th", "Envío"),
        h("th", "Recepción"), h("th.der", "Costo unitario"), h("th.der", "Costo total"))),
      h("tbody", datos.filas.map(renglon)));
  }

  function verDetalle(d, f, diferencias) {
    var c = f.comparacion;
    var titulo = (diferencias ? "Diferencia de mercadería" : "Detalle de mercadería") + " · " + f.boca;
    var parcial = c.detalle.some(function (e) { return e.costo === null; });
    function importe(texto, valor, incompleto) {
      return { texto: texto, valor: incompleto && !valor ? "Sin determinar" : P.f.pesos(valor) + (incompleto ? " (parcial)" : "") };
    }
    var totales = [
      importe("Enviado", c.enviado, c.sin_costo_enviado),
      importe("Recibido", c.recibido, c.sin_costo_recibido),
      importe("Diferencia (enviado menos recibido)", c.diferencia, parcial),
    ];
    var filtros = {
      todos: "Envíos y recepciones", despacho: "Enviados en el período",
      recepcion: "Recibidos en el período", diferencias: "Solo diferencias",
    };
    var productos = diferencias ? c.detalle : f.productos;
    function incluidos(criterio) {
      return productos.filter(function (e) { return e.criterio === "ambos" || e.criterio === criterio; });
    }
    // No hacen falta filtros si las dos listas coinciden o una está vacía.
    var selector;
    if (!diferencias && c.detalle.length && incluidos("despacho").length && incluidos("recepcion").length) {
      selector = P.segmentado([
        { valor: "todos", texto: "Todos" }, { valor: "despacho", texto: "Enviados" }, { valor: "recepcion", texto: "Recibidos" },
      ], "todos", mostrar);
      selector.setAttribute("aria-label", "Productos del período");
    }
    var listado = h("div.columna", { "aria-live": "polite" });
    var contenido = h("div.columna",
      h("div.datos.comparacion-boca", totales.map(function (i) { return h("div", h("span", i.texto), h("strong", i.valor)); })),
      selector ? h("div.filtros-envios", selector) : null, listado);
    var datos;
    function mostrar(criterio) {
      var visibles = criterio === "todos" || diferencias ? productos : incluidos(criterio);
      var pendientes = visibles.filter(function (e) { return !e.fecha_recepcion; }).length;
      var estado = pendientes ? P.f.cuantos(pendientes, "renglón pendiente de recepción.", "renglones pendientes de recepción.") :
        "Todos estos productos ya se recibieron.";
      var nota = diferencias ? "Solo una de las dos fechas cae dentro del período." : "Costo de compra al momento del envío.";
      datos = {
        predio: d.predio, titulo: titulo, periodo: d.periodo, filtro: filtros[criterio], totales: totales,
        archivo: "mercaderia-" + P.normalizarTexto(f.boca).replace(/[^a-z0-9]+/g, "-") + "-" + criterio + "-" + d.fechas,
        nota: nota + " " + estado,
        aviso: c.sin_costo_enviado || c.sin_costo_recibido ? "Los importes excluyen los productos sin precio de compra al despachar." : "",
        filas: visibles.map(producto),
      };
      P.reemplazar(listado, h("div", nota + " ", h("strong", estado)),
        h("div.tabla-desplazable", tablaProductos(datos)), datos.aviso ? h("div", datos.aviso) : null);
    }
    mostrar(diferencias ? "diferencias" : "todos");
    var ventana = P.modal({ titulo: titulo, subtitulo: d.periodo, ancho: "muy-ancha", contenido: contenido,
      acciones: [
        P.btn("Descargar PDF", { icono: "descargar", onclick: accion(function () { return P.descargarDetalleBoca(datos); }) }),
        P.btn("Imprimir detalle", { icono: "imprimir", onclick: accion(function () { return P.imprimirDetalleBoca(datos, contenido); }) }),
        P.btn("Volver al resumen", { tipo: "primario", onclick: function () { ventana.cerrar(); } }),
      ] });
  }

  function tabla(d) {
    function renglon(f) {
      function abrir(texto, icono, diferencias) {
        var boton = P.btn(texto, { tipo: "suave", icono: icono, chico: true, onclick: function () { verDetalle(d, f, diferencias); } });
        boton.setAttribute("aria-label", texto + " de " + f.boca);
        boton.setAttribute("aria-haspopup", "dialog");
        return boton;
      }
      var detalle = f.productos?.length ? abrir("Ver detalle", "lista", false) : null;
      var diferencia = f.comparacion?.detalle.length ? abrir("Ver diferencia", "reloj", true) : null;
      return h(f.esCaja ? "tr.por-caja" : "tr", h("td", f.boca, detalle || diferencia ? h("div.fila", detalle, diferencia) : null),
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
    return h("section.hoja",
      h("div.hoja-cuerpo.fila-separada", h("h2.seccion-titulo", d.periodo),
        h("div.fila",
          P.btn("Descargar PDF", { icono: "descargar", onclick: accion(function () { return P.descargarResumenBocas(d); }) }),
          P.btn("Imprimir", { tipo: "primario", icono: "imprimir", onclick: accion(function () { return P.imprimirResumenBocas(d, listado); }) }))),
      d.aviso ? P.mensaje(d.aviso, "aviso") : null,
      !datos.totales.renglones && !datos.totales.ventas && !datos.filas.some(function (f) { return f.comparacion?.detalle.length; })
        ? P.mensaje("Sin movimientos para esta selección.") : null,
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
