/* Caja: saldo de apertura (lo declara quien abre la caja, o lo carga quien la gestiona y el
   cajero lo confirma), dinero recibido, ajustes, cierres y movimientos. El cajero hace un
   cierre temporal (dos bolsas con su ticket); si se va sin cerrar, quien sigue puede tomar la
   caja (relevo sin cierre, una bolsa sin contar). El cierre definitivo lo hace un
   administrador o supervisor desde su cuenta. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  var CONCEPTOS_AJUSTE = [
    { valor: "CIERRE_CAJA", texto: "Cierre de caja (retiro de la recaudación)", tipo: "EGRESO" },
    { valor: "INGRESO_DINERO", texto: "Ingreso de dinero (cambio, refuerzo)", tipo: "INGRESO" },
    { valor: "RETIRO_DINERO", texto: "Retiro de dinero", tipo: "EGRESO" },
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

  // Después de un relevo sin cierre: qué hacer con el efectivo del turno anterior.
  P.relevoHecho = function (relevo) {
    function seguir() { setTimeout(function () { P.verificarApertura(false); }, 250); }
    if (relevo.liberado || !relevo.cierre_id) {
      P.aviso("El turno de " + relevo.anterior + " no tenía ventas ni movimientos: la caja quedó a tu nombre.", "ok", 8000);
      seguir();
      return;
    }
    P.get("/caja/cierres/" + relevo.cierre_id).then(function (d) {
      function imprimir() { return P.imprimirCierre(d, { resumen: false, bolsas: true }).catch(P.error); }
      imprimir();
      var m = P.modal({
        titulo: "Tomaste la caja",
        subtitulo: "Relevo sin cierre N° " + relevo.cierre_id + " · " + d.cierre.boca + " · " + d.cierre.caja,
        modalFijo: true,
        alCerrar: seguir,
        contenido: P.mensaje("Guardá todo el efectivo del turno de " + relevo.anterior + " en una bolsa con el ticket del relevo. Administración o Supervisión lo cuenta y hace el cierre definitivo. Tu caja arranca en $ 0.", "ok"),
        acciones: [
          P.btn("Reimprimir ticket", { tipo: "suave", icono: "imprimir", onclick: imprimir }),
          P.btn("Entendido", { tipo: "primario", icono: "check", onclick: function () { m.cerrar(); } }),
        ],
      });
    }).catch(function (e) { P.error(e); seguir(); });
  };

  P.verificarApertura = function (forzar) {
    var puesto = P.puesto();
    if (!puesto || !puesto.caja_id) return Promise.resolve();
    return P.get("/caja/estado").then(function (r) {
      var a = r.apertura;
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

  // Dos trabajos independientes para poder elegir la impresora de hojas A4
  // después del resumen. Reimprimir uno no vuelve a emitir el otro.
  function imprimirDefinitivo(id) {
    return P.get("/caja/cierres/" + id).then(function (d) {
      return P.imprimirCierre(d).then(function () {
        if (d.listado_recepcion) return imprimirVentasRecepcion({ cierre_id: id }, true);
      });
    }).catch(P.error);
  }

  function ventasRecepcionPorFecha() {
    var hoy = P.hoy(), primero = hoy.slice(0, 8) + "01";
    var desde = P.input({ tipo: "date", valor: hoy, requerido: true, alCambiar: limpiar });
    var hasta = P.input({ tipo: "date", valor: hoy, requerido: true, alCambiar: limpiar });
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
      if (imprimir && resumen) return P.imprimirVentasRecepcion(resumen);
      limpiar();
      var actual = consulta;
      var filtros = { desde: desde.value, hasta: hasta.value };
      resultado.hidden = false;
      P.reemplazar(resultado, P.cargando("Consultando ventas…"));
      return P.get("/caja/ventas-recepcion" + P.qs(filtros)).then(function (datos) {
        if (actual !== consulta) return;
        if (!datos.ventas.length) {
          P.reemplazar(resultado, P.mensaje("No hay ventas de Recepción en esas fechas.", "info"));
          return;
        }
        resumen = datos;
        var r = P.importesVentasRecepcion(datos.por_forma);
        P.reemplazar(resultado, h("div.resumen-cuentas",
          h("div.texto-3.chico", "Del " + P.f.fecha(datos.desde) + " al " + P.f.fecha(datos.hasta)),
          filaImporte("Efectivo", r.efectivo),
          filaImporte("Pago electrónico", r.electronico),
          filaImporte("Otros", r.otros),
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
    var m = P.modal({
      titulo: "Ventas de Recepción",
      subtitulo: "Consultá las ventas sin cerrar la caja ni modificar saldos. Las anuladas quedan fuera del total.",
      alCerrar: limpiar,
      contenido: h("div.columna",
        h("div.fila",
          P.btn("Hoy", { tipo: "suave", chico: true, onclick: function () { periodo(hoy, hoy); } }),
          P.btn("Este mes", { tipo: "suave", chico: true, onclick: function () {
            var siguiente = P.sumarDias(primero, 31).slice(0, 8) + "01";
            periodo(primero, P.sumarDias(siguiente, -1));
          } }),
          P.btn("Mes anterior", { tipo: "suave", chico: true, onclick: function () {
            var ultimo = P.sumarDias(primero, -1);
            periodo(ultimo.slice(0, 8) + "01", ultimo);
          } })),
        h("div.grilla.grilla-2", P.campo("Desde", desde), P.campo("Hasta", hasta)),
        resultado),
      acciones: [
        P.btn("Cerrar", { onclick: function () { m.cerrar(); } }),
        P.btn("Imprimir listado", { icono: "imprimir", onclick: accion(true) }),
        P.btn("Ver resumen", { tipo: "primario", onclick: accion(false) }),
      ],
    });
  }

  // El efectivo esperado se separa en dos: el cambio (saldo inicial y lo que se agregó
  // durante la jornada) y lo cobrado (ventas y demás cobros en efectivo).
  function filaImporte(texto, importe, clase) {
    var n = Number(importe) || 0;
    return h("div" + (clase ? "." + clase : ""), h("span", texto), h("strong.dinero", (n < 0 ? "− " : "") + P.f.pesos(Math.abs(n))));
  }

  function aEntrada(n) { return String(P.redondear(n)).replace(".", ","); }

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
        Number(ef.anulaciones) ? filaImporte("Anulaciones", -ef.anulaciones) : null,
        Number(ef.otros_cobros) ? filaImporte("Otros cobros y devoluciones", ef.otros_cobros) : null),
      Number(ef.retiros) ? h("div.cierre-grupo", filaImporte("Retiros durante la jornada", -ef.retiros)) : null);
  };

  function resumenVentas(s, ventasPorForma, control) {
    var medios = (ventasPorForma || []).filter(function (v) { return control || (v.forma_pago !== "EFECTIVO" && v.forma_pago !== "MIXTO"); });
    return [
      control ? h("hr.cierre-separador") : null,
      h("div", h("span", "Ventas"), h("strong", s.ventas_cantidad + (control ? " · " + P.f.pesos(s.ventas_total) : ""))),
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

  function cierreTemporalListo(d) {
    var c = d.cierre;
    var m = P.modal({
      titulo: "Caja cerrada en forma temporal",
      subtitulo: "Cierre temporal N° " + c.id + " · " + c.boca + " · " + c.caja,
      modalFijo: true,
      contenido: h("div.columna",
        h("div.cierre-bolsas",
          h("div.cierre-bolsa", h("span", "Bolsa 1 · Recaudación"), h("strong.dinero", P.f.pesos(c.efectivo_ventas))),
          h("div.cierre-bolsa", h("span", "Bolsa 2 · Cambio"), h("strong.dinero", P.f.pesos(c.efectivo_cambio)))),
        P.mensaje("Guardá cada bolsa con su ticket. Administración o Supervisión las va a recibir y hacer el cierre definitivo. La caja quedó libre y en $ 0: quien sigue abre su propio turno y recibe su propio saldo de apertura.", "ok")),
      acciones: [
        P.btn("Reimprimir tickets", { tipo: "suave", icono: "imprimir", onclick: function () { P.imprimirCierre(d, { bolsas: true }).catch(P.error); } }),
        P.btn("Elegir otra caja", { tipo: "secundario", onclick: function () { m.cerrar(); P.ruta.ir("/puesto"); } }),
        P.btn("Cerrar sesión", { tipo: "primario", icono: "salir", onclick: function () { m.cerrar(); if (P.salir) P.salir(); } }),
      ],
    });
  }

  // Cierre de caja. Si Administración activó el conteo de stock al cerrar, el cajero
  // primero cuenta (a ciegas) los productos que pide el sistema y después hace el temporal.
  P.cerrarCaja = function (cajaId, alTerminar) {
    if (P.puedeGestionarCajas()) return abrirCierre(cajaId, alTerminar);
    return P.get("/caja/cierre/previa" + P.qs({ caja_id: cajaId })).then(function (r) {
      if (!r.puede_temporal) { P.aviso("El cierre temporal se hace desde tu turno.", "info"); return; }
      return P.conteoDeCierre(cajaId).then(function (seguir) { if (seguir) return abrirCierre(cajaId, alTerminar); });
    }).catch(P.error);
  };

  function abrirCierre(cajaId, alTerminar) {
    var definitivo = P.puedeGestionarCajas();
    return P.get("/caja/cierre/previa" + P.qs({ caja_id: cajaId })).then(function (r) {
      if (!definitivo && !r.puede_temporal) { P.aviso("El cierre temporal se hace desde tu turno.", "info"); return; }
      var s = r.resumen;
      var ef = s.efectivo;
      var obs = P.input({ max: 250, placeholder: "Opcional" });
      var corte = { caja_id: r.caja.id, revision: r.revision, turno_id: r.turno ? r.turno.id : null, ultimo_cierre_id: s.ultimo_cierre ? s.ultimo_cierre.id : null };
      var formulario;
      var botonCierre;

      if (definitivo) {
        var contado = P.dinero({ placeholder: "Contá el efectivo" });
        var queda = P.dinero({ valor: "0", placeholder: "0" });
        var diferencia = h("div");
        contado.addEventListener("input", function () { pintarDiferencia(diferencia, P.importeDe(contado.value), s.saldo_esperado); });
        formulario = h("div.columna",
          P.campo("Efectivo contado", h("div.campo-con-prefijo.campo-grande", h("span", "$"), contado), { requerido: true }),
          diferencia,
          P.campo("Queda en caja para el próximo turno", h("div.campo-con-prefijo", h("span", "$"), queda), { ayuda: "Lo demás se registra como retiro de la recaudación." }),
          Number(ef.esperado_cambio) > 0 ? h("div", P.btn("Dejar el cambio en la caja (" + P.f.pesos(ef.esperado_cambio) + ")", { tipo: "texto", chico: true, onclick: function () { queda.value = aEntrada(ef.esperado_cambio); } })) : null);
        botonCierre = P.btn("Cerrar definitivamente e imprimir", { tipo: "primario", icono: "imprimir", onclick: function (ev) {
          var c = P.leerImporte(contado);
          if (c === null) return;
          var quedan = P.leerImporte(queda, 0);
          if (quedan === null) return;
          P.ejecutar(ev.currentTarget, function () {
            return P.post("/caja/cierre", Object.assign({ efectivo_contado: c, queda_en_caja: quedan, observaciones: obs.value }, corte)).then(function (x) {
              m.cerrar();
              if (x.encolado) return;
              P.aviso(x.mensaje, x.diferencia === 0 ? "ok" : "error", 8000);
              if (x.id) imprimirDefinitivo(x.id);
              liberarPuesto(r.caja.id);
              if (alTerminar) alTerminar(x);
            });
          }).catch(function () {});
        } });
      } else {
        var bolsaVentas = P.dinero({ placeholder: "Contá la bolsa" });
        var bolsaCambio = P.dinero({ placeholder: "Contá la bolsa" });
        formulario = h("div.columna",
          P.mensaje("Contá cada bolsa y anotá lo que encontraste. Si está vacía, poné 0. Se imprime un ticket por bolsa y el resumen del cierre.", "info"),
          P.campo("Bolsa 1 · Recaudación (ventas y cobros)", h("div.campo-con-prefijo.campo-grande", h("span", "$"), bolsaVentas), { requerido: true }),
          P.campo("Bolsa 2 · Cambio (saldo inicial y agregados)", h("div.campo-con-prefijo.campo-grande", h("span", "$"), bolsaCambio), { requerido: true }));
        botonCierre = P.btn("Cerrar temporalmente e imprimir", { tipo: "primario", icono: "imprimir", onclick: function (ev) {
          var v = P.importeDe(bolsaVentas.value), c = P.importeDe(bolsaCambio.value);
          if (isNaN(v)) { bolsaVentas.classList.add("invalido"); bolsaVentas.focus(); return; }
          if (isNaN(c)) { bolsaCambio.classList.add("invalido"); bolsaCambio.focus(); return; }
          P.ejecutar(ev.currentTarget, function () {
            return P.post("/caja/cierre/temporal", Object.assign({ efectivo_ventas: v, efectivo_cambio: c, observaciones: obs.value }, corte)).then(function (x) {
              m.cerrar();
              liberarPuesto(r.caja.id);
              if (alTerminar) alTerminar(x);
              return P.get("/caja/cierres/" + x.id).then(function (d) {
                cierreTemporalListo(d);
                P.imprimirCierre(d, { bolsas: true }).catch(P.error);
              });
            });
          }).catch(function () {});
        } });
      }

      var m = P.modal({
        titulo: (definitivo ? "Cerrar caja · " : "Cierre temporal · ") + r.caja.nombre,
        subtitulo: s.ultimo_cierre ? "Desde el cierre N° " + s.ultimo_cierre.id + " (" + P.f.fechaHora(s.ultimo_cierre.fecha) + ")" : "Primer cierre de esta caja",
        ancho: "ancha",
        contenido: h("div.grilla.grilla-2",
          h("div.resumen-cuentas.cierre-resumen",
            definitivo ? P.resumenEfectivoCierre(ef) : null,
            definitivo ? h("div.fuerte", h("span", "Efectivo esperado en la caja"), h("span.dinero", P.f.pesos(s.saldo_esperado))) : null,
            resumenVentas(s, s.ventas_por_forma, definitivo)),
          h("div.columna", formulario, P.campo("Observaciones", obs))),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), botonCierre],
      });
    }).catch(P.error);
  }

  // Recepción de bolsas y confirmación de un cierre temporal.
  P.recibirTemporal = function (c, alTerminar) {
    // Relevo sin cierre: una sola bolsa, sin contar, con todo el efectivo que esperaba el sistema.
    var relevo = c.autorizacion === "RELEVO";
    var recVentas = P.dinero({ placeholder: "Contá la bolsa" });
    var recCambio = P.dinero({ placeholder: "Contá la bolsa" });
    var difVentas = h("div"), difCambio = h("div");
    var obs = P.input({ max: 250, placeholder: "Opcional" });
    function calcular() {
      pintarDiferencia(difVentas, P.importeDe(recVentas.value), Number(c.efectivo_ventas), relevo ? "Frente a lo esperado" : "Frente a lo declarado");
      if (!relevo) pintarDiferencia(difCambio, P.importeDe(recCambio.value), Number(c.efectivo_cambio), "Frente a lo declarado");
    }
    recVentas.addEventListener("input", calcular);
    recCambio.addEventListener("input", calcular);
    function imprimir(opciones) {
      return P.get("/caja/cierres/" + c.id).then(function (d) { return P.imprimirCierre(d, opciones); }).catch(P.error);
    }
    var m = P.modal({
      titulo: relevo ? "Cierre definitivo · relevo sin cierre N° " + c.id : "Cierre definitivo · temporal N° " + c.id,
      subtitulo: c.boca + " · " + c.caja + (relevo
        ? " · turno de " + (c.turno_usuario_nombre || "otro usuario") + " · la tomó " + c.usuario_nombre + " el " + P.f.fechaHora(c.fecha)
        : " · lo cerró " + c.usuario_nombre + " el " + P.f.fechaHora(c.fecha)),
      ancho: "ancha",
      contenido: h("div.grilla.grilla-2",
        h("div.resumen-cuentas.cierre-resumen",
          c.turno_inicio ? h("div.texto-3.chico", h("span", "Turno desde"), h("span", P.f.fechaHora(c.turno_inicio))) : null,
          P.resumenEfectivoCierre(c.efectivo),
          h("div.fuerte", h("span", "Efectivo esperado"), h("span.dinero", P.f.pesos(c.saldo_esperado))),
          h("hr.cierre-separador"),
          relevo ? filaImporte("Bolsa única · sin contar", c.efectivo_ventas) : [
            filaImporte("Declaró en la bolsa 1 · Recaudación", c.efectivo_ventas),
            filaImporte("Declaró en la bolsa 2 · Cambio", c.efectivo_cambio),
            filaImporte(Number(c.diferencia) === 0 ? "Sin diferencia al cerrar" : Number(c.diferencia) > 0 ? "Sobrante al cerrar" : "Faltante al cerrar", c.diferencia)],
          c.observaciones ? h("p.texto-3.chico", { style: { margin: 0 } }, "Observaciones: " + c.observaciones) : null),
        h("div.columna",
          relevo ? [
            P.mensaje("Nadie contó este efectivo: " + c.usuario_nombre + " lo guardó aparte al tomar la caja. Contá la bolsa y anotá lo que encontraste. La caja no se toca: puede seguir trabajando.", "info"),
            P.campo("Bolsa única · efectivo recibido", h("div.campo-con-prefijo.campo-grande", h("span", "$"), recVentas), { requerido: true, ayuda: "El sistema esperaba " + P.f.pesos(c.efectivo_ventas) + "." }),
            difVentas,
            h("div", P.btn("Coincide con lo esperado", { tipo: "texto", chico: true, icono: "check", onclick: function () {
              recVentas.value = aEntrada(c.efectivo_ventas); calcular();
            } })),
          ] : [
            P.mensaje("Contá cada bolsa y anotá lo que encontraste. La caja no se toca: puede seguir trabajando.", "info"),
            P.campo("Bolsa 1 · Recaudación recibida", h("div.campo-con-prefijo.campo-grande", h("span", "$"), recVentas), { requerido: true, ayuda: "Declarado: " + P.f.pesos(c.efectivo_ventas) + "." }),
            difVentas,
            P.campo("Bolsa 2 · Cambio recibido", h("div.campo-con-prefijo.campo-grande", h("span", "$"), recCambio), { requerido: true, ayuda: "Declarado: " + P.f.pesos(c.efectivo_cambio) + "." }),
            difCambio,
            h("div", P.btn("Coinciden con lo declarado", { tipo: "texto", chico: true, icono: "check", onclick: function () {
              recVentas.value = aEntrada(c.efectivo_ventas); recCambio.value = aEntrada(c.efectivo_cambio); calcular();
            } })),
          ],
          P.campo("Observaciones", obs),
          h("p.texto-3.chico", { style: { margin: 0 } }, "Si el cambio vuelve a una caja, cargalo después como saldo de apertura."))),
      acciones: [
        P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
        P.btn("Reimprimir tickets", { tipo: "suave", icono: "imprimir", onclick: function () { imprimir({ bolsas: true }); } }),
        P.btn("Cerrar definitivamente e imprimir", { tipo: "primario", icono: "check", onclick: function (ev) {
          var v = P.leerImporte(recVentas);
          if (v === null) return;
          var k = relevo ? 0 : P.leerImporte(recCambio);
          if (k === null) return;
          P.ejecutar(ev.currentTarget, function () {
            return P.post("/caja/cierres/" + c.id + "/definitivo", { recibido_ventas: v, recibido_cambio: k, observaciones: obs.value }).then(function (x) {
              m.cerrar();
              if (alTerminar) alTerminar(x);
              if (x.encolado) return;
              P.aviso(x.mensaje, x.diferencia_recepcion === 0 ? "ok" : "error", 8000);
              imprimirDefinitivo(c.id);
            });
          }).catch(function () {});
        } }),
      ],
    });
    return m;
  };

  // Lista de cierres temporales que esperan que se reciban las bolsas.
  function seccionTemporales(temporales, alTerminar) {
    if (!temporales.length) return null;
    return h("section.hoja.hoja-cuerpo.cierres-temporales",
      h("div.fila-separada",
        h("div", h("h2.seccion-titulo", "Cierres temporales por recibir"),
          h("p.texto-3.chico", { style: { margin: "2px 0 0" } }, "Cada uno tiene dos bolsas con su ticket: recaudación y cambio. Un relevo sin cierre tiene una sola bolsa, sin contar. Recibilas y cerralos de a uno. Si alguien sigue en esa caja y necesita cambio, cargáselo desde acá.")),
        P.chip(temporales.length + (temporales.length === 1 ? " pendiente" : " pendientes"), "PENDIENTE")),
      h("ul.lista-simple", temporales.map(function (c) {
        var relevo = c.autorizacion === "RELEVO";
        return h("li",
          h("div",
            h("strong", "N° " + c.id + " · " + c.boca + " · " + c.caja),
            relevo ? h("div.texto-3.chico", "Relevo sin cierre · turno de " + (c.turno_usuario_nombre || "otro usuario") + " · la tomó " + c.usuario_nombre + " · " + P.f.fechaHora(c.fecha))
              : h("div.texto-3.chico", c.usuario_nombre + " · " + P.f.fechaHora(c.fecha) + (Number(c.diferencia) ? " · " + (Number(c.diferencia) > 0 ? "sobrante " : "faltante ") + P.f.pesos(Math.abs(c.diferencia)) : ""))),
          relevo ? h("div.cierre-temporal-montos",
            h("span.texto-3.chico", "Sin contar"), h("strong.dinero", P.f.pesos(c.efectivo_ventas)))
            : h("div.cierre-temporal-montos",
              h("span.texto-3.chico", "Recaudación"), h("strong.dinero", P.f.pesos(c.efectivo_ventas)),
              h("span.texto-3.chico", "Cambio"), h("strong.dinero", P.f.pesos(c.efectivo_cambio))),
          h("div.fila.cierre-temporal-acciones",
            P.btn("Cargar cambio", { tipo: "suave", chico: true, icono: "efectivo", onclick: function () { P.cargarApertura(c.caja_id, alTerminar); } }),
            P.btn("Recibir y cerrar", { tipo: "primario", chico: true, icono: "check", onclick: function () { P.recibirTemporal(c, alTerminar); } })));
      })));
  }

  // El mismo detalle se abre desde el puesto o desde el panel, sin cambiar de turno.
  function detalleCaja(c, cajaId, desdePanel) {
    var rutaEstado = "/caja/estado" + P.qs({ caja_id: cajaId });
    var control = P.puedeGestionarCajas();
    var cifras = h(control ? "div.grilla.grilla-4" : "div.grilla.grilla-2");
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
      acciones.push(P.btn(P.puedeGestionarCajas() ? "Cerrar caja" : "Cierre temporal", { tipo: "primario", icono: "candado", onclick: function () { P.cerrarCaja(cajaId, refrescar); } }));
      c.appendChild(P.cabeceraConAcciones(esPropia ? "Mi caja" : "Caja", esPropia ? null : nombre, acciones));
      mostrarCifras(r);
      c.appendChild(cifras);
      tabla = P.tabla({ listado: "caja", sinEtiquetaBuscar: true, filtrosFijos: { f_caja: cajaId }, columnasOcultas: ["boca", "caja"],
        filtrosOcultos: ["boca", "caja"], claveEstado: "detalle-caja-" + cajaId, alClickFila: function (f) { if (f.cierre_id) P.verCierre(f.cierre_id); } });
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
    var concepto = P.select(CONCEPTOS_AJUSTE, previo ? previo.concepto : "CIERRE_CAJA");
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

  P.verCierre = function (id, alCambiar) {
    P.get("/caja/cierres/" + id).then(function (d) {
      var ci = d.cierre;
      var temporal = ci.tipo === "TEMPORAL";
      var relevo = temporal && ci.autorizacion === "RELEVO";
      var pendiente = temporal && ci.estado === "PENDIENTE";
      var control = P.puedeGestionarCajas() && !pendiente;
      var estado = pendiente ? P.chip((relevo ? "Relevo sin cierre" : "Temporal") + " · falta el cierre definitivo", "PENDIENTE")
        : temporal ? P.chip((relevo ? "Relevo sin cierre" : "Temporal") + " · cerrado por " + (ci.definitivo_usuario_nombre || "un administrador"), "CORRECTO")
          : P.chip("Definitivo" + (ci.definitivo_usuario_nombre && ci.definitivo_usuario_nombre !== ci.usuario_nombre ? " · autorizó " + ci.definitivo_usuario_nombre : ""), "CORRECTO");
      var m = P.modal({
        titulo: (relevo ? "Relevo sin cierre N° " : temporal ? "Cierre temporal N° " : "Cierre N° ") + ci.id,
        subtitulo: ci.boca + " · " + ci.caja + " · " + P.f.fechaHora(ci.fecha) + " · " + (relevo ? "tomó la caja " : "") + ci.usuario_nombre,
        contenido: h("div.columna",
          h("div", estado),
          h("div.resumen-cuentas.cierre-resumen",
            relevo && ci.turno_usuario_nombre ? h("div.texto-3.chico", h("span", "Turno de"), h("span", ci.turno_usuario_nombre)) : null,
            ci.turno_inicio ? h("div.texto-3.chico", h("span", "Turno desde"), h("span", P.f.fechaHora(ci.turno_inicio))) : null,
            !control ? null : d.efectivo ? P.resumenEfectivoCierre(d.efectivo) : [
              h("div", h("span", "Saldo inicial"), h("strong", P.f.pesos(ci.saldo_inicial))),
              h("div", h("span", "Ingresos"), h("strong", P.f.pesos(ci.ingresos))),
              h("div", h("span", "Egresos"), h("strong", P.f.pesos(ci.egresos)))],
            control ? h("div.fuerte", h("span", "Efectivo esperado"), h("span", P.f.pesos(ci.saldo_esperado))) : null,
            relevo ? h("strong", "Bolsa única · sin contar") : temporal ? [
              filaImporte("Bolsa 1 · Recaudación (declarado)", ci.efectivo_ventas),
              filaImporte("Bolsa 2 · Cambio (declarado)", ci.efectivo_cambio),
            ] : control ? h("div", h("span", "Contado"), h("strong", P.f.pesos(ci.efectivo_contado))) : null,
            control && !relevo ? h("div", h("span", "Diferencia"), h("strong" + (Number(ci.diferencia) < 0 ? ".negativo" : ""), P.f.pesos(ci.diferencia))) : null,
            control && !temporal ? h("div", h("span", "Retiro"), h("strong", P.f.pesos(ci.retiro))) : null,
            control ? h("div", h("span", "Queda en caja"), h("strong", P.f.pesos(ci.queda_en_caja))) : null,
            control && temporal ? [
              h("hr.cierre-separador"),
              h("div.texto-3.chico", h("span", "Cierre definitivo"), h("span", (ci.definitivo_usuario_nombre || "") + " · " + P.f.fechaHora(ci.definitivo_fecha))),
              relevo ? filaImporte("Bolsa única (recibido)", ci.recibido_ventas) : [
                filaImporte("Bolsa 1 · Recaudación (recibido)", ci.recibido_ventas),
                filaImporte("Bolsa 2 · Cambio (recibido)", ci.recibido_cambio)],
              filaImporte(relevo ? "Diferencia frente a lo esperado" : "Diferencia frente a lo declarado", ci.diferencia_recepcion),
              ci.observaciones_definitivo ? h("div.texto-3", ci.observaciones_definitivo) : null,
            ] : null,
            resumenVentas(ci, d.ventas_por_forma, control),
            ci.observaciones ? h("div.texto-3", ci.observaciones) : null)),
        acciones: [
          temporal ? P.btn(relevo ? "Ticket de la bolsa" : "Tickets de las bolsas", { tipo: "suave", icono: "imprimir", onclick: function () { P.imprimirCierre(d, { resumen: false, bolsas: true }).catch(P.error); } }) : null,
          d.listado_recepcion ? P.btn("Imprimir ventas", { tipo: "suave", icono: "imprimir", onclick: function (ev) {
            P.ejecutar(ev.currentTarget, function () { return imprimirVentasRecepcion({ cierre_id: ci.id }); }).catch(function () {});
          } }) : null,
          P.btn("Imprimir resumen", { tipo: pendiente && P.puedeGestionarCajas() ? "secundario" : "primario", icono: "imprimir", onclick: function () { P.imprimirCierre(d).catch(P.error); } }),
          pendiente && P.puedeGestionarCajas() ? P.btn("Hacer el cierre definitivo", { tipo: "primario", icono: "check", onclick: function () {
            m.cerrar();
            P.recibirTemporal(Object.assign({}, ci, { efectivo: d.efectivo }), alCambiar);
          } }) : null,
        ],
      });
    }).catch(P.error);
  };

  P.ruta.registrar(/^\/caja$/, function (c) {
    var cajasOp = [];
    var ventasRecepcion = P.btn("Ventas de Recepción", { icono: "imprimir", onclick: ventasRecepcionPorFecha });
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
    var zonaTabla = h("div", { style: { marginTop: "18px" } });
    var selector = P.segmentado([{ valor: "movimientos", texto: "Movimientos de caja" }, { valor: "cierres", texto: "Cierres de caja" }], vista, function (v) { vista = v; P.cache["caja:vista"] = v; pintarTabla(); });
    c.appendChild(h("div", { style: { marginTop: "22px" } }, selector));
    c.appendChild(zonaTabla);
    var tabla = null;
    function pintarTabla() {
      tabla = vista === "movimientos"
        ? P.tabla({ listado: "caja", sinEtiquetaBuscar: true, alClickFila: function (f) { if (f.cierre_id) P.verCierre(f.cierre_id, refrescar); } })
        : P.tabla({ listado: "cierres", sinEtiquetaBuscar: true, alClickFila: function (f) { P.verCierre(f.id, refrescar); } });
      P.reemplazar(zonaTabla, tabla.el);
    }
    function cargarTarjetas() {
      return Promise.all([P.get("/caja/panel"), P.opciones("cajas", true)]).then(function (r) {
        if (!c.isConnected) return;
        cajasOp = r[1];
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
            h("div.texto-3.chico", cj.turno ? "Atiende " + cj.turno.usuario_nombre + " desde " + P.f.fechaHora(cj.turno.inicio) : "Disponible"),
            cj.temporales_pendientes ? h("div", { style: { marginTop: "6px" } }, P.chip(cj.temporales_pendientes + (cj.temporales_pendientes === 1 ? " cierre temporal por recibir" : " cierres temporales por recibir"), "PENDIENTE")) : null,
            h("div.fila", { style: { marginTop: "12px", gap: "6px" } },
              P.btn("Apertura", { tipo: "suave", chico: true, onclick: function () { modalApertura(cajaElegida, cj.id, refrescar); } }),
              P.btn("Ajuste", { tipo: "suave", chico: true, onclick: function () { modalAjuste(cajaElegida, cj.id, refrescar); } }),
              P.btn("Cerrar", { tipo: "suave", chico: true, onclick: function () { P.cerrarCaja(cj.id, refrescar); } })));
        }));
      });
    }
    function refrescar() { cargarTarjetas().catch(P.error); if (tabla) tabla.recargar(); }
    pintarTabla();
    P.intervalo(function () { cargarTarjetas().catch(function () {}); }, 20000);
    return cargarTarjetas();
  }, { cajas: true, titulo: "Caja" });
})();
