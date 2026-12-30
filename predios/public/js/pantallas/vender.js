/* Vender: punto de venta de cada caja. Pensado para el teclado y el escáner de códigos:
   el escáner "escribe" el código y presiona Enter. En Recepción cada selección agrega
   una fila, aunque se repita el producto. En las bocas que alquilan los alquileres se
   cobran por día: cantidad × días, sin depender del stock, con una nota para completar después.
   Desde el sistema general (Mi AJB) la misma pantalla se abre como vista de cualquier caja:
   muestra lo que ve quien cobra y deja armar una venta, pero no registra cobros. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  var FORMAS = [
    { valor: "EFECTIVO", texto: "Efectivo", icono: "efectivo" },
    { valor: "QR", texto: "QR", icono: "qr" },
    { valor: "TARJETA_DEBITO", texto: "Débito", icono: "tarjeta" },
    { valor: "TARJETA_CREDITO", texto: "Crédito", icono: "tarjeta" },
    { valor: "TRANSFERENCIA", texto: "Transferencia", icono: "transferencia" },
    { valor: "SALDO", texto: "Saldo", icono: "saldo" },
  ];

  function vacia() { return { items: [], huesped: null, forma: "EFECTIVO", recibido: "", codigo: "", nota: "" }; }

  // Un tarifario completo son decenas de alquileres («cabaña 14 afiliado…», «cabañas invitados…»).
  // Cuando son muchos se ofrecen por grupo: la primera palabra del nombre, sin distinguir tildes,
  // mayúsculas ni plurales. El título del grupo es lo que todos sus nombres tienen en común.
  var ALQUILERES_SIN_GRUPOS = 12;
  var PALABRAS_DE_ENLACE = ["y", "o", "de", "del", "el", "la", "los", "las", "con", "para"];
  function palabrasDe(nombre) {
    var texto = String(nombre || "").normalize("NFC"), lista = [], patron = /[0-9A-Za-z\u00c0-\u024f]+/g, m;
    while ((m = patron.exec(texto))) {
      var clave = m[0].toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      // «mesa» y «mesas», «salón» y «salones» son la misma palabra.
      if (clave.length > 3) clave = clave.replace(/e?s?$/, "");
      var fin = m.index + m[0].length;
      lista.push({ clave: clave, fin: texto[fin] === "." ? fin + 1 : fin });
    }
    return { texto: texto, lista: lista };
  }
  function agruparAlquileres(productos) {
    var grupos = [], porClave = {}, enGrupos = {};
    productos.forEach(function (p) {
      var nombre = palabrasDe(p.nombre);
      var clave = nombre.lista.length ? nombre.lista[0].clave : "";
      var grupo = porClave[clave];
      if (!grupo) { grupo = porClave[clave] = { clave: clave, productos: [], nombres: [] }; grupos.push(grupo); }
      grupo.productos.push(p);
      grupo.nombres.push(nombre);
      nombre.lista.forEach(function (w) { (enGrupos[w.clave] = enGrupos[w.clave] || {})[clave] = true; });
    });
    grupos.forEach(function (grupo) {
      var primero = grupo.nombres[0].lista, comunes = 1;
      // «diciembre», «afiliado» y otras palabras que están en medio tarifario no distinguen un grupo.
      while (grupo.nombres.length > 1 && comunes < 3 && comunes < primero.length &&
        Object.keys(enGrupos[primero[comunes].clave]).length * 2 < grupos.length &&
        grupo.nombres.every(function (n) { return n.lista[comunes] && n.lista[comunes].clave === primero[comunes].clave; })) comunes++;
      while (comunes > 1 && PALABRAS_DE_ENLACE.indexOf(primero[comunes - 1].clave) >= 0) comunes--;
      // De las formas en que se escribió («dormi», «dormis»), la más usada.
      var veces = {}, titulo = "";
      grupo.nombres.forEach(function (n) {
        var t = n.lista.length ? n.texto.slice(0, n.lista[comunes - 1].fin).trim() : "Otros";
        veces[t] = (veces[t] || 0) + 1;
        if (!titulo || veces[t] > veces[titulo]) titulo = t;
      });
      grupo.titulo = titulo.charAt(0).toUpperCase() + titulo.slice(1);
      delete grupo.nombres;
    });
    return grupos.sort(function (a, b) { return a.titulo.localeCompare(b.titulo, "es", { sensitivity: "base", numeric: true }); });
  }

  // Pantalla de venta de una caja. Con `puesto.vista` (abierta desde el sistema general) se ve
  // igual que en el camping, pero no cobra ni cambia nada de la caja.
  function pantallaVenta(c, puesto) {
    var vista = !!puesto.vista;
    var miramar = (P.predioCodigo || P.estado.sesion?.predio?.codigo) === "MIRAMAR";
    var claveBorrador = (vista ? "predio.vista-venta." + (P.predioCodigo || "") + "." : "predio.venta.") + puesto.caja_id;
    var datosPrevios = P.continuidad.datosPantalla();
    if (datosPrevios && datosPrevios.caja !== puesto.caja_id) datosPrevios = null;
    var estado = vacia();
    if (datosPrevios && datosPrevios.venta) estado = Object.assign(estado, datosPrevios.venta);
    else {
      try { var b = JSON.parse(sessionStorage.getItem(claveBorrador) || "null"); if (b && b.items) estado = Object.assign(estado, b); } catch (e) { /* nada */ }
    }
    var opcionesBoca = puesto.opciones || { transferencia: true, dividir: true, alquileres: false };
    var recepcion = !!opcionesBoca.recepcion;
    var ordenCompra = !recepcion && !!opcionesBoca.orden_compra;
    if (!recepcion && usaPlanilla()) {
      if (estado.forma === "DESCUENTO") estado.forma = "SALDO";
      if (estado.segunda === "DESCUENTO") estado.segunda = "SALDO";
      estado.huesped = null;
    }
    if (!recepcion && usaTurismo()) {
      if (estado.forma === "DESCUENTO_TURISMO") estado.forma = "EFECTIVO";
      if (estado.segunda === "DESCUENTO_TURISMO") estado.segunda = null;
    }
    if (!ordenCompra) {
      if (estado.forma === "ORDEN_COMPRA") estado.forma = "EFECTIVO";
      if (estado.segunda === "ORDEN_COMPRA") estado.segunda = null;
    }
    // En Recepción la planilla se completa a mano. Sólo las órdenes de las
    // demás bocas usan el cupo que Administración asignó en Gestión.
    var formas = FORMAS.filter(function (f) { return f.valor !== "TRANSFERENCIA" || opcionesBoca.transferencia; });
    if (recepcion) formas.push(
      { valor: "DESCUENTO", texto: "Descuento por planilla", icono: "planilla" },
      { valor: "DESCUENTO_TURISMO", texto: "Descuento Turismo", icono: "planilla" });
    if (ordenCompra) formas.push({ valor: "ORDEN_COMPRA", texto: "Orden de compra", icono: "planilla" });
    if (vista || (ordenCompra && estado.cliente && !estado.cliente.afiliado_id)) estado.cliente = null;
    if (recepcion && estado.cliente) {
      // Borradores anteriores a la separación de planillas y órdenes.
      delete estado.cliente.habilitado_descuento;
      delete estado.cliente.disponible;
    }
    if (!opcionesBoca.transferencia) {
      if (estado.forma === "TRANSFERENCIA") estado.forma = "EFECTIVO";
      if (estado.segunda === "TRANSFERENCIA") estado.segunda = null;
    }
    if (!opcionesBoca.dividir) estado.segunda = null;
    estado.items = (estado.items || []).filter(function (it) { return it && it.producto && (opcionesBoca.alquileres || !it.dias); });
    estado.items.forEach(function (it) { if (it.dias) { it.cantidad = Math.max(1, Math.round(it.cantidad) || 1); it.dias = Math.max(1, Math.round(it.dias) || 1); } });
    if (!segundaPermitida(estado.segunda)) estado.segunda = null;
    var ultimaVenta = datosPrevios ? datosPrevios.ultimaVenta : null;
    if (!ultimaVenta) {
      try { ultimaVenta = Number(sessionStorage.getItem("predio.ultima-venta." + puesto.caja_id)) || null; } catch (e) { /* nada */ }
    }

    function guardarBorrador() {
      try { sessionStorage.setItem(claveBorrador, JSON.stringify(estado)); } catch (e) { /* sin almacenamiento */ }
    }

    // ---------------------------------------------------------------- cabecera
    c.appendChild(h("div.vender-cabecera",
      h("div.vender-titulo", h("h1.titulo-pagina", "Vender"),
        vista ? (puesto.variasCajas ? P.btn("Ver otra caja", { tipo: "secundario", icono: "caja", onclick: function () { P.ruta.ir("/vender?elegir=1"); } }) : null)
          : h("div.vender-titulo-acciones",
            P.btn("Reimprimir último", { tipo: "suave", icono: "imprimir", onclick: function () {
              if (!ultimaVenta) { P.aviso("Todavía no hiciste ventas en esta caja desde esta PC. Buscalas en Caja > Mis ventas.", "error"); return; }
              P.reimprimirVenta(ultimaVenta);
            } }),
            P.btn(miramar && !P.puedeGestionarCajas() ? "Terminar turno" : "Cerrar caja", { tipo: "secundario", icono: "candado", onclick: function () { P.cerrarCaja(puesto.caja_id); } })))));
    if (vista) {
      c.appendChild(h("div.vender-vista", P.mensaje(h("div",
        h("strong", "Estás viendo " + puesto.boca + " · " + puesto.caja + " desde Mi AJB. "),
        "Ves lo mismo que quien cobra: productos, precios, stock" + (opcionesBoca.alquileres ? ", alquileres" : "") + " y medios de pago, y podés armar una venta para ver el total. Los cobros se registran en las PCs del camping. ",
        puesto.ocupante ? "Ahora la atiende " + puesto.ocupante + (puesto.ocupada_desde ? " (turno del " + P.f.fechaHora(puesto.ocupada_desde) + ")." : ".") : "Ahora no tiene un turno abierto."), "info")));
    }
    // Quien atiende la caja ya tiene «Stock» y «Mi caja» en el menú; Administración y Supervisión, no.
    if (vista || P.puedeGestionarCajas()) c.appendChild(h("nav.vender-acciones", { "aria-label": "Acciones de caja" },
      P.btn("Stock", { tipo: "suave", chico: true, icono: "stock", onclick: function () { P.ruta.ir("/stock"); } }),
      P.btn("Caja", { tipo: "suave", chico: true, icono: "caja", onclick: function () { P.ruta.ir(vista ? "/caja/" + puesto.caja_id : "/mi-caja"); } })));

    // ---------------------------------------------------------------- productos
    var lecturaPegada = null;
    var combo = P.comboProducto({
      venta: true, mostrarStock: true, limpiarAlElegir: true, autofocus: true, abrirAlEnfocar: false,
      bocaId: function () { return puesto.boca_id; },
      vistaCaja: vista ? function () { return puesto.caja_id; } : null,
      placeholder: "Escaneá el código o escribí el producto  (F2)",
      alElegir: function (o) { agregar(o.dato); },
      alEnterSinCoincidencia: function (texto) {
        if (!texto) return;
        // El lector escribió a continuación de algo a medio buscar: vale el código solo.
        if (lecturaPegada && lecturaPegada.texto === texto) { combo.leer(lecturaPegada.codigo); return; }
        // El aviso de producto ausente es de quien cobra para Administración: en la vista sólo se informa.
        if (vista) {
          P.aviso("«" + texto + "» no está entre lo que esta boca puede vender ahora" + (miramar
            ? ". Revisá si ingresó el producto o su insumo en esta boca. También puede faltarle precio o stock, o ser de uso interno."
            : ": puede faltarle precio o stock, o ser de uso interno. Revisalo en Gestión > Productos."), "info", 8000);
          return;
        }
        buscarProductoAusente(texto);
      },
    });
    var tablaItems = h("div.vender-items");
    var detalleVenta = h("div.hoja", tablaItems);
    var camposItems = [];
    var actualizarRenglon = [];
    var resaltar = null;
    // Alquileres por día de la boca: cuántos hay y cuántos quedan libres hoy.
    var zonaAlquileres = h("div", { hidden: true });
    var disponibilidad = {};
    var grupoAbierto = null;
    var izquierda = h("div.columna",
      h("div.hoja.vender-buscador", combo.el,
        vista ? null : h("div.vender-ayuda",
          P.btn("¿No aparece el producto?", { tipo: "texto", chico: true, icono: "buscar", onclick: function () { buscarProductoAusente(combo.input.value.trim()); } }))),
      recepcion ? [detalleVenta, zonaAlquileres] : [zonaAlquileres, detalleVenta]);

    function botonAlquiler(p) {
      var sinPrecio = !(Number(p.precio_venta) > 0);
      var completo = p.existentes != null && p.libres === 0;
      var situacion = p.existentes == null ? (p.ocupados ? P.f.numero(p.ocupados) + (p.ocupados === 1 ? " cobrado" : " cobrados") + " para hoy" : null)
        : P.f.numero(p.libres) + (p.libres === 1 ? " libre" : " libres") + " de " + P.f.numero(p.existentes);
      return h("button.alquiler" + (completo ? ".alquiler-completo" : ""), { type: "button", disabled: sinPrecio,
        title: sinPrecio ? "Falta cargarle el precio por día" : completo ? "Hoy no quedan libres. Se puede cobrar igual." : "Sumar a la venta",
        onclick: function () {
          agregar({ id: p.id, nombre: p.nombre, codigo: p.codigo, precio_venta: Number(p.precio_venta), destino: "ALQUILER", unidad: null, stock_boca: 0, por_dia: true });
        } },
      h("strong", p.nombre),
      h("span.alquiler-precio", sinPrecio ? "Sin precio" : P.f.pesos(p.precio_venta) + " por día"),
      situacion ? h("span.alquiler-situacion", situacion) : null);
    }
    function pintarAlquileres(productos) {
      zonaAlquileres.hidden = false;
      var grupos = productos.length > ALQUILERES_SIN_GRUPOS ? agruparAlquileres(productos) : [];
      var ayuda = h("span.texto-3.chico");
      var lista = h("div.alquileres-lista");
      var botones = grupos.length < 2 ? [] : grupos.map(function (g) {
        return h("button.alquiler-grupo", { type: "button", onclick: function () { abrir(g); } }, g.titulo);
      });
      function abrir(grupo) {
        grupoAbierto = grupo ? grupo.clave : null;
        botones.forEach(function (b, i) { b.setAttribute("aria-pressed", String(grupos[i] === grupo)); });
        var visibles = !botones.length ? productos : grupo ? grupo.productos : [];
        P.reemplazar(lista, visibles.map(botonAlquiler));
        lista.hidden = !visibles.length;
        ayuda.textContent = botones.length && !grupo ? "Tocá qué se alquila y después elegí la tarifa."
          : recepcion ? "Cada toque agrega un renglón. Ajustá la cantidad y los días en cada uno."
          : "Tocá uno para sumarlo y después ajustá la cantidad y los días.";
      }
      P.reemplazar(zonaAlquileres, h("section.hoja.alquileres", { "aria-label": "Alquileres por día" },
        h("div.alquileres-cabecera", h("h2", "Alquileres por día"), productos.length ? ayuda : null),
        botones.length ? h("div.alquileres-grupos", { role: "group", "aria-label": "Qué se alquila" }, botones) : null,
        productos.length ? lista : h("p.texto-3", { style: { margin: 0 } }, P.esAdmin()
          ? "Todavía no hay alquileres. Crealos en Gestión > Productos con destino «Alquiler» y su precio por día: aparecen acá sin cargar stock."
          : "Todavía no hay alquileres cargados. Pedile al administrador que los cree como productos de destino «Alquiler».")));
      abrir(grupos.filter(function (g) { return g.clave === grupoAbierto; })[0] || null);
    }
    function cargarAlquileres() {
      if (!opcionesBoca.alquileres) return;
      P.get("/ventas/alquileres" + P.qs({ vista_caja: vista ? puesto.caja_id : null })).then(function (r) {
        if (!c.isConnected || !r.habilitado) return;
        disponibilidad = {};
        (r.productos || []).forEach(function (p) { disponibilidad[p.id] = p; });
        pintarAlquileres(r.productos || []);
        // Actualiza el aviso de «quedan N libres» si nadie está escribiendo en la lista.
        if (estado.items.some(function (it) { return it.dias; }) && !tablaItems.contains(document.activeElement)) pintarItems();
      }).catch(function () { /* el buscador sigue funcionando sin el panel */ });
    }

    function buscarProductoAusente(texto, anterior) {
      combo.limpiar();
      var avisosPrevios = document.getElementById("avisos");
      if (avisosPrevios) P.vaciar(avisosPrevios);
      var ayudaBusqueda = miramar
        ? "Acá aparecen los productos que ingresaron en esta boca, aunque estén agotados o sin precio. Para las porciones cuenta el ingreso del insumo." +
          (opcionesBoca.alquileres ? " Los alquileres por día no requieren stock." : "")
        : "Buscá y elegí el producto de la lista. Acá podés consultar todo el catálogo, incluidos los productos agotados o sin precio.";
      var ayudaAviso = miramar
        ? "Si no aparece, escribí el nombre o el código y tocá «Enviar aviso» para que lo revise el administrador."
        : "Si tampoco lo encontrás en el catálogo, podés enviar la búsqueda al administrador.";
      var consulta = { producto: null, estado: "NO_ENCONTRADO" };
      var busquedaResuelta = null;
      var pedidoConsulta = 0;
      var enviando = false;
      var buscador = P.combo({
        placeholder: miramar ? "Escaneá el código o escribí el nombre" : "Escaneá el código o buscá en todos los productos",
        textoLibre: true, elegirUnico: false, abrirAlEnfocar: true,
        buscar: function (busqueda) {
          return P.get("/productos/buscar" + P.qs({ q: busqueda, contexto: "aviso", boca_id: puesto.boca_id })).then(function (productos) {
            return productos.map(function (p) {
              return { valor: p.id, texto: p.nombre, codigo: p.codigo, exacto: p.exacto, requiereEleccion: !!p.sugerido, dato: p, busqueda: busqueda,
                detalle: [p.codigo ? "Código " + p.codigo : null, miramar && p.receta ? "Sale de " + p.receta.nombre : null,
                  P.detalleStockProducto(p, true), Number(p.precio_venta) > 0 ? null : "Sin precio", p.destino === "USO_INTERNO" ? "Uso interno" : null].filter(Boolean).join(" · "),
                lado: Number(p.precio_venta) > 0 ? P.f.pesos(p.precio_venta) : "Sin precio" };
            });
          });
        },
        alCambiarTexto: function () { pedidoConsulta++; busquedaResuelta = null; consulta = { producto: null, estado: "NO_ENCONTRADO" }; pintarConsulta(); },
        alElegir: function (o) { fijarProducto(o.dato, o.busqueda); },
        alEnterSinCoincidencia: function () { consultar().catch(function (e) { P.reemplazar(informacion, P.mensaje(e.message, "error")); }); },
      });
      buscador.input.value = texto || "";
      var informacion = h("div.columna", { "aria-live": "polite" });
      var enviar = P.btn("Enviar aviso", { tipo: "primario", icono: "mensaje", onclick: function () {
        if (enviando) return;
        var busqueda = busquedaResuelta || buscador.input.value.trim();
        if (!consulta.producto && busqueda.length < 2) { buscador.foco(); return; }
        if (soloInformar()) { m.cerrar(); return; }
        enviando = true;
        buscador.input.disabled = true;
        P.ejecutar(enviar, function () {
          return consultar().then(function (r) {
            if (soloInformar()) return;
            if (r.estado === "DISPONIBLE" && r.producto) { m.cerrar(); combo.limpiar(); agregar(r.producto); return; }
            return P.post("/ventas/avisar-sin-stock", { producto_id: r.producto ? r.producto.id : null, busqueda: busqueda, cantidad: 1, confirmar: true }).then(function (aviso) {
              m.cerrar(); combo.limpiar();
              P.aviso(aviso.mensaje || "Aviso enviado al administrador", "ok");
            });
          });
        }).catch(function (e) { P.reemplazar(informacion, P.mensaje(e.message, "error")); }).finally(function () { enviando = false; buscador.input.disabled = false; enviar.disabled = !consulta.producto && buscador.input.value.trim().length < 2; });
      } });
      function sinStock(p) { return p && !p.sin_control_stock && !p.por_dia && Number(p.stock_boca) <= 0; }
      function soloInformar() {
        var p = consulta.producto;
        return consulta.estado === "CODIGO_DUPLICADO" || (p && p.destino === "USO_INTERNO") || (consulta.estado === "SIN_PRECIO" && !sinStock(p));
      }
      function pintarConsulta() {
        var p = consulta.producto;
        var sinPrecio = consulta.estado === "SIN_PRECIO";
        var duplicado = consulta.estado === "CODIGO_DUPLICADO";
        var disponible = consulta.estado === "DISPONIBLE";
        var interno = p && p.destino === "USO_INTERNO";
        P.reemplazar(enviar, P.icono(disponible ? "mas" : soloInformar() ? "check" : "mensaje"), disponible ? "Agregar a la venta" : soloInformar() ? "Entendido" : "Enviar aviso");
        enviar.disabled = enviando || (!p && buscador.input.value.trim().length < 2);
        P.reemplazar(informacion,
          p ? h("div.datos", P.dato("Producto", p.nombre), P.dato("Código de barras", p.codigo), p.stock_oculto || p.stock_boca == null ? null : P.dato("Stock en la boca", P.f.cantidad(p.stock_boca, p.unidad))) : null,
          P.mensaje(interno ? "Este producto es de uso interno y no se vende. Su ficha se muestra sólo para consultar."
            : sinPrecio
            ? "«" + p.nombre + "» no tiene precio de venta cargado. Pedile al administrador que lo cargue antes de venderlo."
            : duplicado ? "Este código está asociado a más de un producto. Pedile al administrador que revise los códigos del catálogo antes de venderlo."
            : disponible ? (p && p.sin_control_stock ? "Podés agregarlo a la venta. Admite stock negativo." : "Podés agregarlo a la venta.")
              : p ? "Este producto no tiene stock suficiente registrado en esta boca. Al enviar el aviso, el administrador recibirá el producto, tu usuario, la boca, la caja y el horario para revisar los movimientos."
                : ayudaBusqueda, "aviso"),
          !soloInformar() && !disponible ? h("p.texto-3.chico", p ? (sinPrecio ? "También figura sin stock. Podés enviar el aviso al administrador; el producto no se agregará a la venta hasta que tenga precio." : "Podrás venderlo cuando haya stock en esta boca.") : ayudaAviso) : null);
      }
      function fijarProducto(p, busqueda) {
        var estadoProducto = p.estado_venta || (p.destino === "USO_INTERNO" ? "USO_INTERNO" : !(Number(p.precio_venta) > 0) ? "SIN_PRECIO" : sinStock(p) ? "SIN_STOCK" : "DISPONIBLE");
        consulta = { producto: p, estado: estadoProducto };
        busquedaResuelta = busqueda || p.codigo || p.nombre;
        buscador.fijar(p.id, p.nombre, { dato: p, codigo: p.codigo });
        pintarConsulta();
      }
      function consultar() {
        if (consulta.producto && Number(buscador.valor()) === Number(consulta.producto.id)) return Promise.resolve(consulta);
        var busqueda = buscador.input.value.trim();
        if (busquedaResuelta === busqueda) return Promise.resolve(consulta);
        var n = ++pedidoConsulta;
        var promesa = /^\d{4,60}$/.test(busqueda)
          ? P.get("/productos/consultar-codigo" + P.qs({ codigo: busqueda }))
          : Promise.resolve({ producto: null, estado: "NO_ENCONTRADO" });
        return promesa.then(function (r) {
          if (n === pedidoConsulta) {
            if (r.producto) fijarProducto(Object.assign({}, r.producto, { estado_venta: r.estado }), busqueda);
            else { consulta = r; busquedaResuelta = busqueda; pintarConsulta(); }
          }
          return r;
        });
      }
      var m = P.modal({
        titulo: "Producto que no aparece",
        subtitulo: puesto.boca + " · " + puesto.caja,
        reanudar: { id: "venta-producto-ausente", campos: false, datos: function () {
          return { caja: puesto.caja_id, texto: buscador.input.value, consulta: consulta, busqueda: busquedaResuelta };
        } },
        contenido: h("div.columna",
          P.campo("Producto o código de barras", buscador.el), informacion),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), enviar],
        alCerrar: function () { pedidoConsulta++; buscador.limpiar(); combo.foco(); },
      });
      // En Miramar conservamos la búsqueda, pero volvemos a consultar la boca antes de ofrecer un producto guardado.
      if (anterior && !miramar) {
        if (anterior.consulta.producto) fijarProducto(anterior.consulta.producto, anterior.busqueda);
        else { consulta = anterior.consulta; busquedaResuelta = anterior.busqueda; pintarConsulta(); }
      } else {
        pintarConsulta();
        consultar().catch(function (e) { P.reemplazar(informacion, P.mensaje(e.message, "error")); });
      }
      return m;
    }
    P.continuidad.registrarVentana("venta-producto-ausente", function (datos) {
      if (datos.caja === puesto.caja_id) return buscarProductoAusente(datos.texto, datos);
    });

    function sumarRenglon(item) {
      if (!aplicarEdiciones()) return;
      var anterior = !recepcion && !item.etiqueta && estado.items.find(function (i) {
        return i.producto.id === item.producto.id && !i.etiqueta && !!i.dias === !!item.dias;
      });
      if (anterior) anterior.cantidad = P.redondear(anterior.cantidad + item.cantidad, 3);
      else estado.items.push(item);
      resaltar = anterior || item;
      pintarTodo();
      if (item.dias && !anterior) {
        var campoDias = camposItems[estado.items.length - 1].dias;
        // El buscador recupera el foco al terminar de procesar el escaneo.
        Promise.resolve().then(function () {
          if (campoDias.isConnected) { campoDias.focus(); campoDias.select(); }
        });
      } else combo.foco();
    }

    function agregar(p) {
      if (!p) return;
      if (p.destino === "USO_INTERNO") { P.aviso("«" + p.nombre + "» es de uso interno y no se vende", "error"); return; }
      if (!(Number(p.precio_venta) > 0)) { P.aviso("«" + p.nombre + "» no tiene precio de venta: pedile al administrador que lo cargue", "error"); combo.foco(); return; }
      // Alquiler por día: un renglón con cantidad y días. El cursor queda en los días.
      if (p.por_dia) {
        sumarRenglon({ producto: p, cantidad: 1, dias: 1 });
        return;
      }
      var pesable = p.unidad === "KG";
      // Etiqueta de balanza: cada paquete es un renglón con el peso de la etiqueta.
      if (p.etiqueta && pesable) {
        var repetida = estado.items.some(function (i) { return i.etiqueta === p.etiqueta; });
        var sumarEtiqueta = function () {
          sumarRenglon({ producto: p, cantidad: P.redondear(p.peso, 3), etiqueta: p.etiqueta });
        };
        if (!repetida) { sumarEtiqueta(); return; }
        P.confirmar("Esta etiqueta (" + P.f.kilos(p.peso) + " de «" + p.nombre + "») ya está en la venta. ¿Es otro paquete con el mismo peso?", { titulo: "Etiqueta repetida", aceptar: "Sí, es otro paquete" })
          .then(function (ok) { if (ok) sumarEtiqueta(); else combo.foco(); });
        return;
      }
      if (p.etiqueta) P.aviso("La etiqueta de balanza trae " + P.f.kilos(p.peso) + ", pero «" + p.nombre + "» se vende por unidad: se sumó 1. Revisá la cantidad.", "info", 7000);
      // Pesable sin etiqueta (no se pudo leer o se pesó en otra balanza): se escribe el peso.
      if (pesable) {
        pedirPeso(p).then(function (kg) {
          if (kg) sumarRenglon({ producto: p, cantidad: kg });
          else combo.foco();
        });
        return;
      }
      sumarRenglon({ producto: p, cantidad: 1 });
    }

    // Peso de un producto que se vende por kilo, en kilos o en gramos, con el importe a la vista.
    var pesando = null;
    function pedirPeso(p) {
      return new Promise(function (resolver) {
        var unidad = "kg";
        var listo = null;
        var valor = P.input({ inputmode: "decimal", placeholder: "Ej.: 0,250", autofocus: true });
        var importe = h("p.texto-3", { "aria-live": "polite" }, "Precio: " + P.f.pesos(p.precio_venta) + " por kilo.");
        var selector = P.segmentado([{ valor: "kg", texto: "Kilos" }, { valor: "g", texto: "Gramos" }], unidad, function (v) {
          unidad = v;
          valor.placeholder = v === "g" ? "Ej.: 250" : "Ej.: 0,250";
          calcular();
          valor.focus();
        });
        function kilos() {
          var n = P.cantidadDe(valor.value, unidad === "kg" ? "KG" : null);
          if (!(n > 0)) return null;
          return P.redondear(unidad === "g" ? n / 1000 : n, 3);
        }
        function calcular() {
          var kg = kilos();
          importe.textContent = kg ? P.f.kilos(kg) + " × " + P.f.pesos(p.precio_venta) + "/kg = " + P.f.pesos(P.redondear(p.precio_venta * kg, 2)) : "Precio: " + P.f.pesos(p.precio_venta) + " por kilo.";
        }
        valor.addEventListener("input", calcular);
        var aceptar = P.btn("Agregar", { tipo: "primario", icono: "mas", onclick: function () {
          var kg = kilos();
          if (!kg || kg > 99.999) { valor.classList.add("invalido"); valor.focus(); P.aviso("Escribí el peso (hasta 99,999 kg)", "error"); return; }
          listo = kg;
          m.cerrar();
        } });
        valor.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); aceptar.click(); } });
        var m = P.modal({
          titulo: "¿Cuánto pesa?", subtitulo: p.nombre + (p.codigo ? " · Código " + p.codigo : ""),
          contenido: h("div.columna", P.campo("Peso", h("div.fila", valor, selector)), importe,
            h("p.texto-3.chico", { style: { margin: 0 } }, "Si tenés la etiqueta de la balanza, escaneala: carga el peso sola y queda registrada.")),
          acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), aceptar],
          alCerrar: function () { pesando = null; resolver(listo); },
        });
        pesando = { ventana: m, producto: p };
      });
    }

    // F9 y la recuperación de pantalla pueden ocurrir antes de que se dispare
    // «change». Leer también el campo en edición, sin alterar el borrador al guardarlo.
    function leerRenglon(it, i) {
      if (!camposItems[i]) return it;
      var cant = camposItems[i].cantidad, dias = camposItems[i].dias;
      var cantidad = it.cantidad, duracion = it.dias;
      if (cant.value !== P.f.numero(cantidad)) {
        cantidad = P.cantidadDe(cant.value, it.producto.unidad);
        if (dias && (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 9999))
          throw new Error("Ingresá una cantidad entera de 1 a 9999.");
        cantidad = P.redondear(cantidad, 3);
        if (!(cantidad > 0) || !Number.isFinite(cantidad)) throw new Error("Ingresá una cantidad mayor que cero.");
      }
      if (dias && dias.value !== P.f.numero(duracion)) {
        duracion = P.numeroDe(dias.value);
        if (!Number.isInteger(duracion) || duracion < 1 || duracion > 365)
          throw new Error("Ingresá una cantidad entera de días de 1 a 365.");
      }
      if (cantidad === it.cantidad && duracion === it.dias) return it;
      return Object.assign({}, it, { cantidad: cantidad, dias: duracion });
    }

    function aplicarEdiciones() {
      var leidos = [], cambio = false;
      for (var i = 0; i < estado.items.length; i++) {
        var campos = camposItems[i];
        try { leidos.push(leerRenglon(estado.items[i], i)); }
        catch (e) {
          // «change» y el clic en Cobrar pueden llegar seguidos. El aviso se
          // muestra una sola vez junto al dato que hay que corregir.
          if (campos.error.textContent !== e.message) campos.error.textContent = e.message;
          campos.error.hidden = false;
          return false;
        }
        if (campos && !campos.error.hidden) {
          campos.error.hidden = true;
          campos.error.textContent = "";
        }
      }
      estado.items.forEach(function (it, i) {
        if (leidos[i] === it) return;
        Object.assign(it, leidos[i]);
        cambio = true;
      });
      if (cambio) actualizarItems();
      return true;
    }

    // Cuánto se pide de cada producto entre todos sus renglones (varias etiquetas del mismo fiambre).
    function pedidoPorProducto() {
      var pedido = {};
      estado.items.forEach(function (it) { pedido[it.producto.id] = P.redondear((pedido[it.producto.id] || 0) + it.cantidad, 3); });
      return pedido;
    }

    // Corregir un número cambia los importes, no los renglones. Si la lista se dibujara de nuevo, el
    // casillero al que se acaba de pasar perdería el cursor y lo que se escribe ahí no entraría.
    function actualizarItems() {
      var pedido = pedidoPorProducto();
      actualizarRenglon.forEach(function (actualizar) { actualizar(pedido); });
      pintarTotales();
      guardarBorrador();
    }

    function pintarItems() {
      P.vaciar(tablaItems);
      camposItems = [];
      actualizarRenglon = [];
      if (!estado.items.length) {
        // Con el panel de alquileres a la vista, el lugar es para elegirlos.
        if (recepcion) {
          tablaItems.appendChild(h("p.items-vacio.items-vacio-chico", miramar
            ? "Todavía no hay nada en la venta. Buscá un producto recibido en esta boca o elegí un alquiler."
            : "Todavía no hay nada en la venta. Buscá el producto arriba o elegí un alquiler."));
          return;
        }
        tablaItems.appendChild(h("div.items-vacio",
          ilustracionVacia(),
          h("strong", "Escaneá el primer producto"),
          h("span.chico", miramar ? "Buscá por nombre entre los productos que ingresaron en esta boca. Los de venta compuesta admiten stock negativo desde el primer ingreso. Para las porciones cuenta el ingreso del insumo." :
            opcionesBoca.compuestos_sin_stock ? "También podés buscarlo por nombre. Los productos de venta compuesta admiten stock negativo." :
            "También podés buscarlo por nombre y elegirlo en la lista. Un código completo que coincide se carga con Enter.")));
        return;
      }
      var filas = estado.items.map(function (it, i) {
        var error = h("div.campo-error", { hidden: true, role: "alert" });
        var pesable = it.producto.unidad === "KG";
        var importeRenglon = h("td.der.dinero.fuerte");
        var quitar = h("td.acciones", P.btn("", { tipo: "texto", chico: true, icono: "cerrar", etiqueta: "Quitar", onclick: function () { estado.items.splice(i, 1); pintarTodo(); combo.foco(); } }));
        if (it.dias) {
          // Alquiler por día: cantidad × días. El stock no limita; sólo se avisa si hoy quedan menos libres.
          var unidades = h("input.campo-control", { inputmode: "numeric", "aria-label": "Cantidad de " + it.producto.nombre });
          var dias = h("input.campo-control", { inputmode: "numeric", "aria-label": "Días de " + it.producto.nombre });
          var textoDias = h("span.cant-unidad");
          var avisoLibres = h("div.aviso-libres.chico");
          camposItems[i] = { cantidad: unidades, dias: dias, error: error };
          [unidades, dias].forEach(function (campo) {
            campo.addEventListener("change", aplicarEdiciones);
            P.marcarAlEntrar(campo);
            campo.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); campo.blur(); combo.foco(); } });
          });
          actualizarRenglon.push(function (pedido) {
            unidades.value = P.f.numero(it.cantidad);
            dias.value = P.f.numero(it.dias);
            textoDias.textContent = it.dias === 1 ? "día" : "días";
            var libres = disponibilidad[it.producto.id];
            avisoLibres.hidden = !(libres && libres.libres != null && pedido[it.producto.id] > libres.libres);
            avisoLibres.textContent = avisoLibres.hidden ? "" : libres.libres === 0 ? "Hoy no quedan libres"
              : "Hoy quedan " + P.f.numero(libres.libres) + (libres.libres === 1 ? " libre" : " libres");
            importeRenglon.textContent = P.f.pesos(subtotal(it));
          });
          return h("tr.item-por-dia" + (resaltar === it ? ".nuevo" : ""),
            h("td", h("div.cant-dias",
              h("div.cant", unidades, h("span.cant-unidad", "×")),
              h("div.cant", dias, textoDias)), error),
            h("td", h("strong", it.producto.nombre),
              h("div.texto-3.chico", [it.producto.codigo, "Alquiler"].filter(Boolean).join(" · ")),
              avisoLibres),
            h("td.der.dinero", P.f.pesos(it.producto.precio_venta) + "/día"),
            importeRenglon, quitar);
        }
        var cant = null;
        var detalle = h("div.texto-3.chico");
        actualizarRenglon.push(function (pedido) {
          var mostrarSaldo = it.producto.sin_control_stock || it.producto.stock_boca < pedido[it.producto.id];
          if (cant) cant.value = P.f.numero(it.cantidad);
          detalle.textContent = [it.producto.codigo, it.etiqueta ? "Etiqueta " + it.etiqueta : (pesable ? "Peso cargado a mano" : null),
            P.detalleStockProducto(it.producto, mostrarSaldo)].filter(Boolean).join(" · ");
          importeRenglon.textContent = P.f.pesos(subtotal(it));
        });
        var importe = h("td.der.dinero", P.f.pesos(it.producto.precio_venta) + (pesable ? "/kg" : ""));
        if (it.etiqueta) {
          // El peso de la etiqueta no se edita: si está mal, se quita el renglón y se vuelve a pesar.
          return h("tr" + (resaltar === it ? ".nuevo" : ""),
            h("td", h("div.cant.cant-balanza", { title: "Peso de la etiqueta de balanza" }, P.icono("candado"), h("strong.numero", P.f.kilos(it.cantidad)))),
            h("td", h("strong", it.producto.nombre), detalle), importe, importeRenglon, quitar);
        }
        cant = P.marcarAlEntrar(h("input.campo-control", { inputmode: "decimal", "aria-label": (pesable ? "Kilos de " : "Cantidad de ") + it.producto.nombre }));
        camposItems[i] = { cantidad: cant, error: error };
        cant.addEventListener("change", aplicarEdiciones);
        cant.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); cant.blur(); combo.foco(); } });
        if (pesable) {
          return h("tr" + (resaltar === it ? ".nuevo" : ""),
            h("td", h("div.cant.cant-peso", cant, h("span.cant-unidad", "kg")), error),
            h("td", h("strong", it.producto.nombre), detalle), importe, importeRenglon, quitar);
        }
        return h("tr" + (resaltar === it ? ".nuevo" : ""),
          h("td", h("div.cant",
            P.btn("", { tipo: "texto", chico: true, icono: "menos", etiqueta: "Restar uno", onclick: function () { if (it.cantidad > 1) { it.cantidad = P.redondear(it.cantidad - 1, 3); pintarTodo(); } } }),
            cant,
            P.btn("", { tipo: "texto", chico: true, icono: "mas", etiqueta: "Sumar uno", onclick: function () { it.cantidad = P.redondear(it.cantidad + 1, 3); pintarTodo(); } })), error),
          h("td", h("strong", it.producto.nombre), detalle), importe, importeRenglon, quitar);
      });
      var pedido = pedidoPorProducto();
      actualizarRenglon.forEach(function (actualizar) { actualizar(pedido); });
      var vaciarItems = P.btn("", { tipo: "texto", chico: true, icono: "borrar", etiqueta: "Vaciar lista de productos", onclick: function () {
        P.confirmar("¿Sacar todos los productos de la venta en curso?", { aceptar: "Vaciar", peligro: true }).then(function (ok) {
          if (!ok) return;
          estado = vacia();
          pintarTodo();
          combo.foco();
        });
      } });
      var hayPorDia = estado.items.some(function (it) { return it.dias; });
      tablaItems.appendChild(h("div.tabla-desplazable", h("table.tabla.items" + (hayPorDia ? ".items-con-dias" : ""),
        h("thead", h("tr", h("th", "Cantidad"), h("th", "Producto"), h("th.der", "Importe"), h("th.der", "Subtotal"),
          h("th.acciones", { scope: "col" }, vaciarItems))),
        h("tbody", filas))));
      resaltar = null;
    }

    function subtotal(it) {
      return P.redondear(it.producto.precio_venta * it.cantidad * (it.dias || 1), 2);
    }
    function total() {
      return P.redondear(estado.items.reduce(function (s, it) { return s + subtotal(it); }, 0), 2);
    }

    // ---------------------------------------------------------------- cuenta
    var cuenta = h("aside.hoja.cuenta", { "aria-label": "Cobro" });

    var buscarHuesped = P.combo({
      abrirAlEnfocar: false, elegirExactoAlEscribir: true, elegirUnico: false,
      buscar: function (texto) {
        if (!texto) return Promise.resolve([]);
        return P.get("/saldos/presentes" + P.qs({ q: texto, vista_caja: vista ? puesto.caja_id : null })).then(function (filas) {
          return filas.map(function (p) {
            return { valor: p.id, texto: p.nombre, exacto: p.exacto, dato: p,
              detalle: ["DNI " + p.dni, p.legajo ? "Legajo " + p.legajo : "", "T-" + p.reserva_id].filter(Boolean).join(" · "),
              lado: P.f.pesos(p.saldo) };
          });
        });
      },
      alElegir: function (opcion) {
        estado.huesped = opcion.dato;
        pintarTodo();
        var destino = document.getElementById("parte-pago") || (botonCobrar.disabled ? document.getElementById("dividir-pago") : botonCobrar);
        if (destino) destino.focus();
      }
    });
    buscarHuesped.input.maxLength = 30;
    P.alSalir(buscarHuesped.limpiar);

    // Recepción permite identificar a mano. Una orden necesita una ficha de
    // Gestión. El saldo de estadía siempre se busca por huésped.
    function dniDe(texto) {
      var numero = texto.replace(/[.\s-]/g, "");
      return /^[1-9]\d{5,7}$/.test(numero) ? numero : null;
    }
    function identificadorValido(texto) {
      return /\d/.test(texto) && /^[\p{L}\d./ -]{1,30}$/u.test(texto);
    }
    function nombreCompleto(nombre) {
      return nombre.trim().split(/\s+/).filter(function (palabra) { return /\p{L}/u.test(palabra); }).length >= 2;
    }
    function identificacion(a) {
      var legajo = a.legajo_padron || a.legajo;
      return [a.dni ? "DNI " + a.dni : "", legajo ? "Legajo " + legajo : "",
        a.legajo_padron && a.legajo ? "Cuenta del legajo " + a.legajo : ""].filter(Boolean).join(" · ");
    }
    function consultarAfiliados(texto) {
      return P.get("/afiliados/buscar" + P.qs({ q: texto, identificacion: 1, recepcion: recepcion ? 1 : null }));
    }
    function clienteDeFicha(a) {
      var dato = { afiliado_id: a.id, nombre: a.nombre, dni: a.dni, legajo: a.legajo, legajo_padron: a.legajo_padron,
        situacion: a.situacion, departamental_padron: a.departamental_padron, afiliado: a.afiliado };
      if (a.padron_id) dato.padron_id = a.padron_id;
      if (ordenCompra) {
        dato.habilitado_descuento = a.habilitado_descuento;
        dato.disponible = a.disponible;
      }
      return dato;
    }
    var buscarCliente = P.combo({
      abrirAlEnfocar: false, textoLibre: true,
      alCambiarTexto: function (texto) { estado.identificador = texto; guardarBorrador(); },
      buscar: function (texto) {
        if (vista || !pideCliente() || !identificadorValido(texto)) return Promise.resolve([]);
        return consultarAfiliados(texto).then(function (r) {
          var personas = r.resultados.concat(r.padron || []);
          if (recepcion && !personas.length) return [{
            valor: "manual", texto: "Cargar nombre y apellido", detalle: texto + " no figura en el padrón.",
            dato: { numero: texto, tipo: dniDe(texto) ? "dni" : "legajo", nombre: "" }
          }];
          return personas.map(function (a) {
            return { valor: a.id || "padron-" + a.padron_id + "-" + a.legajo, texto: a.nombre,
              detalle: [identificacion(a), P.detallePadron(a), a.padron_id ? "Mi AJB" : null].filter(Boolean).join(" · "),
              dato: clienteDeFicha(a) };
          });
        });
      },
      alEnterSinCoincidencia: function (texto) {
        if (ordenCompra && identificadorValido(texto)) P.aviso("No encontramos ese DNI o legajo en Gestión > Afiliados. Revisalo o elegí otra forma de pago.", "error");
        else P.aviso("Ingresá el DNI o legajo. Usá al menos un número y sólo letras, números, puntos, barras, espacios o guiones.", "error");
      },
      alElegir: function (opcion) {
        estado.cliente = opcion.dato;
        estado.identificador = "";
        buscarCliente.limpiar();
        pintarTodo();
        var siguiente = document.getElementById("nombre-cliente") || document.getElementById("parte-pago");
        if (!siguiente && estado.forma === "EFECTIVO") siguiente = recibido;
        (siguiente || (botonCobrar.disabled ? combo.input : botonCobrar)).focus();
      }
    });
    buscarCliente.input.maxLength = 30;
    P.alSalir(buscarCliente.limpiar);

    // Mientras la venta estuvo guardada, Gestión pudo cambiar la habilitación
    // o el límite y otra caja pudo consumir parte del cupo.
    var consultandoCupo = null;
    function actualizarCupo() {
      var a = estado.cliente;
      if (vista || !ordenCompra || !usaOrden() || !a?.afiliado_id || consultandoCupo === a || cobrando) return;
      consultandoCupo = a;
      a.disponible = null;
      pintarAfiliado();
      pintarTotales();
      consultarAfiliados(a.legajo_padron || a.legajo || a.dni).then(function (r) {
        return r.resultados.find(function (f) { return f.id === a.afiliado_id; });
      }).catch(function () { return null; }).then(function (ficha) {
        // No reemplazar a quien se eligió después ni tocar otra pantalla.
        if (estado.cliente !== a || !c.isConnected) return;
        consultandoCupo = null;
        if (ficha) estado.cliente = clienteDeFicha(ficha);
        pintarAfiliado();
        pintarTotales();
        guardarBorrador();
      });
    }

    function datosCliente() {
      var a = estado.cliente;
      if (!pideCliente() || !a) return;
      if (a.afiliado_id) return { afiliado_id: a.afiliado_id };
      if (!recepcion) return;
      if (a.padron_id) return { padron_id: a.padron_id, legajo: a.legajo };
      var datos = { nombre: a.nombre.trim() };
      if (a.tipo === "dni") datos.dni = dniDe(a.numero);
      else datos.legajo = a.numero;
      return datos;
    }

    function avisoPlanilla() {
      return recepcion && usaPlanilla()
        ? h("div.campo-ayuda", "Completá la planilla a mano. No consume el cupo de Gestión.")
        : null;
    }

    function pintarCliente() {
      if (vista) {
        zonaAfiliado.appendChild(h("div.texto-3.chico", recepcion
          ? "Al cobrar en Recepción se pide el DNI o legajo del cliente."
          : "Quien cobra busca al afiliado por DNI o legajo y verifica el disponible de su orden de compra."));
        return;
      }
      var a = estado.cliente;
      if (!a) {
        if (buscarCliente.input.value !== (estado.identificador || "")) {
          buscarCliente.limpiar();
          buscarCliente.input.value = estado.identificador || "";
        }
        zonaAfiliado.appendChild(P.campo(recepcion ? "DNI o legajo del cliente" : "DNI o legajo del afiliado", buscarCliente.el, {
          requerido: true, ayuda: recepcion ? "Presioná Enter para buscar. Si no figura, podés cargarlo a mano."
            : "Presioná Enter para consultar el cupo de Gestión."
        }));
        return;
      }
      var cambiar = P.btn("Cambiar", { tipo: "texto", chico: true, onclick: function () {
        estado.cliente = null;
        estado.identificador = a.numero || "";
        pintarTodo();
        buscarCliente.foco();
        if (a.numero) buscarCliente.input.select();
      } });
      if (a.afiliado_id || a.padron_id) {
        var cupo = null;
        if (ordenCompra && a.padron_id) {
          cupo = h("div.disponible", "Sin orden de compra habilitada");
        } else if (ordenCompra) {
          var esperando = consultandoCupo === a;
          cupo = h("div",
            h("div.disponible", { "aria-live": "polite" }, esperando ? "Consultando cupo…" :
              !Number.isFinite(a.disponible) ? "No se pudo verificar el cupo. Volvé a consultar o cambiá de afiliado." :
              a.habilitado_descuento ? "Disponible para la orden " + P.f.pesos(a.disponible) : "Orden de compra no habilitada"),
            esperando ? null : P.btn("Actualizar cupo", { tipo: "texto", chico: true, onclick: actualizarCupo }));
        }
        var detalle = P.detallePadron(a);
        zonaAfiliado.appendChild(h("div.fila-separada",
          h("div.espacio", h("strong", a.nombre), h("div.texto-3.chico", identificacion(a)),
            detalle ? h("div.texto-3.chico", detalle) : null, avisoPlanilla(), cupo),
          cambiar));
        return;
      }
      // Un número de 6 a 8 cifras puede ser tanto un DNI como un legajo.
      var dni = dniDe(a.numero);
      var tipo = dni ? P.select([{ valor: "dni", texto: "DNI " + dni }, { valor: "legajo", texto: "Legajo " + a.numero }], a.tipo, {
        id: "tipo-cliente", alCambiar: function (v) { a.tipo = v; guardarBorrador(); }
      }) : h("strong", "Legajo " + a.numero);
      if (dni) tipo.setAttribute("aria-label", "Identificación del cliente");
      var nombre = P.input({ id: "nombre-cliente", valor: a.nombre, max: 160, requerido: true,
        alCambiar: function (v) { a.nombre = v; pintarTotales(); guardarBorrador(); } });
      nombre.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); cobrar(); } });
      var ayuda = usaPlanilla()
        ? "Verificá el DNI o legajo y completá la planilla a mano. El descuento queda solo en Recepción, fuera del padrón."
        : "Fuera del padrón. Estos datos quedan en la venta.";
      zonaAfiliado.appendChild(h("div.columna", h("div.fila", h("div.espacio", tipo), cambiar),
        P.campo("Nombre y apellido", nombre, { requerido: true, ayuda: ayuda })));
    }

    var recibido = P.dinero({ placeholder: "Monto recibido" });
    recibido.addEventListener("input", function () { estado.recibido = recibido.value; pintarTotales(); guardarBorrador(); });
    recibido.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); cobrar(); } });
    var codigo = P.input({ placeholder: "Opcional: número de operación", max: 60 });
    codigo.addEventListener("input", function () { estado.codigo = codigo.value; guardarBorrador(); });
    codigo.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); cobrar(); } });
    // Nota de la venta: para cobrar rápido y completar después (cabaña, parcela, quién retira).
    var nota = P.input({ placeholder: "Opcional: cabaña, parcela, quién retira…", max: 255 });
    nota.addEventListener("input", function () { estado.nota = nota.value; guardarBorrador(); });
    nota.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); cobrar(); } });

    var zonaAfiliado = h("div.cuenta-bloque.venta-cliente");
    var zonaFormas = h("div.cuenta-bloque");
    var dividir = P.check("Dividir entre dos formas de pago", !!estado.segunda, null, function (marcado) {
      estado.segunda = marcado ? (estado.forma === "EFECTIVO" ? "QR" : "EFECTIVO") : null;
      estado.parte = "";
      estado.recibido = "";
      pintarTodo();
      if (marcado) document.getElementById("parte-pago").focus();
    });
    dividir.input.id = "dividir-pago";
    var zonaPago = h("div");
    var zonaTotal = h("div");
    // El resto y el vuelto van junto al total: se leen mientras se escribe, sin bajar la pantalla.
    var zonaCuentas = h("div", { "aria-live": "polite" });
    var botonCobrar = P.btn("Cobrar", { tipo: "primario", grande: true, icono: "check", tecla: "F9", onclick: function () { cobrar(); } });
    botonCobrar.style.width = "100%";
    var comanda = P.check("Imprimir comanda", !!puesto.imprimir_comanda,
      recepcion ? "El original y el duplicado se imprimen siempre. La comanda es para preparación." : null, function (valor) {
      var anterior = !!puesto.imprimir_comanda;
      comanda.input.disabled = true;
      P.post("/cajas/" + puesto.caja_id + "/comanda", { imprimir_comanda: valor }).then(function (r) {
        puesto.imprimir_comanda = !!r.imprimir_comanda;
        comanda.input.checked = puesto.imprimir_comanda;
        if (P.estado.sesion.puesto) P.estado.sesion.puesto.imprimir_comanda = puesto.imprimir_comanda;
      }).catch(function (e) { comanda.input.checked = anterior; P.error(e); }).finally(function () { comanda.input.disabled = false; });
    });
    comanda.input.setAttribute("data-sin-reanudar", "");
    // En la vista se muestra cómo está configurada la caja, sin cambiarla.
    if (vista) comanda.input.disabled = true;

    function partes() {
      var n = estado.segunda ? P.importeDe(estado.parte) : total();
      var a=[{forma:estado.forma,importe:n}];
      if(estado.segunda)a.push({forma:estado.segunda,importe:P.redondear(total()-n,2)});
      return a.map(function(p){if(p.forma==="SALDO")p.huesped_id=estado.huesped&&estado.huesped.id;return p;});
    }
    function usaSaldo(){return estado.forma === "SALDO" || estado.segunda === "SALDO";}
    function usaPlanilla() { return estado.forma === "DESCUENTO" || estado.segunda === "DESCUENTO"; }
    function usaTurismo() { return estado.forma === "DESCUENTO_TURISMO" || estado.segunda === "DESCUENTO_TURISMO"; }
    function usaOrden() { return estado.forma === "ORDEN_COMPRA" || estado.segunda === "ORDEN_COMPRA"; }
    function pideCliente() { return !usaSaldo() && (recepcion || (ordenCompra && usaOrden())); }
    function pideCodigo() { return !estado.segunda && ["QR", "TARJETA_DEBITO", "TARJETA_CREDITO", "TRANSFERENCIA"].includes(estado.forma); }
    function segundaPermitida(valor) {
      if (valor === estado.forma) return false;
      // El saldo se carga a un huésped y la orden a un afiliado. Los descuentos
      // de Recepción pueden combinarse con saldo del mismo huésped.
      return !((estado.forma === "SALDO" && valor === "ORDEN_COMPRA") ||
        (estado.forma === "ORDEN_COMPRA" && valor === "SALDO"));
    }
    function enfocarPersona() {
      var campo = zonaAfiliado.querySelector("input");
      if (campo) campo.focus();
      return !!campo;
    }
    function pintarAfiliado() {
      P.vaciar(zonaAfiliado);
      zonaAfiliado.hidden = !pideCliente() && !usaSaldo();
      if (!pideCliente()) {
        estado.cliente = null;
        estado.identificador = "";
        buscarCliente.limpiar();
      }
      if (!usaSaldo()) {
        estado.huesped = null;
        buscarHuesped.limpiar();
        if (pideCliente()) pintarCliente();
        return;
      }
      // A distancia nadie está cobrando: el saldo de un huésped lo ve quien ya gestiona reservas y estadías.
      if (vista && !P.puedeGestionarReservas()) {
        estado.huesped = null;
        zonaAfiliado.appendChild(h("p.texto-3", "Quien cobra busca acá al huésped por DNI o legajo. Desde Mi AJB, el saldo de un huésped lo ve quien tiene el permiso de reservas y estadías."));
        return;
      }
      if (!estado.huesped) zonaAfiliado.appendChild(P.campo("DNI o legajo del huésped", buscarHuesped.el, {
        ayuda: ordenCompra ? "Saldo es para huéspedes con estadía. Para usar el cupo de Gestión, elegí Orden de compra." : null,
      }));
      else zonaAfiliado.appendChild(h("div.columna", h("strong", estado.huesped.nombre + " · T-" + estado.huesped.reserva_id),
        h("span", "Saldo: " + P.f.pesos(estado.huesped.saldo)), avisoPlanilla(), P.btn("Cambiar persona", { tipo: "texto", onclick: function () {
          estado.huesped = null; buscarHuesped.limpiar(); pintarTodo(); buscarHuesped.foco();
        }})));
    }
    function pintarFormas() {
      P.vaciar(zonaFormas);
      zonaFormas.appendChild(h("h2", "Forma de pago"));
      zonaFormas.appendChild(h("div.formas", { style: { marginTop: "10px" } }, formas.map(function (f) {
        return h("button.forma" + (f.icono === "planilla" ? ".forma-planilla" : ""), { type: "button", "aria-pressed": String(estado.forma === f.valor), onclick: function () {
          estado.forma = f.valor;
          if (!segundaPermitida(estado.segunda)) estado.segunda = null;
          pintarTodo();
          if (enfocarPersona()) return;
          if (f.valor === "EFECTIVO") recibido.focus();
          else zonaFormas.querySelector('[aria-pressed="true"]').focus();
        } }, P.icono(f.icono), f.texto);
      })));
    }

    function pintarPago() {
      P.vaciar(zonaPago);
      dividir.input.checked = !!estado.segunda;
      if(estado.segunda){
        var segundo = P.select(formas.filter(function (f) { return segundaPermitida(f.valor); }), estado.segunda, {
          alCambiar: function (v) {
            if (!segundaPermitida(v)) return;
            estado.segunda = v;
            pintarTodo();
            if (!enfocarPersona()) document.getElementById("segundo-pago").focus();
          }
        });
        segundo.id = "segundo-pago";
        var parte=P.dinero({valor:estado.parte,placeholder:"0,00",id:"parte-pago"});
        parte.addEventListener("input",function(){estado.parte=parte.value;pintarTotales();guardarBorrador();});
        zonaPago.appendChild(h("div.cuenta-bloque.columna", P.campo("Importe con " + formas.find(function(f){return f.valor===estado.forma;}).texto, parte),
          P.campo("Segunda forma de pago", segundo)));
      }
      if(estado.forma==="EFECTIVO"||estado.segunda==="EFECTIVO"){
        recibido.value=estado.recibido;zonaPago.appendChild(h("div.cuenta-bloque",P.campo("Efectivo recibido",recibido,{ayuda:"Dejalo vacío si recibís el importe justo."})));
      }
      if (pideCodigo()) { codigo.value = estado.codigo; zonaPago.appendChild(P.campo("Código de pago (opcional)", codigo)); }
      if (usaTurismo()) zonaPago.appendChild(h("div.campo-ayuda", "Usá Descuento Turismo sólo por lo ya pagado en otra departamental. Ese importe queda fuera de la planilla de Recepción."));
    }
    function pintarTotales() {
      var t = total();
      P.reemplazar(zonaTotal, h("div.total", h("span", "Total"), h("strong", P.f.pesos(t))));
      P.vaciar(zonaCuentas);
      var habilitado = estado.items.length > 0;
      var pagos=partes();var cash=pagos.find(function(p){return p.forma==="EFECTIVO";});
      function medio(valor) { return formas.find(function (f) { return f.valor === valor; }).texto; }
      if (estado.segunda && pagos.every(function (p) { return p.importe > 0; })) {
        zonaCuentas.appendChild(h("div.cuenta-resto#resto-pago", h("span", "Resto con " + medio(estado.segunda)), h("strong", P.f.pesos(pagos[1].importe))));
      }
      if(pagos.some(function(p){return !(p.importe>0)||(p.forma==="SALDO"&&(!estado.huesped||p.importe>Number(estado.huesped.saldo)));}))habilitado=false;
      var problema="";
      if (estado.segunda && pagos.some(function (p) { return !(p.importe > 0); })) problema = String(estado.parte || "").trim()
        ? "Ingresá un importe mayor que cero y menor que el total, con hasta dos decimales."
        : "Escribí cuánto paga con " + medio(estado.forma) + ".";
      pagos.forEach(function(p){if(p.forma!=="SALDO")return;
        var disponible=estado.huesped ? Number(estado.huesped.saldo) : 0;
        if(!estado.huesped)problema="Elegí un huésped para completar el cobro.";
        else if(p.importe>disponible)problema="Faltan "+P.f.pesos(p.importe-disponible)+" en el saldo de la estadía. Podés cambiar la distribución.";
      });
      if (cash) {
        var r = P.importeDe(estado.recibido);
        if (estado.recibido && !Number.isFinite(r)) problema = "Corregí el efectivo recibido: usá un importe con hasta dos decimales.";
        else if (estado.recibido && Number.isFinite(cash.importe)) {
          var alcanza = r >= cash.importe;
          zonaCuentas.appendChild(h("div.vuelto#vuelto" + (alcanza ? "" : ".falta"), h("span", alcanza ? "Vuelto" : "Falta"), h("strong", P.f.pesos(Math.abs(r - cash.importe)))));
          if (!alcanza) habilitado = false;
        }
      }
      if (pideCliente() && !vista) {
        var cliente = estado.cliente;
        if (ordenCompra) {
          var orden = pagos.find(function (p) { return p.forma === "ORDEN_COMPRA"; });
          if (cliente?.padron_id) problema = "Pedí a Administración que asigne un cupo en Gestión → Afiliados y volvé a buscar el legajo.";
          else if (!cliente || !cliente.afiliado_id) problema = "Elegí un afiliado para cobrar con orden de compra.";
          else if (!Number.isFinite(cliente.disponible)) habilitado = false;
          else if (!cliente.habilitado_descuento) problema = "Pedí a Administración que habilite la orden o elegí otra forma de pago.";
          else if (orden.importe > Number(cliente.disponible)) problema = "La orden supera el disponible de " + P.f.pesos(cliente.disponible) + ".";
        } else if (!cliente) problema = "Ingresá el DNI o legajo del cliente para cobrar.";
        else if (!cliente.afiliado_id && !cliente.padron_id && !nombreCompleto(cliente.nombre)) problema = "Completá el nombre y apellido del cliente.";
      }
      if(problema&&estado.items.length){zonaTotal.appendChild(h("p.texto-3",{"aria-live":"polite"},problema));habilitado=false;}
      botonCobrar.disabled = vista || !habilitado;
    }

    function pintarTodo() {
      pintarItems();
      pintarAfiliado();
      pintarFormas();
      pintarPago();
      pintarTotales();
      if (nota.value !== (estado.nota || "")) nota.value = estado.nota || "";
      guardarBorrador();
    }

    cuenta.appendChild(zonaFormas);
    if (opcionesBoca.dividir) cuenta.appendChild(dividir);
    cuenta.appendChild(zonaAfiliado);
    cuenta.appendChild(zonaPago);
    if (opcionesBoca.alquileres) cuenta.appendChild(h("div.cuenta-bloque", P.campo("Nota de la venta", nota, { ayuda: "Sale en el ticket. Se puede completar después desde Caja > Mis ventas." })));
    cuenta.appendChild(h("div.cuenta-bloque", comanda));
    // El total y «Cobrar» quedan siempre a la vista, sin bajar la pantalla en cada venta.
    if (vista) botonCobrar.title = "El cobro se registra en las PCs del camping";
    cuenta.appendChild(h("div.cuenta-cobro", zonaTotal, zonaCuentas, botonCobrar,
      vista ? h("p.texto-3.chico.vender-vista-nota", "Vista desde Mi AJB: acá no se cobra. La venta se registra en las PCs del camping.") : null));

    c.appendChild(h("div.vender", izquierda, cuenta));
    pintarTodo();
    actualizarCupo();
    cargarAlquileres();
    if (datosPrevios) {
      combo.input.value = datosPrevios.producto;
      if (usaSaldo() && !estado.huesped) buscarHuesped.input.value = datosPrevios.huesped;
    }
    P.continuidad.guardarPantalla(function () {
      var items = estado.items.map(leerRenglon);
      return { caja: puesto.caja_id, producto: combo.input.value, huesped: buscarHuesped.input.value,
        venta: Object.assign({}, estado, { items: items }), ultimaVenta: ultimaVenta };
    });

    // ---------------------------------------------------------------- cobrar
    var cobrando = false;
    function identificarVenta(cuerpo) {
      var firma = JSON.stringify(cuerpo);
      if (!estado.intento || estado.intento.firma !== firma) {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        estado.intento = { firma: firma, clave: Array.prototype.map.call(bytes, function (n) {
          return ("0" + n.toString(16)).slice(-2);
        }).join("") };
        guardarBorrador();
      }
      return estado.intento.clave;
    }
    function cobrar() {
      // La vista desde el sistema general nunca registra una venta.
      if (vista || cobrando || !estado.items.length || !aplicarEdiciones() || botonCobrar.disabled) return;
      cobrando = true;
      var cuerpo = {
        items: estado.items.map(function (it) { return { producto_id: it.producto.id, cantidad: it.cantidad, dias: it.dias || undefined, precio_unitario: it.producto.precio_venta, etiqueta: it.etiqueta || undefined }; }),
        forma_pago: estado.segunda ? "MIXTO" : estado.forma,
        cliente: datosCliente(),
        observaciones: opcionesBoca.alquileres && estado.nota && estado.nota.trim() ? estado.nota.trim() : undefined,
        pagos: partes(),
        recibido: (estado.forma === "EFECTIVO" || estado.segunda === "EFECTIVO") && estado.recibido ? P.importeDe(estado.recibido) : null,
        codigo_pago: pideCodigo() ? estado.codigo : null,
      };
      P.ejecutar(botonCobrar, function () {
        cuerpo.operacion = identificarVenta(cuerpo);
        return P.post("/ventas", cuerpo).catch(informarFaltantes).then(function (r) {
          if (!r) return;
          ultimaVenta = r.id;
          try { sessionStorage.setItem("predio.ultima-venta." + puesto.caja_id, String(r.id)); } catch (e) { /* nada */ }
          estado = vacia();
          pintarTodo();
          cargarAlquileres();
          ventaHecha(r);
        });
      }).catch(function (e) {
        if (e.codigo === "PRECIOS_CAMBIARON" && Array.isArray(e.datos.precios)) {
          e.datos.precios.forEach(function (p) {
            estado.items.forEach(function (linea) { if (Number(linea.producto.id) === Number(p.producto_id)) linea.producto.precio_venta = p.precio_venta; });
          });
          pintarTodo();
        } else if (ordenCompra && e.codigo === "SIN_DISPONIBLE" && cuerpo.cliente && estado.cliente &&
          estado.cliente.afiliado_id === cuerpo.cliente.afiliado_id) {
          // Otra caja pudo haber consumido parte del disponible después de la búsqueda.
          estado.cliente.disponible = Number(e.datos.disponible);
          pintarTodo();
        } else if (usaSaldo() && e.status === 409) {
          estado.huesped = null; buscarHuesped.limpiar(); pintarTodo();
        }
      }).finally(function () { cobrando = false; pintarTotales(); });
    }

    function informarFaltantes(e) {
      var faltantes = (e.datos && e.datos.faltantes) || [];
      if (e.codigo !== "SIN_STOCK" || !faltantes.length) throw e;
      return P.confirmar(h("div.columna",
        P.mensaje(h("div", "La venta sigue pendiente. Revisá las cantidades o pedí una reposición.", h("ul", faltantes.map(function (f) {
          return h("li", h("strong", f.producto), " · se necesitan " + P.f.cantidad(f.pedido, f.unidad) + " · disponible " + P.f.cantidad(f.disponible, f.unidad));
        }))), "aviso")), {
        titulo: "Stock insuficiente en esta boca", aceptar: "Avisar al administrador",
      }).then(function (aceptado) {
        if (!aceptado) return null;
        return faltantes.reduce(function (promesa, f) {
          return promesa.then(function () {
            return P.post("/ventas/avisar-sin-stock", { producto_id: f.producto_id, busqueda: f.producto, cantidad: f.pedido, insumo: !!f.insumo, confirmar: true });
          });
        }, Promise.resolve()).then(function () { P.aviso("Aviso enviado al administrador.", "ok"); return null; });
      });
    }

    function ventaHecha(r) {
      var auto = recepcion || !!(puesto.impresion_automatica === undefined ? 1 : Number(puesto.impresion_automatica));
      if (auto) P.imprimirVenta(r.id).catch(P.error);
      mostrarVentaHecha({ caja: puesto.caja_id, id: r.id, numero_ticket: r.numero_ticket, total: r.total, vuelto: r.vuelto, auto: auto });
    }
    var ventanaVenta = null;
    function mostrarVentaHecha(r) {
      var m = ventanaVenta = P.modal({
        titulo: "Venta N° " + (r.numero_ticket || r.id) + " registrada",
        reanudar: { id: "venta-registrada", datos: r },
        contenido: h("div.columna",
          h("div.total", h("span", "Total"), h("strong", P.f.pesos(r.total))),
          r.vuelto ? h("div.vuelto", h("span", "Vuelto"), h("strong", P.f.pesos(r.vuelto))) : null,
          r.auto ? h("p.texto-3.chico", { style: { margin: 0 } }, recepcion ? "Se imprimen el original y el duplicado." : "El ticket se está imprimiendo.") : null),
        acciones: [
          P.btn(r.auto ? (recepcion ? "Reimprimir ambos" : "Imprimir otra copia") : "Imprimir ticket", { tipo: "secundario", icono: "imprimir", onclick: function () { P.imprimirVenta(r.id).catch(P.error); } }),
          P.btn("Nueva venta", { tipo: "primario", tecla: "Enter", onclick: function () { m.cerrar(); } }),
        ],
        alCerrar: function (motivo) {
          ventanaVenta = null;
          if (motivo !== "lector") setTimeout(function () { combo.foco(); }, 50);
        },
      });
      return m;
    }
    P.continuidad.registrarVentana("venta-registrada", function (datos) {
      if (datos.caja === puesto.caja_id && datos.id === ultimaVenta) return mostrarVentaHecha(datos);
    });

    // ---------------------------------------------------------------- lector de códigos
    // El lector escribe donde haya quedado el cursor. El producto se carga igual, el campo vuelve a
    // lo que tenía, y una lectura nunca cobra ni contesta una ventana.
    function leerCodigo(leido, lectura) {
      var campo = lectura.campo;
      var ventana = P.ventanasAbiertas().pop();
      if (ventana && ventana === ventanaVenta) {
        // El primer producto del cliente siguiente.
        ventana.cerrar("lector");
        combo.leer(leido);
        return true;
      }
      if (ventana && pesando && ventana === pesando.ventana) {
        // La etiqueta de la balanza trae el peso que esta ventana está pidiendo.
        var producto = pesando.producto;
        lectura.deshacer();
        combo.coincidencia(leido).then(function (o) {
          if (!pesando || pesando.ventana !== ventana) return;
          if (o && o.dato.etiqueta && o.dato.id === producto.id) { ventana.cerrar(); combo.elegir(o); }
          else P.aviso("Primero escribí el peso de «" + producto.nombre + "» o tocá Cancelar. Después volvé a escanear.", "error");
        }).catch(P.error);
        return true;
      }
      if (ventana) {
        if (lectura.admiteTexto && ventana.ventana.contains(campo)) return false;
        lectura.deshacer();
        P.aviso("Ese producto no se cargó. Primero respondé la ventana que está abierta y después volvé a escanearlo.", "error");
        return true;
      }
      if (cobrando) {
        lectura.deshacer();
        P.aviso("Ese producto no se cargó: todavía se está registrando la venta anterior. Volvé a escanearlo.", "error");
        return true;
      }
      if (campo === combo.input && document.activeElement === campo) {
        var escrito = campo.value.trim();
        lecturaPegada = escrito !== leido ? { texto: escrito, codigo: leido } : null;
        return false;
      }
      // Un código de barras de 12 a 14 números no es un DNI ni un legajo.
      if (!lectura.admiteTexto || /^\d{12,14}$/.test(leido)) {
        lectura.deshacer();
        combo.leer(leido);
        return true;
      }
      // DNI, legajo, nombre, código de pago o nota: es un producto sólo si el código coincide completo.
      var persona = [buscarCliente, buscarHuesped].find(function (b) { return b.input === campo; });
      combo.coincidencia(leido).then(function (o) {
        // Un DNI de ocho cifras puede validar como EAN-8 de una ficha importada.
        // Fuera del buscador sólo se admite el código corto si está guardado completo.
        if (o && o.codigo === leido) { lectura.deshacer(); combo.elegir(o); }
        else if (persona) persona.leer(leido);
      }).catch(P.error);
      return true;
    }
    P.alSalir(P.lectorCodigos(leerCodigo));

    // ---------------------------------------------------------------- teclado
    function teclas(ev) {
      if (P.hayVentana()) return;
      if (ev.key === "F2") { ev.preventDefault(); combo.foco(); }
      else if (ev.key === "F4") { ev.preventDefault(); enfocarPersona(); }
      else if (ev.key === "F9") { ev.preventDefault(); cobrar(); }
    }
    document.addEventListener("keydown", teclas);
    P.alSalir(function () { document.removeEventListener("keydown", teclas); });
    function mostrarAtajos() {
      var movil = window.innerWidth <= 760;
      combo.input.placeholder = "Escaneá el código o escribí el producto" + (movil ? "" : "  (F2)");
      buscarHuesped.input.placeholder = "DNI o legajo" + (movil ? "" : "  (F4)");
      buscarCliente.input.placeholder = buscarHuesped.input.placeholder;
    }
    mostrarAtajos();
    window.addEventListener("resize", mostrarAtajos);
    P.alSalir(function () { window.removeEventListener("resize", mostrarAtajos); });
  }

  // ------------------------------------------------------------------ vista desde Mi AJB
  // En el sistema general nadie trabaja en una caja. «Vender» muestra la de cualquier boca tal
  // como la ve quien cobra (productos, precios, stock, alquileres y medios de pago) y deja armar
  // una venta para ver el total. El cobro se registra siempre en las PCs del camping.
  var CLAVE_VISTA = "predio.vista-caja." + (P.predioCodigo || "");
  var cajaDeVista = null;

  function cajaRecordada() {
    if (cajaDeVista) return cajaDeVista;
    try { return Number(sessionStorage.getItem(CLAVE_VISTA)) || null; } catch (e) { return null; }
  }
  function recordarCaja(cajaId) {
    cajaDeVista = Number(cajaId);
    try { sessionStorage.setItem(CLAVE_VISTA, String(cajaDeVista)); } catch (e) { /* sin almacenamiento */ }
  }

  function elegirCajaDeVista(c, bocas) {
    c.appendChild(h("div.pagina-cabecera", h("div",
      h("h1.titulo-pagina", "Vender"),
      h("p.subtitulo", "Elegí la caja que querés ver. Vas a ver lo mismo que quien cobra: productos, precios, stock, alquileres y medios de pago. Los cobros se registran en las PCs del camping."))));
    if (!bocas.length) {
      c.appendChild(h("div.hoja.hoja-cuerpo", P.mensaje(P.esAdmin()
        ? "Todavía no hay cajas activas en el camping. Se crean en Gestión > Bocas y cajas."
        : "No tenés bocas con cajas asignadas. Pedile al administrador que te asigne una.", "aviso")));
      return;
    }
    c.appendChild(h("div.puestos", bocas.map(function (b) {
      return h("div.hoja.puesto",
        h("div.fila", { style: { marginTop: 0 } }, h("span.medallon", { style: { width: "42px", height: "42px" } }, P.icono(b.es_almacen ? "stock" : "tienda")), h("h3", b.boca)),
        h("div.fila", b.cajas.map(function (caja) {
          return h("div.puesto-caja",
            P.btn(caja.caja, { tipo: "primario", icono: "caja", onclick: function () { recordarCaja(caja.caja_id); P.ruta.ir("/vender"); } }),
            h("span.texto-3.chico", caja.ocupante
              ? "Atiende " + caja.ocupante + (caja.ocupada_desde ? " · desde el " + P.f.fechaHora(caja.ocupada_desde) : "")
              : "Sin turno abierto"));
        })));
    })));
  }

  function vistaDesdeMiAjb(c, query) {
    if (!P.puedeGestionarCajas()) {
      c.appendChild(P.vacio("info", "Esta pantalla se usa en las PCs del camping", "Desde el sistema general podés ver las ventas en Estadísticas o en Caja."));
      return;
    }
    c.appendChild(P.cargando("Buscando las cajas del camping…"));
    return P.get("/ventas/puestos").then(function (bocas) {
      if (!c.isConnected) return;
      bocas = (bocas || []).filter(function (b) { return b.cajas && b.cajas.length; });
      var cajas = [];
      bocas.forEach(function (b) {
        b.cajas.forEach(function (caja) {
          cajas.push({ vista: true, boca_id: b.boca_id, boca: b.boca, caja_id: caja.caja_id, caja: caja.caja, opciones: b.opciones,
            imprimir_comanda: caja.imprimir_comanda, ocupante: caja.ocupante, ocupada_desde: caja.ocupada_desde });
        });
      });
      var recordada = cajaRecordada();
      var elegida = query.elegir ? null
        : cajas.filter(function (p) { return Number(p.caja_id) === recordada; })[0] || (cajas.length === 1 ? cajas[0] : null);
      P.vaciar(c);
      if (!elegida) { elegirCajaDeVista(c, bocas); return; }
      elegida.variasCajas = cajas.length > 1;
      recordarCaja(elegida.caja_id);
      pantallaVenta(c, elegida);
    });
  }

  P.ruta.registrar(/^\/vender$/, function (c, _params, query) {
    var puesto = P.puesto();
    if (puesto && puesto.caja_id) return pantallaVenta(c, puesto);
    if (P.modo === "remoto") return vistaDesdeMiAjb(c, query || {});
    c.appendChild(P.vacio("caja", "Elegí una caja para vender", "Las ventas quedan registradas en la caja en la que estás trabajando.",
      P.btn("Elegir caja", { tipo: "primario", onclick: function () { P.ruta.ir("/puesto"); } })));
  }, { titulo: "Vender" });

  function ilustracionVacia() {
    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 140 90");
    svg.setAttribute("aria-hidden", "true");
    var partes = [
      ["rect", { x: "18", y: "20", width: "104", height: "52", rx: "8", fill: "#eaf6fd", stroke: "#bcd9ec", "stroke-width": "2" }],
      ["path", { d: "M32 32v28M38 32v28M46 32v28M50 32v28M58 32v28M66 32v28M70 32v28M78 32v28M86 32v28M90 32v28M98 32v28M104 32v28", stroke: "#0d5482", "stroke-width": "2.4", "stroke-linecap": "round" }],
      ["path", { d: "M10 46h120", stroke: "#0097de", "stroke-width": "2.5", "stroke-linecap": "round", opacity: ".8" }],
    ];
    partes.forEach(function (p) {
      var e = document.createElementNS(NS, p[0]);
      Object.keys(p[1]).forEach(function (k) { e.setAttribute(k, p[1][k]); });
      svg.appendChild(e);
    });
    return svg;
  }

  // Una venta anulada se vuelve a cobrar sin cargarla otra vez: sus productos quedan puestos en
  // «Vender» de esa caja. El precio y el stock se verifican al cobrar, como en cualquier venta.
  // Sólo se ofrece mientras el error es reciente: una venta anulada hace días ya se resolvió, y
  // volver a cargarla sería cobrarla dos veces.
  var HORAS_PARA_COBRAR_DE_NUEVO = 12;
  P.puedeCobrarDeNuevo = function (v) {
    var puesto = P.puesto();
    var anulada = v.anulada_fecha ? new Date(String(v.anulada_fecha).replace(" ", "T")).getTime() : Date.now();
    return P.modo === "local" && !!puesto && Number(puesto.caja_id) === Number(v.caja_id) && Date.now() - anulada < HORAS_PARA_COBRAR_DE_NUEVO * 3600000;
  };
  function renglonesDeVenta(d) {
    var renglones = [];
    d.items.forEach(function (i) {
      var producto = { id: i.producto_id, nombre: i.descripcion, codigo: i.codigo, precio_venta: Number(i.precio_unitario), destino: i.destino,
        unidad: i.unidad === "KG" ? "KG" : null, stock_boca: 0, stock_oculto: true };
      if (i.unidad === "DIA" && i.dias) {
        renglones.push({ producto: Object.assign(producto, { por_dia: true }), cantidad: Number(i.unidades), dias: Number(i.dias) });
        return;
      }
      var etiquetas = [];
      try { etiquetas = JSON.parse(i.etiquetas || "[]") || []; } catch (e) { /* venta sin etiquetas */ }
      var resto = Number(i.cantidad);
      if (Array.isArray(etiquetas)) etiquetas.forEach(function (e) {
        renglones.push({ producto: producto, cantidad: Number(e.kg), etiqueta: e.codigo });
        resto = P.redondear(resto - Number(e.kg), 3);
      });
      if (resto > 0) renglones.push({ producto: producto, cantidad: resto });
    });
    return renglones;
  }
  function clienteDeVenta(d) {
    var a = d.afiliado;
    if (!d.recepcion || !a) return null;
    if (a.id) return { cliente: { afiliado_id: a.id, nombre: a.nombre, dni: a.dni, legajo: a.legajo } };
    if (a.dni && a.legajo) return { identificador: a.legajo };
    var numero = a.dni || a.legajo || "";
    // Un descuento o un saldo no guardan la ficha del padrón: queda el número para buscarla con Enter.
    var porBuscar = !a.nombre || (d.pagos || []).some(function (p) { return ["DESCUENTO", "DESCUENTO_TURISMO", "SALDO"].indexOf(p.forma) >= 0; });
    return porBuscar ? { identificador: numero } : { cliente: { numero: numero, tipo: a.dni ? "dni" : "legajo", nombre: a.nombre } };
  }
  P.cobrarDeNuevo = function (d) {
    var clave = "predio.venta." + d.venta.caja_id;
    var enCurso = null;
    try { enCurso = JSON.parse(sessionStorage.getItem(clave) || "null"); } catch (e) { /* nada */ }
    var seguir = enCurso && enCurso.items && enCurso.items.length
      ? P.confirmar("En «Vender» hay una venta sin cobrar. Si seguís, la reemplazan los productos de la venta N° " + (d.venta.numero_ticket || d.venta.id) + ".",
        { titulo: "Hay una venta sin cobrar", aceptar: "Reemplazarla" })
      : Promise.resolve(true);
    return seguir.then(function (si) {
      if (!si) return false;
      sessionStorage.setItem(clave, JSON.stringify(Object.assign(vacia(), { items: renglonesDeVenta(d), nota: d.venta.observaciones || "" }, clienteDeVenta(d))));
      P.ruta.ir("/vender");
      P.aviso("Ya están cargados los productos de la venta N° " + (d.venta.numero_ticket || d.venta.id) + ". Elegí la forma de pago correcta y cobrá.", "info", 9000);
      return true;
    }).catch(P.error);
  };

  // Imprime una venta registrando la impresión (la segunda vez sale como "Reimpresión").
  P.imprimirVenta = function (id) {
    var promesa = P.modo === "remoto" ? P.get("/ventas/" + id) : P.post("/ventas/" + id + "/impresion", {});
    return promesa.then(function (datos) { return P.imprimirTicket(datos, { reimpresion: datos.reimpresion || P.modo === "remoto" }); });
  };
  P.reimprimirVenta = function (id) { return P.imprimirVenta(id).catch(P.error); };
})();
