/* Stock entre bocas: solicitudes (pedir, despachar, recibir), traspasos directos, bajas,
   stock por boca y las ventas del cajero. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  var MOTIVOS = [
    { valor: "ROTURA", texto: "Rotura" }, { valor: "VENCIMIENTO", texto: "Vencimiento" }, { valor: "MATERIA_PRIMA", texto: "Materia prima" },
    { valor: "INSUMO", texto: "Insumo" }, { valor: "OTROS", texto: "Otros motivos" },
  ];

  function misBocas() { return (P.estado.sesion.usuario.bocas || []).map(Number); }

  function supervisaMiramar() {
    return (P.predioCodigo || P.estado.sesion?.predio?.codigo) === "MIRAMAR" && P.esSupervisor();
  }

  function gestionaEnvios() { return P.esAdmin() || supervisaMiramar(); }

  // Los puestos de la sesión incluyen las bocas activas, incluso las que no tienen caja.
  // En Mi AJB el código del predio viene en la página y en la red local, en la sesión.
  function puestosSupervision() {
    if (!supervisaMiramar()) return [];
    var asignadas = misBocas();
    return (P.estado.sesion.puestos || []).filter(function (p) { return asignadas.includes(Number(p.boca_id)); });
  }

  function opcionBoca(p) { return { valor: Number(p.boca_id), texto: p.boca, es_almacen: p.es_almacen }; }

  function bocasTraspasoSupervisor() {
    var puestos = puestosSupervision();
    var destinos = puestos.filter(function (p) { return p.es_destino; }).map(opcionBoca);
    var origenes = puestos.filter(function (p) {
      return p.es_origen && destinos.some(function (d) { return d.valor !== Number(p.boca_id); });
    }).map(opcionBoca);
    return origenes.length ? [origenes, destinos] : null;
  }

  P.puedeTraspasar = function () { return P.esAdmin() || !!bocasTraspasoSupervisor(); };
  P.puedeAjustarStock = function () { return P.esAdmin() || puestosSupervision().length > 0; };

  function tieneAlmacenDeOrigen() {
    // En Mi AJB Administración no elige puesto. El formulario consulta los orígenes
    // del predio y verifica que haya un Almacén habilitado antes de despachar.
    if (P.modo === "remoto" && P.esAdmin()) return true;
    return (P.estado.sesion.puestos || []).some(function (p) { return p.es_almacen && p.es_origen; });
  }

  function tienePermisoDeEnvio() {
    var u = P.estado.sesion.usuario;
    return u.rol === "CAJERO" && Number(u.puede_enviar_mercaderia) === 1;
  }

  P.ayudaAlmacen = function () {
    if (P.estado.sesion.usuario.rol !== "CAJERO" || !tieneAlmacenDeOrigen()) return null;
    if (tienePermisoDeEnvio()) return "Usá Enviar mercadería para despachar desde Almacén sin pedido previo. La boca de destino confirma la recepción.";
    return "Como Usuario de boca podés despachar pedidos en Solicitudes → Para despachar. Si falta el pedido, usá Pedir productos con autorización del administrador.";
  };

  P.botonEnviarMercaderia = function (alTerminar) {
    if (!(P.puedeGestionarCajas() || tienePermisoDeEnvio()) || !tieneAlmacenDeOrigen()) return null;
    return P.btn("Enviar mercadería", { tipo: "primario", icono: "despachar", onclick: function () {
      P.formSolicitud("envio", alTerminar);
    } });
  };

  // ------------------------------------------------------------------ formulario de solicitud / traspaso
  // Pedido con autorización, envío de Almacén a confirmar o traspaso directo.
  P.formSolicitud = function (modo, alTerminar, autorizacion) {
    var esTraspaso = modo === "traspaso";
    var esEnvio = modo === "envio";
    var limitado = esTraspaso && !P.esAdmin();
    var bocas = limitado ? bocasTraspasoSupervisor() : null;
    if (limitado && !bocas) { P.aviso("No tenés bocas habilitadas para un traspaso directo.", "error"); return; }
    var opciones = limitado ? Promise.resolve(bocas) : Promise.all([P.opciones("bocas_origen"), P.opciones("bocas_destino")]);
    opciones.then(function (r) {
      var origenes = r[0], destinos = r[1];
      if (esEnvio) {
        origenes = origenes.filter(function (b) { return b.es_almacen && (P.esAdmin() || misBocas().indexOf(Number(b.valor)) >= 0); });
        if (!origenes.length) { P.aviso("Revisá la asignación de Almacén en Usuarios.", "error"); return; }
        destinos = destinos.filter(function (b) { return !b.es_almacen; });
      }
      var puesto = P.puesto() || {};
      var almacen = origenes.filter(function (b) { return b.es_almacen; })[0];
      var origenDefecto = almacen ? almacen.valor : (origenes[0] || {}).valor;
      var destinoDefecto = !esEnvio && puesto.boca_id && destinos.some(function (d) { return d.valor === puesto.boca_id; }) && puesto.boca_id !== origenDefecto ? puesto.boca_id : null;
      var origen = P.select(origenes, origenDefecto);
      var destino = P.select(destinos, destinoDefecto, { vacio: "Elegí el destino" });
      function actualizarDestino() {
        if (Number(destino.value) === Number(origen.value)) destino.value = "";
        Array.prototype.forEach.call(destino.options, function (op) { op.disabled = Number(op.value) === Number(origen.value); });
      }
      if (limitado) {
        actualizarDestino();
        origen.addEventListener("change", actualizarDestino);
      }
      var lineas = [];
      var bajaPorProducto = (esTraspaso || esEnvio) && gestionaEnvios();
      var baja = bajaPorProducto ? P.check("Dar de baja todo en destino al recibir", false,
        "También podés marcar cada producto en la lista. Usá la baja solo si la venta no descuenta ese insumo.",
        function (marcada) {
          lineas.forEach(function (l) { l.baja = marcada; });
          pintar();
        }) : P.esAdmin() && !esEnvio ? P.check("Dar de baja automáticamente en el stock", false,
          "Al recibir los productos se descuenta la cantidad recibida del stock de destino.") : null;
      function actualizarBaja() {
        if (!bajaPorProducto) return;
        baja.input.checked = !!lineas.length && lineas.every(function (l) { return l.baja; });
        baja.input.indeterminate = !baja.input.checked && lineas.some(function (l) { return l.baja; });
      }
      function casillaBaja(l) {
        var casilla = P.check("Baja al recibir", l.baja, null, function (marcada) {
          l.baja = marcada;
          actualizarBaja();
        });
        casilla.input.setAttribute("aria-label", "Dar de baja al recibir " + l.producto.nombre);
        return casilla;
      }
      var elegido = null;
      var disponible = h("div.campo-ayuda");
      var cantidad = P.input({ inputmode: "decimal", valor: "1" });
      cantidad.style.width = "100px";
      // La cantidad puede ser una parte: los pesables en kilos o gramos (o con la etiqueta de la
      // balanza, que trae el peso) y un compuesto de insumo en su insumo o en porciones.
      var zonaUnidad = h("div.unidad-cantidad");
      var unidadCantidad = null;
      var ayudaCantidad = h("span.campo-ayuda");
      function unidadesDe(p) {
        if (!p) return [];
        if (p.receta) {
          var base = p.receta.unidad === "KG" ? [{ valor: "kg", texto: "kg" }, { valor: "g", texto: "g" }] : [{ valor: "u", texto: "Unidades" }];
          return base.concat([{ valor: "porciones", texto: "Porciones" }]);
        }
        return p.unidad === "KG" ? [{ valor: "kg", texto: "kg" }, { valor: "g", texto: "g" }] : [];
      }
      function modoCantidad() { return unidadCantidad ? unidadCantidad.valor() : "u"; }
      function textoAyuda() {
        if (!elegido) return "Podés mandar una parte. 0,5 es la mitad.";
        var modo = modoCantidad();
        if (elegido.receta) {
          return modo === "porciones"
            ? "En porciones: se manda lo que corresponde de «" + elegido.receta.nombre + "» (rinde " + elegido.receta.rendimiento + " por " + (elegido.receta.unidad === "KG" ? "kilo" : "unidad") + ")."
            : "Sale de «" + elegido.receta.nombre + "». Mandás una parte del insumo (" + (modo === "g" ? "en gramos" : modo === "kg" ? "en kilos, ej.: 0,5" : "ej.: 0,5 = la mitad") + ").";
        }
        if (elegido.unidad === "KG") return modo === "g" ? "En gramos (ej.: 500)." : "En kilos (ej.: 0,5 = medio kilo).";
        return "Podés mandar una parte. 0,5 es la mitad.";
      }
      function prepararCantidad() {
        var opciones = unidadesDe(elegido);
        unidadCantidad = opciones.length ? P.segmentado(opciones, opciones[0].valor, function () { ayudaCantidad.textContent = textoAyuda(); cantidad.focus(); }) : null;
        P.reemplazar(zonaUnidad, unidadCantidad);
        ayudaCantidad.textContent = textoAyuda();
        if (elegido && elegido.peso && elegido.unidad === "KG") cantidad.value = P.f.numero(elegido.peso).replace(/\./g, "");
      }
      prepararCantidad();
      var combo = P.comboProducto({
        abrirAlEnfocar: false,
        placeholder: "Escaneá (también la etiqueta de la balanza) o buscá el producto",
        bocaId: function () { return Number(origen.value); }, contexto: "pedido", mostrarStock: true,
        alCambiarTexto: function () { elegido = null; disponible.textContent = ""; prepararCantidad(); },
        alElegir: function (o) { elegido = o.dato; prepararCantidad(); mostrarDisponible(); cantidad.focus(); cantidad.select(); },
      });
      function limpiarBusqueda() {
        elegido = null;
        disponible.textContent = "";
        combo.limpiar();
        prepararCantidad();
        combo.foco();
      }
      function mostrarDisponible() {
        if (!elegido) { disponible.textContent = ""; return; }
        var productoConsultado = elegido, origenConsultado = origen.value;
        var nombreOrigen = origen.options[origen.selectedIndex].textContent;
        disponible.textContent = "Consultando stock…";
        P.get("/stock/disponible" + P.qs({ boca_id: origen.value, producto_id: elegido.id })).then(function (x) {
          if (elegido !== productoConsultado || origen.value !== origenConsultado) return;
          elegido.disponible = x.cantidad;
          disponible.textContent = x.insumo
            ? "Disponible en " + nombreOrigen + ": " + P.f.cantidad(x.cantidad, elegido.receta && elegido.receta.unidad) + " de «" + x.insumo.nombre + "» (alcanza para " + P.f.cuantos(Math.floor(x.cantidad * x.insumo.rendimiento), "porción", "porciones") + ")"
            : "Disponible en " + nombreOrigen + ": " + P.f.cantidad(x.cantidad, elegido.unidad);
          disponible.style.color = x.cantidad <= 0 ? "var(--error)" : "";
        }).catch(function () { disponible.textContent = ""; });
      }
      // Lo disponible en el origen se compara con la línea en la misma unidad (en porciones, no).
      function disponibleDeLinea(l, cantidadOrigen) { return l.porciones ? undefined : cantidadOrigen; }
      origen.addEventListener("change", function () {
        if (elegido) elegido.disponible = undefined;
        var id = origen.value;
        lineas.forEach(function (l) {
          l.disponible = undefined;
          P.get("/stock/disponible" + P.qs({ boca_id: id, producto_id: l.producto.id })).then(function (r) {
            if (origen.value === id) { l.disponible = disponibleDeLinea(l, r.cantidad); pintar(); }
          }).catch(P.error);
        });
        mostrarDisponible(); pintar();
      });
      var lista = h("div.tabla-desplazable");
      function agregar() {
        if (!elegido) { combo.foco(); return; }
        var modo = modoCantidad();
        var n = P.cantidadDe(cantidad.value, modo === "kg" ? "KG" : null);
        if (!(n > 0)) { cantidad.focus(); return; }
        if (modo === "g") n = n / 1000;
        n = P.redondear(n, 3);
        if (!(n > 0)) { cantidad.focus(); return; }
        var porciones = modo === "porciones";
        var ex = lineas.filter(function (l) { return l.producto.id === elegido.id && !!l.porciones === porciones; })[0];
        if (ex) ex.cantidad = P.redondear(ex.cantidad + n, 3);
        else {
          var linea = { producto: elegido, cantidad: n, porciones: porciones, baja: bajaPorProducto && baja.input.checked };
          linea.disponible = disponibleDeLinea(linea, elegido.disponible);
          lineas.push(linea);
        }
        elegido = null;
        combo.limpiar();
        cantidad.value = "1";
        disponible.textContent = "";
        prepararCantidad();
        pintar();
        combo.foco();
        return true;
      }
      cantidad.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); agregar(); } });
      // Escanear el siguiente con el cursor en la cantidad: suma el que estaba y sigue con el nuevo.
      var dejarDeLeer = P.lectorCodigos(function (leido, lectura) {
        if (P.ventanasAbiertas().pop() !== m || lectura.admiteTexto) return false;
        lectura.deshacer();
        if (!elegido || agregar()) combo.leer(leido);
        else P.aviso("Revisá la cantidad y volvé a escanear el producto.", "error");
        return true;
      });
      function unidadDeLinea(l) { return l.producto.receta ? l.producto.receta.unidad : l.producto.unidad; }
      function pintar() {
        P.vaciar(lista);
        if (!lineas.length) { lista.appendChild(h("p.texto-3", "Agregá los productos de a uno (podés usar el escáner).")); return; }
        lista.appendChild(h("table.tabla", h("thead", h("tr", h("th", "Producto"), h("th.der", "Cantidad"), h("th.der", "Disponible en origen"), h("th"))),
          h("tbody", lineas.map(function (l, i) {
            var falta = l.disponible !== undefined && l.cantidad > l.disponible;
            return h("tr", h("td", h("strong", l.producto.nombre), l.producto.receta ? h("div.texto-3.chico", "Se manda «" + l.producto.receta.nombre + "»") : null,
              bajaPorProducto && lineas.length > 1 ? h("div.chico", casillaBaja(l)) : null),
              h("td.der", l.porciones ? P.f.numero(l.cantidad) + (Number(l.cantidad) === 1 ? " porción" : " porciones") : P.f.cantidad(l.cantidad, unidadDeLinea(l))),
              h("td.der" + (falta ? ".negativo" : ""), l.disponible === undefined ? "—" : P.f.cantidad(l.disponible, unidadDeLinea(l)) + (falta ? " (no alcanza)" : "")),
              h("td.acciones", P.btn("", { tipo: "texto", chico: true, icono: "cerrar", etiqueta: "Quitar", onclick: function () { lineas.splice(i, 1); actualizarBaja(); pintar(); } })));
          }))));
      }
      pintar();
      var obs = P.input({ max: 250, placeholder: "Opcional" });
      var m = P.modal({
        titulo: esEnvio ? "Enviar mercadería" : esTraspaso ? "Traspaso entre bocas" : "Pedir productos",
        subtitulo: esEnvio ? "Al despachar se descuenta de Almacén. El destino confirma en Solicitudes → Para recibir." :
          esTraspaso ? "El traspaso queda despachado y recibido en el momento. Las bajas marcadas se aplican al guardarlo." : "El origen despacha los productos y el destino confirma que los recibió.",
        ancho: "ancha",
        alCerrar: function () { dejarDeLeer(); },
        contenido: h("div.columna",
          h("div.grilla.grilla-2", P.campo("Sale de (boca de origen)", origen), P.campo("Llega a (boca de destino)", destino)),
          h("div.fila-campos", P.campo("Producto", h("div", combo.el, disponible), { clase: "crece" }), P.botonLimpiarFiltros(limpiarBusqueda),
            P.campo("Cantidad", h("div", h("div.fila.cantidad-con-unidad", cantidad, zonaUnidad), ayudaCantidad)),
            h("div.campo", h("span.campo-etiqueta", " "), P.btn("Agregar", { tipo: "celeste", icono: "mas", onclick: agregar }))),
          lista,
          baja,
          P.campo("Observaciones", obs)),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn(esEnvio ? "Despachar" : esTraspaso ? "Registrar traspaso" : "Enviar solicitud", { tipo: "primario", icono: esTraspaso ? "traspaso" : "despachar", onclick: function (ev) {
          if (elegido && P.numeroDe(cantidad.value) > 0) agregar();
          if (!destino.value) { P.aviso("Elegí la boca de destino", "error"); destino.focus(); return; }
          if (!lineas.length) { P.aviso("Agregá al menos un producto", "error"); return; }
          var cuerpo = Object.assign({
            boca_origen_id: Number(origen.value), boca_destino_id: Number(destino.value), baja_automatica: !!baja && baja.input.checked, observaciones: obs.value,
            lineas: lineas.map(function (l) {
              return { producto_id: l.producto.id, cantidad: l.cantidad, porciones: l.porciones || undefined, baja_automatica: l.baja || undefined };
            }),
          }, autorizacion || {});
          P.ejecutar(ev.currentTarget, function () {
            var envio = esEnvio ? P.post("/envios", cuerpo) : P.conConfirmacionStock(function (confirmar) {
              return P.post(esTraspaso ? "/traspasos" : "/solicitudes", Object.assign({}, cuerpo, esTraspaso ? { confirmar_fraccionado: confirmar } : { confirmar_sin_stock: confirmar }));
            }, esTraspaso ? "Confirmar saldo negativo" : "Pedir igual");
            return envio.then(function (x) {
              if (!x.encolado) P.aviso(x.mensaje, "ok");
              m.cerrar();
              if (alTerminar) alTerminar();
            });
          }).catch(function () {});
        } })],
      });
    }).catch(P.error);
  };

  P.pedirProductos = function (alTerminar) {
    P.autorizar("SOLICITUD_PRODUCTO", {}).then(function (aut) { P.formSolicitud("pedido", alTerminar, aut); }).catch(function (e) { if (e.status !== -1) P.error(e); });
  };

  P.formAjusteStock = function (alta, alTerminar) {
    if (!P.puedeAjustarStock()) return;
    var opciones = P.esAdmin() ? P.opciones("bocas") : Promise.resolve(puestosSupervision().map(opcionBoca));
    opciones.then(function (bocas) {
      var almacen = bocas.filter(function (b) { return b.es_almacen; })[0];
      var boca = P.select(bocas, almacen ? almacen.valor : null);
      var elegido = null;
      var disp = h("div.campo-ayuda");
      var combo = P.comboProducto({
        abrirAlEnfocar: false, bocaId: function () { return Number(boca.value); }, mostrarStock: true,
        alCambiarTexto: function () { elegido = null; disp.textContent = ""; },
        alElegir: function (o) { elegido = o.dato; disp.textContent = "Stock en la boca: " + P.f.cantidad(o.dato.stock_boca, o.dato.unidad); cantidad.focus(); },
      });
      var cantidad = P.input({ inputmode: "decimal", valor: "1" });
      var motivo = alta ? P.select([{ valor: "DONACION", texto: "Donación" }, { valor: "RECUENTO", texto: "Diferencia de recuento" }, { valor: "OTROS", texto: "Otro motivo" }], "DONACION") : P.select(MOTIVOS, "VENCIMIENTO");
      var obs = P.input({ max: 250, placeholder: alta ? "Ej.: caja donada por un proveedor" : "Ej.: botella rota en el traslado" });
      boca.addEventListener("change", function () { elegido = null; disp.textContent = ""; combo.limpiar(); });
      // Un código leído con el cursor en la cantidad cambia el producto, no la cantidad.
      var dejarDeLeer = P.lectorCodigos(function (leido, lectura) {
        if (P.ventanasAbiertas().pop() !== m || lectura.admiteTexto) return false;
        lectura.deshacer();
        combo.leer(leido);
        return true;
      });
      var m = P.modal({
        titulo: alta ? "Sumar stock" : "Bajar stock",
        alCerrar: dejarDeLeer,
        subtitulo: alta ? "La cantidad que ingreses se suma al stock actual de la boca elegida." : "Para productos que se rompieron, vencieron o se usaron como materia prima o insumo.",
        contenido: h("div.columna", P.campo("Boca", boca), P.campo("Producto", h("div", combo.el, disp)), P.campo("Cantidad", cantidad, { ayuda: "Ej.: 0,5 para media unidad." }), P.campo("Motivo", motivo), P.campo("Observaciones", obs)),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn(alta ? "Registrar alta" : "Dar de baja", { tipo: alta ? "primario" : "peligro-lleno", icono: alta ? "mas" : "baja", onclick: function (ev) {
          if (!elegido) { P.aviso("Elegí el producto", "error"); combo.foco(); return; }
          var cuerpo = { boca_id: Number(boca.value), producto_id: elegido.id, cantidad: P.cantidadDe(cantidad.value, elegido.unidad), motivo: motivo.value, observaciones: obs.value };
          P.ejecutar(ev.currentTarget, function () {
            return P.post(alta ? "/altas" : "/bajas", cuerpo).then(function (r) {
              if (!r.encolado) P.aviso(r.mensaje, "ok");
              m.cerrar();
              if (alTerminar) alTerminar();
            });
          }).catch(function () {});
        } })],
      });
    }).catch(P.error);
  };

  // ------------------------------------------------------------------ vista de solicitudes
  P.irASolicitudes = function (vista) {
    P.cache["solicitudes:vista"] = vista;
    delete P.cache["tabla:solicitudes-tarea-" + vista];
    P.ruta.ir(P.puedeGestionarCajas() ? "/gestion/solicitudes" : "/solicitudes");
  };

  function recibirElegidos(eleccion, recargar) {
    var filas = eleccion.filas;
    var casillas = filas.map(function (f) {
      return P.check(P.f.cantidad(f.cantidad, f.unidad) + " × " + f.producto, true,
        "Solicitud N° " + f.id + " · Desde " + f.origen + (Number(f.baja_automatica) ? " · Baja automática al recibir" : ""), actualizar);
    });
    function marcadas() { return filas.filter(function (_f, i) { return casillas[i].input.checked; }); }
    function actualizar() {
      var n = marcadas().length;
      confirmar.disabled = !n;
      confirmar.textContent = "Confirmar recepción (" + n + ")";
    }
    var confirmar = P.btn("Confirmar recepción", { tipo: "primario", onclick: function () {
      var lineas = marcadas().map(function (f) {
        return { id: f.id, producto_id: f.producto_id, producto: f.producto, cantidad: f.cantidad, unidad: f.unidad,
          boca_origen_id: f.boca_origen_id, baja_automatica: Number(f.baja_automatica) };
      });
      if (!lineas.length) return;
      casillas.forEach(function (c) { c.input.disabled = true; });
      P.ejecutar(confirmar, function () {
        return P.post("/solicitudes/recibir", { confirmar: true, boca_destino_id: filas[0].boca_destino_id, lineas: lineas })
          .then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); });
      }).catch(function () {}).finally(function () { m.cerrar(); recargar(); });
    } });
    actualizar();
    var m = P.modal({
      titulo: "Recibir en " + filas[0].destino,
      subtitulo: "Revisá las cantidades. Desmarcá lo que falta o llegó con diferencias para dejarlo pendiente.",
      contenido: h("ul.lista-simple", casillas.map(function (c) { return h("li", c); })),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), confirmar],
    });
  }

  // El listado puede estar filtrado o paginado. Revisar el envío desde el servidor
  // y enviar exactamente esa versión, incluso si cambia mientras está abierta la ventana.
  function revisarEnvio(boton, fila, accion, recargar) {
    var ruta = "/envios/" + fila.id;
    var cancelar = accion === "cancelar";
    P.ejecutar(boton, function () {
      return P.get(ruta).then(function (envio) {
        var motivo = cancelar ? P.input({ max: 255, requerido: true }) : null;
        var m = P.modal({
          titulo: (cancelar ? "Cancelar envío N° " : "Recibir envío N° ") + envio.lote,
          subtitulo: envio.origen + " → " + envio.destino + " · " + P.f.cuantos(envio.lineas.length, "renglón pendiente", "renglones pendientes"),
          contenido: h("div.columna",
            P.mensaje(cancelar ? "Estas cantidades pendientes volverán al stock de " + envio.origen + "." :
              "Revisá todos los productos pendientes de este envío, incluidos los de otras páginas.", cancelar ? "aviso" : "info"),
            motivo ? P.campo("Motivo de la cancelación", motivo, { requerido: true }) : null,
            h("ul.lista-simple", envio.lineas.map(function (l) {
              return h("li", h("div", l.producto, !cancelar && l.baja_automatica ? h("div.texto-3.chico", "Baja automática al recibir") : null),
                h("strong", P.f.cantidad(l.cantidad, l.unidad)));
            }))),
          acciones: [
            P.btn("Volver", { onclick: function () { m.cerrar(); } }),
            P.btn(cancelar ? "Confirmar cancelación" : "Confirmar recepción", {
              tipo: cancelar ? "peligro-lleno" : "primario", onclick: function (ev) {
                var cuerpo = { confirmar: true, lineas: envio.lineas };
                if (motivo) {
                  cuerpo.motivo = motivo.value.trim();
                  if (!cuerpo.motivo) { P.aviso("Indicá el motivo de la cancelación.", "error"); motivo.focus(); return; }
                }
                P.ejecutar(ev.currentTarget, function () {
                  return P.post(ruta + "/" + accion, cuerpo).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); });
                }).catch(function () {}).finally(function () { m.cerrar(); recargar(); });
              },
            }),
          ],
        });
      });
    }).catch(function () { recargar(); });
  }

  P.vistaSolicitudes = function (c, opciones) {
    opciones = opciones || {};
    var vista = P.cache["solicitudes:vista"] || "todas";
    var zona = h("div", { style: { marginTop: "14px" } });
    var tabla = null;
    function acciones(f, recargar) {
      var mias = misBocas();
      var gestionar = gestionaEnvios();
      var botones = [];
      if (f.estado === "PENDIENTE" && (P.esAdmin() || mias.indexOf(Number(f.boca_origen_id)) >= 0)) {
        botones.push(P.btn("Despachar", { tipo: "primario", chico: true, icono: "despachar", onclick: function (ev) { despachar(ev.currentTarget, f, recargar); } }));
        botones.push(P.btn("", { tipo: "texto", chico: true, icono: "cerrar", etiqueta: "Rechazar", onclick: function () { cambiar(f, "rechazar", recargar); } }));
      }
      if (f.estado === "DESPACHADA" && (P.esAdmin() || mias.indexOf(Number(f.boca_destino_id)) >= 0)) {
        if (gestionar) botones.push(P.btn("Recibir todo", { tipo: "ok", chico: true, icono: "recibir", onclick: function (ev) {
          revisarEnvio(ev.currentTarget, f, "recibir", recargar);
        } }));
        botones.push(P.btn(gestionar ? "Solo este" : "Recibí", { tipo: gestionar ? "secundario" : "ok", chico: true, icono: gestionar ? null : "recibir", titulo: "Recibir solo este renglón", onclick: function (ev) {
          P.ejecutar(ev.currentTarget, function () { return P.post("/solicitudes/" + f.id + "/recibir", {}).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); recargar(); }); }).catch(function () {});
        } }));
      }
      if (f.estado === "DESPACHADA" && gestionar && (P.esAdmin() || mias.indexOf(Number(f.boca_origen_id)) >= 0)) {
        botones.push(P.btn("Cancelar envío", { tipo: "peligro", chico: true, onclick: function (ev) {
          revisarEnvio(ev.currentTarget, f, "cancelar", recargar);
        } }));
      }
      return botones;
    }
    function despachar(boton, f, recargar) {
      // Sin punto de miles: lo que figura en el campo es lo que se vuelve a leer.
      var pedida = String(Number(f.cantidad)).replace(".", ",");
      var cant = P.input({ inputmode: "decimal", valor: pedida });
      var m = P.modal({
        titulo: "Despachar solicitud N° " + f.id, subtitulo: f.producto + " · de " + f.origen + " a " + f.destino,
        contenido: P.campo("Cantidad que despachás", cant, { ayuda: "Si no alcanza, podés mandar menos de lo pedido." }),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Despachar", { tipo: "primario", icono: "despachar", onclick: function (ev) {
          P.ejecutar(ev.currentTarget, function () {
            return P.conConfirmacionStock(function (confirmar) {
              return P.post("/solicitudes/" + f.id + "/despachar", { cantidad: P.cantidadDe(cant.value, f.unidad), confirmar_fraccionado: confirmar });
            }, "Confirmar saldo negativo").then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); m.cerrar(); recargar(); });
          }).catch(function () {});
        } })],
      });
    }
    function cambiar(f, accion, recargar) {
      P.pedirTexto(accion === "rechazar" ? "Rechazar la solicitud N° " + f.id : "Anular la solicitud N° " + f.id, { etiqueta: "Motivo", aceptar: accion === "rechazar" ? "Rechazar" : "Anular", peligro: true }).then(function (motivo) {
        if (motivo === null) return;
        P.post("/solicitudes/" + f.id + "/" + accion, { motivo: motivo }).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); recargar(); }).catch(P.error);
      });
    }
    function pintar() {
      var tarea = vista === "despachar" || vista === "recibir";
      tabla = P.tabla({
        listado: "solicitudes", claveEstado: (tarea ? "solicitudes-tarea-" : "solicitudes-") + vista,
        filtrosFijos: tarea ? { tarea: vista, f_estado: vista === "despachar" ? "PENDIENTE" : "DESPACHADA" } : vista === "no_recibidas" ? { f_recibida: "0" } : {},
        filtrosOcultos: tarea ? ["estado", "recibida"] : vista === "no_recibidas" ? ["recibida"] : [],
        placeholderBuscar: "Producto, boca o pedido",
        acciones: acciones,
        seleccion: vista === "recibir" ? {
          singular: "renglón", plural: "renglones", grupoVisible: "boca_destino_id",
          ayuda: gestionaEnvios() ? "«Recibir todo» incluye lo pendiente de ese envío en todas las páginas. Para una recepción parcial, marcá los productos de una misma boca." :
            "Marcá un producto y usá la casilla superior para elegir todos los de ese destino en esta página.",
          etiquetaTodos: "Elegir todos los productos de este destino en la página",
          acciones: [{ texto: "Recibir seleccionados", icono: "recibir", tipo: "ok", accion: recibirElegidos }],
        } : null,
        celdas: {
          cantidad: function (v, f) { return P.f.cantidad(v, f.unidad); },
          producto: function (v, f) {
            if (f.estado !== "DESPACHADA") return v;
            return h("div", P.textoTabla(v), h("div.chico.texto-3", "Envío N° " + (f.lote || f.id) + (Number(f.baja_automatica) ? " · Baja al recibir" : "")));
          },
        },
        tituloVacio: vista === "despachar" ? "No hay nada para despachar" : vista === "recibir" ? "No hay nada en camino" : "No hay solicitudes",
      });
      P.reemplazar(zona, tabla.el);
    }
    c.appendChild(P.segmentado([
      { valor: "despachar", texto: "Para despachar" }, { valor: "recibir", texto: "Para recibir" }, { valor: "no_recibidas", texto: "No recibidas" }, { valor: "todas", texto: "Todas" },
    ], vista, function (v) { vista = v; P.cache["solicitudes:vista"] = v; pintar(); }));
    c.appendChild(zona);
    pintar();
    P.alAvisos = function () { if (tabla && (vista === "despachar" || vista === "recibir")) tabla.recargar(); };
    P.alSalir(function () { P.alAvisos = null; });
    return { recargar: function () { if (tabla) tabla.recargar(); } };
  };

  P.ruta.registrar(/^\/solicitudes$/, function (c) {
    var v = null;
    var enviar = P.botonEnviarMercaderia(function () { v.recargar(); });
    c.appendChild(h("div.pagina-cabecera",
      h("div", h("h1.titulo-pagina", "Solicitudes"), h("p.subtitulo", P.ayudaAlmacen() || "Pedidos de productos entre bocas. La boca de origen despacha y la de destino confirma que lo recibió.")),
      h("div.pagina-acciones", enviar, P.btn("Pedir productos", { tipo: enviar ? "secundario" : "primario", icono: "mas", onclick: function () { P.pedirProductos(function () { v.recargar(); }); } }))));
    v = P.vistaSolicitudes(c);
  }, { titulo: "Solicitudes" });

  P.ruta.registrar(/^\/stock$/, function (c) {
    var puesto = P.puesto() || {};
    c.appendChild(h("div.pagina-cabecera", h("div", h("h1.titulo-pagina", "Stock"), h("p.subtitulo", "Lo que figura en el sistema para tus bocas."))));
    c.appendChild(P.tabla({ listado: "stock", claveEstado: "stock-cajero-" + (puesto.boca_id || "todas"),
      filtrosIniciales: puesto.boca_id ? { boca: String(puesto.boca_id) } : {}, celdas: { cantidad: P.cantidadPorBoca } }).el);
  }, { titulo: "Stock" });

  // ------------------------------------------------------------------ mis ventas (cajero)
  function puedeAnular() {
    return P.esAdmin() || !!Number(P.estado.sesion.usuario.puede_anular_ticket);
  }

  // Anular deja dos cosas por hacer: devolver el efectivo y, si fue un error, cobrar bien. En la
  // caja de esa venta se muestran en una ventana, no en un aviso que se va solo.
  function ventaAnulada(d, r) {
    if (!P.puedeCobrarDeNuevo(d.venta)) {
      P.aviso(r.mensaje + (r.devolver_efectivo ? ". Corresponde devolver " + P.f.pesos(r.devolver_efectivo) + " en efectivo." : ""), "ok", 8000);
      return;
    }
    var m = P.modal({
      titulo: r.mensaje,
      contenido: h("div.columna",
        r.devolver_efectivo ? h("div.vuelto", h("span", "Devolvé en efectivo"), h("strong", P.f.pesos(r.devolver_efectivo))) : null,
        h("p", { style: { margin: 0 } }, "Si hubo un error al cobrar, podés cobrarla de nuevo sin volver a cargar los productos.")),
      acciones: [
        P.btn("Listo", { onclick: function () { m.cerrar(); } }),
        P.btn("Cobrar de nuevo", { tipo: "primario", icono: "vender", onclick: function () { m.cerrar(); P.cobrarDeNuevo(d); } }),
      ],
    });
  }

  function anularConMotivo(d, motivo, alTerminar) {
    var pedido = d.venta.solicitud_anulacion;
    return P.post("/ventas/" + d.venta.id + "/anular", { motivo: motivo, solicitud_id: pedido && pedido.id }).then(function (r) {
      if (alTerminar) alTerminar();
      if (P.consultarAvisos) P.consultarAvisos();
      if (!r.encolado) ventaAnulada(d, r);
    });
  }

  P.anularVenta = function (d, alTerminar) {
    var v = d.venta;
    var directa = puedeAnular();
    var titulo = (directa ? "Anular la venta N° " : "Solicitar anulación de la venta N° ") + (v.numero_ticket || v.id) + " · " + v.boca;
    var nota = directa ? "Si se cobró en efectivo, la devolución se registra en " + v.caja + "." : "El administrador revisará la venta y el motivo del pedido.";
    P.pedirTexto(titulo, { etiqueta: "Motivo", requerido: true, aceptar: directa ? "Confirmar anulación" : "Enviar pedido",
      peligro: directa, subtitulo: "Total " + P.f.pesos(v.total) + ". " + nota }).then(function (motivo) {
      if (!motivo) return;
      if (directa) return anularConMotivo(d, motivo, alTerminar);
      return P.post("/permisos", { tipo: "ANULAR_VENTA", referencia_id: v.id, detalle: motivo }).then(function (r) {
        if (!r.encolado) P.aviso(r.mensaje + " Te avisamos acá cuando responda.", "ok", 8000);
        if (alTerminar) alTerminar();
        if (P.consultarAvisos) P.consultarAvisos();
      });
    }).catch(P.error);
  };

  P.verVenta = function (id, alCambiar) {
    P.get("/ventas/" + id).then(function (d) {
      var v = d.venta;
      var pedido = v.solicitud_anulacion;
      var accion = puedeAnular() ? (pedido ? "Confirmar anulación" : "Anular ticket") : "Solicitar anulación";
      // Nota de la venta: para completar después lo que se cobró rápido (cabaña, parcela, quién retira).
      var puestoActual = P.puesto() || {};
      var conNota = !!v.observaciones || d.items.some(function (i) { return i.unidad === "DIA"; }) || !!(puestoActual.opciones && puestoActual.opciones.alquileres);
      var zonaNota = h("div.venta-nota");
      function pintarNota() {
        P.reemplazar(zonaNota,
          h("div", h("span.campo-etiqueta", "Nota de la venta"), h("div", v.observaciones || h("span.texto-3", "Sin nota"))),
          v.estado !== "ANULADA" ? P.btn(v.observaciones ? "Editar nota" : "Agregar nota", { tipo: "texto", chico: true, icono: "editar", onclick: editarNota }) : null);
      }
      function editarNota() {
        P.pedirTexto("Nota de la venta N° " + (v.numero_ticket || v.id), { etiqueta: "Nota", valor: v.observaciones || "", max: 255, aceptar: "Guardar nota",
          placeholder: "Cabaña, parcela, quién retira…", subtitulo: "Sale en el ticket cuando se vuelve a imprimir. No cambia los importes." }).then(function (texto) {
          if (texto === null) return;
          P.post("/ventas/" + v.id + "/nota", { nota: texto }).then(function (r) {
            if (r.encolado) return;
            v.observaciones = r.observaciones || null;
            P.aviso(r.mensaje, "ok");
            pintarNota();
          }).catch(P.error);
        });
      }
      if (conNota) pintarNota();
      var deNuevo = v.estado === "ANULADA" && P.puedeCobrarDeNuevo(v);
      var devuelto = v.estado !== "ANULADA" ? 0 : d.pagos && d.pagos.length
        ? d.pagos.reduce(function (s, p) { return s + (p.forma === "EFECTIVO" ? Number(p.importe) : 0); }, 0)
        : v.forma_pago === "EFECTIVO" ? Number(v.total) : 0;
      function anular(ev) {
        if (!puedeAnular() || !pedido) { m.cerrar(); P.anularVenta(d, alCambiar); return; }
        // El pedido ya trae el motivo y está a la vista: se confirma una sola vez.
        P.ejecutar(ev.currentTarget, function () {
          return anularConMotivo(d, pedido.detalle || "Pedido N° " + pedido.id, function () { m.cerrar(); if (alCambiar) alCambiar(); });
        }).catch(function () {});
      }
      var m = P.modal({
        titulo: "Ticket N° " + (v.numero_ticket || v.id), subtitulo: P.f.fechaHora(v.fecha) + " · " + v.boca + " · " + v.caja + " · " + v.usuario_nombre,
        ancho: "ancha",
        contenido: h("div.columna",
          v.estado === "ANULADA" ? P.mensaje("Anulada por " + v.anulada_por + " el " + P.f.fechaHora(v.anulada_fecha) + ": " + String(v.anulacion_motivo || "sin motivo").replace(/[.\s]+$/, "") + "." +
            (devuelto > 0 ? " Se devuelve en efectivo: " + P.f.pesos(devuelto) + "." : ""), "error") : null,
          pedido ? P.mensaje("Pendiente de anulación. " + pedido.usuario_nombre + " la solicitó el " + P.f.fechaHora(pedido.fecha_solicitud) + ". Motivo: " + (pedido.detalle || "Sin detalle"), "aviso") : null,
          h("div.tabla-desplazable", h("table.tabla", h("thead", h("tr", h("th", "Producto"), h("th.der", "Cantidad"), h("th.der", "Unitario"), h("th.der", "Subtotal"))),
            h("tbody", d.items.map(function (i) {
              // Alquiler por día: cantidad × días, con el precio por día.
              var porDia = i.unidad === "DIA" && i.dias;
              return h("tr", h("td", i.descripcion),
                h("td.der", porDia ? P.f.numero(i.unidades) + " × " + P.f.numero(i.dias) + (Number(i.dias) === 1 ? " día" : " días") : P.f.numero(i.cantidad)),
                h("td.der", P.f.pesos(i.precio_unitario) + (porDia ? "/día" : "")), h("td.der", P.f.pesos(i.subtotal)));
            })),
            h("tfoot", h("tr", h("td", { colspan: "3" }, "Total"), h("td.der", P.f.pesos(v.total)))))),
          conNota ? zonaNota : null,
          h("div.datos",
            P.dato("Forma de pago", v.forma_pago === "MIXTO" && d.pagos && d.pagos.length
              ? d.pagos.map(function (p) { return (P.FORMAS[p.forma] || p.forma) + " " + P.f.pesos(p.importe); }).join(" · ")
              : P.FORMAS[v.forma_pago] || v.forma_pago), v.codigo_pago ? P.dato("Código de pago", v.codigo_pago) : null,
            v.forma_pago === "EFECTIVO" ? P.dato("Recibido / vuelto", P.f.pesos(v.recibido) + " / " + P.f.pesos(v.vuelto)) : null,
            d.afiliado ? P.dato("Cliente", [d.afiliado.nombre, d.afiliado.dni && "DNI " + d.afiliado.dni,
              d.afiliado.legajo && "Legajo " + d.afiliado.legajo].filter(Boolean).join(" · ")) : null,
            P.dato("Tickets impresos", String(v.impresiones || 0)))),
        acciones: [
          v.estado !== "ANULADA" && (!pedido || puedeAnular()) ? P.btn(accion, { tipo: puedeAnular() ? "peligro" : "secundario", icono: "borrar", onclick: anular }) : null,
          P.btn("Imprimir ticket", { tipo: deNuevo ? "secundario" : "primario", icono: "imprimir", onclick: function () { P.reimprimirVenta(v.id); } }),
          deNuevo ? P.btn("Cobrar de nuevo", { tipo: "primario", icono: "vender", onclick: function () { m.cerrar(); P.cobrarDeNuevo(d); } }) : null,
        ],
      });
    }).catch(P.error);
  };

  function tablaVentasCaja(clave, alcance, alError) {
    var tabla = P.tabla({
      listado: "ventas", claveEstado: clave, filtrosFijos: alcance, filtrosOcultos: ["boca", "caja", "usuario"],
      placeholderBuscar: "Ticket (#123), cliente o cajero…",
      columnasOcultas: ["boca"],
      alClickFila: function (f) { P.verVenta(f.id, tabla.recargar); },
      alError: alError,
    });
    return tabla;
  }

  P.ruta.registrar(/^\/caja\/(\d+)\/ventas$/, function (c, params) {
    var cajaId = params[0];
    return P.get("/cajas/" + cajaId).then(function (d) {
      c.appendChild(h("div.pagina-cabecera", h("div",
        h("a.volver", { href: "#/caja/" + cajaId }, P.icono("volver"), "Volver a la caja"),
        h("h1.titulo-pagina", "Ventas de " + d.caja.nombre))));
      c.appendChild(tablaVentasCaja("ventas-caja-" + cajaId, { f_caja: cajaId }).el);
    });
  }, { cajas: true, titulo: "Ventas de la caja" });

  P.ruta.registrar(/^\/mis-ventas$/, function (c) {
    var ambito = "turno";
    var zona = h("div", { style: { marginTop: "14px" } });
    var selector = P.segmentado([{ valor: "turno", texto: "Mi turno" }, { valor: "caja", texto: "Todas las de la caja" }], ambito, function (v) {
      if (v === "caja" && !P.puedeGestionarCajas()) {
        P.conAutorizacion("VER_VENTAS_CAJA", { detalle: "Ver todas las ventas de la caja" }, function (aut) { return P.post("/ventas/ver-caja", aut); })
          .then(function () { ambito = "caja"; pintar(); })
          .catch(function (e) { selector.fijar(ambito); if (e.status !== -1) P.error(e); });
        return;
      }
      ambito = v;
      pintar();
    });
    if (!P.puedeGestionarCajas()) selector.setAttribute("data-sin-reanudar", "");
    c.appendChild(h("div.pagina-cabecera", h("div",
      h("a.volver", { href: "#/mi-caja" }, P.icono("volver"), "Volver a la caja"),
      h("h1.titulo-pagina", "Mis ventas"), h("p.subtitulo", "Tocá una venta para ver el detalle, reimprimir el ticket o gestionar su anulación."))));
    c.appendChild(selector);
    c.appendChild(zona);
    function pintar() {
      var tabla = tablaVentasCaja("mis-ventas-" + ambito, { ambito: ambito }, function (e) {
        if (e.codigo === "SIN_AUTORIZACION") { ambito = "turno"; selector.fijar("turno"); pintar(); }
      });
      P.reemplazar(zona, tabla.el);
    }
    pintar();
  }, { titulo: "Mis ventas", local: true });
})();
