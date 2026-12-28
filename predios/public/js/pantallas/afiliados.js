/* Afiliados del predio: los que tienen reserva (vienen del sistema general) y los cargados a
   mano; límite de descuento de haberes, modificación masiva, consumos y liquidaciones. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  var FORMAS_LIQ = [
    { valor: "DESCUENTO_HABERES", texto: "Descuento de haberes" }, { valor: "EFECTIVO", texto: "Efectivo" },
    { valor: "TARJETA_DEBITO", texto: "Débito" }, { valor: "TARJETA_CREDITO", texto: "Crédito" },
    { valor: "QR", texto: "QR" }, { valor: "TRANSFERENCIA", texto: "Transferencia" },
  ];

  function usaOrdenes() {
    return (P.predioCodigo || P.estado.sesion?.predio?.codigo) === "MIRAMAR";
  }

  function leerCupo(campo, etiqueta) {
    var valor = P.importeDe(campo.value);
    if (!Number.isFinite(valor) || valor < 0 || valor > 99999999) {
      campo.focus();
      throw new Error("Revisá " + etiqueta + ". Ingresá un importe de 0 a 99.999.999, por ejemplo 100.000,50.");
    }
    return valor;
  }

  function formAfiliado(base, alGuardar) {
    base = base || {};
    var editar = !!base.id;
    var sistema = base.origen === "SISTEMA";
    var dni = P.input({ valor: base.dni, inputmode: "numeric", documento: true, max: 10, soloLectura: sistema });
    var legajo = P.input({ valor: base.legajo, max: 30, soloLectura: sistema });
    var nombre = P.input({ valor: base.nombre, max: 160, placeholder: "Apellido, Nombre", soloLectura: sistema });
    var limite = P.dinero({ valor: base.limite !== undefined ? P.f.numero(base.limite) : "" });
    var departamental = P.combo({ fuente: "departamentales", placeholder: "Elegí la departamental", valor: base.departamental_id, texto: base.departamental || "" });
    var habilitado = P.check(usaOrdenes() ? "Puede comprar con orden de compra" : "Puede comprar con descuento de haberes", base.habilitado_descuento === undefined ? true : Number(base.habilitado_descuento) === 1);
    var obs = P.input({ valor: base.observaciones, max: 250, placeholder: "Opcional" });
    var m = P.modal({
      titulo: editar || base.padron_id ? base.nombre : "Nuevo afiliado",
      reanudar: { id: "afiliado-formulario", datos: base.padron_id ? base : null },
      subtitulo: base.padron_id ? "Datos del padrón de Mi AJB. Para autorizar compras, asigná el cupo y marcá la casilla." :
        sistema ? "Sus datos vienen del sistema general. Acá podés cambiar el límite." : editar ? "Cargado a mano." :
        usaOrdenes() ? "Para usar el padrón de Mi AJB, buscá el legajo o DNI en la lista de Afiliados. Completá esta ficha si la persona no figura." :
        "Para quien todavía no aparece por sincronización. Cuando llegue del sistema general se une solo por DNI o legajo.",
      ancho: "ancha",
      contenido: h("div.columna",
        h("div.grilla.grilla-3", P.campo("DNI", dni), P.campo("Legajo", legajo), P.campo("Nombre", nombre, { requerido: true })),
        h("div.grilla.grilla-2", P.campo(usaOrdenes() ? "Cupo para órdenes de compra" : "Límite de descuento", h("div.campo-con-prefijo", h("span", "$"), limite),
          { ayuda: usaOrdenes() ? "Se comparte entre las bocas de venta. La planilla de Recepción no consume este cupo." : "Lo que puede consumir con descuento de haberes." }),
          sistema ? P.campo("Departamental", P.input({ valor: base.departamental_padron || base.departamental, soloLectura: true })) : P.campo("Departamental", departamental.el)),
        habilitado, P.campo("Observaciones", obs)),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar", { tipo: "primario", icono: "check", onclick: function (ev) {
        P.ejecutar(ev.currentTarget, function () {
          var cupo = !editar && !limite.value.trim() ? 0 : leerCupo(limite, "el cupo");
          var cuerpo = { limite: cupo, habilitado_descuento: habilitado.input.checked, observaciones: obs.value };
          if (base.padron_id) Object.assign(cuerpo, { padron_id: base.padron_id, legajo: base.legajo });
          if (!sistema) Object.assign(cuerpo, { dni: dni.value, legajo: legajo.value, nombre: nombre.value, departamental_id: departamental.valor() });
          return (editar ? P.put("/afiliados/" + base.id, cuerpo) : P.post("/afiliados", cuerpo)).then(function (r) {
            if (!r.encolado) P.aviso(r.mensaje, "ok");
            m.cerrar();
            if (alGuardar) alGuardar(r);
          }, function (e) {
            var id = Number(e.datos?.id);
            if (editar || !usaOrdenes() || e.status !== 409 || !Number.isSafeInteger(id) || id <= 0) throw e;
            if (m.velo && !m.velo.isConnected) return;
            return P.confirmar(h("div.columna",
              h("strong", e.message),
              h("div", "En Comedor y las demás bocas de venta usá esta ficha en Vender → Orden de compra. La planilla de Recepción va por separado."),
              h("div", "Para revisar el cupo o la habilitación, abrí la ficha y tocá «Editar / límite».")), {
              titulo: "Ya existe una ficha", aceptar: "Abrir ficha", cancelar: "Revisar datos",
            }).then(function (abrir) {
              if (!abrir) return;
              m.cerrar();
              P.ruta.ir("/afiliados/" + id);
            });
          });
        }).catch(function () {});
      } })],
    });
    return m;
  }

  // ------------------------------------------------------------------ modificación masiva de límites
  function limitesMasivos(alTerminar) {
    var op = P.select([{ valor: "", texto: "Cualquier límite" }, { valor: "eq", texto: "Igual a" }, { valor: "gte", texto: "Mayor o igual a" }, { valor: "lte", texto: "Menor o igual a" }], "");
    var monto = P.dinero({ placeholder: "Monto actual" });
    var desde = P.input({ tipo: "date" });
    var hasta = P.input({ tipo: "date" });
    var ubicacion = P.select([{ valor: "", texto: "Todos" }, { valor: "1", texto: "En el predio hoy" }, { valor: "proximos", texto: "Llegan en los próximos 7 días" }, { valor: "con_estadia", texto: "Con estadía reciente o próxima" }], "");
    var departamental = P.select([], "", { vacio: "Todas" });
    P.opciones("departamentales").then(function (ops) { ops.forEach(function (o) { departamental.appendChild(h("option", { value: o.valor }, o.texto)); }); });
    var origen = P.select([{ valor: "", texto: "Todos" }, { valor: "SISTEMA", texto: "Del sistema general" }, { valor: "MANUAL", texto: "Cargados a mano" }], "");
    var nuevo = P.dinero({ placeholder: "Nuevo límite" });
    var vista = h("div");
    var consulta = 0;
    function limpiarFiltros() {
      consulta++;
      [op, monto, desde, hasta, ubicacion, departamental, origen].forEach(function (campo) { campo.value = ""; });
      P.vaciar(vista);
    }
    function filtros() {
      var f = {};
      if (op.value) f.limite = op.value + ":" + leerCupo(monto, "el límite actual");
      else if (monto.value.trim()) {
        op.focus();
        throw new Error("Elegí cómo comparar el límite actual o borrá el monto para incluir cualquier límite.");
      }
      if (desde.value) f.estadia_desde = desde.value;
      if (hasta.value) f.estadia_hasta = hasta.value;
      if (ubicacion.value) f.en_predio = ubicacion.value;
      if (departamental.value) f.departamental = departamental.value;
      if (origen.value) f.origen = origen.value;
      return f;
    }
    function previa(boton, aplicar) {
      return P.ejecutar(boton, function () {
        var seleccion = filtros();
        var importe = aplicar ? leerCupo(nuevo, "el nuevo límite") : null;
        var actual = ++consulta;
        return P.post("/afiliados/limites/previa", { filtros: seleccion }).then(function (r) {
          if (actual !== consulta) return;
          P.reemplazar(vista, h("div.columna",
            P.mensaje(r.cantidad ? P.f.cuantos(r.cantidad, "afiliado coincide", "afiliados coinciden") + (r.cantidad === 1 ? " (tiene " : " (suman ") + P.f.pesos(r.suma_limites) + " de límite hoy)." : "Ningún afiliado coincide con esos filtros.", r.cantidad ? null : "aviso"),
            r.muestra.length ? h("ul.lista-simple", r.muestra.map(function (a) {
              return h("li", h("div", h("strong", a.nombre), h("div.texto-3.chico", [a.dni, a.legajo ? "Leg. " + a.legajo : null, a.departamental].filter(Boolean).join(" · "))), h("span.dinero", P.f.pesos(a.limite)));
            })) : null,
            r.cantidad > r.muestra.length ? h("p.texto-3.chico", "…y " + (r.cantidad - r.muestra.length) + " más.") : null));
          if (!aplicar || !r.cantidad) return;
          return P.confirmar("Se va a cambiar el límite de " + P.f.cuantos(r.cantidad, "afiliado", "afiliados") + " a " + P.f.pesos(importe) + ". Queda registrado en el historial.", { aceptar: "Aplicar a " + r.cantidad }).then(function (ok) {
            if (!ok || actual !== consulta) return;
            return P.post("/afiliados/limites/masivo", { filtros: seleccion, nuevo_limite: importe }).then(function (x) {
              if (!x.encolado) P.aviso(x.mensaje, "ok");
              m.cerrar();
              if (alTerminar) alTerminar();
            });
          });
        });
      });
    }
    var m = P.modal({
      titulo: "Modificar límites masivamente",
      subtitulo: "Elegí a quiénes (por límite actual, fechas de estadía, departamental…) y el nuevo monto.",
      ancho: "ancha",
      contenido: h("div.columna",
        h("div.grilla.grilla-2", P.campo("Límite actual", h("div.fila", { style: { flexWrap: "nowrap", gap: "6px" } }, op, monto)), P.campo("Ubicación", ubicacion)),
        h("div.filtro-rango-fechas", { role: "group", "aria-label": "Fechas de estadía" }, P.campo("Con estadía desde", desde), P.campo("Hasta", hasta)),
        h("div.grilla.grilla-2", P.campo("Departamental", departamental), P.campo("Origen", origen)),
        h("div.fila", P.botonLimpiarFiltros(limpiarFiltros)),
        P.campo("Nuevo límite", h("div.campo-con-prefijo.campo-grande", h("span", "$"), nuevo), { requerido: true }),
        vista),
      acciones: [
        P.btn("Ver a quiénes afecta", { tipo: "secundario", icono: "ojo", onclick: function (ev) { previa(ev.currentTarget).catch(function () {}); } }),
        P.btn("Aplicar", { tipo: "primario", icono: "check", onclick: function (ev) {
          previa(ev.currentTarget, true).catch(function () {});
        } }),
      ],
    });
  }

  // ------------------------------------------------------------------ listado
  P.ruta.registrar(/^\/gestion\/afiliados$/, function (c, _p, q) {
    P.solapasGestion(c, "/gestion/afiliados");
    if (q.en_predio) P.cache["tabla:afiliados"] = { filtros: { en_predio: q.en_predio } };
    function abrirAfiliado(persona) {
      var base = persona?.padron_id ? Object.assign({}, persona, { origen: "SISTEMA", habilitado_descuento: 0 }) : {};
      return formAfiliado(base, function () { t.recargar(); });
    }
    function padron(datos) {
      if (!datos.padron?.length) return null;
      return h("div.hoja-cuerpo", h("h2.seccion-titulo", "Padrón de Mi AJB"),
        h("ul.lista-simple.padron-resultados", datos.padron.map(function (p) {
          var identificacion = "Legajo " + p.legajo + (p.dni ? " · DNI " + P.documento(p.dni) : "");
          var detalle = P.detallePadron(p);
          return h("li", h("div", h("strong", p.nombre), h("div.texto-3.chico", identificacion),
            detalle ? h("div.texto-3.chico", detalle) : null),
            P.esAdmin() ? P.btn(p.ficha_id ? "Abrir ficha" : "Asignar cupo", {
              tipo: "suave", chico: true, onclick: function () {
                if (p.ficha_id) P.ruta.ir("/afiliados/" + p.ficha_id);
                else abrirAfiliado(p);
              }
            }) : null);
        })));
    }
    var t = P.tabla({
      listado: "afiliados", filtroEnRuta: "en_predio", placeholderBuscar: "Nombre, DNI, legajo o departamental",
      complemento: padron,
      alClickFila: P.esAdmin() ? function (f) { P.ruta.ir("/afiliados/" + f.id); } : null,
      celdas: {
        en_predio: function (v) { return Number(v) ? P.chip("En el predio", "CONFIRMADA") : ""; },
        disponible: function (v) { return h("span.dinero.fuerte" + (Number(v) <= 0 ? ".negativo" : ""), P.f.pesos(v)); },
        origen: function (v) { return v === "MANUAL" ? P.chip("Manual", "PENDIENTE") : "Sistema"; },
      },
      tituloVacio: "No hay afiliados con estos filtros", textoVacio: usaOrdenes() ?
        "Buscá por legajo, DNI o apellido para consultar el padrón de Mi AJB." :
        "Los afiliados con reserva en el camping o en las cabañas llegan solos del sistema general.",
    });
    if (P.esAdmin()) c.appendChild(h("div.gestion-acciones",
      h("div.gestion-acciones-grupo",
      P.btn("Modificar límites", { tipo: "suave", chico: true, icono: "descuento", onclick: function () { limitesMasivos(function () { t.recargar(); }); } }),
      P.btn("Liquidaciones y deudas", { tipo: "suave", chico: true, icono: "planilla", onclick: function () { P.ruta.ir("/gestion/liquidaciones"); } }),
      P.btn("Historial de límites", { tipo: "suave", chico: true, icono: "historial", onclick: function () { P.ruta.ir("/gestion/limites"); } })),
      h("div.gestion-accion-nueva", P.btn("Nuevo afiliado", { tipo: "primario", icono: "mas", onclick: abrirAfiliado }))));
    c.appendChild(t.el);
    if (P.esAdmin()) P.continuidad.registrarVentana("afiliado-formulario", abrirAfiliado);
  }, { cajas: true, titulo: "Afiliados" });

  P.ruta.registrar(/^\/gestion\/limites$/, function (c) {
    c.appendChild(h("div.pagina-cabecera", h("div", h("a.volver", { href: "#/gestion/afiliados" }, P.icono("volver"), "Afiliados"), h("h1.titulo-pagina", "Historial de límites"))));
    c.appendChild(P.tabla({ listado: "limites" }).el);
  }, { admin: true, titulo: "Historial de límites" });

  P.ruta.registrar(/^\/gestion\/liquidaciones$/, function (c) {
    c.appendChild(h("div.pagina-cabecera", h("div",
      h("a.volver", { href: "#/gestion/afiliados" }, P.icono("volver"), "Afiliados"),
      h("h1.titulo-pagina", "Liquidaciones y deudas"),
      h("p.subtitulo", "Quién debe cuánto, en cuántas cuotas y cómo paga. Exportá el CSV filtrado para la sede o las departamentales."))));
    c.appendChild(P.tabla({
      listado: "liquidaciones",
      alClickFila: function (f) { P.get("/liquidaciones/" + f.id).then(P.imprimirLiquidacion).catch(P.error); },
      acciones: function (f, recargar) { return accionesLiquidacion(f, recargar); },
    }).el);
  }, { admin: true, titulo: "Liquidaciones" });

  function accionesLiquidacion(f, recargar) {
    return [
      P.btn("", { tipo: "texto", chico: true, icono: "imprimir", etiqueta: "Imprimir", onclick: function () { P.get("/liquidaciones/" + f.id).then(P.imprimirLiquidacion).catch(P.error); } }),
      f.estado === "PENDIENTE" ? P.btn("Pagada", { tipo: "suave", chico: true, icono: "check", onclick: function () {
        P.pedirTexto("Marcar pagada la liquidación N° " + f.id, { etiqueta: "N° de recibo (opcional)", aceptar: "Marcar pagada" }).then(function (recibo) {
          if (recibo === null) return;
          P.post("/liquidaciones/" + f.id + "/pagar", { recibo: recibo }).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); recargar(); }).catch(P.error);
        });
      } }) : null,
      f.estado !== "ANULADA" ? P.btn("", { tipo: "texto", chico: true, icono: "borrar", etiqueta: "Anular", onclick: function () {
        P.pedirTexto("Anular la liquidación N° " + f.id, { etiqueta: "Motivo", requerido: true, aceptar: "Anular", peligro: true, subtitulo: "Los consumos vuelven a quedar pendientes de liquidar." }).then(function (motivo) {
          if (!motivo) return;
          P.post("/liquidaciones/" + f.id + "/anular", { motivo: motivo }).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); recargar(); }).catch(P.error);
        });
      } }) : null,
    ];
  }

  // ------------------------------------------------------------------ ficha del afiliado
  P.ruta.registrar(/^\/afiliados\/(\d+)$/, function (c, params) {
    var id = Number(params[0]);
    var cargar = P.get("/afiliados/" + id);
    function abrirAfiliado() {
      return cargar.then(function (d) { return formAfiliado(d.afiliado, function () { P.ruta.ir("/afiliados/" + id); }); });
    }
    P.continuidad.registrarVentana("afiliado-formulario", abrirAfiliado);
    return cargar.then(function (d) {
      var a = d.afiliado;
      var disp = d.disponible;
      var hoy = P.hoy();
      var enPredio = d.estadias.some(function (e) { return Number(e.activo) && e.fecha_inicio <= hoy && e.fecha_fin >= hoy; });
      c.appendChild(h("div.pagina-cabecera",
        h("div", h("a.volver", { href: "#/gestion/afiliados" }, P.icono("volver"), "Afiliados"),
          h("h1.titulo-pagina", a.nombre),
          h("p.subtitulo", [a.dni ? "DNI " + P.documento(a.dni) : null, a.legajo ? "Legajo " + a.legajo : null, a.departamental].filter(Boolean).join(" · "), " ",
            enPredio ? P.chip("En el predio", "CONFIRMADA") : null, " ", a.origen === "MANUAL" ? P.chip("Cargado a mano", "PENDIENTE") : null)),
        h("div.pagina-acciones", P.btn("Editar / límite", { tipo: "secundario", icono: "editar", onclick: abrirAfiliado }))));
      c.appendChild(h("div.grilla.grilla-4",
        P.cifra(usaOrdenes() ? "Cupo para órdenes de compra" : "Límite de descuento", P.f.pesos(disp.limite),
          disp.habilitado ? (usaOrdenes() ? "Habilitado para órdenes" : "Habilitado para descuento") : "No habilitado"),
        P.cifra("Consumido sin liquidar", P.f.pesos(disp.pendiente), P.f.cuantos(d.pendiente_liquidar.cantidad, "compra", "compras") + (usaOrdenes() ? " con orden" : " con descuento")),
        P.cifra("Disponible", h("span" + (disp.disponible <= 0 ? ".negativo" : ""), P.f.pesos(disp.disponible)), disp.disponible <= 0 ? "Tiene que pagar de otra forma" : "Para seguir consumiendo"),
        P.cifra("Consumos totales", P.f.pesos(d.consumos.reduce(function (s, x) { return s + x.total; }, 0)), d.consumos.map(function (x) { return (P.FORMAS[x.forma_pago] || x.forma_pago) + ": " + x.cantidad; }).join(" · ") || "Sin consumos")));

      // Estadías
      c.appendChild(h("div.hoja.hoja-cuerpo", { style: { marginTop: "16px" } }, h("h2.seccion-titulo", "Estadías"),
        d.estadias.length ? h("ul.lista-simple", d.estadias.map(function (e) {
          var ahora = Number(e.activo) && e.fecha_inicio <= hoy && e.fecha_fin >= hoy;
          return h("li", h("div", h("strong", (e.servicio || "Estadía") + (e.unidad ? " · " + e.unidad : "")), h("div.texto-3.chico", "Del " + P.f.fecha(e.fecha_inicio) + " al " + P.f.fecha(e.fecha_fin) + (e.personas ? " · " + P.f.cuantos(e.personas, "persona", "personas") : "") + (e.reserva_id ? " · Reserva T-" + e.reserva_id : ""))),
            Number(e.activo) ? P.chip(ahora ? "En curso" : e.estado || "Vigente", ahora ? "CONFIRMADA" : "DESPACHADA") : P.chip(e.estado || "Sin reserva", "VENCIDO"));
        })) : h("p.texto-3", "No tiene estadías registradas (afiliado cargado a mano o sin reservas en el predio).")));

      // Cierre de la cuenta del afiliado. El medio de pago se elige al liquidar.
      var pendiente = d.pendiente_liquidar;
      var titulo = usaOrdenes() ? "Cierre de cuenta corriente" : "Pago de los consumos con descuento";
      var zonaPago = h("div.hoja.hoja-cuerpo", { style: { marginTop: "16px" } });
      c.appendChild(zonaPago);
      if (!pendiente.cantidad) {
        zonaPago.appendChild(h("h2.seccion-titulo", titulo));
        zonaPago.appendChild(h("p.texto-3", { style: { marginBottom: 0 } }, usaOrdenes()
          ? "No tiene órdenes de compra pendientes de liquidar." : "No tiene consumos con descuento de haberes pendientes de liquidar."));
      } else {
        // Una etiqueta por opción. Una etiqueta común a todos los botones
        // volvía a activar el primero al tocar el espacio entre ellos.
        var medios = FORMAS_LIQ.map(function (op) {
          return h("input", { type: "radio", name: "forma-liquidacion", value: op.valor,
            checked: op.valor === "DESCUENTO_HABERES", onchange: actualizar });
        });
        var selectorForma = h("fieldset.liquidacion-formas", h("legend.campo-etiqueta", "Forma de pago"),
          h("div", FORMAS_LIQ.map(function (op, i) {
            return h("label", medios[i], h("span", op.texto));
          })));
        var pct = P.input({ inputmode: "decimal", valor: "0" });
        pct.style.textAlign = "right";
        var cuotas = P.select(Array.apply(null, { length: 12 }).map(function (_x, i) { return { valor: i + 1, texto: i ? (i + 1) + " cuotas" : "Un pago" }; }), 1);
        var pagada = P.check("Ya pagó", false, "Marcá esta opción solo si recibiste el pago. Si queda sin marcar, la liquidación queda pendiente.", actualizar);
        var recibo = P.input({ max: 40, placeholder: "N° de recibo (opcional)" });
        var cajaSel = P.select([], "", { vacio: "No registrar en caja" });
        P.opciones("cajas").then(function (ops) { ops.forEach(function (o) { cajaSel.appendChild(h("option", { value: o.valor }, o.texto)); }); });
        var obs = P.input({ max: 250, placeholder: "Opcional" });
        var calculo = h("div.resumen-cuentas", { "aria-live": "polite" });
        var campoCaja = P.campo("Cobro en efectivo en la caja", cajaSel);
        var zonaPagada = h("div.grilla.grilla-2", P.campo("Recibo", recibo), campoCaja);
        pct.addEventListener("input", actualizar);
        cuotas.addEventListener("change", actualizar);
        function valores() {
          var forma = FORMAS_LIQ.find(function (_op, i) { return medios[i].checked; });
          var haberes = forma && forma.valor === "DESCUENTO_HABERES";
          var cobrado = !!forma && !haberes && pagada.input.checked;
          var p = pct.value.trim() ? P.importeDe(pct.value) : 0;
          var error = !forma ? "Elegí una forma de pago." :
            !Number.isFinite(p) || p > 100 ? "Ingresá un descuento entre 0 y 100 con hasta dos decimales." : null;
          var total = P.redondear(pendiente.total * (1 - p / 100));
          var n = Number(cuotas.value) || 1;
          return { forma: forma, error: error, haberes: haberes, pagada: cobrado, enCaja: cobrado && forma.valor === "EFECTIVO",
            pct: p, total: total, cuotas: n, cuota: P.redondear(total / n) };
        }
        function actualizar() {
          var v = valores();
          pagada.hidden = !v.forma || v.haberes;
          if (pagada.hidden) pagada.input.checked = false;
          zonaPagada.hidden = !v.pagada;
          campoCaja.hidden = !v.enCaja;
          if (!v.enCaja) cajaSel.value = "";
          if (v.error) {
            P.reemplazar(calculo, h("span.negativo", v.error));
            return;
          }
          P.reemplazar(calculo,
            h("div", h("span", "Forma de pago"), h("strong", v.forma.texto)),
            h("div", h("span", "Al generar"), h("strong", v.pagada ? "Pagada" : v.haberes ? "Pendiente de la departamental" : "Pendiente de pago")),
            h("div", h("span", "Consumido (" + pendiente.cantidad + (pendiente.cantidad === 1 ? " compra" : " compras") + ")"), h("strong.dinero", P.f.pesos(pendiente.total))),
            v.pct ? h("div", h("span", "Descuento " + P.f.pct(v.pct)), h("strong.dinero", "− " + P.f.pesos(pendiente.total - v.total))) : null,
            h("div.fuerte", h("span", "Total a pagar"), h("span.dinero", P.f.pesos(v.total))),
            v.cuotas > 1 ? h("div.fuerte", h("span", v.cuotas + " cuotas de"), h("span.dinero", P.f.pesos(v.cuota))) : null);
        }
        zonaPago.appendChild(h("div.fila-separada", h("h2.seccion-titulo", titulo), P.chip(P.f.pesos(pendiente.total) + " pendientes", "PENDIENTE")));
        zonaPago.appendChild(h("p.texto-3", (usaOrdenes() ? "Órdenes de compra" : "Consumos") + " del " + P.f.fecha(pendiente.desde) + " al " + P.f.fecha(pendiente.hasta) + ". Elegí cómo paga el afiliado."));
        zonaPago.appendChild(h("div.grilla.liquidacion-cierre",
          h("div.columna",
            selectorForma,
            h("div.grilla.grilla-2", P.campo("Descuento (%)", pct), P.campo("Cantidad de cuotas", cuotas)),
            pagada, zonaPagada, P.campo("Observaciones", obs)),
          h("div.columna", calculo,
            P.btn("Generar e imprimir", { tipo: "primario", grande: true, icono: "imprimir", onclick: function (ev) {
              var v = valores();
              if (v.error) { (v.forma ? pct : medios[0]).focus(); P.aviso(v.error, "error"); return; }
              P.ejecutar(ev.currentTarget, function () {
                return P.post("/afiliados/" + id + "/liquidaciones", {
                  forma_pago: v.forma.valor, porcentaje_descuento: v.pct, cuotas: v.cuotas, pagada: v.pagada,
                  recibo: v.pagada ? recibo.value : "", caja_id: v.enCaja && cajaSel.value ? cajaSel.value : null, observaciones: obs.value,
                }).then(function (r) {
                  if (r.encolado) return;
                  P.aviso(r.mensaje, "ok");
                  return P.get("/liquidaciones/" + r.id).then(P.imprimirLiquidacion).then(function () { P.ruta.ir("/afiliados/" + id); });
                });
              }).catch(function () {});
            } }))));
        actualizar();
      }

      // Consumos y liquidaciones
      var vista = "consumos";
      var zonaTabla = h("div", { style: { marginTop: "12px" } });
      c.appendChild(h("div", { style: { marginTop: "22px" } }, P.segmentado([{ valor: "consumos", texto: "Consumos en el predio" }, { valor: "liquidaciones", texto: "Liquidaciones" }, { valor: "limites", texto: "Cambios de límite" }], vista, function (v) { vista = v; pintar(); })));
      c.appendChild(zonaTabla);
      function pintar() {
        var t;
        if (vista === "consumos") t = P.tabla({ listado: "afiliado_consumos", claveEstado: "consumos-" + id, filtrosFijos: { f_afiliado: id }, alClickFila: function (f) { P.verVenta(f.id); } });
        else if (vista === "liquidaciones") t = P.tabla({ listado: "liquidaciones", claveEstado: "liq-" + id, filtrosFijos: { f_afiliado: id }, columnasOcultas: ["afiliado", "dni", "legajo", "departamental"], acciones: accionesLiquidacion });
        else t = P.tabla({ listado: "limites", claveEstado: "lim-" + id, filtrosFijos: { f_afiliado: id }, columnasOcultas: ["afiliado"] });
        P.reemplazar(zonaTabla, t.el);
      }
      pintar();
    });
  }, { admin: true, titulo: "Afiliado" });
})();
