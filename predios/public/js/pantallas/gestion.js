/* Gestión: productos y stock general, proveedores, bocas y cajas; y usuarios. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  var DESTINOS = [
    { valor: "VENTA_DIRECTA", texto: "Venta directa" }, { valor: "VENTA_COMPUESTA", texto: "Venta compuesta" },
    { valor: "USO_INTERNO", texto: "Uso interno" }, { valor: "ALQUILER", texto: "Alquiler" },
  ];
  var AYUDA_DESTINO = {
    VENTA_DIRECTA: "Se vende tal cual y descuenta stock de la boca.",
    VENTA_COMPUESTA: "Descuenta las porciones de esta boca o, si elegís un insumo base, la fracción estimada que usa cada porción.",
    USO_INTERNO: "Insumos del predio (limpieza, oficina): no se venden.",
    ALQUILER: "Cabañas, dormis, acampes, sillas: en Recepción se cobra por cantidad y por días.",
  };
  var OPCIONES_BOCA = ["transferencia", "dividir", "alquileres"];
  // Los códigos propios son números cortos y correlativos; uno de barras no tiene «siguiente».
  function codigoSiguiente(codigo) {
    return /^\d{1,6}$/.test(codigo || "") ? String(Number(codigo) + 1).padStart(String(codigo).length, "0") : "";
  }
  // Igual que en el servidor: una boca llamada «Recepción» arranca con las tres opciones.
  function opcionesPorNombre(texto) {
    var recepcion = /recepcion/.test(String(texto || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
    return { transferencia: recepcion, dividir: recepcion, alquileres: recepcion };
  }

  P.solapasGestion = function (c, actual) {
    var solapas = [
      { ruta: "/gestion/productos", texto: "Productos y stock general" },
      { ruta: "/gestion/proveedores", texto: "Proveedores" },
      { ruta: "/gestion/afiliados", texto: "Afiliados" },
      { ruta: "/gestion/bocas", texto: "Bocas y cajas" },
    ];
    c.appendChild(h("div.pagina-cabecera.gestion-cabecera", h("h1.titulo-pagina", "Gestión")));
    c.appendChild(h("nav.solapas", { "aria-label": "Secciones de gestión" }, solapas.map(function (s) {
      return h("a.solapa", { href: "#" + s.ruta, "aria-current": actual === s.ruta ? "page" : null }, s.texto);
    })));
    if (actual !== "/gestion/productos" && (P.predioCodigo || P.estado.sesion?.predio?.codigo) === "MIRAMAR") {
      prepararLectorGestion(c);
    }
  };

  P.ruta.registrar(/^\/gestion$/, function () { P.ruta.ir("/gestion/productos"); }, { cajas: true });

  // ------------------------------------------------------------------ eliminar
  // eleccion = { ids: [...] } o { consulta: parametros de la tabla } (todos los que coinciden).
  var ELIMINABLES = {
    productos: { ruta: "/productos/eliminar", singular: "producto", plural: "productos" },
    proveedores: { ruta: "/proveedores/eliminar", singular: "proveedor", plural: "proveedores" },
  };
  P.eliminarRegistros = function (clave, eleccion, alTerminar) {
    var cfg = ELIMINABLES[clave];
    var cuerpo = eleccion.ids ? { ids: eleccion.ids } : { consulta: eleccion.consulta };
    P.post(cfg.ruta + "/previa", cuerpo).then(function (pr) {
      var cuantos = function (n) { return P.f.entero(n) + " " + (n === 1 ? cfg.singular : cfg.plural); };
      var lista = function (muestra, total) {
        return h("ul.lista-simple", muestra.map(function (x) {
          return h("li", h("span", x.nombre), x.usos ? h("span.texto-3.chico", "tiene " + x.usos.join(", ")) : (x.codigo ? h("span.texto-3.chico", x.codigo) : null));
        }).concat(total > muestra.length ? [h("li.texto-3", "y " + P.f.entero(total - muestra.length) + " más")] : []));
      };
      var bloques = [];
      if (pr.se_borran) {
        bloques.push(h("div.columna", { style: { gap: "6px" } },
          h("strong", "Se borran del todo: " + cuantos(pr.se_borran)),
          h("p.texto-3", { style: { margin: 0 } }, "Nunca se usaron: desaparecen del sistema."),
          lista(pr.muestra_borrar, pr.se_borran)));
      }
      if (pr.se_dan_de_baja) {
        bloques.push(h("div.columna", { style: { gap: "6px" } },
          h("strong", "Se dan de baja: " + cuantos(pr.se_dan_de_baja)),
          h("p.texto-3", { style: { margin: 0 } }, "Ya tienen ventas, compras o movimientos. Para no perder ese historial quedan como «Dados de baja»: no aparecen más para vender ni comprar."),
          lista(pr.muestra_baja, pr.se_dan_de_baja)));
      }
      if (pr.sin_cambios) {
        bloques.push(P.mensaje(cuantos(pr.sin_cambios) + (pr.sin_cambios === 1 ? " ya estaba dado de baja y tiene" : " ya estaban dados de baja y tienen") + " historial: queda" + (pr.sin_cambios === 1 ? "" : "n") + " como está" + (pr.sin_cambios === 1 ? "" : "n") + ".", "info"));
      }
      var accionables = pr.se_borran + pr.se_dan_de_baja;
      var unico = pr.cantidad === 1 ? (pr.muestra_borrar[0] || pr.muestra_baja[0] || pr.muestra_sin_cambios[0]) : null;
      var m = P.modal({
        titulo: unico ? "Eliminar «" + unico.nombre + "»" : "Eliminar " + cuantos(pr.cantidad),
        subtitulo: pr.se_borran ? "Lo que se borra no se puede recuperar." : null,
        contenido: h("div.columna", bloques.length ? bloques : [P.mensaje("No hay nada para eliminar.", "info")]),
        acciones: [
          P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
          accionables ? P.btn(accionables === 1 ? "Eliminar" : "Eliminar " + cuantos(accionables), { tipo: "peligro-lleno", icono: "borrar", onclick: function (ev) {
            P.ejecutar(ev.currentTarget, function () {
              return P.post(cfg.ruta, cuerpo).then(function (r) {
                if (!r.encolado) P.aviso(r.mensaje, "ok");
                P.olvidarOpciones();
                m.cerrar();
                if (alTerminar) alTerminar(r);
              });
            }).catch(function () {});
          } }) : null,
        ],
      });
    }).catch(P.error);
  };
  function seleccionEliminar(clave) {
    var cfg = ELIMINABLES[clave];
    var acciones = [{ texto: "Eliminar", icono: "borrar", tipo: "peligro", accion: function (eleccion, despues) {
      P.eliminarRegistros(clave, eleccion, function () { despues(); });
    } }];
    if (clave === "productos") acciones.unshift({ texto: "Vender por kilo", icono: "stock", tipo: "suave", accion: function (eleccion, despues) {
      P.venderPorKilo(eleccion, function () { despues(); });
    } });
    return { singular: cfg.singular, plural: cfg.plural, acciones: acciones };
  }

  // Pasa los elegidos a venta por peso. Los productos de balanza del sistema anterior tienen el
  // precio por GRAMO (jamón cocido $22): con esa opción se multiplica por 1.000 y el stock se pasa a kilos.
  P.venderPorKilo = function (eleccion, alTerminar) {
    var cuerpoBase = eleccion.ids ? { ids: eleccion.ids } : { consulta: eleccion.consulta };
    var precioPor = P.segmentado([{ valor: "GRAMO", texto: "Está por gramo (sistema anterior)" }, { valor: "KILO", texto: "Ya está por kilo" }], "GRAMO", function () { previa(); });
    var detalle = h("div.columna", P.cargando());
    var boton = P.btn("Pasar a venta por kilo", { tipo: "primario", icono: "check", deshabilitado: true, onclick: function (ev) {
      P.ejecutar(ev.currentTarget, function () {
        return P.post("/productos/peso", Object.assign({ precio_por: precioPor.valor() }, cuerpoBase)).then(function (r) {
          if (!r.encolado) P.aviso(r.mensaje, "ok");
          P.olvidarOpciones();
          m.cerrar();
          if (alTerminar) alTerminar(r);
        });
      }).catch(function () {});
    } });
    function previa() {
      P.reemplazar(detalle, P.cargando());
      boton.disabled = true;
      return P.post("/productos/peso/previa", Object.assign({ precio_por: precioPor.valor() }, cuerpoBase)).then(function (pr) {
        var porGramo = pr.precio_por === "GRAMO";
        P.reemplazar(detalle,
          h("p", { style: { margin: 0 } }, pr.cambian ? P.f.entero(pr.cambian) + (pr.cambian === 1 ? " producto pasa" : " productos pasan") + " a venderse por kilo" + (pr.sin_cambios ? " (" + P.f.entero(pr.sin_cambios) + " ya estaban por kilo o son alquileres)." : ".") : "Ninguno cambia: ya estaban por kilo o son alquileres."),
          pr.muestra.length ? h("div.tabla-desplazable", h("table.tabla",
            h("thead", h("tr", h("th", "Producto"), h("th.der", "Venta ahora"), h("th.der", porGramo ? "Venta por kilo" : "Queda"))),
            h("tbody", pr.muestra.map(function (x) {
              return h("tr", h("td", h("strong", x.nombre), h("div.texto-3.chico", x.codigo || "")), h("td.der.dinero", P.f.pesos(x.precio_venta)), h("td.der.dinero.fuerte", P.f.pesos(x.precio_venta_nuevo) + "/kg"));
            }).concat(pr.cambian > pr.muestra.length ? [h("tr", h("td.texto-3", { colspan: 3 }, "y " + P.f.entero(pr.cambian - pr.muestra.length) + " más"))] : [])))) : null,
          porGramo ? P.mensaje("Se multiplican por 1.000 el precio de compra y el de venta. El stock y el stock mínimo, que estaban en gramos, pasan a kilos" + (pr.existencias_a_convertir ? " (" + P.f.entero(pr.existencias_a_convertir) + " existencias en bocas, queda en Movimientos como «Paso a kilos»)" : "") + ".", "aviso")
            : P.mensaje("Sólo cambia la unidad: los precios y el stock quedan como están.", "info"));
        boton.disabled = !pr.cambian;
      }).catch(function (e) { P.reemplazar(detalle, P.mensaje(e.message, "error")); });
    }
    var m = P.modal({
      titulo: "Vender por kilo",
      subtitulo: "En la caja se escanea la etiqueta de la balanza o se escribe el peso, y el precio sale por kilo.",
      ancho: "ancha",
      contenido: h("div.columna", P.campo("¿Cómo está cargado el precio hoy?", precioPor), detalle),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), boton],
    });
    previa();
  };

  // ------------------------------------------------------------------ productos
  P.cantidadPorBoca = function (cantidad, fila) {
    var fisico = h("strong.numero" + (Number(cantidad) < 0 ? ".negativo" : ""), P.f.cantidad(cantidad, fila.unidad));
    if (fila.porciones_disponibles == null) return fisico;
    var porciones = Number(fila.porciones_disponibles);
    return h("div.der", h("div", fisico, " en stock físico"),
      h("div.chico", P.f.numero(porciones) + (porciones === 1 ? " porción estimada" : " porciones estimadas")));
  };
  function porcentajeOpcional(control) {
    return control.value.trim() ? P.numeroDe(control.value) : null;
  }
  function porcentajeValido(valor) {
    return valor === null || (Number.isFinite(valor) && valor >= -100 && valor <= 10000);
  }
  function marcarMargenInvalido(control) {
    P.aviso("Ingresá un margen entre −100 % y 10.000 %, o dejá el campo vacío para heredar el precio.", "error");
    control.classList.add("invalido");
    control.focus();
  }
  function valorEditable(n) { return n == null ? "" : String(Number(n)).replace(".", ","); }

  function botonEliminar(clave, id, modal, alEliminar) {
    var b = P.btn("Eliminar", { tipo: "peligro", icono: "borrar", onclick: function () {
      modal().cerrar();
      P.eliminarRegistros(clave, { ids: [id] }, alEliminar);
    } });
    b.classList.add("izquierda");
    return b;
  }

  // `enSerie` ofrece cargar otro al terminar: para una lista de productos o un tarifario.
  P.formProducto = function (base, alGuardar, alEliminar, reanudar, enSerie, vigente) {
    base = base || {};
    var editar = !!base.id;
    var cargar = editar ? P.get("/productos/" + base.id) : P.opciones("bocas_producto", true);
    return cargar.then(function (datos) {
      if (vigente && !vigente(datos)) return;
      var detalle = editar ? datos : null;
      var p = detalle ? detalle.producto : base;
      var bocas = detalle ? detalle.margenes_boca : datos.map(function (b) {
        return { boca_id: b.valor, boca: b.texto, margen_boca: b.margen_venta, margen: null, activo: 1 };
      });
      var nombre = P.input({ valor: p.nombre, max: 160, placeholder: "Ej.: Agua mineral 500 ml" });
      var codigo = P.input({ valor: p.codigo, max: 60, placeholder: "Escaneá o escribí el código si lo tiene" });
      codigo.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); (esAlquiler() ? precioDia : compra).focus(); } });
      var compra = P.dinero({ valor: valorEditable(p.precio_compra), placeholder: "0,000" });
      var margen = P.input({ inputmode: "decimal", valor: valorEditable(p.margen), placeholder: "0" });
      margen.style.textAlign = "right";
      var venta = P.dinero({ soloLectura: true });
      // Al copiar un producto con el precio puesto a mano, el nuevo arranca con ese mismo precio.
      var manual = P.check("Fijar el precio de venta a mano", !editar && p.precio_venta != null && p.destino !== "ALQUILER"
        && P.precioDeVenta(p.precio_compra, p.margen) !== Number(p.precio_venta));
      // Un alquiler no se compra ni lleva margen: tiene un precio por día y nada más.
      var precioDia = P.dinero({ valor: valorEditable(p.precio_venta) });
      var ayudaDia = h("span");
      var precioDiaIntervenido = false;
      function mostrarPrecioDia() {
        var importe = P.importeDe(precioDia.value);
        var enCaja = Number.isFinite(importe) ? P.precioDeVenta(importe) : null;
        ayudaDia.textContent = enCaja && enCaja !== importe ? "En la caja se cobra " + P.f.pesos(enCaja) + ": los precios se redondean a $100."
          : "Se multiplica por la cantidad y por los días al cobrar.";
      }
      precioDia.addEventListener("input", function () { precioDiaIntervenido = true; mostrarPrecioDia(); });
      mostrarPrecioDia();
      var ayudaVenta = h("span", "Redondeado hacia arriba a $100.");
      var precioIntervenido = false;
      var destino = P.select(DESTINOS, p.destino || "VENTA_DIRECTA");
      // Se vende por unidad o por peso (kilos). En los pesables el número de la balanza (PLU)
      // arma el código que trae la etiqueta: PLU 14 → 2000140.
      var unidad = P.segmentado([{ valor: "U", texto: "Por unidad" }, { valor: "KG", texto: "Por peso (kg)" }], p.unidad === "KG" ? "KG" : "U", function () { configurarUnidad(); });
      var plu = P.input({ inputmode: "numeric", max: 6, valor: P.balanza.pluDeCodigo(p.codigo) || "", placeholder: "Ej.: 14" });
      var ayudaPlu = h("span.campo-ayuda");
      var zonaPlu = P.campo("Número en la balanza (PLU)", h("div", plu, ayudaPlu));
      var sufijosPorKilo = [h("span.campo-sufijo", "por kg"), h("span.campo-sufijo", "por kg")];
      function configurarUnidad() {
        var kg = unidad.valor() === "KG";
        zonaPlu.hidden = !kg;
        sufijosPorKilo.forEach(function (x) { x.hidden = !kg; });
        if (cantidad) cantidad.placeholder = kg ? "En kilos, ej.: 4,5" : "0";
        if (minimo) minimo.placeholder = kg ? "En kilos (opcional)" : "Opcional";
      }
      plu.addEventListener("input", function () {
        var cod = P.balanza.codigoDePlu(plu.value);
        if (cod) codigo.value = cod;
        ayudaPlu.textContent = cod ? "Código del producto: " + cod + ". La etiqueta empieza así y sigue con los gramos." : "El número con el que está cargado en la balanza.";
      });
      ayudaPlu.textContent = P.balanza.pluDeCodigo(p.codigo) ? "Código del producto: " + p.codigo + "." : "El número con el que está cargado en la balanza.";
      var ayudaDestino = h("span.campo-ayuda", AYUDA_DESTINO[destino.value]);
      var ayudaCantidad = h("span"), ayudaBoca = h("span");
      var zonaReceta = h("div.columna"), insumo, rendimiento;
      var recetaInicial = p.receta;
      function esAlquiler() { return destino.value === "ALQUILER"; }
      var sinAlquiler = [], soloAlquiler = [], armado = false;
      // El formulario muestra sólo lo que ese producto necesita.
      function configurarDestino() {
        var alquiler = esAlquiler();
        soloAlquiler.forEach(function (x) { x.hidden = !alquiler; });
        sinAlquiler.forEach(function (x) { x.hidden = alquiler; });
        ayudaCantidad.textContent = editar ? "Si la cambiás, queda registrado como ajuste manual."
          : alquiler ? "Cuántas unidades hay. Si no las contás, dejá 0: se alquila igual." : "Stock con el que arranca.";
        ayudaBoca.textContent = alquiler ? "La que lo alquila."
          : "Normalmente la que recibe las compras. Si elegís otra, el stock queda ahí directo, sin traspaso.";
        if (!armado) return;
        zonaAviso.hidden = alquiler || !perecedero.input.checked;
        if (!editar && alquiler && !bocaIntervenida) {
          // Las unidades de un alquiler se cuentan en la boca que lo alquila.
          var recepcion = bocasConStock.filter(function (b) { return opcionesPorNombre(b.texto).alquileres; })[0];
          if (recepcion) bocaStock.value = String(recepcion.valor);
        }
      }
      function configurarPorcion() {
        ayudaDestino.textContent = AYUDA_DESTINO[destino.value];
        zonaReceta.hidden = destino.value !== "VENTA_COMPUESTA";
        if (zonaReceta.hidden || insumo) return;
        insumo = P.comboProducto({ abrirAlEnfocar: false, textoLibre: true, placeholder: "Ej.: paquete de café (opcional)" });
        if (recetaInicial) insumo.fijar(recetaInicial.insumo_id, recetaInicial.nombre);
        rendimiento = P.input({ inputmode: "numeric", valor: recetaInicial ? String(recetaInicial.rendimiento) : "", placeholder: "Ej.: 40" });
        var ayuda = h("span.campo-ayuda");
        function mostrarConsumo() {
          var rinde = Number(rendimiento.value);
          ayuda.textContent = Number.isInteger(rinde) && rinde > 0 && rinde <= 1000
            ? "Consumo estimado por porción: " + P.f.numero(1 / rinde) + (rinde === 1 ? " unidad" : " unidades") + " del insumo."
            : "Estimá cuántas porciones de este tamaño salen de una unidad del insumo.";
        }
        rendimiento.addEventListener("input", mostrarConsumo);
        mostrarConsumo();
        zonaReceta.appendChild(h("div.grilla.grilla-2", P.campo("Insumo base", insumo.el, { ayuda: "Sin insumo se descuenta una porción del stock propio." }),
          P.campo("Porciones por unidad de insumo", h("div", rendimiento, ayuda))));
      }
      destino.addEventListener("change", function () {
        if (esAlquiler() && !precioDiaIntervenido) { precioDia.value = venta.value; mostrarPrecioDia(); }
        configurarPorcion();
        configurarDestino();
      });
      configurarPorcion();
      var cantidad = P.input({ inputmode: "decimal", valor: editar ? valorEditable(stockAlmacenDe(detalle)) : "0" });
      cantidad.style.textAlign = "right";
      // Al crear, la cantidad inicial puede quedar en cualquier boca (por ejemplo, Recepción).
      var almacenInicial = editar ? null : datos.filter(function (b) { return b.es_almacen; })[0];
      // Sólo las bocas que guardan stock (las de destino no venden ni entregan).
      var bocasConStock = editar ? [] : datos.filter(function (b) { return b.es_origen || b.es_almacen; });
      var puedeCargarStock = editar ? !!almacenDe(detalle) : bocasConStock.length > 0;
      var bocaStock = editar ? null : P.select(bocasConStock.map(function (b) { return { valor: b.valor, texto: b.texto + (b.es_almacen ? " (recibe las compras)" : "") }; }),
        almacenInicial ? almacenInicial.valor : (bocasConStock[0] ? bocasConStock[0].valor : ""));
      var bocaIntervenida = false;
      if (bocaStock) bocaStock.addEventListener("change", function () { bocaIntervenida = true; });
      var perecedero = P.check("Es perecedero", Number(p.perecedero) === 1, null, function (v) {
        zonaVence.hidden = !v;
        zonaAviso.hidden = !v;
        filaCaducidad.classList.toggle("con-fecha", v);
      });
      var vence = P.input({ tipo: "date", valor: p.fecha_caducidad || "" });
      var zonaVence = P.campo("Fecha de caducidad (opcional)", vence);
      zonaVence.hidden = Number(p.perecedero) !== 1;
      var diasAviso = P.input({ inputmode: "numeric", valor: p.dias_aviso_vencimiento == null ? "" : String(p.dias_aviso_vencimiento), placeholder: "7" });
      var zonaAviso = P.campo("Avisar al predio con cuántos días de anticipación", diasAviso, { ayuda: "Por defecto se avisa 7 días antes. Con 0, se avisa el día del vencimiento." });
      zonaAviso.hidden = zonaVence.hidden;
      var filaCaducidad = h("div.grilla.grilla-2.producto-caducidad" + (Number(p.perecedero) === 1 ? ".con-fecha" : ""), perecedero, zonaVence);
      var minimo = P.input({ inputmode: "decimal", valor: p.stock_minimo ? valorEditable(p.stock_minimo) : "", placeholder: "Opcional" });
      var activo = P.check("Producto activo", editar ? Number(p.activo) === 1 : true, "Los dados de baja no aparecen para vender ni comprar.");

      var margenesEditados = false;
      var preciosBoca = (bocas || []).map(function (boca) {
        var input = P.input({ inputmode: "decimal", valor: valorEditable(boca.margen) });
        input.addEventListener("input", function () { margenesEditados = true; actualizarPorBoca(); });
        var total = h("strong.numero");
        return {
          boca: boca, input: input, total: total,
          fila: h("div.precio-boca-fila",
            P.campo(boca.boca + (Number(boca.activo) === 0 ? " (inactiva)" : ""), input),
            h("div.precio-boca-total", h("span.campo-ayuda", "Precio en caja"), total)),
        };
      });
      function actualizarPorBoca() {
        var costo = P.costoDe(compra.value);
        var general = P.importeDe(venta.value);
        preciosBoca.forEach(function (f) {
          var excepcion = porcentajeOpcional(f.input);
          var usaBoca = f.boca.margen_boca != null;
          f.input.placeholder = usaBoca ? "De la boca: " + P.f.pct(f.boca.margen_boca) : "General del producto";
          var porcentaje = excepcion != null ? excepcion : usaBoca ? Number(f.boca.margen_boca) : null;
          var usaPrecioGeneral = porcentaje == null || !(costo > 0);
          var base = usaPrecioGeneral ? general : costo;
          f.total.textContent = porcentajeValido(porcentaje) && Number.isFinite(base) ? P.f.pesos(P.precioDeVenta(base, usaPrecioGeneral ? null : porcentaje)) : "—";
        });
      }
      function calcular() {
        venta.readOnly = !manual.input.checked;
        if (manual.input.checked) {
          var importe = P.importeDe(venta.value);
          ayudaVenta.textContent = Number.isFinite(importe) ? "Precio en caja: " + P.f.pesos(P.precioDeVenta(importe)) : "Redondeado hacia arriba a $100.";
        } else {
          var c = P.costoDe(compra.value), mg = porcentajeOpcional(margen);
          ayudaVenta.textContent = "Redondeado hacia arriba a $100.";
          venta.value = !Number.isFinite(c) || !porcentajeValido(mg) ? "" : valorEditable(P.precioDeVenta(c, mg));
        }
        actualizarPorBoca();
      }
      [compra, margen].forEach(function (i) { i.addEventListener("input", function () { precioIntervenido = true; calcular(); }); });
      manual.input.addEventListener("change", function () { precioIntervenido = true; calcular(); if (manual.input.checked) venta.focus(); });
      venta.addEventListener("input", calcular);
      if (editar && p.precio_venta !== undefined) {
        venta.value = valorEditable(p.precio_venta);
        if (P.precioDeVenta(p.precio_compra, p.margen) !== Number(p.precio_venta)) ayudaVenta.textContent = "Precio guardado. Se recalcula al cambiar la compra o el margen.";
        actualizarPorBoca();
      } else calcular();

      var filaUnidad = h("div.grilla.grilla-2", P.campo("Se vende", unidad, { ayuda: "Por peso: stock, compras y traspasos en kilos; en la caja se escanea la etiqueta de la balanza o se escribe el peso." }), zonaPlu);
      var filaCompra = h("div.grilla.grilla-2",
        P.campo("Precio de compra", h("div.campo-con-prefijo", h("span", "$"), sufijosPorKilo[0], compra), { ayuda: "Hasta 3 decimales con coma." }),
        P.campo("Margen de utilidad (%)", margen));
      var filaVenta = h("div.grilla.grilla-2.producto-venta", manual,
        P.campo("Precio de venta", h("div.campo-con-prefijo", h("span", "$"), sufijosPorKilo[1], venta), { ayuda: ayudaVenta }));
      var campoMinimo = P.campo("Stock mínimo para avisos", minimo, { ayuda: "Avisa a Supervisión de la boca y a Administración cuando el stock queda por debajo de esta cantidad (los cajeros no reciben el aviso). Con 0, no se generan avisos de stock mínimo." });
      var campoPrecioDia = P.campo("Precio por día", h("div.campo-con-prefijo", h("span", "$"), precioDia), { requerido: true, ayuda: ayudaDia });
      sinAlquiler.push(filaUnidad, filaCompra, filaVenta, filaCaducidad, campoMinimo);
      soloAlquiler.push(campoPrecioDia);
      var formulario = h("div.columna",
        h("div.grilla.grilla-2", P.campo("Nombre", nombre, { requerido: true }), P.campo("Código de barras o interno (opcional)", codigo)),
        filaUnidad,
        h("div.grilla.grilla-2", P.campo("Destino del producto", h("div", destino, ayudaDestino)), campoPrecioDia,
          puedeCargarStock ? P.campo(editar ? "Cantidad en " + nombreAlmacenDe(detalle) + " (ajuste)" : "Cantidad inicial", cantidad, { ayuda: ayudaCantidad }) : null,
          editar || !puedeCargarStock ? null : P.campo("Boca donde queda la cantidad inicial", bocaStock, { ayuda: ayudaBoca })),
        zonaReceta,
        filaCompra, filaVenta, filaCaducidad, zonaAviso, campoMinimo,
        editar ? activo : null);
      configurarUnidad();

      var panelBocas = h("div.columna",
        h("span.texto-3", "Ingresá el margen especial (%) de este producto para cada boca. Si lo dejás vacío, se usa el margen de la boca o el precio general del producto."),
        h("div.precios-bocas", preciosBoca.map(function (f) { return f.fila; })));
      var desplegableBocas, contenido;
      function mostrarPanel(v) {
        if (!editar) { desplegableBocas.open = v === "bocas"; return; }
        formulario.hidden = v !== "datos";
        stockLista.hidden = v !== "stock";
        precios.hidden = v !== "precios";
        panelBocas.hidden = v !== "bocas";
        if (compras) {
          compras.hidden = v !== "compras";
          if (!compras.hidden && !compras.firstChild) {
            compras.appendChild(h("p.texto-3", { style: { marginTop: 0 } }, P.esAdmin() ? "Compras confirmadas" :
              "Compras confirmadas. Podés abrir los comprobantes de las bocas que atendés."));
            compras.appendChild(P.comprasDelProducto(p).el);
          }
        }
        solapa.fijar(v);
      }
      if (detalle) {
        var stockLista = h("ul.lista-simple.stock-del-producto", detalle.stock.map(function (s) {
          return h("li", h("span", s.boca + (Number(s.activo) === 0 ? " (inactiva)" : "")),
            P.cantidadPorBoca(s.cantidad, Object.assign({ unidad: p.unidad }, s)));
        }));
        var precios = h("ul.lista-simple", detalle.precios.map(function (x) {
          var actor = /sistema (anterior|actual)/i.test(x.usuario_nombre || "") ? "" : x.usuario_nombre;
          var origen = ({ ALTA: "Alta", EDICION: "Edición", COMPRA: "Compra N° " + x.referencia_id, IMPORTACION: "Precio registrado",
            ANULACION_COMPRA: "Anulación de compra", ANULACION_BOCA: "Anulación de compra", MARGEN_BOCA: "Cambio de margen de la boca",
            MARGEN_PRODUCTO: "Cambio de margen del producto", COMPRA_BOCA: "Compra N° " + x.referencia_id, EDICION_BOCA: "Edición", ALTA_BOCA: "Alta" })[x.origen] || x.origen;
          return h("li", h("div", h("strong", P.f.fechaHora(x.fecha)), h("div.texto-3.chico", origen + (x.boca ? " · " + x.boca : " · General") + (actor ? " · " + actor : ""))),
            h("div", { style: { textAlign: "right" } }, h("div", "Compra " + P.f.costo(x.precio_compra) + " · " + P.f.pct(x.margen)), h("strong", "Venta " + P.f.pesos(x.precio_venta))));
        }));
        var paneles = [{ valor: "datos", texto: "Datos" }, { valor: "stock", texto: "Stock por boca" },
          { valor: "bocas", texto: "Precios por boca" }, { valor: "precios", texto: "Historial de precios" }];
        var compras = null;
        if (P.puedeVerComprasPorProducto()) {
          paneles.push({ valor: "compras", texto: "Compras" });
          compras = h("div", { hidden: true });
        }
        var solapa = P.segmentado(paneles, "datos", mostrarPanel);
        stockLista.hidden = true;
        precios.hidden = true;
        panelBocas.hidden = true;
        var creacion = P.f.fechaHora(p.fecha_creacion);
        var modificacion = P.f.fechaHora(p.fecha_modificacion);
        contenido = h("div.columna", solapa, formulario, stockLista, panelBocas, precios, compras,
          h("p.texto-3.chico", { style: { margin: 0 } }, "Creado el " + (creacion || "—") + (modificacion && modificacion !== creacion ? " · Modificado el " + modificacion : "")));
      } else {
        desplegableBocas = h("details.precios-nuevo", h("summary", "Precios por boca"), panelBocas);
        sinAlquiler.push(desplegableBocas);
        contenido = h("div.columna", formulario, desplegableBocas);
      }
      armado = true;
      configurarDestino();
      // Los datos que se repiten de un producto al siguiente: qué es y, si el código es propio, el que sigue.
      function abrirOtro(base) {
        base.codigo = codigoSiguiente(codigo.value.trim());
        return P.formProducto(base, alGuardar, null, reanudar ? Object.assign({}, reanudar, { datos: base }) : null, enSerie);
      }
      function copiar() {
        m.cerrar();
        abrirOtro({ copia_de: p.nombre, nombre: p.nombre, destino: p.destino, unidad: p.unidad, margen: p.margen, precio_compra: p.precio_compra, precio_venta: Number(p.precio_venta) });
      }
      var m = P.modal({
        titulo: editar ? p.nombre : "Nuevo producto",
        subtitulo: editar ? "ID " + p.id + (p.codigo ? " · Código " + p.codigo : "") : p.copia_de ? "Copia de «" + p.copia_de + "». Cambiá el nombre y lo que haga falta." : null,
        ancho: "ancha", contenido: contenido, reanudar: reanudar,
        acciones: [editar && alEliminar ? botonEliminar("productos", p.id, function () { return m; }, alEliminar) : null,
          P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
          !enSerie ? null : editar ? P.btn("Copiar", { tipo: "secundario", icono: "mas", onclick: copiar })
            : P.btn("Crear y cargar otro", { tipo: "secundario", icono: "mas", onclick: function (ev) { guardar(ev, true); } }),
          P.btn(editar ? "Guardar cambios" : "Crear producto", { tipo: "primario", icono: "check", onclick: function (ev) { guardar(ev, false); } })],
      });
      // La ficha recibe el foco en el nombre. Una segunda lectura no debe
      // agregarle números ni activar el botón que haya quedado seleccionado.
      m.admiteCodigoProducto = function (campo) { return campo === codigo || (insumo && campo === insumo.input); };
      function guardar(ev, otro) {
        var alquiler = esAlquiler();
        var porDia = alquiler ? P.importeDe(precioDia.value) : null;
        if (alquiler && !(porDia > 0)) {
          mostrarPanel("datos"); precioDia.classList.add("invalido"); precioDia.focus();
          P.aviso("Ingresá el precio por día.", "error"); return;
        }
        if (!alquiler && !porcentajeValido(porcentajeOpcional(margen))) { mostrarPanel("datos"); marcarMargenInvalido(margen); return; }
        var invalido = preciosBoca.find(function (f) { return !porcentajeValido(porcentajeOpcional(f.input)); });
        if (invalido) {
          mostrarPanel("bocas");
          marcarMargenInvalido(invalido.input); return;
        }
        var compraIngresada = P.costoDe(compra.value), manualIngresado = P.importeDe(venta.value);
        var compraInvalida = compra.value.trim() && !Number.isFinite(compraIngresada);
        if (!alquiler && (compraInvalida || (manual.input.checked && !Number.isFinite(manualIngresado)))) {
          mostrarPanel("datos");
          (compraInvalida ? compra : venta).focus();
          P.aviso(compraInvalida ? "Revisá el precio de compra. Usá hasta tres decimales con coma."
            : "Revisá el precio de venta. Usá hasta dos decimales.", "error"); return;
        }
        var medida = !alquiler && unidad.valor() === "KG" ? "KG" : null;
        var minimoIngresado = minimo.value.trim() ? P.cantidadDe(minimo.value, medida) : 0;
        var stockIngresado = cantidad.value.trim() ? P.cantidadDe(cantidad.value, medida) : 0;
        var cantidadInvalida = !Number.isFinite(minimoIngresado) ? minimo : !Number.isFinite(stockIngresado) ? cantidad : null;
        if (cantidadInvalida) {
          mostrarPanel("datos"); cantidadInvalida.classList.add("invalido"); cantidadInvalida.focus();
          P.aviso("Revisá la cantidad ingresada.", "error"); return;
        }
        var cuerpo = {
          nombre: nombre.value, codigo: codigo.value.trim() || null, precio_compra: compraIngresada || 0, margen: porcentajeOpcional(margen) || 0,
          destino: destino.value, perecedero: perecedero.input.checked, fecha_caducidad: perecedero.input.checked ? vence.value || null : null,
          dias_aviso_vencimiento: perecedero.input.checked ? diasAviso.value || null : null,
          stock_minimo: minimoIngresado,
          precio_venta_manual: manual.input.checked ? P.precioDeVenta(manualIngresado) : null,
        };
        // Sin costo ni margen, el precio por día es el mismo en todas las bocas.
        if (alquiler) Object.assign(cuerpo, { precio_compra: 0, margen: 0, precio_venta_manual: P.precioDeVenta(porDia),
          perecedero: false, fecha_caducidad: null, dias_aviso_vencimiento: null });
        // La unidad viaja sólo si cambió: así una edición común no espera a una notebook sin actualizar.
        if (!editar || medida !== (p.unidad === "KG" ? "KG" : null)) cuerpo.unidad = medida;
        if (destino.value === "VENTA_COMPUESTA") {
          if (insumo.input.value.trim() && !insumo.valor()) { mostrarPanel("datos"); insumo.foco(); P.aviso("Elegí el insumo de la lista", "error"); return; }
          var elegido = insumo.valor(), rinde = Number(rendimiento.value);
          if (elegido && (!Number.isInteger(rinde) || rinde < 1 || rinde > 1000)) {
            mostrarPanel("datos"); rendimiento.focus(); P.aviso("Ingresá entre 1 y 1000 porciones por unidad.", "error"); return;
          }
          if (!elegido && rendimiento.value.trim()) { mostrarPanel("datos"); insumo.foco(); P.aviso("Elegí el insumo al que corresponde este rendimiento.", "error"); return; }
          if (Number(elegido) !== Number((recetaInicial && recetaInicial.insumo_id) || 0) || (elegido && rinde !== Number(recetaInicial && recetaInicial.rendimiento))) {
            cuerpo.receta = elegido ? { insumo_id: Number(elegido), rendimiento: rinde } : null;
          }
        }
        if (margenesEditados) cuerpo.margenes_boca = preciosBoca.filter(function (f) { return f.input.value.trim() !== ""; }).map(function (f) {
          return { boca_id: f.boca.boca_id, margen: porcentajeOpcional(f.input) };
        });
        if (puedeCargarStock && (!editar || stockIngresado !== stockAlmacenDe(detalle))) cuerpo.cantidad_almacen = stockIngresado;
        if (editar) {
          cuerpo.activo = activo.input.checked;
          // Guardar nombre, stock u otros datos no debe cambiar un precio ya fijado.
          if (!(alquiler ? precioDiaIntervenido : precioIntervenido)) { delete cuerpo.precio_compra; delete cuerpo.margen; delete cuerpo.precio_venta_manual; }
        }
        // La boca viaja sólo si no es la que recibe las compras: así un alta común no espera a una notebook sin actualizar.
        if (!editar && cuerpo.cantidad_almacen > 0 && bocaStock.value && !(almacenInicial && Number(bocaStock.value) === Number(almacenInicial.valor))) {
          cuerpo.boca_stock_id = Number(bocaStock.value);
        }
        if (!cuerpo.nombre.trim()) { mostrarPanel("datos"); nombre.classList.add("invalido"); nombre.focus(); return; }
        P.ejecutar(ev.currentTarget, function () {
          return (editar ? P.put("/productos/" + p.id, cuerpo) : P.post("/productos", cuerpo)).then(function (r) {
            if (!r.encolado) P.aviso(r.mensaje, "ok");
            P.olvidarOpciones();
            m.cerrar();
            if (alGuardar) alGuardar({ id: r.id || p.id, nombre: cuerpo.nombre, codigo: cuerpo.codigo });
            if (otro) return abrirOtro({ destino: destino.value, unidad: medida, margen: cuerpo.margen || undefined });
          });
        }).catch(function () {});
      }
      return m;
    }).catch(P.error);
  };
  function almacenDe(detalle) { return detalle ? detalle.stock.filter(function (s) { return Number(s.es_almacen) === 1; })[0] : null; }
  function stockAlmacenDe(detalle) { var fila = almacenDe(detalle); return fila ? Number(fila.cantidad) : 0; }
  function nombreAlmacenDe(detalle) { var fila = almacenDe(detalle); return fila ? fila.boca : "la boca que recibe las compras"; }

  function prepararLectorGestion(c, tabla) {
    function recargar() { if (tabla) tabla.recargar(); }
    var miramar = (P.predioCodigo || P.estado.sesion?.predio?.codigo) === "MIRAMAR";
    var siguiente = P.lectorProductosListado(c, function (lectura) {
      // Las búsquedas de DNI, proveedor o boca conservan lo que recibe su propio campo.
      return !!tabla || !lectura.admiteTexto;
    }, function (exactas, leido) {
      if (exactas.length === 1) {
        abrirProducto({ id: exactas[0].id }, { leido: leido, codigo: exactas[0].codigo });
        return;
      }
      if (tabla) tabla.fijarBusqueda(leido);
      else P.aviso("No hay una coincidencia única. Revisá el código en Productos y stock general.", "info");
      if (tabla && exactas.length > 1) P.aviso("Varios productos tienen ese código. Elegí la ficha de la lista.", "info");
      if (tabla && miramar && !exactas.length) P.aviso("No se pudo identificar un producto activo con certeza. Revisá el código y la lista.", "info");
    }, miramar && {
      zona: c,
      esBuscador: function (campo) { return !!tabla && campo && campo.type === "search" && tabla.el.contains(campo); },
    });
    function abrirProducto(base, escaneo) {
      var vigente = siguiente();
      return P.formProducto(base, recargar, base.id && P.esAdmin() ? recargar : null, { id: "gestion-producto", datos: base }, true, function (datos) {
        if (!vigente()) return false;
        if (escaneo && (datos.producto.codigo !== escaneo.codigo || !Number(datos.producto.activo))) {
          if (tabla) tabla.fijarBusqueda(escaneo.leido);
          P.aviso("La ficha cambió. Revisá el código antes de editar el producto.", "info");
          return false;
        }
        return true;
      });
    }
    P.continuidad.registrarVentana("gestion-producto", abrirProducto);
    return abrirProducto;
  }

  P.ruta.registrar(/^\/gestion\/productos$/, function (c) {
    P.solapasGestion(c, "/gestion/productos");
    var tabla = P.tabla({
      listado: "productos",
      alClickFila: function (f) { abrirProducto({ id: f.id }); },
      sinResultados: function (datos) {
        var p = datos.sugerenciaCodigo;
        if (!p) return null;
        return P.vacio("buscar", "Posible coincidencia",
          h("span", { role: "status" }, h("strong", p.nombre), " · Código guardado " + p.codigo,
            h("br"), "El último dígito leído no coincide con el de control. Revisá el envase antes de cambiar la ficha."),
          P.btn("Revisar producto", { tipo: "secundario", icono: "buscar", onclick: function () { abrirProducto({ id: p.id }); } }));
      },
      placeholderBuscar: "Escaneá para abrir la ficha o buscá por nombre o código",
      seleccion: P.esAdmin() ? seleccionEliminar("productos") : null,
      celdas: {
        nombre: P.esAdmin() ? null : function (nombre, f) {
          return h("button.tabla-texto.consultar-producto", { type: "button", title: "Editar ficha de " + nombre,
            "aria-haspopup": "dialog", onclick: function () { abrirProducto({ id: f.id }); } }, nombre);
        },
        stock: function (v, f) { return h("span.numero" + (Number(v) < 0 ? ".negativo" : ""), P.f.cantidad(v, f.unidad)); },
        revision_precio: function (v) { return /^Revisar/.test(v || "") ? P.chip(v, "PENDIENTE") : (v || ""); },
        fecha_caducidad: function (v, f) {
          if (!v) return "";
          var vencido = v < P.hoy();
          var pronto = !vencido && v <= P.sumarDias(P.hoy(), Number(f.dias_aviso_vencimiento));
          return vencido ? P.chip(P.f.fecha(v), "ANULADA") : pronto ? P.chip(P.f.fecha(v), "PENDIENTE") : P.f.fecha(v);
        },
      },
    });
    var puedeAjustar = P.puedeAjustarStock();
    c.appendChild(h("div.gestion-acciones",
      h("div.gestion-acciones-grupo",
      P.btn("Administrar solicitudes", { tipo: "suave", chico: true, icono: "solicitud", onclick: function () { P.ruta.ir("/gestion/solicitudes"); } }),
      P.botonEnviarMercaderia(function () { tabla.recargar(); }),
      P.puedeTraspasar() ? P.btn("Traspasos entre bocas", { tipo: "suave", chico: true, icono: "traspaso", onclick: function () { P.formSolicitud("traspaso", function () { tabla.recargar(); }); } }) : null,
      puedeAjustar ? P.btn("Sumar stock", { tipo: "suave", chico: true, icono: "mas", onclick: function () { P.formAjusteStock(true, function () { tabla.recargar(); }); } }) : null,
      puedeAjustar ? P.btn("Bajar stock", { tipo: "suave", chico: true, icono: "baja", onclick: function () { P.formAjusteStock(false, function () { tabla.recargar(); }); } }) : null,
      P.btn("Más", { tipo: "suave", chico: true, icono: "lista", onclick: function (ev) {
        P.menuFlotante(ev.currentTarget, [
          { texto: "Stock por boca", icono: "stock", accion: function () { P.ruta.ir("/gestion/stock"); } },
          { texto: "Movimientos de stock", icono: "historial", accion: function () { P.ruta.ir("/gestion/movimientos"); } },
          { texto: "Altas registradas", icono: "mas", accion: function () { P.ruta.ir("/gestion/altas"); } },
          { texto: "Bajas registradas", icono: "baja", accion: function () { P.ruta.ir("/gestion/bajas"); } },
          { texto: "Conteos de stock", icono: "lista", accion: function () { P.ruta.ir("/gestion/conteos"); } },
        ]);
      } })),
      h("div.gestion-accion-nueva", P.btn("Nuevo producto", { tipo: "primario", icono: "mas", onclick: function () { abrirProducto({}); } }))));
    c.appendChild(tabla.el);
    var abrirProducto = prepararLectorGestion(c, tabla);
  }, { cajas: true, titulo: "Productos y stock" });

  function subpagina(c, titulo, subtitulo, acciones) {
    c.appendChild(h("div.pagina-cabecera", h("div",
      h("a.volver", { href: "#/gestion/productos" }, P.icono("volver"), "Productos y stock general"),
      h("h1.titulo-pagina", titulo), h("p.subtitulo", subtitulo)), h("div.pagina-acciones", acciones || [])));
  }

  P.ruta.registrar(/^\/gestion\/solicitudes$/, function (c) {
    var v = null;
    subpagina(c, "Solicitudes", P.esAdmin() ? "Todas las solicitudes entre bocas. Como administrador podés despachar y recibir cualquiera." :
      "Solicitudes de las bocas que atendés.", [
      P.botonEnviarMercaderia(function () { v.recargar(); }),
      P.puedeTraspasar() ? P.btn("Traspaso directo", { tipo: "secundario", icono: "traspaso", onclick: function () { P.formSolicitud("traspaso", function () { v.recargar(); }); } }) : null,
      P.btn("Pedir productos", { tipo: "secundario", icono: "mas", onclick: function () { P.pedirProductos(function () { v.recargar(); }); } }),
    ]);
    v = P.vistaSolicitudes(c, { admin: P.esAdmin() });
  }, { cajas: true, titulo: "Solicitudes" });

  P.ruta.registrar(/^\/gestion\/stock$/, function (c) {
    subpagina(c, "Stock por boca", "Cuánto hay de cada producto en cada boca, según los movimientos.");
    c.appendChild(P.tabla({ listado: "stock", celdas: { cantidad: P.cantidadPorBoca } }).el);
  }, { cajas: true, titulo: "Stock por boca" });

  P.ruta.registrar(/^\/gestion\/movimientos$/, function (c) {
    subpagina(c, "Movimientos de stock", "Compras, ventas, traspasos, bajas y ajustes. Filtrá por el almacén para ver sus movimientos.");
    c.appendChild(P.tabla({ listado: "movimientos" }).el);
  }, { cajas: true, titulo: "Movimientos" });

  function historialAjusteStock(c, alta, subtitulo) {
    var tabla = P.tabla({ listado: alta ? "altas" : "bajas" });
    var boton = P.puedeAjustarStock() ? P.btn(alta ? "Sumar stock" : "Bajar stock", {
      tipo: "primario", icono: alta ? "mas" : "baja",
      onclick: function () { P.formAjusteStock(alta, function () { tabla.recargar(); }); },
    }) : null;
    var cabecera = P.cabeceraConAcciones(alta ? "Altas de stock" : "Bajas de stock", subtitulo, boton);
    cabecera.insertBefore(h("a.volver", { href: "#/gestion/productos" }, P.icono("volver"), "Productos y stock general"), cabecera.firstChild);
    c.appendChild(cabecera);
    c.appendChild(tabla.el);
  }

  P.ruta.registrar(/^\/gestion\/altas$/, function (c) {
    historialAjusteStock(c, true, "Ingresos registrados con «Sumar stock» por donación, diferencia de recuento u otro motivo.");
  }, { cajas: true, titulo: "Altas" });

  P.ruta.registrar(/^\/gestion\/bajas$/, function (c) {
    historialAjusteStock(c, false, "Productos rotos, vencidos o usados como materia prima o insumo.");
  }, { cajas: true, titulo: "Bajas" });

  // ------------------------------------------------------------------ proveedores
  P.formProveedor = function (base, alGuardar, alEliminar, reanudar) {
    base = base || {};
    var editar = !!base.id;
    return (editar ? P.get("/proveedores/" + base.id).then(function (r) { return r.proveedor; }) : Promise.resolve(base)).then(function (p) {
      var codigo = P.input({ valor: p.codigo, max: 30, placeholder: editar ? "" : "Se asigna solo si lo dejás vacío" });
      var razon = P.input({ valor: p.razon_social, max: 160 });
      var cuit = P.input({ valor: p.cuit, max: 13, placeholder: "20-12345678-9", inputmode: "numeric", documento: true });
      var tel = P.input({ valor: p.telefono, max: 40 });
      var mail = P.input({ valor: p.email, max: 120, tipo: "email" });
      var dir = P.input({ valor: p.direccion, max: 200 });
      var contacto = P.input({ valor: p.contacto, max: 120 });
      var obs = h("textarea.campo-control", { maxlength: 2000 }, p.observaciones || "");
      var activo = P.check("Proveedor activo", editar ? Number(p.activo) === 1 : true);
      var m = P.modal({
        titulo: editar ? p.razon_social : "Nuevo proveedor", ancho: "ancha", reanudar: reanudar,
        contenido: h("div.columna",
          h("div.grilla.grilla-3", P.campo("Código", codigo), P.campo("Razón social", razon, { requerido: true }), P.campo("CUIT", cuit)),
          h("div.grilla.grilla-3", P.campo("Teléfono", tel), P.campo("Correo", mail), P.campo("Contacto", contacto)),
          P.campo("Dirección", dir), P.campo("Observaciones", obs), editar ? activo : null),
        acciones: [editar && alEliminar ? botonEliminar("proveedores", p.id, function () { return m; }, alEliminar) : null,
          P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn(editar ? "Guardar" : "Crear proveedor", { tipo: "primario", icono: "check", onclick: function (ev) {
          var cuerpo = { codigo: codigo.value, razon_social: razon.value, cuit: cuit.value, telefono: tel.value, email: mail.value, direccion: dir.value, contacto: contacto.value, observaciones: obs.value };
          if (editar) cuerpo.activo = activo.input.checked;
          P.ejecutar(ev.currentTarget, function () {
            return (editar ? P.put("/proveedores/" + p.id, cuerpo) : P.post("/proveedores", cuerpo)).then(function (r) {
              if (!r.encolado) P.aviso(r.mensaje, "ok");
              P.olvidarOpciones();
              m.cerrar();
              if (alGuardar) alGuardar({ id: r.id || p.id, razon_social: cuerpo.razon_social });
            });
          }).catch(function () {});
        } })],
      });
      return m;
    }).catch(P.error);
  };

  P.ruta.registrar(/^\/gestion\/proveedores$/, function (c) {
    P.solapasGestion(c, "/gestion/proveedores");
    function recargar() { t.recargar(); }
    function abrirProveedor(base) {
      return P.formProveedor(base, recargar, base.id ? recargar : null, { id: "gestion-proveedor", datos: base });
    }
    var t = P.tabla({
      listado: "proveedores",
      alClickFila: P.esAdmin() ? function (f) { abrirProveedor({ id: f.id }); } : null,
      seleccion: P.esAdmin() ? seleccionEliminar("proveedores") : null,
    });
    c.appendChild(h("div.gestion-acciones",
      h("div.gestion-acciones-grupo", P.btn("Compras por proveedor", { tipo: "suave", chico: true, icono: "estadisticas", onclick: function () { P.cache["compras:vista"] = "compras"; P.ruta.ir("/compras"); } })),
      P.esAdmin() ? h("div.gestion-accion-nueva", P.btn("Nuevo proveedor", { tipo: "primario", icono: "mas", onclick: function () { abrirProveedor({}); } })) : null));
    c.appendChild(t.el);
    if (P.esAdmin()) P.continuidad.registrarVentana("gestion-proveedor", abrirProveedor);
  }, { cajas: true, titulo: "Proveedores" });

  // ------------------------------------------------------------------ bocas y cajas
  function formBoca(base, alGuardar) {
    base = base || {};
    var editar = !!base.id;
    var nombre = P.input({ valor: base.nombre, max: 80 });
    var sentidoInicial = editar ? (Number(base.es_origen) && Number(base.es_destino) ? "AMBOS" : Number(base.es_origen) ? "ORIGEN" : "DESTINO") : "AMBOS";
    var sentido = P.segmentado([{ valor: "ORIGEN", texto: "Sólo origen" }, { valor: "DESTINO", texto: "Sólo destino" }, { valor: "AMBOS", texto: "Origen y destino" }], sentidoInicial);
    var recibeCompras = Number(base.es_almacen) === 1;
    var almacen = P.check("Recibe las compras", recibeCompras, recibeCompras ? "El stock de cada compra entra en esta boca. Para cambiarla, marcá esta opción en otra boca." : "El stock de las próximas compras va a entrar acá, en lugar de la boca que lo recibe hoy.");
    almacen.input.disabled = recibeCompras;
    var margen = P.input({ inputmode: "decimal", valor: valorEditable(base.margen_venta), placeholder: "Usar precio general" });
    var desc = P.input({ valor: base.descripcion, max: 255, placeholder: "Opcional" });
    var activo = P.check("Boca activa", editar ? Number(base.activo) === 1 : true);
    // Qué cobran las cajas de la boca. Recepción las trae activadas.
    var opcionesIniciales = editar ? (base.opciones || {}) : opcionesPorNombre("");
    var opcionesTocadas = false;
    function tocarOpciones() { opcionesTocadas = true; }
    var checksOpciones = {
      transferencia: P.check("Cobrar por transferencia", !!opcionesIniciales.transferencia, "Sus cajas ofrecen «Transferencia» como medio de pago.", tocarOpciones),
      dividir: P.check("Dividir el cobro en dos medios de pago", !!opcionesIniciales.dividir, "Por ejemplo, una parte en efectivo y el resto con tarjeta.", tocarOpciones),
      alquileres: P.check("Alquileres por día", !!opcionesIniciales.alquileres, "Los productos de destino «Alquiler» (cabañas, dormis, acampes, sillas) se cobran por cantidad y días, sin exigir stock.", tocarOpciones),
    };
    if (!editar) nombre.addEventListener("input", function () {
      if (opcionesTocadas) return;
      var sugeridas = opcionesPorNombre(nombre.value);
      OPCIONES_BOCA.forEach(function (k) { checksOpciones[k].input.checked = sugeridas[k]; });
    });
    var m = P.modal({
      titulo: editar ? base.nombre : "Nueva boca de expendio",
      reanudar: { id: "gestion-boca", datos: { id: base.id } },
      contenido: h("div.columna", P.campo("Nombre", nombre, { requerido: true }),
        P.campo("Sentido", sentido, { ayuda: "Origen: entrega productos (tiene stock). Destino: recibe o consume productos." }),
        almacen, P.campo("Margen de venta de la boca (%)", margen, { ayuda: "Se aplica al costo de referencia de cada producto. Podés definir un margen especial en su ficha." }),
        P.campo("Qué cobran las cajas de esta boca", h("div.columna", OPCIONES_BOCA.map(function (k) { return checksOpciones[k]; })),
          { ayuda: "Lo que no esté marcado no aparece al cobrar en sus cajas." }),
        P.campo("Descripción", desc), editar ? activo : null),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar", { tipo: "primario", onclick: function (ev) {
        var valorMargen = porcentajeOpcional(margen);
        if (!porcentajeValido(valorMargen)) { marcarMargenInvalido(margen); return; }
        var cuerpo = { nombre: nombre.value, sentido: sentido.valor(), es_almacen: almacen.input.checked, descripcion: desc.value, margen_venta: valorMargen };
        if (editar) cuerpo.activo = activo.input.checked;
        // Las opciones viajan sólo si cambian lo que ya rige: una edición común no espera a una notebook sin actualizar.
        var vigentes = editar ? opcionesIniciales : opcionesPorNombre(nombre.value);
        var elegidas = {};
        OPCIONES_BOCA.forEach(function (k) { elegidas[k] = checksOpciones[k].input.checked; });
        if (OPCIONES_BOCA.some(function (k) { return !!vigentes[k] !== elegidas[k]; })) cuerpo.opciones = elegidas;
        P.ejecutar(ev.currentTarget, function () {
          return (editar ? P.put("/bocas/" + base.id, cuerpo) : P.post("/bocas", cuerpo)).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); P.olvidarOpciones(); m.cerrar(); if (alGuardar) alGuardar(); });
        }).catch(function () {});
      } })],
    });
    return m;
  }
  function formCaja(base, alGuardar) {
    base = base || {};
    var editar = !!base.id;
    return P.opciones("bocas", true).then(function (bocas) {
      var boca = P.select(bocas, base.boca_id, { vacio: "Elegí la boca" });
      var nombre = P.input({ valor: base.nombre || "Caja 1", max: 80 });
      var ancho = P.segmentado([{ valor: 80, texto: "80 mm" }, { valor: 58, texto: "58 mm" }], Number(base.ancho_ticket) === 58 ? 58 : 80);
      var papel = P.segmentado([{ valor: 148, texto: "A5" }, { valor: 210, texto: "A4" }], Number(base.ancho_ticket) === 210 ? 210 : 148);
      function grupoPapel(titulo, selector, ayuda) {
        selector.setAttribute("aria-label", titulo);
        return h("div.campo", h("span.campo-etiqueta", titulo), selector, ayuda ? h("span.campo-ayuda", ayuda) : null);
      }
      var campoAncho = grupoPapel("Ancho del papel de la tiquetera", ancho);
      var campoPapel = grupoPapel("Papel del ticket", papel,
        "Al cobrar se imprimen el original para Recepción y el duplicado para la persona. En A5 sale uno por hoja. En A4 salen juntos si entran. Usá impresión a una cara.");
      var auto = P.check("Imprimir el ticket automáticamente al cobrar", editar ? Number(base.impresion_automatica) === 1 : true);
      function esRecepcion() {
        return bocas.some(function (b) { return String(b.valor) === boca.value && b.recepcion; });
      }
      function mostrarPapel() {
        var recepcion = esRecepcion();
        campoPapel.hidden = !recepcion;
        campoAncho.hidden = auto.hidden = recepcion;
      }
      boca.addEventListener("change", mostrarPapel);
      mostrarPapel();
      var activo = P.check("Caja habilitada", editar ? Number(base.activo) === 1 : true, "Si la deshabilitás, deja de aparecer al ingresar. Se puede volver a habilitar.");
      var m = P.modal({
        titulo: editar ? "Editar caja" : "Nueva caja",
        reanudar: { id: "gestion-caja", datos: { id: base.id } },
        contenido: h("div.columna", P.campo("Boca", boca, { requerido: true }), P.campo("Nombre", nombre, { requerido: true }),
          campoAncho, campoPapel, auto, editar ? activo : null),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar", { tipo: "primario", onclick: function (ev) {
          var recepcion = esRecepcion();
          var cuerpo = { boca_id: boca.value, nombre: nombre.value, ancho_ticket: recepcion ? papel.valor() : ancho.valor(), impresion_automatica: recepcion || auto.input.checked };
          if (editar) cuerpo.activo = activo.input.checked;
          P.ejecutar(ev.currentTarget, function () {
            return (editar ? P.put("/cajas/" + base.id, cuerpo) : P.post("/cajas", cuerpo)).then(function (r) { if (!r.encolado) P.aviso(r.mensaje, "ok"); P.olvidarOpciones(); m.cerrar(); if (alGuardar) alGuardar(); });
          }).catch(function () {});
        } })],
      });
      return m;
    }).catch(P.error);
  }

  P.ruta.registrar(/^\/gestion\/bocas$/, function (c) {
    P.solapasGestion(c, "/gestion/bocas");
    function abrirBoca(datos) {
      var cargar = datos.id ? P.get("/bocas/" + datos.id).then(function (r) { return Object.assign({}, r.boca, { opciones: r.opciones || {} }); }) : Promise.resolve({});
      return cargar.then(function (boca) { return formBoca(boca, function () { tBocas.recargar(); }); }).catch(P.error);
    }
    // Una caja deshabilitada no aparece al ingresar: evita que alguien abra la que no se usa.
    function alternarCaja(f, recargar) {
      var habilitar = Number(f.activo) !== 1;
      var nombreCaja = f.boca + " · " + f.nombre;
      P.confirmar(habilitar ? "Vuelve a aparecer para elegirla al ingresar."
        : "Deja de aparecer al ingresar, así nadie la abre por error. Sus ventas y cierres anteriores se conservan y se puede volver a habilitar cuando haga falta.",
      { titulo: (habilitar ? "¿Habilitar " : "¿Deshabilitar ") + nombreCaja + "?", aceptar: habilitar ? "Habilitar" : "Deshabilitar" }).then(function (si) {
        if (!si) return null;
        return P.get("/cajas/" + f.id).then(function (r) {
          var caja = r.caja;
          return P.put("/cajas/" + f.id, { boca_id: caja.boca_id, nombre: caja.nombre, ancho_ticket: caja.ancho_ticket,
            impresion_automatica: Number(caja.impresion_automatica) === 1, activo: habilitar });
        }).then(function (r) {
          if (!r.encolado) P.aviso(habilitar ? nombreCaja + " quedó habilitada." : nombreCaja + " quedó deshabilitada: ya no aparece al ingresar.", "ok");
          P.olvidarOpciones();
          recargar();
        });
      }).catch(P.error);
    }
    function abrirCaja(datos) {
      var cargar = datos.id ? P.get("/cajas/" + datos.id).then(function (r) { return r.caja; }) : Promise.resolve({});
      return cargar.then(function (caja) { return formCaja(caja, function () { tCajas.recargar(); }); }).catch(P.error);
    }
    var tBocas = P.tabla({
      listado: "bocas",
      celdas: { margen_venta: function (valor) { return valor == null ? "General" : P.f.pct(valor); } },
      alClickFila: P.esAdmin() ? function (f) { abrirBoca({ id: f.id }); } : null,
    });
    var tCajas = P.tabla({
      listado: "cajas",
      celdas: {
        ancho_ticket: function (valor) { return Number(valor) === 210 ? "A4" : Number(valor) === 148 ? "A5" : valor + " mm"; },
        activo: function (valor) { return Number(valor) === 1 ? P.chip("Habilitada", true) : P.chip("Deshabilitada", false); }
      },
      alClickFila: function (f) { if (P.esAdmin()) abrirCaja({ id: f.id }); else P.ruta.ir("/caja/" + f.id); },
      acciones: P.esAdmin() ? function (f, recargar) {
        var activa = Number(f.activo) === 1;
        return P.btn(activa ? "Deshabilitar" : "Habilitar", { tipo: activa ? "texto" : "suave", chico: true, onclick: function () { alternarCaja(f, recargar); } });
      } : null,
    });
    c.appendChild(h("div.fila-separada", { style: { marginBottom: "12px" } }, h("h2.seccion-titulo", "Bocas de expendio"),
      P.esAdmin() ? P.btn("Nueva boca", { tipo: "primario", icono: "mas", onclick: function () { abrirBoca({}); } }) : null));
    c.appendChild(tBocas.el);
    c.appendChild(h("div.fila-separada", { style: { margin: "26px 0 12px" } }, h("h2.seccion-titulo", "Cajas"),
      P.esAdmin() ? P.btn("Nueva caja", { tipo: "primario", icono: "mas", onclick: function () { abrirCaja({}); } }) : null));
    c.appendChild(h("p.texto-3", { style: { marginTop: "-6px" } }, "Cada boca puede tener varias cajas. Al ingresar, el usuario elige en qué caja trabaja. Las deshabilitadas no aparecen para elegir: deshabilitá las que no se usan."));
    c.appendChild(tCajas.el);
    if (P.esAdmin()) {
      P.continuidad.registrarVentana("gestion-boca", abrirBoca);
      P.continuidad.registrarVentana("gestion-caja", abrirCaja);
    }
  }, { cajas: true, titulo: "Bocas y cajas" });

  // ------------------------------------------------------------------ usuarios
  function formUsuario(base, alGuardar) {
    base = base || {};
    var editar = !!base.id;
    var reanudar = { id: "gestion-usuario", datos: { id: base.id } };
    return Promise.all([P.opciones("bocas", true), editar ? P.get("/usuarios/" + base.id) : Promise.resolve(null)]).then(function (r) {
      var bocas = r[0];
      var u = r[1] ? r[1].usuario : {};
      var asignadas = r[1] ? r[1].bocas : [];
      if (Number(u.es_admin_general)) {
        return P.modal({ titulo: u.nombre, reanudar: reanudar, contenido: P.mensaje("Es un administrador del sistema general: entra con su DNI y su contraseña de Mi AJB y se gestiona desde ahí.") });
      }
      var usuario = P.input({ valor: u.usuario, max: 60, placeholder: "Ej.: maria.comedor" });
      var nombre = P.input({ valor: u.nombre, max: 120 });
      // Al editar se conservan las bocas y permisos elegidos, incluso si se prueba otro rol.
      var supervisorInicializado = editar;
      var rol = P.segmentado([
        { valor: "CAJERO", texto: "Usuario de boca" },
        { valor: "SUPERVISOR", texto: "Supervisor" },
        { valor: "ADMIN", texto: "Administrador" },
        { valor: "SEGURIDAD", texto: "Seguridad" }
      ], u.rol || "CAJERO", mostrarPermisos);
      var clave = P.inputClave({ placeholder: editar ? "Dejala vacía para no cambiarla" : "Al menos 6 caracteres", autocomplete: "new-password" });
      var recepcion = P.check("Gestionar reservas, ingresos, salidas y saldos", !!Number(u.gestionar_reservas));
      var anulacion = P.check("Anular tickets", !!Number(u.puede_anular_ticket));
      var envio = P.check("Enviar mercadería desde Almacén", u.rol === "CAJERO" && Number(u.puede_enviar_mercaderia) === 1,
        "Requiere tener Almacén marcado. Puede enviar sin pedir autorización y la boca de destino confirma la recepción.");
      var ayudaCierre = h("p.texto-3.chico");
      var permisos = P.campo("Permisos del usuario", h("div.columna", recepcion, anulacion, envio, ayudaCierre), { grupo: true });
      var checks = bocas.map(function (b) {
        var ch = P.check(b.texto, asignadas.indexOf(b.valor) >= 0);
        ch.valor = b.valor;
        if (b.es_almacen && b.es_origen) ch.input.addEventListener("change", actualizarEnvio);
        return ch;
      });
      var zonaBocas = P.campo("Bocas que atiende", h("div.grilla.grilla-2", { style: { gap: "8px" } }, checks), { grupo: true, ayuda: "Marcá las bocas donde trabaja. Con Almacén puede cargar compras y despachar pedidos. Para confirmar una entrega necesita la boca de destino." });
      function actualizarEnvio() {
        envio.hidden = rol.valor() !== "CAJERO";
        envio.input.disabled = !checks.some(function (ch, i) { return bocas[i].es_almacen && bocas[i].es_origen && ch.input.checked; });
        if (envio.input.disabled) envio.input.checked = false;
      }
      function mostrarPermisos(v) {
        var supervisor = v === "SUPERVISOR";
        zonaBocas.hidden = permisos.hidden = v !== "CAJERO" && !supervisor;
        ayudaCierre.textContent = supervisor ? "Puede cerrar cajas y anular cierres en las bocas marcadas. Con Almacén puede enviar mercadería sin pedido previo." :
          "Al terminar su turno cuenta el efectivo y cierra la caja. No ve cuánto esperaba el sistema.";
        if (supervisor && (P.predioCodigo || P.estado?.sesion?.predio?.codigo) === "MIRAMAR") {
          ayudaCierre.textContent += " Para hacer traspasos directos necesita tener marcadas la boca de origen y la de destino.";
        }
        if (supervisor && !supervisorInicializado) {
          supervisorInicializado = anulacion.input.checked = true;
          recepcion.input.checked = false;
          checks.forEach(function (ch) { ch.input.checked = true; });
        }
        actualizarEnvio();
      }
      mostrarPermisos(rol.valor());
      var activo = P.check("Usuario habilitado", editar ? Number(u.activo) === 1 : true,
        "Si lo desmarcás, pierde el acceso. Sus ventas, movimientos e historial se conservan.");
      var m = P.modal({
        titulo: editar ? u.nombre : "Nuevo usuario", ancho: "ancha", reanudar: reanudar,
        subtitulo: editar ? "Cuenta " + u.id + " · " + (u.ultimo_ingreso ? "Último ingreso " + P.f.fechaHora(u.ultimo_ingreso) : "Nunca ingresó") : null,
        contenido: h("div.columna",
          h("div.grilla.grilla-2", P.campo("Nombre y apellido", nombre, { requerido: true }), P.campo("Usuario (para ingresar)", usuario, { requerido: true })),
          P.campo("Rol", rol, { ayuda: "Usuario de boca trabaja en las bocas marcadas. Supervisor y Administrador ven Gestión. Solo Administrador edita usuarios. Seguridad consulta vehículos y deudas." }),
          zonaBocas, permisos,
          P.campo(editar ? "Restablecer contraseña temporal" : "Contraseña temporal", clave, { requerido: !editar, ayuda: editar ? "Dejá este campo vacío para conservar la contraseña actual." : "El usuario deberá elegir su propia contraseña al ingresar." }),
          editar ? activo : null),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar", { tipo: "primario", icono: "check", onclick: function (ev) {
          var cuerpo = {
            usuario: usuario.value, nombre: nombre.value, rol: rol.valor(), password: clave.input.value || undefined,
            gestionar_reservas: recepcion.input.checked,
            puede_anular_ticket: anulacion.input.checked,
            puede_enviar_mercaderia: rol.valor() === "CAJERO" && !envio.input.disabled && envio.input.checked,
            bocas: checks.filter(function (ch) { return ch.input.checked; }).map(function (ch) { return ch.valor; }),
          };
          if (editar) cuerpo.activo = activo.input.checked;
          P.ejecutar(ev.currentTarget, function () {
            return (editar ? P.put("/usuarios/" + base.id, cuerpo) : P.post("/usuarios", cuerpo)).then(function (x) {
              if (!x.encolado) P.aviso(x.mensaje + (editar && cuerpo.rol !== u.rol ? ". El nuevo rol es " + P.nombreRol(cuerpo) + "." : ""), "ok");
              m.cerrar();
              if (alGuardar) alGuardar();
            });
          }).catch(function () {});
        } })],
      });
      return m;
    }).catch(P.error);
  }

  P.ruta.registrar(/^\/usuarios$/, function (c) {
    function abrirUsuario(base) { return formUsuario(base, function () { t.recargar(); }); }
    var t = P.tabla({ listado: "usuarios", sinEtiquetaBuscar: true, alClickFila: function (f) { abrirUsuario({ id: f.id }); } });
    c.appendChild(P.cabeceraConAcciones("Usuarios", "Para identificar una cuenta, compará su número con el que ve la persona al pie del menú.",
      P.btn("Nuevo usuario", { tipo: "primario", icono: "mas", onclick: function () { abrirUsuario({}); } })));
    c.appendChild(t.el);
    P.continuidad.registrarVentana("gestion-usuario", abrirUsuario);
  }, { admin: true, titulo: "Usuarios" });
})();
