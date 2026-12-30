/* Caja: saldo de apertura (lo declara quien abre la caja, o lo carga quien la gestiona y el
   cajero lo confirma), dinero recibido, ajustes, cierre y movimientos. El cierre es uno solo:
   se cuenta el efectivo, se dice cuánto queda para el próximo turno y lo demás se retira. El
   cajero en Miramar termina su turno sin cerrar la caja ni interrumpir las ventas.
   Administración y Supervisión pueden anular un cierre mal hecho y hacerlo de nuevo: el nuevo
   lleva otro número y el anulado queda como si no se hubiera hecho. Las ventas no se tocan. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  // El cierre de caja registra solo lo que se retira: acá va lo que se saca o se pone aparte.
  var CONCEPTOS_AJUSTE = [
    { valor: "RETIRO_DINERO", texto: "Retiro de dinero", tipo: "EGRESO" },
    { valor: "INGRESO_DINERO", texto: "Ingreso de dinero (cambio, refuerzo)", tipo: "INGRESO" },
    { valor: "OTROS", texto: "Otros", tipo: "INGRESO" },
  ];

  // ------------------------------------------------------------------ saldo de apertura (cajero)
  var aperturaEnPantalla = null;

  // Quien abre la caja declara el cambio con el que arranca (la «planta»). Se pregunta una
  // vez por turno; después queda en el menú, en «Saldo de apertura».
  var cambioInicialEnPantalla = false;
  function claveCambioInicial(puesto) { return "predio.cambio-inicial." + puesto.turno_id; }
  function declararCambioInicial(puesto, r, forzar) {
    if (cambioInicialEnPantalla) return;
    if (!forzar) {
      try { if (sessionStorage.getItem(claveCambioInicial(puesto))) return; } catch (e) { /* sin almacenamiento */ }
    }
    cambioInicialEnPantalla = true;
    var asentado = Number(r.cambio_inicial) || 0;
    var importe = P.dinero({ autofocus: true });
    var nota = P.input({ max: 120, placeholder: "Opcional: quién te lo dio" });
    var guardar = P.btn("Guardar", { tipo: "primario", icono: "check", onclick: function () {
      var n = P.importeDe(importe.value);
      if (!isFinite(n)) { importe.classList.add("invalido"); importe.focus(); P.aviso("Escribí el importe. Si arrancás sin cambio, poné 0.", "error"); return; }
      P.ejecutar(guardar, function () {
        return P.post("/caja/apertura/declarar", { importe: n, observacion: nota.value }).then(function (x) {
          m.cerrar();
          P.aviso(x.mensaje, x.coincide ? "ok" : "info", 9000);
        });
      }).catch(function () {});
    } });
    importe.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); guardar.click(); } });
    var m = P.modal({
      titulo: "¿Con cuánto cambio arrancás?",
      subtitulo: puesto.boca + " · " + puesto.caja,
      alCerrar: function () {
        cambioInicialEnPantalla = false;
        try { sessionStorage.setItem(claveCambioInicial(puesto), "1"); } catch (e) { /* sin almacenamiento */ }
      },
      contenido: h("div.columna",
        P.campo("Efectivo de cambio que hay en la caja", h("div.campo-con-prefijo.campo-grande", h("span", "$"), importe), { requerido: true,
          ayuda: asentado > 0 ? "Contá lo que hay. Del cierre anterior quedaron " + P.f.pesos(asentado) + " en la caja."
            : "Contá el cambio que te dieron o el que ya está en la caja. Si arrancás sin cambio, poné 0." }),
        P.campo("Comentario", nota),
        h("p.texto-3.chico", { style: { margin: 0 } }, "Queda registrado a tu nombre. Si después te dan más cambio, cargalo con «Cargar dinero recibido». Retirar dinero de la caja lo hace Administración o Supervisión.")),
      acciones: [P.btn("Ahora no", { onclick: function () { m.cerrar(); } }), guardar],
    });
  }

  // Dinero que recibe quien atiende la caja durante el turno: sólo suma.
  P.cargarDineroRecibido = function (alTerminar) {
    var puesto = P.puesto();
    if (!puesto || !puesto.caja_id) return;
    var importe = P.dinero({ autofocus: true });
    var detalle = P.input({ max: 250, placeholder: "Ej.: cambio que trajo Administración" });
    var registrar = P.btn("Registrar", { tipo: "primario", icono: "check", onclick: function () {
      var n = P.importeDe(importe.value);
      if (!(n > 0)) { importe.classList.add("invalido"); importe.focus(); return; }
      if (!detalle.value.trim()) { detalle.classList.add("invalido"); detalle.focus(); return; }
      P.ejecutar(registrar, function () {
        return P.post("/caja/ingreso", { importe: n, observaciones: detalle.value }).then(function (x) {
          m.cerrar();
          P.aviso(x.mensaje + (P.puedeGestionarCajas() && x.saldo !== undefined ? ". Efectivo en la caja: " + P.f.pesos(x.saldo) : ""), "ok", 8000);
          if (alTerminar) alTerminar(x);
        });
      }).catch(function () {});
    } });
    var m = P.modal({
      titulo: "Cargar dinero recibido",
      subtitulo: puesto.boca + " · " + puesto.caja,
      contenido: h("div.columna",
        P.campo("Importe que recibiste", h("div.campo-con-prefijo.campo-grande", h("span", "$"), importe), { requerido: true }),
        P.campo("¿De quién o para qué?", detalle, { requerido: true }),
        h("p.texto-3.chico", { style: { margin: 0 } }, "Suma efectivo a tu caja: más cambio o un refuerzo. Para retirar dinero o corregir un importe hace falta Administración o Supervisión.")),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), registrar],
    });
    return m;
  };

  // Después de tomar una caja que otro dejó abierta: con lo contado se cerró ese turno.
  P.relevoHecho = function (relevo) {
    if (relevo.continua) {
      P.aviso("La caja quedó a tu nombre. Las ventas del turno de " + relevo.anterior + " siguen en la misma caja hasta el cierre de Administración.", "ok", 9000);
      return;
    }
    if (relevo.liberado || !relevo.cierre_id) {
      P.aviso("El turno de " + relevo.anterior + " no tenía ventas ni movimientos: la caja quedó a tu nombre.", "ok", 8000);
      setTimeout(function () { P.verificarApertura(false); }, 250);
      return;
    }
    P.get("/caja/cierres/" + relevo.cierre_id).then(function (d) {
      function imprimir() { return P.imprimirCierre(d).catch(P.error); }
      imprimir();
      var m = P.modal({
        titulo: "La caja quedó a tu nombre",
        subtitulo: d.cierre.boca + " · " + d.cierre.caja,
        modalFijo: true,
        contenido: h("div.columna",
          h("div.cierre-importes", importeGrande(relevo.sin_arrastre ? "Se retira de la caja" : "Arrancás con", relevo.contado)),
          P.mensaje("El turno de " + relevo.anterior + " quedó cerrado con lo que contaste (cierre N° " + relevo.cierre_id + "). "
            + (relevo.sin_arrastre ? "Entregá el efectivo y el ticket a Administración o Supervisión. Tu turno empieza en cero." : "Guardá el ticket para Administración o Supervisión. Ya podés vender."), "ok")),
        acciones: [
          P.btn("Reimprimir ticket", { tipo: "suave", icono: "imprimir", onclick: imprimir }),
          P.btn("Empezar", { tipo: "primario", icono: "check", onclick: function () { m.cerrar(); if (relevo.sin_arrastre) P.verificarApertura(false); } }),
        ],
      });
    }).catch(P.error);
  };

  P.verificarApertura = function (forzar) {
    var puesto = P.puesto();
    if (!puesto || !puesto.caja_id) return Promise.resolve();
    return P.get("/caja/estado").then(function (r) {
      var a = r.apertura;
      if (r.continua) {
        if (forzar) P.aviso("La caja sigue abierta desde el turno anterior. Si te dieron más cambio, usá «Cargar dinero recibido».", "info", 8000);
        return;
      }
      if (!a && r.puede_declarar_apertura) { declararCambioInicial(puesto, r, forzar); return; }
      if (!a) {
        var sinCambio = !(Number(r.cambio_inicial) > 0);
        var texto = sinCambio
          ? puesto.caja + " arranca sin cambio. Si lo necesitás, pedile al administrador que cargue el saldo de apertura: puede hacerlo a distancia y te va a aparecer acá para confirmarlo."
          : "El administrador todavía no cargó el saldo de apertura de esta jornada para " + puesto.caja + ". Podés empezar a vender igual.";
        if (forzar) P.modal({ titulo: "Saldo de apertura", contenido: P.mensaje(texto, "aviso") });
        else if (sinCambio) P.aviso(texto, "info", 10000);
        return;
      }
      if (a.verificacion !== "PENDIENTE" && !forzar) return;
      var importe = h("div.total", h("span", "Saldo de apertura"), h("strong", P.f.pesos(a.importe)));
      if (a.verificacion !== "PENDIENTE") {
        P.modal({ titulo: "Saldo de apertura · " + P.f.fecha(a.fecha), subtitulo: puesto.boca + " · " + puesto.caja, contenido: h("div.columna", importe,
          a.verificacion === "CORRECTO" ? P.mensaje("Confirmado por " + (a.verificado_por || "") + " " + P.f.relativo(a.verificado_fecha) + ".", "ok")
            : P.mensaje("Se informó que no coincide. Comunicate con el administrador.", "error")) });
        return;
      }
      // El pedido puede llegar a la vez al entrar a la caja y por el aviso del administrador.
      if (aperturaEnPantalla === a.id) return;
      aperturaEnPantalla = a.id;
      var encontrado = P.dinero({ placeholder: "¿Cuánto encontraste? (opcional)" });
      var nota = P.input({ placeholder: "Comentario (opcional)", max: 200 });
      var zonaNo = h("div.columna", { hidden: true }, P.campo("Efectivo que hay en la caja", h("div.campo-con-prefijo", h("span", "$"), encontrado)), P.campo("Comentario", nota),
        P.mensaje("Comunicate con el administrador antes de empezar a cobrar. Queda registrado que el saldo no coincide.", "aviso"));
      var m = P.modal({
        titulo: "Saldo de apertura de la caja",
        subtitulo: "Contá el efectivo de " + puesto.caja + " y confirmá si coincide con lo que cargó el administrador.",
        modalFijo: true,
        alCerrar: function () { aperturaEnPantalla = null; },
        contenido: h("div.columna", importe, zonaNo),
        acciones: [
          P.btn("No coincide", { tipo: "peligro", onclick: function (ev) {
            if (zonaNo.hidden) { zonaNo.hidden = false; encontrado.focus(); return; }
            var hay = P.leerImporte(encontrado, "");
            if (hay === null) return;
            P.ejecutar(ev.currentTarget, function () {
              return P.post("/caja/apertura/" + a.id + "/verificar", { correcto: false, efectivo_encontrado: hay === "" ? null : hay, observacion: nota.value }).then(function (x) {
                m.cerrar();
                P.modal({ titulo: "Comunicate con el administrador", contenido: P.mensaje(x.mensaje, "error") });
              });
            });
          } }),
          P.btn("Sí, es correcto", { tipo: "ok", icono: "check", onclick: function (ev) {
            P.ejecutar(ev.currentTarget, function () {
              return P.post("/caja/apertura/" + a.id + "/verificar", { correcto: true }).then(function (x) { m.cerrar(); P.aviso(x.mensaje, "ok"); });
            });
          } }),
        ],
      });
    }).catch(P.error);
  };

  // ------------------------------------------------------------------ cierre de caja
  function imprimirVentasRecepcion(filtros, automatico) {
    return P.get("/caja/ventas-recepcion" + P.qs(filtros)).then(function (datos) {
      if (!datos.ventas.length) {
        if (!automatico) P.aviso("No hay ventas de Recepción para este período.", "info");
        return;
      }
      return P.imprimirVentasRecepcion(datos);
    });
  }

  function imprimirVentasDeCierre(d, automatico) {
    if (!d.jornada) return imprimirVentasRecepcion({ cierre_id: d.cierre.id }, automatico);
    return P.get("/caja/cierres/" + d.cierre.id + "/ventas").then(function (datos) {
      return P.imprimirVentasRecepcion(datos);
    });
  }

  // Dos trabajos independientes para poder elegir la impresora de hojas A4
  // después del resumen. Reimprimir uno no vuelve a emitir el otro.
  function imprimirCierreHecho(id) {
    return esperarCierre(id).then(function (d) {
      return P.imprimirCierre(d).then(function () {
        if (d.jornada || d.listado_recepcion) return imprimirVentasDeCierre(d, true);
      });
    }).catch(P.error);
  }

  function ventasRecepcionPorFecha(cajas) {
    var hoy = P.hoy(), primero = hoy.slice(0, 8) + "01";
    var desde = P.input({ tipo: "date", valor: hoy, requerido: true, alCambiar: limpiar });
    var hasta = P.input({ tipo: "date", valor: hoy, requerido: true, alCambiar: limpiar });
    var puesto = P.puesto();
    var inicial = cajas.find(function (c) { return puesto && Number(c.id) === Number(puesto.caja_id); })
      || cajas.find(function (c) { return c.turno; }) || cajas[0];
    var caja = P.select(cajas.map(function (c) { return { valor: c.id, texto: c.boca + " · " + c.nombre }; }),
      inicial && inicial.id, { alCambiar: function () { consultar(false); } });
    var turno = !!inicial;
    var filtros = h("div.columna");
    var resultado = h("div", { "aria-live": "polite", hidden: true });
    var resumen, consulta = 0;
    function limpiar() {
      consulta++;
      resumen = null;
      resultado.hidden = true;
      P.vaciar(resultado);
    }
    function periodo(inicio, fin) {
      desde.value = inicio;
      hasta.value = fin;
      limpiar();
    }
    function consultar(imprimir) {
      // El turno puede haber cambiado mientras el informe estaba abierto.
      if (imprimir && !turno && resumen) return P.imprimirVentasRecepcion(resumen);
      limpiar();
      var actual = consulta;
      var parametros = turno ? { caja_id: caja.value || inicial.id } : { desde: desde.value, hasta: hasta.value };
      resultado.hidden = false;
      P.reemplazar(resultado, P.cargando("Consultando ventas…"));
      return P.get("/caja/ventas-recepcion" + P.qs(parametros)).then(function (datos) {
        if (actual !== consulta) return;
        if (!datos.ventas.length) {
          P.reemplazar(resultado, turno ? h("div.resumen-cuentas",
            h("div.texto-3.chico", P.periodoVentasRecepcion(datos)),
            filaImporte("Total de ventas", 0, "fuerte"),
            P.mensaje("No hay ventas pendientes de cierre.", "info"))
            : P.mensaje("No hay ventas de Recepción en esas fechas.", "info"));
          return;
        }
        resumen = datos;
        var r = turno ? null : P.importesVentasRecepcion(datos.por_forma);
        P.reemplazar(resultado, h("div.resumen-cuentas",
          h("div.texto-3.chico", P.periodoVentasRecepcion(datos)),
          datos.por_forma.map(function (p) { return filaImporte(P.FORMAS[p.forma] || p.forma, p.total); }),
          r ? [h("strong", "Resumen por grupo"), filaImporte("Efectivo", r.efectivo),
            filaImporte("Pago electrónico", r.electronico), filaImporte("Otros", r.otros)] : null,
          h("hr.cierre-separador"),
          filaImporte("Total de ventas", datos.total, "fuerte"),
          h("div.texto-3.chico", "Confirmadas: " + datos.confirmadas + " · Anuladas: " + (datos.ventas.length - datos.confirmadas))));
        if (imprimir) return P.imprimirVentasRecepcion(datos);
      }, function (error) {
        if (actual === consulta) P.reemplazar(resultado, P.mensaje(error.message, "error"));
      });
    }
    function accion(imprimir) {
      return function (ev) {
        P.ejecutar(ev.currentTarget, function () { return consultar(imprimir); }).catch(function () {});
      };
    }
    var historial = h("div.columna",
      h("div.texto-3.chico", "Incluye todos los turnos de las cajas de Recepción en las fechas elegidas."),
      h("div.fila",
        P.btn("Hoy", { tipo: "suave", chico: true, onclick: function () { periodo(hoy, hoy); } }),
        P.btn("Este mes", { tipo: "suave", chico: true, onclick: function () {
          var siguiente = P.sumarDias(primero, 31).slice(0, 8) + "01";
          periodo(primero, P.sumarDias(siguiente, -1));
        } }),
        P.btn("Mes anterior", { tipo: "suave", chico: true, onclick: function () {
          var ultimo = P.sumarDias(primero, -1);
          periodo(ultimo.slice(0, 8) + "01", ultimo);
        } }),
        P.botonLimpiarFiltros(function () { periodo(hoy, hoy); })),
      h("div.grilla.grilla-2", P.campo("Desde", desde), P.campo("Hasta", hasta)));
    function mostrar(vista) {
      turno = vista === "turno";
      P.reemplazar(filtros, turno ? P.campo("Caja", caja, { ayuda: "Sólo las ventas pendientes de cierre. El cambio inicial se registra aparte." }) : historial);
      if (turno) consultar(false);
      else limpiar();
    }
    var vista = turno ? P.segmentado([{ valor: "turno", texto: "Turno actual" }, { valor: "historial", texto: "Historial por fecha" }], "turno", mostrar) : null;
    var m = P.modal({
      titulo: "Ventas de Recepción",
      subtitulo: "Consultá las ventas sin cerrar la caja ni modificar saldos. Las anuladas quedan fuera del total.",
      alCerrar: limpiar,
      contenido: h("div.columna", vista, filtros, resultado),
      acciones: [
        P.btn("Cerrar", { onclick: function () { m.cerrar(); } }),
        P.btn("Imprimir listado", { icono: "imprimir", onclick: accion(true) }),
        P.btn("Ver resumen", { tipo: "primario", onclick: accion(false) }),
      ],
    });
    mostrar(turno ? "turno" : "historial");
  }

  // El efectivo esperado se separa en dos: el cambio (saldo inicial y lo que se agregó
  // durante la jornada) y lo cobrado (ventas y demás cobros en efectivo).
  function filaImporte(texto, importe, clase) {
    var n = Number(importe) || 0;
    return h("div" + (clase ? "." + clase : ""), h("span", texto), h("strong.dinero", (n < 0 ? "− " : "") + P.f.pesos(Math.abs(n))));
  }

  // Un importe para poner en un campo, como lo escribe la gente: 30.000 o 30.000,50.
  function aEntrada(n) { return P.f.pesos(P.redondear(n)).replace(/[^\d.,-]/g, "").replace(/,00$/, ""); }

  P.resumenEfectivoCierre = function (ef) {
    if (!ef) return null;
    return h("div.cierre-efectivo",
      h("div.cierre-grupo",
        filaImporte("Efectivo de cambio", ef.cambio, "cierre-grupo-titulo"),
        filaImporte("Saldo inicial", ef.saldo_inicial),
        filaImporte("Agregados durante la jornada", ef.agregados)),
      h("div.cierre-grupo",
        filaImporte("Efectivo de ventas y cobros", ef.cobros, "cierre-grupo-titulo"),
        filaImporte("Ventas en efectivo", ef.ventas),
        Number(ef.anulaciones) ? filaImporte("Anulaciones de ventas", -ef.anulaciones) : null,
        Number(ef.otros_cobros) ? filaImporte("Otros cobros y devoluciones", ef.otros_cobros) : null),
      Number(ef.retiros) ? h("div.cierre-grupo", filaImporte("Retiros durante la jornada", -ef.retiros)) : null);
  };

  function resumenVentas(s, ventasPorForma, control, jornada) {
    if (control && jornada) {
      var d = P.desgloseCierre(jornada.ventas_por_forma);
      function medio(p, incluido) {
        var nombre = (P.FORMAS[p.forma] || p.forma) + (p.cantidad ? " (" + p.cantidad + ")" : "");
        return filaImporte(incluido ? "Incluye " + nombre : nombre, p.total, incluido ? "texto-3.chico" : "");
      }
      return [
        h("hr.cierre-separador"),
        filaImporte("Total vendido (" + jornada.ventas_cantidad + ")", jornada.ventas_total, "fuerte"),
        jornada.cierres.length > (s.id ? 1 : 0) ? h("p.texto-3.chico", "Ventas de la jornada. Incluye los cierres N° " + jornada.cierres.join(", ") + ". El arqueo corresponde solo a este cierre.") : null,
        jornada.completo ? [
          filaImporte("Efectivo de ventas", d.grupos.efectivo),
          filaImporte("Pago electrónico", d.grupos.electronico),
          d.electronicos.map(function (p) { return medio(p, true); }),
          d.otros.map(function (p) { return medio(p, false); }),
        ] : P.mensaje("El cierre anterior no guardó el desglose completo. Consultá el informe para ver los tickets.", "aviso"),
        s.ventas_anuladas ? h("div.texto-3.chico", h("span", "Ventas anuladas"), h("span", String(s.ventas_anuladas))) : null,
      ];
    }
    var medios = (ventasPorForma || []).filter(function (v) { return control || (v.forma_pago !== "EFECTIVO" && v.forma_pago !== "MIXTO"); });
    return [
      control ? h("hr.cierre-separador") : null,
      h("div", h("span", "Ventas confirmadas"), h("strong", s.ventas_cantidad + (control ? " · " + P.f.pesos(s.ventas_total) : ""))),
      !control ? h("strong", medios.length ? "Cobros por otros medios" : "Sin cobros por otros medios") : null,
      medios.map(function (v) { return h("div.texto-3.chico", h("span", (P.FORMAS[v.forma_pago] || v.forma_pago) + " (" + v.cantidad + ")"), h("span.dinero", P.f.pesos(v.total))); }),
      s.ventas_anuladas ? h("div.texto-3.chico", h("span", "Ventas anuladas"), h("span", String(s.ventas_anuladas))) : null,
    ];
  }

  // Muestra la diferencia entre lo contado y lo esperado.
  function pintarDiferencia(el, contado, esperado, prefijo) {
    P.vaciar(el);
    el.className = "";
    if (isNaN(contado)) return;
    var d = P.redondear(contado - esperado);
    el.className = "vuelto vuelto-chico" + (d < 0 ? " falta" : "");
    var texto = d === 0 ? "Sin diferencia" : d > 0 ? "Sobrante" : "Faltante";
    el.appendChild(h("span", prefijo ? prefijo + ": " + texto.toLowerCase() : texto));
    el.appendChild(h("strong", P.f.pesos(Math.abs(d))));
  }

  function liberarPuesto(cajaId) {
    if (P.puesto() && Number(P.puesto().caja_id) === Number(cajaId)) {
      P.estado.sesion.puesto = null;
      P.repintarMarco();
      P.ruta.ir(P.puedeGestionarCajas() ? "/caja" : "/puesto");
    }
  }

  function importeGrande(texto, importe) {
    return h("div.cierre-importe", h("span", texto), h("strong.dinero", P.f.pesos(importe)));
  }

  // Lo contado se divide en lo que queda para el próximo turno y lo que se retira.
  // o.esperado: lo que tendría que haber (null cuando se cuenta a ciegas). o.cambio: el
  // cambio del turno, para dejarlo con un toque. o.fija: la caja ya siguió con ese importe.
  function camposCierre(o) {
    var contado = P.dinero({ placeholder: "Contá el efectivo", autofocus: true });
    var queda = P.dinero({ valor: aEntrada(o.queda || 0), placeholder: "0" });
    var diferencia = h("div");
    var retiro = h("div", { "aria-live": "polite" });
    function calcular() {
      contado.classList.remove("invalido");
      queda.classList.remove("invalido");
      var c = P.importeDe(contado.value), q = queda.value.trim() ? P.importeDe(queda.value) : 0;
      if (o.esperado != null) pintarDiferencia(diferencia, c, o.esperado);
      P.vaciar(retiro);
      retiro.className = "";
      if (o.sigueTodo || isNaN(c) || isNaN(q) || q > c) return;
      retiro.className = "vuelto vuelto-chico vuelto-retiro";
      retiro.appendChild(h("span", "Se retira de la caja"));
      retiro.appendChild(h("strong", P.f.pesos(c - q)));
    }
    contado.addEventListener("input", calcular);
    queda.addEventListener("input", calcular);
    var cambio = Number(o.cambio) || 0;
    return {
      el: h("div.columna",
        P.campo(o.etiqueta || "Efectivo contado", h("div.campo-con-prefijo.campo-grande", h("span", "$"), contado),
          { requerido: true, ayuda: o.ayuda || "Contá todos los billetes y monedas de la caja, con el cambio incluido." }),
        diferencia,
        o.sigueTodo ? null : o.fija ? P.mensaje(o.fija, "info") : P.campo("Queda en la caja para el próximo turno",
          h("div.campo-con-prefijo.campo-grande", h("span", "$"), queda), { ayuda: "Lo demás se retira. Si no dejás nada, poné 0." }),
        !o.sigueTodo && !o.fija && cambio > 0 ? h("div", P.btn("Dejar el cambio en la caja (" + P.f.pesos(cambio) + ")", { tipo: "suave", chico: true, icono: "efectivo", onclick: function () {
          queda.value = aEntrada(cambio); calcular();
        } })) : null,
        retiro),
      // Lo que se va a guardar, o null si falta algo o no se entiende (queda marcado).
      leer: function () {
        var c = P.leerImporte(contado);
        if (c === null) return null;
        var q = o.sigueTodo ? c : P.leerImporte(queda, 0);
        if (q === null) return null;
        if (q > c) {
          (o.fija ? contado : queda).classList.add("invalido");
          (o.fija ? contado : queda).focus();
          P.aviso(o.fija ? "Tiene que ser al menos lo que quedó en la caja: " + P.f.pesos(q) + "." : "Lo que queda en la caja no puede ser más que lo contado.", "error");
          return null;
        }
        return { contado: c, queda: q, retiro: P.redondear(c - q), diferencia: o.esperado == null ? null : P.redondear(c - o.esperado) };
      },
    };
  }

  // El cierre es definitivo: antes de guardarlo se repasan los importes. A quien gestiona la
  // caja se le pregunta sólo si hay una diferencia. Devuelve si hay que seguir.
  function repasarImportes(x, control) {
    if (control && !x.diferencia) return Promise.resolve(true);
    return P.confirmar(h("div.columna",
      h("div.resumen-cuentas.cierre-resumen",
        filaImporte("Efectivo contado", x.contado, "fuerte"),
        filaImporte("Queda en la caja", x.queda),
        filaImporte("Se retira", x.retiro)),
      h("p", { style: { margin: 0 } }, control
        ? "Hay " + (x.diferencia > 0 ? "un sobrante" : "un faltante") + " de " + P.f.pesos(Math.abs(x.diferencia)) + " respecto de lo que espera el sistema."
        : "El cierre es definitivo. Si después ves que algo quedó mal, avisale a Administración o a Supervisión: pueden anularlo y hacerlo de nuevo.")), {
      titulo: control ? "¿Cerrar con esta diferencia?" : "¿Están bien los importes?",
      cancelar: "Volver a contar", aceptar: "Sí, cerrar la caja",
    });
  }

  function cajaCerrada(d) {
    var c = d.cierre;
    var m = P.modal({
      titulo: "Caja cerrada",
      subtitulo: "Cierre N° " + c.id + " · " + c.boca + " · " + c.caja,
      modalFijo: true,
      contenido: h("div.columna",
        h("div.cierre-importes",
          importeGrande("Se retira de la caja", c.retiro),
          importeGrande("Queda para el próximo turno", c.queda_en_caja)),
        P.mensaje(Number(c.retiro) > 0
          ? "Entregá lo que se retira a Administración o Supervisión, junto con el ticket. La caja quedó libre para quien sigue."
          : "Entregá el ticket a Administración o Supervisión. La caja quedó libre para quien sigue.", "ok")),
      acciones: [
        P.btn("Reimprimir ticket", { tipo: "suave", icono: "imprimir", onclick: function () { P.imprimirCierre(d).catch(P.error); } }),
        P.btn("Elegir otra caja", { tipo: "secundario", onclick: function () { m.cerrar(); P.ruta.ir("/puesto"); } }),
        P.btn("Cerrar sesión", { tipo: "primario", icono: "salir", onclick: function () { m.cerrar(); if (P.salir) P.salir(); } }),
      ],
    });
  }

  // Cierre de caja. Si Administración activó el conteo de stock al cerrar, el cajero
  // primero cuenta (a ciegas) los productos que pide el sistema y después el efectivo.
  P.cerrarCaja = function (cajaId, alTerminar, pendienteId) {
    if (P.puedeGestionarCajas()) return abrirCierre(cajaId, alTerminar, pendienteId);
    return P.get("/caja/cierre/previa" + P.qs({ caja_id: cajaId })).then(function (r) {
      if (r.puede_terminar_turno) {
        return P.confirmar("La caja queda abierta. Las ventas y el efectivo se mantienen hasta que Administración o Supervisión haga el cierre.", {
          titulo: "¿Terminar tu turno en " + r.caja.nombre + "?", aceptar: "Terminar turno", cancelar: "Seguir atendiendo",
        }).then(function (si) {
          if (!si) return;
          return P.conteoDeCierre(cajaId).then(function (seguir) {
            if (!seguir) return;
            return P.post("/caja/fin-turno", { caja_id: cajaId, turno_id: r.turno.id, revision: r.revision,
              ultimo_cierre_id: r.resumen.ultimo_cierre ? r.resumen.ultimo_cierre.id : null }).then(function (hecho) {
              liberarPuesto(cajaId);
              P.aviso(hecho.mensaje, "ok", 8000);
            });
          });
        });
      }
      if (!r.puede_cerrar) { P.aviso("La caja se cierra desde el turno de quien la atiende.", "info"); return; }
      return P.conteoDeCierre(cajaId).then(function (seguir) { if (seguir) return abrirCierre(cajaId, alTerminar, pendienteId); });
    }).catch(P.error);
  };

  function abrirCierre(cajaId, alTerminar, pendienteId) {
    var control = P.puedeGestionarCajas();
    return P.get("/caja/cierre/previa" + P.qs({ caja_id: cajaId })).then(function (r) {
      if (!r.puede_cerrar) { P.aviso("La caja se cierra desde el turno de quien la atiende.", "info"); return; }
      if (pendienteId && Number(r.por_rehacer && r.por_rehacer.id) !== Number(pendienteId)) {
        P.aviso("El cierre N° " + pendienteId + " ya no está pendiente. Revisá los cierres de caja antes de seguir.", "info", 9000);
        if (alTerminar) alTerminar();
        return;
      }
      var s = r.resumen;
      var campos = camposCierre({ esperado: control ? s.saldo_esperado : null, cambio: r.cambio,
        fija: r.sin_arrastre ? "Retirá todo el efectivo, incluido el cambio. La diferencia queda en este cierre. La próxima caja arranca en cero y puede declarar su propio cambio." : null });
      var obs = P.input({ max: 250, placeholder: "Opcional" });
      var corte = { caja_id: r.caja.id, revision: r.revision, turno_id: r.turno ? r.turno.id : null, ultimo_cierre_id: s.ultimo_cierre ? s.ultimo_cierre.id : null };
      if (r.por_rehacer) corte.por_rehacer_id = r.por_rehacer.id;
      function guardar(boton, x) {
        P.ejecutar(boton, function () {
          return P.post("/caja/cierre", Object.assign({ efectivo_contado: x.contado, queda_en_caja: x.queda, observaciones: obs.value }, corte)).then(function (hecho) {
            m.cerrar();
            if (hecho.encolado) return;
            liberarPuesto(r.caja.id);
            if (alTerminar) alTerminar(hecho);
            if (control) {
              if (anulado) mostrarRehecho(anulado.id, hecho.id);
              else P.aviso(hecho.mensaje, hecho.diferencia === 0 ? "ok" : "error", 8000);
              imprimirCierreHecho(hecho.id);
              return;
            }
            return P.get("/caja/cierres/" + hecho.id).then(function (d) {
              cajaCerrada(d);
              P.imprimirCierre(d).catch(P.error);
            });
          });
        }).catch(function () {});
      }
      function confirmar(ev) {
        var boton = ev.currentTarget;
        var x = campos.leer();
        if (x) repasarImportes(x, control).then(function (si) { if (si) guardar(boton, x); });
      }

      // La caja había quedado abierta después de anular un cierre: este es el que lo reemplaza.
      var anulado = r.por_rehacer;
      var m = P.modal({
        titulo: (anulado ? "Hacer de nuevo el cierre N° " + anulado.id : r.sin_arrastre ? "Cierre definitivo" : "Cerrar caja") + " · " + r.caja.nombre,
        subtitulo: s.ultimo_cierre ? "Desde el cierre N° " + s.ultimo_cierre.id + " (" + P.f.fechaHora(s.ultimo_cierre.fecha) + ")" : "Primer cierre de esta caja",
        ancho: "ancha",
        contenido: h("div.columna",
          anulado ? P.mensaje("El cierre N° " + anulado.id + " está anulado y este lo reemplaza, con otro número. Las ventas ya están cargadas: sólo falta contar el efectivo y cerrar.", "info") : null,
          h("div.grilla.grilla-2",
            h("div.resumen-cuentas.cierre-resumen",
              control ? P.resumenEfectivoCierre(s.efectivo) : null,
              control ? h("div.fuerte", h("span", "Efectivo esperado en la caja"), h("span.dinero", P.f.pesos(s.saldo_esperado))) : null,
              resumenVentas(s, s.ventas_por_forma, control, r.jornada)),
            h("div.columna", campos.el, P.campo("Observaciones", obs)))),
        acciones: [
          P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
          P.btn("Cerrar la caja e imprimir", { tipo: "primario", icono: "candado", onclick: confirmar }),
        ],
      });
    }).catch(P.error);
  }

  // Quien anula un cierre tiene que decir por qué: queda escrito en los dos.
  function campoMotivo(ejemplo) {
    var motivo = P.input({ max: 250, placeholder: ejemplo });
    motivo.addEventListener("input", function () { motivo.classList.remove("invalido"); });
    return {
      el: P.campo("¿Por qué lo anulás?", motivo, { requerido: true }),
      leer: function () {
        if (motivo.value.trim()) return motivo.value;
        motivo.classList.add("invalido");
        motivo.focus();
        P.aviso("Escribí por qué lo anulás.", "error");
        return null;
      },
    };
  }

  function recibidoTemporal(ci) {
    return P.redondear((Number(ci.recibido_ventas) || 0) + (Number(ci.recibido_cambio) || 0));
  }

  // Hace de nuevo un cierre que quedó mal, en la misma pantalla con la que se cierra la caja y
  // con las ventas de ese turno. El anterior queda anulado y el nuevo lleva otro número.
  function rehacerCierre(d, alTerminar) {
    var ci = d.cierre, puede = d.anulacion;
    var anterior = ci.tipo === "TEMPORAL"
      ? (ci.efectivo_contado != null ? "Se declararon " + P.f.pesos(ci.efectivo_contado) + ". " : "") + "Administración recibió " + P.f.pesos(recibidoTemporal(ci)) + "."
      : "El N° " + ci.id + " decía " + P.f.pesos(ci.efectivo_contado) + ".";
    var quedo = Number(ci.queda_en_caja) || 0;
    var campos = camposCierre({
      ayuda: (puede.sigue_todo ? "Todo lo que había al tomar la caja" : "Todo lo que había en la caja al cerrarla, con el cambio incluido") + ". " + anterior,
      esperado: Number(ci.saldo_esperado) || 0, queda: quedo, cambio: d.efectivo && !puede.queda_fija ? d.efectivo.cambio : 0, sigueTodo: puede.sigue_todo,
      fija: puede.sin_arrastre ? "Se retira todo. La diferencia queda en este cierre y la caja siguiente conserva su propio cambio inicial."
        : puede.queda_fija ? "La caja siguió trabajando. Se mantienen los " + P.f.pesos(quedo) + " que quedaron al cerrar ese turno." : null,
    });
    var motivo = campoMotivo("Ej.: se contó mal el efectivo");
    function guardar(boton, x, porque) {
      P.ejecutar(boton, function () {
        return P.post("/caja/cierres/" + ci.id + "/anular", {
          modo: "CONTAR", motivo: porque, revision: puede.revision, efectivo_contado: x.contado, queda_en_caja: x.queda,
        }).then(function (r) {
          m.cerrar();
          if (alTerminar) alTerminar(r);
          if (r.encolado) return;
          // Hasta que el camping se actualice, corrige el mismo cierre en vez de hacer otro.
          if (Number(r.id) === Number(ci.id)) P.aviso(r.mensaje, "ok", 9000);
          else mostrarRehecho(ci.id, r.id);
          imprimirCierreHecho(r.id);
        });
      }).catch(function () {});
    }
    var m = P.modal({
      titulo: "Hacer de nuevo el cierre N° " + ci.id,
      subtitulo: ci.boca + " · " + ci.caja + " · " + P.f.fechaHora(ci.fecha) + (ci.turno_usuario_nombre ? " · turno de " + ci.turno_usuario_nombre : ""),
      ancho: "ancha",
      modalFijo: true,
      contenido: h("div.columna",
        P.mensaje("Las ventas ya quedaron hechas: no hay que cargarlas otra vez. Escribí el efectivo como corresponde y cerrá. El cierre N° " + ci.id
          + " queda anulado, como si no se hubiera hecho, y en su lugar vale el nuevo, con otro número.", "info"),
        h("div.grilla.grilla-2",
          h("div.resumen-cuentas.cierre-resumen",
            P.resumenEfectivoCierre(d.efectivo),
            h("div.fuerte", h("span", "Efectivo esperado en la caja"), h("span.dinero", P.f.pesos(ci.saldo_esperado))),
            resumenVentas(ci, d.ventas_por_forma, true, d.jornada)),
          h("div.columna", campos.el, motivo.el))),
      acciones: [
        P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
        P.btn("Cerrar de nuevo e imprimir", { tipo: "primario", icono: "candado", onclick: function (ev) {
          var boton = ev.currentTarget;
          var x = campos.leer();
          var porque = x && motivo.leer();
          if (porque) repasarImportes(x, true).then(function (si) { if (si) guardar(boton, x, porque); });
        } }),
      ],
    });
    return m;
  }

  // Qué cierre vale ahora y qué pasó con el anulado.
  function mostrarRehecho(anulado, id) {
    esperarCierre(id).then(function (d) {
      var c = d.cierre;
      var m = P.modal({
        titulo: "Listo: ahora vale el cierre N° " + c.id,
        subtitulo: c.boca + " · " + c.caja,
        contenido: h("div.columna",
          h("div.cierre-importes",
            Number(c.retiro) || c.autorizacion !== "RELEVO" ? importeGrande("Se retira de la caja", c.retiro) : null,
            importeGrande("Queda en la caja", c.queda_en_caja)),
          P.mensaje("El N° " + anulado + " quedó anulado y ya no aparece en las listas: es como si no se hubiera hecho. Las ventas ya están hechas: no hay que cargar nada más.", "ok")),
        acciones: [
          P.btn("Reimprimir ticket", { tipo: "suave", icono: "imprimir", onclick: function () { P.imprimirCierre(d).catch(P.error); } }),
          P.btn("Listo", { tipo: "primario", icono: "check", onclick: function () { m.cerrar(); } }),
        ],
      });
    }).catch(P.error);
  }

  // La caja vuelve a estar como antes de cerrarla, para cobrar algo que faltaba o anular una
  // venta. Si lo que está mal es el efectivo alcanza con hacer de nuevo el cierre.
  function reabrirCaja(d, alTerminar) {
    var ci = d.cierre;
    var motivo = campoMotivo("Ej.: falta anular una venta");
    var m = P.modal({
      titulo: "Volver a abrir la caja",
      subtitulo: ci.boca + " · " + ci.caja,
      contenido: h("div.columna",
        h("p", { style: { margin: 0 } }, "El cierre N° " + ci.id + " queda anulado y la caja vuelve a estar como antes de cerrarla: con sus ventas, su efectivo"
          + (ci.turno_usuario_nombre ? " y el turno de " + ci.turno_usuario_nombre : "") + "."),
        P.mensaje("Cuando termines, hay que cerrar la caja otra vez. Si lo que quedó mal es sólo el efectivo, no hace falta abrirla: usá «Anular y hacer de nuevo».", "aviso"),
        motivo.el),
      acciones: [
        P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
        P.btn("Volver a abrir", { tipo: "primario", icono: "refrescar", onclick: function (ev) {
          var porque = motivo.leer();
          if (!porque) return;
          P.ejecutar(ev.currentTarget, function () {
            return P.post("/caja/cierres/" + ci.id + "/anular", { modo: "REABRIR", motivo: porque, revision: d.anulacion.revision }).then(function (r) {
              m.cerrar();
              if (alTerminar) alTerminar(r);
              if (r.encolado) return;
              return esperarCierre(ci.id, function (c) { return c.estado === "ANULADO"; }).then(function () { cajaReabierta(ci, alTerminar); });
            });
          }).catch(function () {});
        } }),
      ],
    });
    return m;
  }

  // A distancia, el cambio se aplica en el camping y la copia que se consulta puede llegar unos
  // segundos después. Espera un momento a que esté antes de seguir con ese cierre.
  function esperarCierre(id, listo) {
    var intentos = P.modo === "remoto" ? 12 : 1;
    function otraVez() { return new Promise(function (ok) { setTimeout(ok, 1000); }).then(mirar); }
    function mirar() {
      return P.get("/caja/cierres/" + id).then(function (d) {
        return !listo || listo(d.cierre) || --intentos <= 0 ? d : otraVez();
      }, function (e) {
        if (e.status !== 404 || --intentos <= 0) throw e;
        return otraVez();
      });
    }
    return mirar();
  }

  function cajaReabierta(ci, alTerminar) {
    var m = P.modal({
      titulo: "La caja volvió a abrirse",
      subtitulo: ci.boca + " · " + ci.caja,
      contenido: h("div.columna",
        h("p", { style: { margin: 0 } }, "El cierre N° " + ci.id + " quedó anulado y sus ventas siguen en la caja. " + (ci.turno_usuario_nombre
          ? "Si falta cobrar algo o anular una venta, " + ci.turno_usuario_nombre + " puede volver a entrar y seguir en su turno."
          : "Podés hacer lo que falte.")),
        P.mensaje("Falta hacer el cierre de nuevo. Podés hacerlo ahora o más tarde, con el botón «Hacer de nuevo el cierre» que aparece en la caja.", "aviso")),
      acciones: [
        P.btn("Más tarde", { onclick: function () { m.cerrar(); } }),
        P.btn("Hacer de nuevo el cierre", { tipo: "primario", icono: "candado", onclick: function () { m.cerrar(); P.cerrarCaja(ci.caja_id, alTerminar, ci.id); } }),
      ],
    });
  }

  // Completa un cierre temporal de los que se hacían antes: falta anotar el efectivo recibido.
  P.recibirTemporal = function (c, alTerminar) {
    // Si alguien había tomado la caja sin contar, se compara con lo que esperaba el sistema.
    var relevo = c.autorizacion === "RELEVO";
    var declarado = P.redondear((Number(c.efectivo_ventas) || 0) + (Number(c.efectivo_cambio) || 0));
    var recibido = P.dinero({ placeholder: "Contá el efectivo", autofocus: true });
    var diferencia = h("div");
    var obs = P.input({ max: 250, placeholder: "Opcional" });
    function calcular() { pintarDiferencia(diferencia, P.importeDe(recibido.value), declarado); }
    recibido.addEventListener("input", calcular);
    var m = P.modal({
      titulo: "Completar el cierre N° " + c.id,
      subtitulo: c.boca + " · " + c.caja + " · " + (relevo ? "turno de " + (c.turno_usuario_nombre || "otro usuario") : c.usuario_nombre) + " · " + P.f.fechaHora(c.fecha),
      ancho: "ancha",
      contenido: h("div.grilla.grilla-2",
        h("div.resumen-cuentas.cierre-resumen",
          P.resumenEfectivoCierre(c.efectivo),
          h("div.fuerte", h("span", "Efectivo esperado"), h("span.dinero", P.f.pesos(c.saldo_esperado))),
          relevo ? null : filaImporte("Declaró al cerrar", declarado),
          c.observaciones ? h("p.texto-3.chico", { style: { margin: 0 } }, "Observaciones: " + c.observaciones) : null),
        h("div.columna",
          P.campo("Efectivo recibido", h("div.campo-con-prefijo.campo-grande", h("span", "$"), recibido), { requerido: true,
            ayuda: relevo ? "Nadie lo contó al tomar la caja. El sistema esperaba " + P.f.pesos(declarado) + "." : "El total que te entregaron de ese turno." }),
          diferencia,
          h("div", P.btn("Recibí " + P.f.pesos(declarado), { tipo: "suave", chico: true, icono: "check", onclick: function () { recibido.value = aEntrada(declarado); calcular(); } })),
          P.campo("Observaciones", obs))),
      acciones: [
        P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
        P.btn("Completar e imprimir", { tipo: "primario", icono: "check", onclick: function (ev) {
          var n = P.leerImporte(recibido);
          if (n === null) return;
          P.ejecutar(ev.currentTarget, function () {
            return P.post("/caja/cierres/" + c.id + "/definitivo", { recibido_ventas: n, recibido_cambio: 0, observaciones: obs.value }).then(function (x) {
              m.cerrar();
              if (alTerminar) alTerminar(x);
              if (x.encolado) return;
              P.aviso(x.mensaje, x.diferencia_recepcion === 0 ? "ok" : "error", 8000);
              imprimirCierreHecho(c.id);
            });
          }).catch(function () {});
        } }),
      ],
    });
    return m;
  };

  // Los cierres temporales ya no se hacen. Los que quedaron pendientes se completan acá.
  function seccionTemporales(temporales, alTerminar) {
    if (!temporales.length) return null;
    return h("section.hoja.hoja-cuerpo.cierres-temporales",
      h("div.fila-separada",
        h("div", h("h2.seccion-titulo", "Cierres anteriores por completar"),
          h("p.texto-3.chico", { style: { margin: "2px 0 0" } }, "Se hicieron como cierre temporal, antes de que el cierre fuera uno solo. Anotá el efectivo que recibiste de cada uno.")),
        P.chip(temporales.length + (temporales.length === 1 ? " pendiente" : " pendientes"), "PENDIENTE")),
      h("ul.lista-simple", temporales.map(function (c) {
        var relevo = c.autorizacion === "RELEVO";
        return h("li",
          h("div",
            h("strong", "N° " + c.id + " · " + c.boca + " · " + c.caja),
            h("div.texto-3.chico", (relevo ? "Turno de " + (c.turno_usuario_nombre || "otro usuario") : c.usuario_nombre) + " · " + P.f.fechaHora(c.fecha))),
          h("div.cierre-temporal-montos",
            h("span.texto-3.chico", relevo ? "Sin contar" : "Declarado"), h("strong.dinero", P.f.pesos((Number(c.efectivo_ventas) || 0) + (Number(c.efectivo_cambio) || 0)))),
          h("div.fila.cierre-temporal-acciones",
            P.btn("Completar", { tipo: "primario", chico: true, icono: "check", onclick: function () { P.recibirTemporal(c, alTerminar); } })));
      })));
  }

  // Cada movimiento dice en qué cierre entró: por eso todos los de un turno llevan el mismo número.
  function tablaMovimientos(refrescar, opciones) {
    function abrir(f) { if (f.cierre_id) P.verCierre(f.cierre_id, refrescar, f.id); }
    return P.tabla(Object.assign({
      listado: "caja", sinEtiquetaBuscar: true, placeholderBuscar: "Movimiento #46, ticket 123, usuario o recibo…",
      alClickFila: abrir,
      celdas: {
        cierre_id: function (v, f) {
          if (!v) return h("span.texto-3", "Sin cerrar");
          return P.btn("N° " + v + (f.cierre_anulado ? " · Anulado" : ""), {
            tipo: "texto", chico: true, titulo: "Ver el cierre del movimiento N° " + f.id, onclick: function () { abrir(f); },
          });
        },
        concepto: function (v, f, col) {
          if (v === "VENTA" && f.venta_id) return "Venta en efectivo N° " + (f.numero_ticket || f.venta_id);
          if (v === "ANULACION_VENTA" && f.venta_id) return "Anulación de venta N° " + (f.numero_ticket || f.venta_id);
          // En las versiones que corregían sobre el mismo número, distinguir los dos
          // ajustes de una anulación de venta y del retiro original.
          if (f.cierre_id && (v === "OTROS" || v === "CIERRE_CAJA" || v === "CIERRE_TEMPORAL")) {
            var generado = /^(Corrección de lo contado|Corrección del retiro|Retiro de la recaudación|Anulación del cierre|Sobrante en el cierre|Faltante en el cierre)(?: · cierre)?(?: temporal)? N° (\d+)$/.exec(f.observaciones || "");
            if (generado && Number(generado[2]) === Number(f.cierre_id)) return generado[1];
          }
          return P.formatoCelda(col, v);
        },
      },
    }, opciones));
  }
  var CELDAS_CIERRES = {
    estado: function (v, f, col) { return v === "REHECHO" && f.reemplaza ? P.chip("Hecho de nuevo · reemplaza al N° " + f.reemplaza, v) : P.formatoCelda(col, v); },
    efectivo_contado: function (v, f, col) {
      if (f.recibido == null || v == null || Number(f.recibido) === Number(v)) return P.formatoCelda(col, v);
      return h("div", h("div.dinero", "Declarado " + P.f.pesos(v)), h("div.texto-3.chico", "Recibido " + P.f.pesos(f.recibido)));
    },
  };

  // El mismo detalle se abre desde el puesto o desde el panel, sin cambiar de turno.
  function detalleCaja(c, cajaId, desdePanel) {
    var rutaEstado = "/caja/estado" + P.qs({ caja_id: cajaId });
    var control = P.puedeGestionarCajas();
    var cifras = h(control ? "div.grilla.grilla-4" : "div.grilla.grilla-2");
    var porRehacer = h("div", { "aria-live": "polite" });
    var pendienteId;
    var cerrar = P.btn("Cerrar caja", { tipo: "primario", icono: "candado", onclick: function () { P.cerrarCaja(cajaId, refrescar, pendienteId); } });
    var tabla;
    function refrescar() {
      P.get(rutaEstado).then(mostrarCifras).catch(P.error);
      tabla.recargar();
    }
    function mostrarCifras(r) {
      var a = r.apertura;
      P.reemplazar(cifras,
        control ? P.cifra("Efectivo en la caja", P.f.pesos(r.resumen.saldo_esperado)) : null,
        P.cifra("Ventas desde el último cierre", P.f.entero(r.resumen.ventas_cantidad)),
        !control ? null : desdePanel ? P.cifra("Ventas en efectivo", P.f.pesos(r.resumen.ventas_efectivo)) :
          P.cifra("Tu turno", r.turno ? P.f.pesos(r.turno.total) : "—"),
        P.cifra("Saldo de apertura", a ? P.f.pesos(a.importe) : "Sin cargar"));
      // Mientras falte cerrarla, la caja sigue sumando sobre el turno del cierre anulado.
      pendienteId = r.por_rehacer && r.por_rehacer.id;
      cerrar.lastChild.textContent = !control && (P.predioCodigo || P.estado.sesion.predio?.codigo) === "MIRAMAR" ? "Terminar turno"
        : r.por_rehacer ? "Hacer de nuevo el cierre" : "Cerrar caja";
      P.reemplazar(porRehacer, r.por_rehacer ? P.mensaje("El cierre N° " + r.por_rehacer.id + " está anulado y sus ventas siguen en la caja. Falta cerrarla de nuevo.", "aviso") : null);
      porRehacer.style.marginBottom = r.por_rehacer ? "16px" : "";
    }
    c.appendChild(h("a.volver", { href: desdePanel ? "#/caja" : "#/vender" }, P.icono("volver"), desdePanel ? "Todas las cajas" : "Vender"));
    return P.get(rutaEstado).then(function (r) {
      if (!c.isConnected) return;
      var nombre = r.boca.nombre + " · " + r.caja.nombre;
      var esPropia = P.puesto() && Number(P.puesto().caja_id) === Number(cajaId);
      var caja = [{ valor: cajaId, texto: nombre }];
      var acciones = [P.btn(desdePanel ? "Ventas de la caja" : "Mis ventas", { tipo: "suave", chico: true, icono: "lista", onclick: function () { P.ruta.ir(desdePanel ? "/caja/" + cajaId + "/ventas" : "/mis-ventas"); } })];
      if (desdePanel) {
        registrarFormulariosCaja(function () { return caja; }, refrescar);
        acciones.push(
          P.btn("Saldo de apertura", { tipo: "suave", chico: true, icono: "efectivo", onclick: function () { modalApertura(caja, cajaId, refrescar); } }),
          P.btn("Ajuste de caja", { tipo: "suave", chico: true, icono: "transferencia", onclick: function () { modalAjuste(caja, cajaId, refrescar); } }));
      } else {
        acciones.push(P.btn("Saldo de apertura", { tipo: "suave", chico: true, icono: "efectivo", onclick: function () { P.verificarApertura(true); } }));
        acciones.push(P.btn("Cargar dinero recibido", { tipo: "suave", chico: true, icono: "mas", onclick: function () { P.cargarDineroRecibido(refrescar); } }));
      }
      acciones.push(cerrar);
      c.appendChild(P.cabeceraConAcciones(esPropia ? "Mi caja" : "Caja", esPropia ? null : nombre, acciones));
      mostrarCifras(r);
      c.appendChild(porRehacer);
      c.appendChild(cifras);
      tabla = tablaMovimientos(refrescar, { filtrosFijos: { f_caja: cajaId }, columnasOcultas: ["boca", "caja"],
        filtrosOcultos: ["boca", "caja"], claveEstado: "detalle-caja-" + cajaId });
      c.appendChild(h("div", { style: { marginTop: "16px" } }, tabla.el));
    });
  }

  P.ruta.registrar(/^\/mi-caja$/, function (c) {
    var puesto = P.puesto();
    if (!puesto || !puesto.caja_id) { c.appendChild(P.vacio("caja", "No estás trabajando en una caja", "", P.btn("Elegir caja", { tipo: "primario", onclick: function () { P.ruta.ir("/puesto"); } }))); return; }
    return detalleCaja(c, puesto.caja_id, false);
  }, { titulo: "Mi caja", local: true });

  P.ruta.registrar(/^\/caja\/(\d+)$/, function (c, params) { return detalleCaja(c, Number(params[0]), true); }, { cajas: true, titulo: "Caja" });

  // ------------------------------------------------------------------ panel de cajas
  function registrarFormulariosCaja(opciones, alTerminar) {
    function reabrir(formulario) {
      return function (datos) {
        var cajas = opciones();
        if (datos.cajaId != null) cajas = cajas.filter(function (c) { return String(c.valor) === String(datos.cajaId); });
        if (!cajas.some(function (c) { return String(c.valor) === datos.seleccion; })) return null;
        return formulario(cajas, datos.cajaId, alTerminar, datos);
      };
    }
    P.continuidad.registrarVentana("caja-apertura", reabrir(modalApertura));
    P.continuidad.registrarVentana("caja-ajuste", reabrir(modalAjuste));
  }
  P.cargarApertura = function (cajaId, alTerminar) {
    return P.opciones("cajas", true).then(function (cajas) {
      var elegida = cajas.filter(function (c) { return String(c.valor) === String(cajaId); });
      return modalApertura(elegida.length ? elegida : cajas, cajaId, alTerminar);
    }).catch(P.error);
  };

  function modalApertura(cajas, cajaId, alTerminar, previo) {
    var caja = P.select(cajas, previo ? previo.seleccion : cajaId);
    var fecha = P.input({ tipo: "date", valor: previo ? previo.fecha : P.hoy() });
    var importe = P.dinero({ autofocus: true });
    var obs = P.input({ max: 200, placeholder: "Opcional" });
    var m = P.modal({
      reanudar: { id: "caja-apertura", datos: function () { return { cajaId: cajaId, seleccion: caja.value, fecha: fecha.value }; } },
      titulo: "Saldo de apertura",
      subtitulo: "El efectivo de cambio con el que arranca la caja. No cambia lo que ya se cobró: si alguien está atendiendo, lo ve y lo confirma al momento.",
      contenido: h("div.columna", P.campo("Caja", caja), P.campo("Día", fecha), P.campo("Importe", h("div.campo-con-prefijo.campo-grande", h("span", "$"), importe), { requerido: true }), P.campo("Observación", obs)),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar", { tipo: "primario", onclick: function (ev) {
        var n = P.leerImporte(importe);
        if (n === null) return;
        P.ejecutar(ev.currentTarget, function () {
          return P.post("/caja/apertura", { caja_id: caja.value, fecha: fecha.value, importe: n, observacion: obs.value }).then(function (r) {
            if (!r.encolado) P.aviso(r.mensaje, "ok");
            m.cerrar(); if (alTerminar) alTerminar();
          });
        });
      } })],
    });
    return m;
  }

  function modalAjuste(cajas, cajaId, alTerminar, previo) {
    if (previo && !CONCEPTOS_AJUSTE.some(function (c) { return c.valor === previo.concepto; })) return null;
    var caja = P.select(cajas, previo ? previo.seleccion : cajaId);
    var concepto = P.select(CONCEPTOS_AJUSTE, previo ? previo.concepto : "RETIRO_DINERO");
    var tipo = P.segmentado([{ valor: "INGRESO", texto: "Ingreso" }, { valor: "EGRESO", texto: "Egreso" }], previo ? previo.tipo : "EGRESO");
    concepto.addEventListener("change", function () { tipo.fijar(CONCEPTOS_AJUSTE.filter(function (x) { return x.valor === concepto.value; })[0].tipo); });
    var importe = P.dinero({ autofocus: true });
    var recibo = P.input({ max: 40, placeholder: "N° de recibo (opcional)" });
    var obs = P.input({ max: 250, placeholder: "Opcional" });
    var m = P.modal({
      reanudar: { id: "caja-ajuste", datos: function () { return { cajaId: cajaId, seleccion: caja.value, concepto: concepto.value, tipo: tipo.valor() }; } },
      titulo: "Ajuste de caja",
      subtitulo: "Para dejar asentado cuando ponés o sacás dinero de una caja.",
      contenido: h("div.columna", P.campo("Caja", caja), P.campo("Concepto", concepto), P.campo("Tipo", tipo),
        P.campo("Importe", h("div.campo-con-prefijo.campo-grande", h("span", "$"), importe), { requerido: true }),
        h("div.grilla.grilla-2", P.campo("Recibo", recibo), P.campo("Observaciones", obs))),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Registrar", { tipo: "primario", onclick: function (ev) {
        var n = P.leerImporte(importe);
        if (n === null) return;
        var cuerpo = { caja_id: caja.value, concepto: concepto.value, tipo: tipo.valor(), importe: n, recibo: recibo.value, observaciones: obs.value };
        P.ejecutar(ev.currentTarget, function () {
          return P.post("/caja/ajuste", cuerpo).catch(function (e) {
            if (e.codigo !== "SALDO_NEGATIVO") throw e;
            return P.confirmar(e.message + ". ¿Registrarlo igual?", { aceptar: "Registrar igual" }).then(function (ok) {
              if (!ok) throw P.ErrorApi("Cancelado", -1);
              return P.post("/caja/ajuste", Object.assign(cuerpo, { confirmar_saldo_negativo: true }));
            });
          }).then(function (r) {
            if (!r.encolado) P.aviso(r.mensaje + (r.saldo !== undefined ? ". Saldo: " + P.f.pesos(r.saldo) : ""), "ok");
            m.cerrar(); if (alTerminar) alTerminar();
          });
        }).catch(function () {});
      } })],
    });
    return m;
  }

  function movimientosDelCierre(d, movimientoId) {
    var pares = d.anulaciones_efectivo || [];
    function describir(p) {
      return "El movimiento N° " + p.ingreso_id + " registró " + P.f.pesos(p.importe) + " en efectivo por la venta N° " + (p.numero_ticket || p.venta_id)
        + ". El N° " + p.egreso_id + " anuló esa venta. Los dos se compensan y el cierre sigue vigente.";
    }
    var par = pares.find(function (p) { return p.ingreso_id === movimientoId || p.egreso_id === movimientoId; });
    if (par || (!movimientoId && pares.length === 1)) return P.mensaje(describir(par || pares[0]), "info");
    if (movimientoId) return h("div.texto-3.chico", "El movimiento N° " + movimientoId + " pertenece al cierre N° " + d.cierre.id + ". Todos los movimientos de ese cierre comparten el mismo número de cierre.");
    if (pares.length > 1) return h("details", h("summary", "Ventas en efectivo anuladas (" + pares.length + ")"),
      pares.map(function (p) { return h("p.chico", describir(p)); }));
    return null;
  }

  P.verCierre = function (id, alCambiar, movimientoId) {
    P.get("/caja/cierres/" + id).then(function (d) {
      var ci = d.cierre;
      var temporal = ci.tipo === "TEMPORAL";
      var relevo = ci.autorizacion === "RELEVO";
      var pendiente = ci.estado === "PENDIENTE", anulado = ci.estado === "ANULADO";
      var control = P.puedeGestionarCajas();
      var correcciones = d.correcciones || [];
      var revisado = (ci.definitivo_usuario_nombre || "Administración") + " · " + P.f.fechaHora(ci.definitivo_fecha);
      var porque = ci.observaciones_definitivo ? " Motivo: " + ci.observaciones_definitivo : "";
      // Se hizo de nuevo después: la fecha sigue siendo la del turno que se cerró.
      var rehecho = !!d.reemplaza && !anulado, despues = rehecho && ci.definitivo_fecha !== ci.fecha;
      var estado = anulado ? P.chip("Anulado · " + revisado, "ANULADO")
        : pendiente ? P.chip("Cierre temporal por completar", "PENDIENTE")
          : rehecho ? P.chip("Hecho de nuevo" + (despues ? " · " + revisado : ""), "REHECHO")
            : correcciones.length ? P.chip("Corregido · " + revisado, "CORREGIDO") : P.chip("Cerrado", "CORRECTO");
      var pendienteId = d.pendiente_id || (d.por_rehacer && ci.id);
      var explicacion = pendienteId ? P.mensaje("Este cierre está anulado. Las ventas siguen en la caja. Falta hacer de nuevo el cierre N° " + pendienteId + "." + porque, "aviso")
        : anulado ? P.mensaje("Este cierre está anulado." + (d.reemplazado_por ? " En su lugar vale el N° " + d.reemplazado_por + ". No hace falta cerrar otra vez." : "") + porque, "info")
          : rehecho ? P.mensaje("Reemplaza al cierre N° " + d.reemplaza + ", que quedó anulado. Las ventas se conservaron." + porque, "info")
            : correcciones.length ? P.mensaje("El cierre N° " + ci.id + " sigue cerrado. Se corrigió el efectivo con el mismo número. Las ventas siguen registradas. Si los importes están bien, ya está listo.", "info") : null;
      var recibido = control && temporal && !pendiente && !anulado ? recibidoTemporal(ci) : null;
      if (recibido != null && !relevo && ci.efectivo_contado != null && recibido !== Number(ci.efectivo_contado)) {
        var coincide = recibido === Number(ci.saldo_esperado);
        explicacion = P.mensaje((coincide ? "El efectivo recibido coincide con lo esperado. " : "") + "Al cerrar se declararon " + P.f.pesos(ci.efectivo_contado)
          + " y Administración registró " + P.f.pesos(recibido) + " recibidos. Si se declaró mal, usá «Anular y hacer de nuevo».", "aviso");
      }
      function abrir(formulario) { m.cerrar(); formulario(d, alCambiar); }
      // Lo que se contó: lo ve quien gestiona la caja y quien hizo el cierre.
      var contado = temporal ? [
        control || ci.efectivo_contado != null ? (relevo ? h("strong", "Nadie contó el efectivo al tomar la caja") : filaImporte("Declaró al cerrar", ci.efectivo_contado)) : null,
        control && !relevo && ci.diferencia != null ? filaImporte("Declarado menos lo esperado", ci.diferencia) : null,
        recibido != null ? filaImporte("Efectivo recibido", recibido) : null,
        recibido != null && !relevo ? filaImporte("Recibido menos lo declarado", ci.diferencia_recepcion) : null,
        recibido != null ? filaImporte("Recibido menos lo esperado", P.redondear(recibido - Number(ci.saldo_esperado))) : null,
      ] : ci.efectivo_contado != null ? [
        filaImporte("Contado", ci.efectivo_contado),
        control ? h("div", h("span", "Diferencia"), h("strong.dinero" + (Number(ci.diferencia) < 0 ? ".negativo" : ""), P.f.pesos(ci.diferencia))) : null,
        filaImporte("Se retiró", ci.retiro),
        filaImporte("Quedó en la caja", ci.queda_en_caja),
      ] : null;
      var m = P.modal({
        titulo: "Cierre N° " + ci.id,
        subtitulo: ci.boca + " · " + ci.caja + " · " + P.f.fechaHora(ci.fecha) + " · " + ci.usuario_nombre + (relevo && !despues ? " al tomar la caja" : ""),
        contenido: h("div.columna",
          h("div", estado),
          movimientosDelCierre(d, movimientoId),
          explicacion,
          h("div.resumen-cuentas.cierre-resumen",
            ci.turno_usuario_nombre ? h("div.texto-3.chico", h("span", "Turno de"), h("span", ci.turno_usuario_nombre + (ci.turno_inicio ? " · desde " + P.f.fechaHora(ci.turno_inicio) : ""))) : null,
            !control ? null : d.efectivo ? P.resumenEfectivoCierre(d.efectivo) : [
              h("div", h("span", "Saldo inicial"), h("strong", P.f.pesos(ci.saldo_inicial))),
              h("div", h("span", "Ingresos"), h("strong", P.f.pesos(ci.ingresos))),
              h("div", h("span", "Egresos"), h("strong", P.f.pesos(ci.egresos)))],
            control ? h("div.fuerte", h("span", "Efectivo esperado"), h("span.dinero", P.f.pesos(ci.saldo_esperado))) : null,
            contado,
            resumenVentas(ci, d.ventas_por_forma, control, d.jornada),
            ci.observaciones ? h("div.texto-3", ci.observaciones) : null),
          correcciones.length ? h("div.cierre-correcciones", h("strong", temporal ? "Correcciones del efectivo recibido" : "Antes de corregirlo"), correcciones.map(function (k) {
            return h("p.texto-3.chico", (temporal ? "Recibido antes de corregir " : "Contado ") + P.f.pesos(k.contado) + (k.queda != null ? ", con " + P.f.pesos(k.queda) + " que quedaban en la caja" : "")
              + ". Lo corrigió " + k.usuario + " el " + P.f.fechaHora(k.fecha) + ". Motivo: " + k.motivo);
          })) : null,
          control && d.anulacion && d.anulacion.impide_contar ? h("p.texto-3.chico", { style: { margin: 0 } }, d.anulacion.impide_contar) : null,
          control && d.anulacion && d.anulacion.reabrir ? h("div.fila.texto-3.chico.cierre-reabrir", h("span", "¿Se cerró antes de tiempo o falta anular una venta?"),
            P.btn("Volver a abrir la caja", { tipo: "texto", chico: true, onclick: function () { abrir(reabrirCaja); } })) : null),
        acciones: [
          control && d.anulacion && d.anulacion.contar ? P.btn("Anular y hacer de nuevo", { tipo: "peligro", icono: "refrescar", onclick: function () { abrir(rehacerCierre); } }) : null,
          d.jornada || d.listado_recepcion ? P.btn(d.jornada ? "Imprimir informe completo" : "Imprimir ventas", { tipo: d.jornada ? "primario" : "suave", icono: "imprimir", onclick: function (ev) {
            P.ejecutar(ev.currentTarget, function () { return imprimirVentasDeCierre(d, false); }).catch(function () {});
          } }) : null,
          P.btn(d.jornada ? "Imprimir ticket" : "Imprimir cierre", { tipo: d.jornada || anulado || (pendiente && control) ? "secundario" : "primario", icono: "imprimir", onclick: function () { P.imprimirCierre(d).catch(P.error); } }),
          d.reemplazado_por ? P.btn("Ver el cierre N° " + d.reemplazado_por, { tipo: "primario", icono: "caja", onclick: function () { m.cerrar(); P.verCierre(d.reemplazado_por, alCambiar); } }) : null,
          pendienteId && control ? P.btn("Hacer de nuevo el cierre", { tipo: "primario", icono: "candado", onclick: function () { m.cerrar(); P.cerrarCaja(ci.caja_id, alCambiar, pendienteId); } }) : null,
          pendiente && control ? P.btn("Completar", { tipo: "primario", icono: "check", onclick: function () {
            m.cerrar();
            P.recibirTemporal(Object.assign({}, ci, { efectivo: d.efectivo }), alCambiar);
          } }) : null,
        ],
      });
    }).catch(P.error);
  };

  P.ruta.registrar(/^\/caja$/, function (c) {
    var cajasOp = [];
    var cajasRecepcion = [];
    var ventasRecepcion = P.btn("Ventas de Recepción", { icono: "imprimir", onclick: function () { ventasRecepcionPorFecha(cajasRecepcion); } });
    ventasRecepcion.hidden = true;
    var vista = P.cache["caja:vista"] || "movimientos";
    c.appendChild(P.cabeceraConAcciones("Caja", null, [
      ventasRecepcion,
      P.btn("Saldo de apertura", { tipo: "secundario", icono: "efectivo", onclick: function () { modalApertura(cajasOp, null, refrescar); } }),
      P.btn("Ajuste de caja", { tipo: "primario", icono: "transferencia", onclick: function () { modalAjuste(cajasOp, null, refrescar); } }),
    ]));
    var zonaTemporales = h("div");
    c.appendChild(zonaTemporales);
    var tarjetas = h("div.grilla", { style: { gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" } }, P.cargando());
    c.appendChild(tarjetas);
    var zonaTabla = h("div.caja-listado");
    var selector = P.segmentado([{ valor: "movimientos", texto: "Movimientos de caja" }, { valor: "cierres", texto: "Cierres de caja" }], vista, function (v) {
      vista = v;
      P.cache["caja:vista"] = v;
      pintarTabla();
      // La lista está debajo de las cajas: al elegirla se trae a la vista.
      zonaSelector.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    var zonaSelector = h("div.caja-selector", selector);
    c.appendChild(zonaSelector);
    c.appendChild(zonaTabla);
    var tabla = null;
    function pintarTabla() {
      tabla = vista === "movimientos"
        ? tablaMovimientos(refrescar)
        : P.tabla({ listado: "cierres", sinEtiquetaBuscar: true, placeholderBuscar: "Buscar por número o nombre…", celdas: CELDAS_CIERRES, alClickFila: function (f) { P.verCierre(f.id, refrescar); } });
      P.reemplazar(zonaTabla, tabla.el);
    }
    function cargarTarjetas() {
      return Promise.all([P.get("/caja/panel"), P.opciones("cajas", true)]).then(function (r) {
        if (!c.isConnected) return;
        cajasOp = r[1];
        cajasRecepcion = r[0].cajas.filter(function (cj) { return cj.recepcion; });
        ventasRecepcion.hidden = !r[0].listado_recepcion;
        registrarFormulariosCaja(function () { return cajasOp; }, refrescar);
        P.reemplazar(zonaTemporales, seccionTemporales(r[0].temporales || [], refrescar));
        if (!r[0].cajas.length) {
          P.reemplazar(tarjetas, P.vacio("caja", "No hay cajas disponibles", P.esAdmin() ? "Creá las cajas de cada boca en Gestión > Bocas y cajas." : "Se muestran las cajas activas de las bocas que tenés asignadas."));
          return;
        }
        P.reemplazar(tarjetas, r[0].cajas.map(function (cj) {
          var ap = cj.apertura;
          var cajaElegida = [{ valor: cj.id, texto: cj.boca + " · " + cj.nombre }];
          return h("div.hoja.hoja-cuerpo.caja-tarjeta",
            h("div.fila-separada", h("div", h("a.caja-enlace", { href: "#/caja/" + cj.id, "aria-label": "Ver " + cj.boca + " · " + cj.nombre }, h("strong", cj.boca)), h("div.texto-3.chico", cj.nombre)),
              !ap ? P.chip("Sin apertura", "VENCIDO") : ap.verificacion === "CORRECTO" ? P.chip("Apertura OK", "CORRECTO") : ap.verificacion === "NO_COINCIDE" ? P.chip("No coincide", "NO_COINCIDE") : P.chip("Sin confirmar", "PENDIENTE")),
            h("div.cifra-valor", { style: { fontSize: "24px" } }, P.f.pesos(cj.saldo)),
            h("div.texto-3.chico", P.f.entero(cj.ventas_cantidad) + (cj.ventas_cantidad === 1 ? " venta" : " ventas")),
            h("div.texto-3.chico", P.f.pesos(cj.ventas_total) + " desde el último cierre"),
            h("div.texto-3.chico", cj.turno ? "Atiende " + cj.turno.usuario_nombre + " desde " + P.f.fechaHora(cj.turno.inicio)
              : cj.ventas_cantidad ? "Sin cajero · Ventas pendientes de cierre" : "Disponible"),
            cj.ultimo_cierre ? P.btn("Ver último cierre N° " + cj.ultimo_cierre.id, { tipo: "texto", chico: true, onclick: function () { P.verCierre(cj.ultimo_cierre.id, refrescar); } }) : null,
            cj.por_rehacer ? h("div", { style: { marginTop: "6px" } }, P.chip("Falta hacer de nuevo el cierre N° " + cj.por_rehacer.id, "POR_REHACER")) : null,
            cj.temporales_pendientes ? h("div", { style: { marginTop: "6px" } }, P.chip(cj.temporales_pendientes + (cj.temporales_pendientes === 1 ? " cierre anterior por completar" : " cierres anteriores por completar"), "PENDIENTE")) : null,
            h("div.fila", { style: { marginTop: "12px", gap: "6px" } },
              P.btn("Apertura", { tipo: "suave", chico: true, onclick: function () { modalApertura(cajaElegida, cj.id, refrescar); } }),
              P.btn("Ajuste", { tipo: "suave", chico: true, onclick: function () { modalAjuste(cajaElegida, cj.id, refrescar); } }),
              P.btn(cj.por_rehacer ? "Hacer de nuevo el cierre" : "Cerrar", { tipo: cj.por_rehacer ? "primario" : "suave", chico: true, onclick: function () { P.cerrarCaja(cj.id, refrescar, cj.por_rehacer && cj.por_rehacer.id); } })));
        }));
      });
    }
    function refrescar() { cargarTarjetas().catch(P.error); if (tabla) tabla.recargar(); }
    pintarTabla();
    P.intervalo(function () { cargarTarjetas().catch(function () {}); }, 20000);
    return cargarTarjetas();
  }, { cajas: true, titulo: "Caja" });
})();
