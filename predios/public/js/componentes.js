/* Componentes: tabla de listados, desplegable con buscador (y escáner), campos, gráficos. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  P.detallePadron = function (p) {
    return [p.situacion, p.departamental_padron || p.departamental,
      p.afiliado == null ? null : p.afiliado ? "Afiliado" : "Sin afiliación"].filter(Boolean).join(" · ");
  };

  P.cabeceraConAcciones = function (titulo, subtitulo, acciones) {
    return h("div.pagina-cabecera.pagina-cabecera-con-acciones",
      h("div.cabecera-titulo-acciones", h("h1.titulo-pagina", titulo), acciones),
      subtitulo ? h("p.subtitulo", subtitulo) : null);
  };

  // ------------------------------------------------------------------ campos
  P.campo = function (etiqueta, control, opciones) {
    opciones = opciones || {};
    // Un label sobre varios botones activa el primero al tocar el título o la ayuda.
    // En un grupo cada botón o casilla ya tiene su propio nombre.
    var segmento = control && typeof control.restaurarSegmento === "function";
    var grupo = segmento || opciones.grupo;
    var atributos = { style: opciones.estilo };
    if (grupo && etiqueta) {
      if (segmento) control.setAttribute("aria-label", etiqueta);
      else { atributos.role = "group"; atributos["aria-label"] = etiqueta; }
    }
    return h((grupo ? "div.campo" : "label.campo") + (opciones.clase ? "." + opciones.clase : ""), atributos,
      etiqueta ? h("span.campo-etiqueta", etiqueta, opciones.requerido ? h("span", { "aria-hidden": "true", style: { color: "var(--error)" } }, " *") : null) : null,
      control,
      opciones.ayuda ? h("span.campo-ayuda", opciones.ayuda) : null);
  };
  P.input = function (opciones) {
    opciones = opciones || {};
    var el = h("input.campo-control", {
      type: opciones.tipo || "text", value: opciones.valor === undefined || opciones.valor === null ? "" : opciones.valor,
      placeholder: opciones.placeholder, maxlength: opciones.max, min: opciones.min, step: opciones.step,
      inputmode: opciones.inputmode, autocomplete: opciones.autocomplete || "off", name: opciones.nombre,
      "data-documento": opciones.documento,
      readonly: opciones.soloLectura, required: opciones.requerido, id: opciones.id, autofocus: opciones.autofocus,
    });
    if (opciones.alCambiar) el.addEventListener("input", function () { opciones.alCambiar(el.value); });
    return el;
  };
  // Contraseña con el botón para verla adentro del recuadro (mismo ancho que los otros campos).
  // Devuelve el contenedor; el input está en .input.
  P.inputClave = function (opciones) {
    var input = P.input(Object.assign({ autocomplete: "new-password" }, opciones || {}, { tipo: "password" }));
    var ojo = h("button.campo-ojo", { type: "button", "aria-label": "Mostrar contraseña", "aria-pressed": "false" }, P.icono("ojo"));
    ojo.addEventListener("click", function () {
      var ver = input.type === "password";
      input.type = ver ? "text" : "password";
      ojo.setAttribute("aria-label", ver ? "Ocultar contraseña" : "Mostrar contraseña");
      ojo.setAttribute("aria-pressed", String(ver));
      P.reemplazar(ojo, P.icono(ver ? "ojo-tachado" : "ojo"));
      input.focus();
    });
    var cont = h("div.campo-clave", input, ojo);
    cont.input = input;
    return cont;
  };
  P.dinero = function (opciones) {
    var input = P.input(Object.assign({ inputmode: "decimal", placeholder: "0,00" }, opciones || {}));
    input.style.textAlign = "right";
    return input;
  };
  // Al entrar a un número de una lista queda marcado entero: lo que se escribe lo reemplaza (2, y no 12).
  P.marcarAlEntrar = function (campo) {
    var entrando = false;
    campo.addEventListener("focus", function () { campo.select(); });
    campo.addEventListener("mousedown", function () { entrando = document.activeElement !== campo; });
    campo.addEventListener("mouseup", function (ev) {
      if (!entrando) return;
      entrando = false;
      ev.preventDefault();
      campo.select();
    });
    return campo;
  };
  P.select = function (opciones, valor, extra) {
    extra = extra || {};
    var el = h("select.campo-control", { name: extra.nombre, id: extra.id });
    if (extra.vacio !== undefined) el.appendChild(h("option", { value: "" }, extra.vacio));
    opciones.forEach(function (o) {
      var op = h("option", { value: o.valor }, o.texto);
      if (String(o.valor) === String(valor)) op.selected = true;
      el.appendChild(op);
    });
    if (extra.alCambiar) el.addEventListener("change", function () { extra.alCambiar(el.value); });
    return el;
  };
  P.check = function (texto, marcado, ayuda, alCambiar) {
    var input = h("input", { type: "checkbox", checked: !!marcado });
    if (alCambiar) input.addEventListener("change", function () { alCambiar(input.checked); });
    var label = h("label.check", input, h("span", texto, ayuda ? h("small", ayuda) : null));
    label.input = input;
    return label;
  };
  P.segmentado = function (opciones, valor, alCambiar) {
    var cont = h("div.segmentado", { role: "group" });
    var botones = opciones.map(function (o) {
      return cont.appendChild(h("button", { type: "button", onclick: function () {
        if (P.continuidad) P.continuidad.campoEditado(cont);
        elegir(o.valor);
      } }, o.texto));
    });
    function elegir(v) {
      valor = v;
      pintar();
      if (alCambiar) alCambiar(v);
    }
    function pintar() {
      botones.forEach(function (boton, i) {
        boton.setAttribute("aria-pressed", String(String(opciones[i].valor) === String(valor)));
      });
    }
    pintar();
    cont.valor = function () { return valor; };
    cont.fijar = function (v) { valor = v; pintar(); };
    cont.restaurarSegmento = function (v) {
      if (valor !== v && opciones.some(function (o) { return o.valor === v; })) elegir(v);
    };
    return cont;
  };
  P.mensaje = function (texto, tipo, icono) {
    return h("div.mensaje" + (tipo ? ".mensaje-" + tipo : ""), P.icono(icono || (tipo === "error" || tipo === "aviso" ? "alerta" : tipo === "ok" ? "check" : "info")), h("div", P.f.sinCorte(texto)));
  };
  P.avisoRelevoLan = function () {
    var elemento = h("div.aviso-relevo-lan", { hidden: true, "aria-live": "polite" });
    var urlActual = "";
    function actualizar(datos) {
      var url = datos && datos.url || "";
      if (url === urlActual) return;
      urlActual = url;
      elemento.hidden = !url;
      if (!url) { P.vaciar(elemento); return; }
      var campo = h("input.campo-control.relevo-lan-url", { type: "text", readonly: true, value: url, "aria-label": "Dirección del servidor de respaldo" });
      function copiada() { P.aviso("Dirección copiada.", "ok"); }
      function copiarEnHttp() {
        campo.focus();
        campo.select();
        var ok = false;
        try { ok = document.execCommand("copy"); } catch (_e) { /* se puede copiar la selección */ }
        if (ok) copiada();
        else P.aviso("Dirección seleccionada. Presioná Ctrl+C para copiarla.", "info");
      }
      P.reemplazar(elemento, P.mensaje(h("div.columna",
        h("strong", "Servidor de respaldo en servicio"),
        h("span", "Compartí esta dirección con las cajas para que la abran en el navegador."),
        h("div.fila", campo, P.btn("Copiar dirección", { tipo: "secundario", onclick: function () {
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(copiada, copiarEnHttp);
          else copiarEnHttp();
        } }))), "aviso"));
    }
    return { elemento: elemento, actualizar: actualizar };
  };
  P.cargando = function (texto) { return h("div.cargando", h("div.girando"), texto || "Cargando…"); };
  P.vacio = function (icono, titulo, texto, accion) {
    return h("div.tabla-vacia", h("div.medallon", P.icono(icono || "lista")), h("div.seccion-titulo", titulo), texto ? h("p", { style: { margin: "6px 0 0" } }, texto) : null,
      accion ? h("div", { style: { marginTop: "14px" } }, accion) : null);
  };
  P.cifra = function (etiqueta, valor, pie) {
    return h("div.hoja.cifra", h("div.cifra-etiqueta", etiqueta), h("div.cifra-valor", valor), pie ? h("div.cifra-pie", P.f.sinCorte(pie)) : null);
  };
  P.dato = function (etiqueta, valor) { return h("div.dato", h("span", etiqueta), h("strong", valor === null || valor === undefined || valor === "" ? "—" : valor)); };

  var CHIPS = {
    PENDIENTE_ANULACION: "accion",
    CONFIRMADA: "ok", CARGADA: "ok", RECIBIDA: "ok", APROBADO: "ok", PAGADA: "ok", CORRECTO: "ok", OK: "ok", ABIERTO: "curso",
    ANULADA: "error", RECHAZADA: "error", RECHAZADO: "error", NO_COINCIDE: "error", ERROR: "error",
    PENDIENTE: "accion", DESPACHADA: "curso", ENTREGADO: "curso", USADO: "anillo", VENCIDO: "anillo", CANCELADO: "anillo", CERRADO: "anillo",
    // Conteos de stock al cerrar la caja.
    COMPLETO: "ok", CON_DIFERENCIAS: "error", REVISADO: "anillo", ANULADO: "anillo", DIFERENCIA: "error", AJUSTADO: "ok", DESCARTADO: "anillo",
    // Un cierre de caja que se anuló y se hizo de nuevo, o que falta volver a hacer.
    REHECHO: "curso", CORREGIDO: "curso", POR_REHACER: "accion",
  };
  P.chip = function (texto, valor) {
    var tipo = CHIPS[valor] || (valor === true ? "ok" : valor === false ? "anillo" : "");
    return h("span.chip" + (tipo ? ".chip-" + tipo : ""), texto);
  };

  P.formatoCelda = function (col, valor) {
    if (valor === null || valor === undefined || valor === "") return col.tipo === "bool" ? "—" : "";
    switch (col.tipo) {
      case "costo": return h("span.dinero", P.f.costo(valor));
      case "money": return h("span.dinero" + (col.signo && Number(valor) < 0 ? ".negativo" : ""), P.f.pesos(valor));
      case "qty": return h("span.numero" + (col.signo ? (Number(valor) < 0 ? ".negativo" : ".positivo") : (Number(valor) < 0 ? ".negativo" : "")), (col.signo && Number(valor) > 0 ? "+" : "") + P.f.numero(valor));
      case "pct": return P.f.pct(valor);
      case "int": return col.clave === "numero_ticket" ? String(valor).padStart(6, "0") : P.f.entero(valor);
      case "bool": return Number(valor) ? "Sí" : "—";
      case "date": return P.f.fecha(valor);
      case "dt": return P.f.fechaHora(valor);
      case "opcion": {
        var o = (col.opciones || []).filter(function (x) { return x.valor === valor; })[0];
        return CHIPS[valor] ? P.chip(o ? o.texto : valor, valor) : (o ? o.texto : valor);
      }
      case "json": {
        var t = String(valor);
        try {
          var j = JSON.parse(t);
          if (j && typeof j === "object") t = Object.keys(j).slice(0, 4).map(function (k) {
            var v = j[k];
            if (v && typeof v === "object" && "despues" in v) v = (v.antes === null ? "—" : v.antes) + " → " + (v.despues === null ? "—" : v.despues);
            else if (v && typeof v === "object") v = JSON.stringify(v);
            return k.replace(/_/g, " ") + ": " + v;
          }).join(" · ");
        } catch (e) { /* texto */ }
        return h("span.chico", { title: String(valor) }, t.length > 140 ? t.slice(0, 140) + "…" : t);
      }
      default: return String(valor);
    }
  };
  var ALINEA_DERECHA = ["money", "costo", "qty", "pct", "int"];

  // ------------------------------------------------------------------ menú flotante
  var cerrarMenu = null; // el que está abierto, si hay uno
  P.menuFlotante = function (ancla, items) {
    if (cerrarMenu) cerrarMenu();
    var menu = h("div.menu-flotante", { role: "menu" }, items.map(function (it) {
      if (it === "-") return h("hr");
      return h("button", { type: "button", role: "menuitem", onclick: function () { cerrar(); it.accion(); } }, it.icono ? P.icono(it.icono) : null, it.texto);
    }));
    document.body.appendChild(menu);
    var r = ancla.getBoundingClientRect();
    var ancho = menu.offsetWidth;
    var izquierda = Math.min(window.innerWidth - ancho - 12, Math.max(12, r.right - ancho));
    var arriba = r.bottom + 6 + window.scrollY;
    if (r.bottom + menu.offsetHeight + 12 > window.innerHeight) arriba = r.top - menu.offsetHeight - 6 + window.scrollY;
    menu.style.left = izquierda + "px";
    menu.style.top = arriba + "px";
    function cerrar() {
      menu.remove();
      document.removeEventListener("mousedown", fuera, true);
      document.removeEventListener("keydown", tecla, true);
      window.removeEventListener("hashchange", cerrar);
      if (cerrarMenu === cerrar) cerrarMenu = null;
    }
    function fuera(ev) { if (!menu.contains(ev.target) && ev.target !== ancla) cerrar(); }
    // Escape cierra sólo el menú, no la ventana que haya debajo.
    function tecla(ev) { if (ev.key !== "Escape") return; ev.preventDefault(); ev.stopPropagation(); cerrar(); ancla.focus(); }
    cerrarMenu = cerrar;
    setTimeout(function () { if (cerrarMenu === cerrar) document.addEventListener("mousedown", fuera, true); }, 0);
    document.addEventListener("keydown", tecla, true);
    window.addEventListener("hashchange", cerrar);
    return { cerrar: cerrar };
  };

  // ------------------------------------------------------------------ lector de códigos
  // Un lector «escribe» el código en milésimas de segundo y termina con Enter, haya quedado donde
  // haya quedado el cursor: en un importe, en un botón o en ningún lado. Se lo reconoce por la
  // velocidad (nadie escribe cinco teclas y Enter así de rápido) y la pantalla decide qué hacer.
  // alLeer(codigo, lectura) devuelve true si se ocupó; si no, el Enter sigue su camino.
  //   lectura.campo: dónde estaba el cursor. lectura.admiteTexto: si ahí se puede escribir un código
  //   a propósito (en un importe o una cantidad, no). lectura.deshacer(): el campo vuelve a lo que tenía.
  // Devuelve la función para dejar de escuchar.
  var LECTOR = { minimo: 5, pausa: 100, promedio: 50, silencio: 600 };
  var LECTOR_GESTION = { pausa: 200, promedio: 110, fin: 350 };
  P.lectorCodigos = function (alLeer, gestion) {
    var codigo = "", valido = false, desde = 0, ultima = -Infinity, lectura = null;
    var espera, bloque = false, restaurando = false;
    function empezar() {
      var campo = document.activeElement;
      var antes = !campo ? null : campo.capturarCombo ? campo.capturarCombo() : typeof campo.value === "string" ? campo.value : null;
      return {
        campo: campo,
        admiteTexto: !!campo && /^(INPUT|TEXTAREA)$/.test(campo.tagName) && /^(text|search|tel|email|url|password|textarea)?$/.test(campo.type || "") &&
          !/^(decimal|numeric)$/.test(campo.getAttribute("inputmode") || ""),
        deshacer: function () {
          if (antes === null) return;
          if (campo.deshacerCombo) campo.deshacerCombo(antes);
          else if (campo.value !== antes) {
            campo.value = antes;
            restaurando = true;
            try { campo.dispatchEvent(new Event("input", { bubbles: true })); }
            finally { restaurando = false; }
          }
        },
      };
    }
    // En Gestión, algunos lectores envían Tab, otros no agregan ninguna tecla
    // y otros insertan el código en un solo evento. Caja mantiene su criterio.
    function cancelar() {
      if (espera) clearTimeout(espera);
      codigo = ""; valido = bloque = false; ultima = -Infinity; lectura = null;
    }
    function entregar(ev) {
      var leido = codigo.trim(), origen = lectura;
      cancelar();
      if (alLeer(leido, origen) === true && ev) { ev.preventDefault(); ev.stopPropagation(); }
    }
    function rafagaNumerica() {
      return valido && /^\d{2,}$/.test(codigo) &&
        (ultima - desde) / (codigo.length - 1) <= (codigo.length < LECTOR.minimo ? LECTOR.promedio : LECTOR_GESTION.promedio);
    }
    function esperarFin() {
      clearTimeout(espera);
      espera = setTimeout(function () {
        if (!P.hayVentana() && document.activeElement === lectura.campo) entregar();
        else cancelar();
      }, LECTOR_GESTION.fin);
    }
    function recibirBloque(texto) {
      cancelar();
      if (!/^\d{2,60}$/.test(texto)) return false;
      codigo = texto; bloque = true; lectura = empezar();
      esperarFin();
      return true;
    }
    function pegar(ev) {
      if (P.hayVentana() || !ev.clipboardData || (ev.target !== document.body && !gestion.esBuscador(ev.target))) return;
      if (recibirBloque(ev.clipboardData.getData("text/plain").trim())) ev.preventDefault();
    }
    function entrada(ev) {
      if (restaurando || P.hayVentana() || !gestion.esBuscador(ev.target) || ev.isComposing) return;
      if (ev.inputType && !ev.inputType.startsWith("insert")) { cancelar(); return; }
      // Algunos lectores sólo generan eventos input. Si ya seguimos las teclas,
      // no contar la misma lectura dos veces ni perder el texto anterior.
      var insercion = ev.data && ev.data.length > 1;
      if (!insercion && lectura && !bloque && codigo) return;
      recibirBloque(String(insercion ? ev.data : ev.target.value).trim());
    }
    function tecla(ev) {
      if (!ev.key || ev.key === "Shift") return; // Shift: mayúsculas dentro del código.
      var ahora = Number(ev.timeStamp);
      var flexible = gestion && !P.hayVentana();
      var seguida = ahora - ultima <= (flexible ? LECTOR_GESTION.pausa : LECTOR.pausa);
      var simple = !ev.repeat && !ev.ctrlKey && !ev.altKey && !ev.metaKey;
      if (gestion) clearTimeout(espera);
      if (ev.key === "Enter" || (flexible && ev.key === "Tab")) {
        var leido = codigo.trim();
        var esLector = seguida && valido && leido.length >= LECTOR.minimo && (ahora - desde) / codigo.length <= LECTOR.promedio;
        if (simple && (esLector || (flexible && (bloque || (seguida && rafagaNumerica()))))) entregar(ev);
        else if (flexible && simple && ev.key === "Enter" && gestion.esBuscador(ev.target) && /^\d{1,60}$/.test(ev.target.value.trim())) {
          // En el buscador se puede confirmar también una lectura lenta o un código escrito a mano.
          codigo = ev.target.value.trim(); lectura = empezar(); entregar(ev);
        } else cancelar();
        return;
      }
      if (bloque) cancelar();
      if (!seguida) {
        // Si hace un instante venía otra ráfaga, es un código que llegó cortado: no se toma la mitad.
        valido = !(codigo.length >= 3 && (ultima - desde) / (codigo.length - 1) <= LECTOR.promedio && ahora - ultima < LECTOR.silencio);
        codigo = ""; desde = ahora; lectura = empezar();
      }
      ultima = ahora;
      if (simple && ev.key.length === 1) codigo += ev.key;
      else valido = false;
      if (flexible && rafagaNumerica()) esperarFin();
    }
    document.addEventListener("keydown", tecla, true);
    if (gestion) {
      document.addEventListener("paste", pegar);
      gestion.zona.addEventListener("input", entrada);
      document.addEventListener("click", cancelar, true);
    }
    return function () {
      cancelar();
      document.removeEventListener("keydown", tecla, true);
      if (gestion) {
        document.removeEventListener("paste", pegar);
        gestion.zona.removeEventListener("input", entrada);
        document.removeEventListener("click", cancelar, true);
      }
    };
  };

  // Gestión y Compras usan la misma resolución de códigos literales, importados y de balanza.
  // Una segunda lectura, una interacción manual o salir de la página invalida la respuesta anterior.
  P.lectorProductosListado = function (zona, admitir, resolver, gestion) {
    var pedido = 0;
    function descartar() { pedido++; }
    function siguiente() {
      var actual = ++pedido;
      return function () { return actual === pedido && !P.hayVentana(); };
    }
    zona.addEventListener("input", descartar);
    zona.addEventListener("click", descartar, true);
    var dejarDeLeer = P.lectorCodigos(function (leido, lectura) {
      if (P.hayVentana()) {
        var abierta = P.ventanasAbiertas().pop();
        if (!abierta.admiteCodigoProducto || abierta.admiteCodigoProducto(lectura.campo)) return false;
        lectura.deshacer();
        P.aviso("Cerrá la ficha antes de escanear otro producto.", "info");
        return true;
      }
      if (!admitir(lectura)) return false;
      lectura.deshacer();
      var vigente = siguiente();
      if (leido.length > 60) {
        P.aviso("El código leído es demasiado largo. Volvé a escanearlo.", "error");
        return true;
      }
      P.get("/productos/buscar" + P.qs({ q: leido })).then(function (filas) {
        if (vigente()) resolver(filas.filter(function (p) { return p.exacto === true; }), leido);
      }).catch(function (e) { if (vigente()) P.error(e); });
      return true;
    }, gestion);
    P.alSalir(function () { descartar(); dejarDeLeer(); });
    return siguiente;
  };

  // ------------------------------------------------------------------ desplegable con buscador (y escáner de códigos)
  // Se puede escribir para filtrar. Si el texto coincide exacto con un código (lo que manda
  // el escáner, que "tipea" y presiona Enter), se elige solo.
  P.combo = function (opciones) {
    var actual = opciones.valor !== undefined && opciones.valor !== null && opciones.valor !== "" ? { valor: opciones.valor, texto: opciones.texto || "" } : null;
    var lista = null;
    var resultados = [];
    var indice = -1;
    var pedido = 0;
    var seleccionando = false;
    var enterPendiente = 0;
    var input = h("input.campo-control", {
      type: "text", placeholder: opciones.placeholder || "Escribí para buscar…", autocomplete: "off", spellcheck: "false",
      role: "combobox", "aria-expanded": "false", "aria-autocomplete": "list", id: opciones.id, autofocus: opciones.autofocus,
    });
    if (actual) input.value = actual.texto;
    var cont = h("div.combo" + (opciones.clase ? "." + opciones.clase : ""), input);

    function fuenteLocal(texto) {
      var base = typeof opciones.opciones === "function" ? opciones.opciones() : (opciones.opciones || []);
      return Promise.resolve(base).then(function (todas) {
        var n = normalizar(texto);
        if (!n) return todas.slice(0, opciones.maximo || 200);
        var palabras = n.split(/\s+/);
        return todas.filter(function (o) {
          var hay = normalizar(o.texto + " " + (o.detalle || "") + " " + (o.codigo || ""));
          return palabras.every(function (p) { return hay.indexOf(p) >= 0; });
        }).sort(function (a, b) {
          var ea = a.codigo && String(a.codigo) === texto ? 0 : 1;
          var eb = b.codigo && String(b.codigo) === texto ? 0 : 1;
          return ea - eb;
        }).slice(0, opciones.maximo || 200);
      });
    }
    function normalizar(t) { return String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim(); }

    function buscar(texto, soloListar) {
      var n = ++pedido;
      input.setAttribute("aria-busy", "true");
      var promesa = opciones.buscar ? opciones.buscar(texto) : opciones.fuente ? P.opciones(opciones.fuente).then(function (ops) { opciones.opciones = ops; delete opciones.fuente; return fuenteLocal(texto); }) : fuenteLocal(texto);
      return promesa.then(function (r) {
        if (n === pedido && !seleccionando) {
          input.setAttribute("aria-busy", "false");
          resultados = r || []; indice = -1;
          if (!soloListar && opciones.elegirExactoAlEscribir && texto && input.value.trim() === texto && document.activeElement === input &&
            resultados.length === 1 && resultados[0].exacto && !resultados[0].requiereEleccion) elegir(resultados[0]);
          else pintar(texto);
        }
        return r;
      }).catch(function (e) {
        if (n === pedido) { input.setAttribute("aria-busy", "false"); cerrarLista(); }
        throw e;
      });
    }

    // La lista flota sobre la página (position: fixed, en el body): ninguna ventana ni tabla con
    // desplazamiento propio la recorta. Se abre hacia arriba si abajo no entra.
    function abrir() {
      if (!lista) {
        lista = h("div.combo-lista", { role: "listbox" });
        document.body.appendChild(lista);
        input.setAttribute("aria-expanded", "true");
        window.addEventListener("scroll", ubicar, true);
        window.addEventListener("resize", ubicar);
      }
    }
    function ubicar(ev) {
      if (!lista) return;
      if (ev && ev.type === "scroll" && lista.contains(ev.target)) return;
      var r = input.getBoundingClientRect();
      // En el celular, con el teclado abierto, sólo cuenta la parte visible de la pantalla.
      var alto = window.visualViewport ? Math.min(window.innerHeight, window.visualViewport.height + window.visualViewport.offsetTop) : window.innerHeight;
      if (r.bottom < 0 || r.top > alto || !input.offsetParent) { cerrarLista(); return; }
      var abajo = alto - r.bottom - 10;
      var arriba = r.top - 10;
      var deseado = Math.min(340, lista.scrollHeight + 2);
      var haciaArriba = abajo < Math.min(deseado, 220) && arriba > abajo;
      var maximo = Math.max(140, Math.min(340, (haciaArriba ? arriba : abajo) - 6));
      var ancho = Math.min(Math.max(r.width, 280), window.innerWidth - 16);
      lista.style.left = Math.max(8, Math.min(r.left, window.innerWidth - ancho - 8)) + "px";
      lista.style.width = ancho + "px";
      lista.style.maxHeight = maximo + "px";
      if (haciaArriba) { lista.style.top = "auto"; lista.style.bottom = (alto - r.top + 6) + "px"; }
      else { lista.style.bottom = "auto"; lista.style.top = (r.bottom + 6) + "px"; }
    }
    function cerrarLista() {
      pedido++;
      enterPendiente++;
      input.setAttribute("aria-busy", "false");
      if (lista) {
        lista.remove();
        lista = null;
        window.removeEventListener("scroll", ubicar, true);
        window.removeEventListener("resize", ubicar);
      }
      input.setAttribute("aria-expanded", "false");
      indice = -1;
    }
    function pintar(texto) {
      abrir();
      P.vaciar(lista);
      if (!resultados.length) lista.appendChild(h("div.combo-vacio", texto ? "No hay coincidencias para «" + texto + "»" : "No hay opciones"));
      if (resultados.some(function (o) { return o.requiereEleccion; })) {
        lista.appendChild(h("div.combo-ayuda", { role: "status" }, "El código completo no coincide. Revisá el envase y elegí el producto de la lista para continuar."));
      }
      resultados.forEach(function (o, i) {
        lista.appendChild(h("button.combo-opcion", { type: "button", role: "option", "aria-selected": String(i === indice), onclick: function () { elegir(o); }, onmousedown: function (ev) { ev.preventDefault(); } },
          h("div", h("div.combo-opcion-principal", o.texto), o.detalle ? h("div.combo-opcion-detalle", o.detalle) : null),
          o.lado ? h("div.combo-opcion-lado", o.lado) : null));
      });
      if (opciones.accionExtra) {
        lista.appendChild(h("button.combo-accion", { type: "button", onmousedown: function (ev) { ev.preventDefault(); cerrarLista(); opciones.accionExtra.onclick(input.value); } },
          P.icono("mas"), opciones.accionExtra.texto));
      }
      ubicar();
    }
    function mover(d) {
      if (!lista || !resultados.length) return;
      indice = (indice + d + resultados.length) % resultados.length;
      Array.prototype.forEach.call(lista.querySelectorAll(".combo-opcion"), function (el, i) {
        el.setAttribute("aria-selected", String(i === indice));
        if (i === indice) el.scrollIntoView({ block: "nearest" });
      });
    }
    function elegir(o) {
      if (seleccionando) return;
      seleccionando = true;
      cerrarLista();
      Promise.resolve().then(function () { return opciones.antesDeElegir ? opciones.antesDeElegir(o) : true; }).then(function (permitido) {
        if (permitido === false) return;
        actual = o;
        input.value = opciones.limpiarAlElegir ? "" : o.texto;
        if (P.continuidad) P.continuidad.campoEditado(input);
        if (opciones.alElegir) opciones.alElegir(o);
        if (opciones.limpiarAlElegir) { actual = null; input.focus(); }
      }).catch(P.error).finally(function () { seleccionando = false; });
    }

    function exactas(r, texto) {
      return (r || []).filter(function (o) { return !o.requiereEleccion && (o.exacto || (o.codigo && String(o.codigo) === texto)); });
    }
    // Enter o escáner: se resuelve con el texto completo, sin esperar la búsqueda en curso.
    function confirmar() {
      var texto = input.value.trim();
      clearTimeout(temporizador);
      var intento = ++enterPendiente;
      buscar(texto).then(function (r) {
        if (intento !== enterPendiente || texto !== input.value.trim() || seleccionando) return;
        r = r || [];
        var exactos = exactas(r, texto);
        if (exactos.length === 1) elegir(exactos[0]);
        // Abre el cotejo del envase. antesDeElegir espera la decisión del operador.
        else if (r.length === 1 && r[0].confirmarAlLeer) elegir(r[0]);
        else if (r.length === 1 && texto && opciones.elegirUnico !== false && !r[0].requiereEleccion) elegir(r[0]);
        else if (r.length && opciones.alEnterConResultados) opciones.alEnterConResultados(texto, r);
        else if (!r.length && opciones.alEnterSinCoincidencia) { cerrarLista(); opciones.alEnterSinCoincidencia(texto); }
      }).catch(P.error);
    }

    var temporizador = null;
    input.addEventListener("input", function () {
      actual = null;
      cerrarLista();
      resultados = [];
      enterPendiente++;
      if (opciones.alCambiarTexto) opciones.alCambiarTexto(input.value);
      clearTimeout(temporizador);
      temporizador = setTimeout(function () { if (!seleccionando) buscar(input.value.trim()).catch(P.error); }, opciones.buscar ? 160 : 40);
    });
    var restaurandoFoco = false;
    input.addEventListener("focus", function () {
      if (!restaurandoFoco && !seleccionando && opciones.abrirAlEnfocar !== false) buscar(actual ? "" : input.value.trim()).catch(P.error);
    });
    input.addEventListener("blur", function () {
      setTimeout(function () {
        if (document.activeElement === input) return;
        if (lista && lista.contains(document.activeElement)) return;
        cerrarLista();
        if (!seleccionando && !actual && !opciones.textoLibre && !opciones.limpiarAlElegir) input.value = "";
        if (actual) input.value = actual.texto;
      }, 120);
    });
    input.addEventListener("keydown", function (ev) {
      if (seleccionando) { if (ev.key === "Enter") ev.preventDefault(); return; }
      if (ev.key === "ArrowDown") { ev.preventDefault(); if (!lista) buscar(input.value.trim()).catch(P.error); else mover(1); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); mover(-1); }
      else if (ev.key === "Escape") { if (lista) { ev.stopPropagation(); cerrarLista(); } }
      else if (ev.key === "Enter") {
        ev.preventDefault();
        if (lista && indice >= 0 && resultados[indice] && !resultados[indice].requiereEleccion) { elegir(resultados[indice]); return; }
        confirmar();
      }
    });

    input.capturarCombo = function () {
      return { valor: actual ? actual.valor : null, texto: input.value };
    };
    input.restaurarCombo = function (dato) {
      cerrarLista();
      if (!actual || actual.valor !== dato.valor) {
        actual = dato.valor === null ? null : { valor: dato.valor, texto: dato.texto };
      }
      input.value = actual ? actual.texto : dato.texto;
    };
    // Lo que escribió un lector no era para este campo: vuelve a lo que tenía, sin buscar.
    input.deshacerCombo = function (dato) {
      clearTimeout(temporizador);
      input.restaurarCombo(dato);
      if (opciones.alCambiarTexto) opciones.alCambiarTexto(input.value);
    };
    input.restaurarFocoCombo = function (abierto) {
      restaurandoFoco = true;
      try { input.focus({ preventScroll: true }); } finally { restaurandoFoco = false; }
      if (abierto) buscar(actual ? "" : input.value.trim(), true).catch(function () {});
    };

    return {
      el: cont,
      input: input,
      valor: function () { return actual ? actual.valor : null; },
      opcion: function () { return actual; },
      fijar: function (valor, texto, extra) { actual = valor === null || valor === undefined ? null : Object.assign({ valor: valor, texto: texto }, extra || {}); input.value = actual ? texto : ""; },
      limpiar: function () { clearTimeout(temporizador); actual = null; input.value = ""; cerrarLista(); },
      foco: function () { input.focus(); },
      recargar: function (ops) { opciones.opciones = ops; },
      elegir: elegir,
      // Lo leído con el cursor en otro lado entra por el mismo camino que si hubiera estado acá.
      leer: function (codigo) {
        if (seleccionando) return;
        cerrarLista();
        actual = null;
        input.value = codigo;
        if (opciones.alCambiarTexto) opciones.alCambiarTexto(codigo);
        input.focus();
        confirmar();
      },
      // La única opción con ese código completo, o null. No toca lo que hay escrito.
      coincidencia: function (codigo) {
        return (opciones.buscar ? opciones.buscar(codigo) : fuenteLocal(codigo)).then(function (r) {
          var exactos = exactas(r, codigo);
          return exactos.length === 1 ? exactos[0] : null;
        });
      },
    };
  };

  // Una sugerencia nunca cambia el catálogo hasta que la persona compara ambos códigos.
  P.confirmarCodigoProducto = function (producto, codigoLeido) {
    return new Promise(function (resolver) {
      var correcto = P.btn("Corregir y usar producto", { tipo: "primario", icono: "check", onclick: function () {
        continuar.disabled = true;
        P.ejecutar(correcto, function () {
          return P.post("/productos/" + producto.id + "/codigo-barras", {
            codigo_anterior: producto.codigo, codigo_nuevo: codigoLeido, confirmar: true,
          }).then(function (r) {
            if (!r.encolado) { producto.codigo = r.codigo; P.aviso(r.mensaje || "Código de barras corregido", "ok"); }
            m.cerrar(true);
          });
        }).catch(function () {}).finally(function () { continuar.disabled = false; });
      } });
      var continuar = P.btn("Continuar sin modificar", { tipo: "secundario", onclick: function () { m.cerrar(true); } });
      var m = P.modal({
        titulo: "Verificá el código de barras",
        contenido: h("div.columna",
          P.mensaje(producto.coincidencia === "GTIN_POR_CONFIRMAR"
            ? "Los dos códigos son válidos. Compará el nombre y la presentación con el envase. Si es otro producto, cerrá esta ventana."
            : "La coincidencia es aproximada. Comprobá que el nombre, la presentación y el envase correspondan al mismo producto antes de corregirlo.", "aviso"),
          h("div.datos.codigo-comparacion", P.dato("Producto elegido", producto.nombre), P.dato("Código guardado", producto.codigo || "Sin código"), P.dato("Código leído", codigoLeido)),
          h("p.texto-3.chico", "Si confirmás la corrección, las próximas lecturas de este código encontrarán el producto directamente.")),
        acciones: [continuar, correcto],
        alCerrar: function (v) { resolver(v === true); },
      });
    });
  };

  // La caja puede vender un compuesto aunque su saldo pase a negativo.
  // En un conteo a ciegas se informa la regla sin revelar la cantidad.
  P.detalleStockProducto = function (p, mostrarSaldo) {
    var saldo = mostrarSaldo && !p.stock_oculto && !p.por_dia && p.stock_boca != null
      ? "Stock en la boca: " + P.f.cantidad(p.stock_boca, p.unidad) : null;
    if (!p.sin_control_stock) return saldo;
    return saldo ? saldo + " · Admite stock negativo" : "Admite stock negativo";
  };

  // Desplegable de productos (busca en el servidor; acepta código de barras).
  P.comboProducto = function (opciones) {
    opciones = opciones || {};
    var config = Object.assign({
      placeholder: "Escaneá el código o escribí el nombre del producto",
      elegirUnico: false,
      buscar: function (texto) {
        return P.get("/productos/buscar" + P.qs({ q: texto, boca_id: opciones.bocaId ? opciones.bocaId() : null, venta: opciones.venta ? 1 : null, contexto: opciones.contexto || null,
          // Vista de una caja desde el sistema general: el servidor responde con lo que se vende en esa caja.
          vista_caja: opciones.vistaCaja ? opciones.vistaCaja() : null })).then(function (r) {
          return r.filter(function (p) {
            // Con el stock oculto (conteo a ciegas en curso) el servidor ya filtró lo vendible.
            // El servidor indica qué productos admiten stock negativo en esta boca.
            return !opciones.venta || (Number(p.precio_venta) > 0 && p.destino !== "USO_INTERNO" &&
              (p.stock_oculto || p.por_dia || p.sin_control_stock || Number(p.stock_boca) > 0));
          }).map(function (p) {
            var porKilo = p.unidad === "KG" ? "/kg" : p.por_dia ? "/día" : "";
            return {
              valor: p.id, texto: p.nombre, codigo: p.codigo, exacto: p.exacto, dato: p, busqueda: texto,
              requiereEleccion: !!p.sugerido,
              confirmarAlLeer: p.coincidencia === "GTIN_POR_CONFIRMAR",
              detalle: [p.sugerido ? "Código aproximado: revisá el envase" : null,
                p.etiqueta ? "Etiqueta de balanza: " + (p.unidad === "KG" ? P.f.kilos(p.peso) : "se vende por unidad") : null,
                p.codigo ? "Código " + p.codigo : null,
                p.receta ? "Sale de " + p.receta.nombre : null,
                p.por_dia ? "Alquiler por día" : null,
                P.detalleStockProducto(p, opciones.mostrarStock && opciones.bocaId && opciones.bocaId())].filter(Boolean).join(" · "),
              lado: (opciones.ladoCompra ? P.f.costo(p.precio_compra) : P.f.pesos(p.precio_venta)) + porKilo,
            };
          });
        });
      },
    }, opciones);
    config.antesDeElegir = function (o) {
      var comprobacion = o.requiereEleccion ? P.confirmarCodigoProducto(o.dato, o.busqueda) : Promise.resolve(true);
      return comprobacion.then(function (permitido) {
        if (!permitido) return false;
        o.codigo = o.dato.codigo;
        return opciones.antesDeElegir ? opciones.antesDeElegir(o) : true;
      });
    };
    return P.combo(config);
  };

  // ------------------------------------------------------------------ tabla de listados
  P.botonLimpiarFiltros = function (limpiar) {
    return P.btn("Limpiar filtros", { tipo: "texto", chico: true, onclick: limpiar });
  };

  var metas = {};
  P.metaListado = function (nombre) {
    // Una misma PC puede pasar de Administración a un cajero sin recargar.
    var clave = (P.estado?.sesion?.usuario?.rol || "") + ":" + nombre;
    if (metas[clave]) return Promise.resolve(metas[clave]);
    return P.get("/listados/" + nombre + "/meta").then(function (m) { metas[clave] = m; return m; });
  };

  var siguienteTabla = 0;

  // Fuente de datos en memoria para P.tabla: búsqueda, filtros, orden y páginas en el navegador.
  // opciones: { meta, filas: function () -> Promise|array, buscar: function (fila) -> texto,
  //             filtros: { clave: function (fila, valor) -> bool }, valor: { clave: function (fila) -> valor para ordenar } }
  function normalizarTexto(t) { return String(t == null ? "" : t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }
  P.normalizarTexto = normalizarTexto;
  P.cumpleMonto = function (valor, filtro) {
    var m = /^(eq|gte|lte):(.*)$/.exec(filtro || "");
    if (!m || m[2] === "") return true;
    var n = Number(m[2]), v = Number(valor);
    if (!isFinite(n)) return true;
    if (valor === null || valor === undefined || !isFinite(v)) return false;
    return m[1] === "eq" ? Math.abs(v - n) < 0.005 : m[1] === "gte" ? v >= n : v <= n;
  };
  P.fuenteLocal = function (opciones) {
    return {
      meta: opciones.meta,
      cargar: function (p) {
        return Promise.resolve(typeof opciones.filas === "function" ? opciones.filas() : opciones.filas).then(function (todas) {
          var lista = (todas || []).slice();
          var meta = typeof opciones.meta === "function" ? opciones.meta() : opciones.meta;
          if (p.q) {
            var palabras = normalizarTexto(p.q).split(/\s+/).filter(Boolean);
            lista = lista.filter(function (f) {
              var texto = normalizarTexto(opciones.buscar ? opciones.buscar(f) : meta.columnas.map(function (c) { return f[c.clave]; }).join(" "));
              return palabras.every(function (w) { return texto.indexOf(w) >= 0; });
            });
          }
          Object.keys(p).forEach(function (k) {
            if (k.indexOf("f_") !== 0) return;
            var clave = k.slice(2), valor = p[k];
            var fn = opciones.filtros && opciones.filtros[clave];
            lista = lista.filter(function (f) { return fn ? fn(f, valor) : String(f[clave]) === String(valor); });
          });
          var orden = p.orden || (meta.orden && meta.orden.clave);
          if (orden) {
            var dir = (p.orden ? p.dir : meta.orden && meta.orden.dir) === "desc" ? -1 : 1;
            var col = meta.columnas.filter(function (c) { return c.clave === orden; })[0] || {};
            var numerica = ALINEA_DERECHA.indexOf(col.tipo) >= 0;
            var leer = (opciones.valor && opciones.valor[orden]) || function (f) { return f[orden]; };
            lista.sort(function (a, b) {
              var x = leer(a), y = leer(b);
              var vx = x === null || x === undefined || x === "", vy = y === null || y === undefined || y === "";
              if (vx || vy) return vx === vy ? 0 : vx ? 1 : -1;
              if (numerica) return (Number(x) - Number(y)) * dir;
              return String(x).localeCompare(String(y), "es", { numeric: true, sensitivity: "base" }) * dir;
            });
          }
          var tam = Number(p.tam) || 10, total = lista.length;
          var paginas = Math.max(1, Math.ceil(total / tam));
          var pagina = Math.min(Math.max(1, Number(p.pagina) || 1), paginas);
          return { filas: lista.slice((pagina - 1) * tam, pagina * tam), total: total, pagina: pagina, paginas: paginas, tam: tam };
        });
      },
    };
  };

  P.textoTabla = function (valor) {
    if (typeof valor !== "string" || !valor) return valor;
    return h("span.tabla-texto", { title: valor }, valor);
  };

  // P.tabla({ listado }) lee un listado del servidor. Con { fuente: { meta, cargar(params) } } (por ejemplo
  // P.fuenteLocal o una consulta a Turismo), o con { consultar, cargarMeta }, usa otra fuente con el mismo
  // buscador, filtros, orden y paginador.
  P.tabla = function (opciones) {
    var fuente = opciones.fuente || null;
    var nombre = opciones.listado || opciones.claveEstado;
    var consultar = opciones.consultar || (fuente ? function (p) { return Promise.resolve(fuente.cargar(p)); }
      : function (p) { return P.get("/listados/" + nombre + P.qs(p)); });
    var cargarMeta = opciones.cargarMeta || (fuente ? function () { return Promise.resolve(typeof fuente.meta === "function" ? fuente.meta() : fuente.meta); }
      : function () { return P.metaListado(nombre); });
    var claveEstado = "tabla:" + (opciones.claveEstado || nombre);
    var guardado = opciones.recordar === false ? {} : P.cache[claveEstado] || {};
    var estado = {
      q: guardado.q || "",
      orden: guardado.orden || null,
      dir: guardado.dir || null,
      pagina: guardado.pagina || 1,
      tam: guardado.tam || opciones.tam || 10,
      filtros: Object.assign({}, guardado.filtros || opciones.filtrosIniciales || {}),
    };
    var meta = null;
    var filtrosAbiertos = false;
    var idFiltros = "tabla-filtros-" + (++siguienteTabla);
    var botonFiltros = null;
    var cantidadFiltros = null;
    var raiz = h("div.hoja.tabla-caja");
    var barra = h("div.tabla-barra");
    var panelFiltros = h("div.tabla-filtros", { id: idFiltros, role: "region", "aria-labelledby": idFiltros + "-boton", hidden: true });
    var cuerpo = h("div.tabla-desplazable");
    var pie = h("div.tabla-pie");
    // Barra lateral propia + paginador: flotan abajo de la pantalla mientras se recorre una tabla
    // alta, así no hay que bajar hasta el final para moverse a los costados o cambiar de página.
    var desliz = h("div.tabla-desliz", { "aria-hidden": "true" }, h("div.tabla-desliz-ancho"));
    desliz.hidden = true;
    var flotante = h("div.tabla-flotante", desliz, pie);
    raiz.appendChild(barra);
    raiz.appendChild(panelFiltros);
    raiz.appendChild(cuerpo);
    raiz.appendChild(flotante);
    cuerpo.addEventListener("scroll", function () { if (desliz.scrollLeft !== cuerpo.scrollLeft) desliz.scrollLeft = cuerpo.scrollLeft; });
    desliz.addEventListener("scroll", function () { if (cuerpo.scrollLeft !== desliz.scrollLeft) cuerpo.scrollLeft = desliz.scrollLeft; });
    function medirDesliz() {
      var sobra = cuerpo.scrollWidth > cuerpo.clientWidth + 1;
      desliz.hidden = !sobra;
      cuerpo.classList.toggle("se-desliza", sobra);
      if (!sobra) return;
      desliz.firstChild.style.width = cuerpo.scrollWidth + "px";
      desliz.scrollLeft = cuerpo.scrollLeft;
    }
    var observadorDesliz;
    var tablaObservada;
    function observarTabla(tabla) {
      if (!observadorDesliz) return;
      if (tablaObservada) observadorDesliz.unobserve(tablaObservada);
      tablaObservada = tabla;
      if (tablaObservada) observadorDesliz.observe(tablaObservada);
    }
    if (window.ResizeObserver) {
      observadorDesliz = new ResizeObserver(medirDesliz);
      observadorDesliz.observe(cuerpo);
    } else {
      var alRedimensionar = function () {
        if (!document.body.contains(raiz)) { window.removeEventListener("resize", alRedimensionar); return; }
        medirDesliz();
      };
      window.addEventListener("resize", alRedimensionar);
    }
    cuerpo.appendChild(P.cargando());
    var pedido = 0;

    // Selección de filas (opciones.seleccion = { singular, plural, acciones: [{ texto, icono, tipo, accion(eleccion, despues) }] }).
    // Se mantiene al cambiar de página u orden; se limpia al cambiar la búsqueda o los filtros.
    var sel = opciones.seleccion ? { ids: {}, cantidad: 0, todos: false } : null;
    // En operaciones de stock sólo se confirman filas visibles de un mismo destino.
    var grupoVisible = opciones.seleccion && opciones.seleccion.grupoVisible;
    var barraSel = h("div.tabla-seleccion", { "aria-live": "polite" });
    barraSel.hidden = true;
    if (sel) raiz.insertBefore(barraSel, cuerpo);
    var ultimos = null;
    var firma = null;

    function firmaConsulta() { return JSON.stringify({ q: estado.q, f: estado.filtros }); }
    function limpiarSeleccion() {
      if (!sel) return;
      sel.ids = {};
      sel.cantidad = 0;
      sel.todos = false;
      pintarSeleccion();
      marcarFilas();
    }
    function alternar(id, si) {
      if (si && !sel.ids[id]) { sel.ids[id] = true; sel.cantidad++; }
      else if (!si && sel.ids[id]) { delete sel.ids[id]; sel.cantidad--; }
    }
    function filasElegibles(filas) {
      if (!grupoVisible || !filas.length) return filas;
      var elegida = filas.find(function (f) { return sel.ids[f.id]; });
      if (!elegida) return filas;
      return filas.filter(function (f) { return f[grupoVisible] === elegida[grupoVisible]; });
    }
    function marcarFilas() {
      if (!sel) return;
      var filas = filasElegibles(ultimos ? ultimos.filas : []);
      var elegibles = grupoVisible && new Set(filas.map(function (f) { return String(f.id); }));
      Array.prototype.forEach.call(cuerpo.querySelectorAll("input[data-sel]"), function (i) {
        i.checked = sel.todos || !!sel.ids[i.getAttribute("data-sel")];
        i.disabled = sel.todos || !!elegibles && !elegibles.has(i.getAttribute("data-sel"));
      });
      var cabecera = cuerpo.querySelector("input[data-sel-todos]");
      if (cabecera) {
        var marcadas = filas.filter(function (f) { return sel.ids[f.id]; }).length;
        cabecera.disabled = !!grupoVisible && filas.some(function (f) { return f[grupoVisible] !== filas[0][grupoVisible]; });
        cabecera.checked = sel.todos || (filas.length > 0 && marcadas === filas.length);
        cabecera.indeterminate = !sel.todos && marcadas > 0 && marcadas < filas.length;
      }
    }
    function pintarSeleccion() {
      if (!sel) return;
      P.vaciar(barraSel);
      var total = ultimos ? ultimos.total : 0;
      var n = sel.todos ? total : sel.cantidad;
      var cfg = opciones.seleccion;
      barraSel.hidden = !n && !(cfg.ayuda && ultimos && ultimos.filas.length);
      if (!n) {
        if (!barraSel.hidden) barraSel.appendChild(h("span", cfg.ayuda));
        return;
      }
      var singular = cfg.singular || "registro", plural = cfg.plural || "registros";
      barraSel.appendChild(h("span.tabla-seleccion-texto", sel.todos
        ? "Elegiste los " + P.f.entero(total) + " " + plural + " que coinciden con la búsqueda y los filtros"
        : P.f.entero(n) + " " + (n === 1 ? singular + " elegido" : plural + " elegidos")));
      var filas = ultimos ? ultimos.filas : [];
      var paginaEntera = filas.length > 0 && filas.every(function (f) { return sel.ids[f.id]; });
      if (!grupoVisible && !sel.todos && paginaEntera && total > filas.length) {
        barraSel.appendChild(P.btn("Elegir los " + P.f.entero(total) + " que coinciden", { tipo: "texto", chico: true, onclick: function () {
          sel.todos = true; pintarSeleccion(); marcarFilas();
        } }));
      }
      barraSel.appendChild(h("div.espacio"));
      (cfg.acciones || []).forEach(function (a) {
        barraSel.appendChild(P.btn(a.texto, { tipo: a.tipo || "secundario", chico: true, icono: a.icono, onclick: function () {
          var eleccion = sel.todos
            ? { consulta: parametros(), cantidad: total }
            : { ids: Object.keys(sel.ids).map(Number), cantidad: sel.cantidad };
          if (grupoVisible) eleccion.filas = filasElegibles(filas).filter(function (f) { return sel.ids[f.id]; });
          a.accion(eleccion, function () { limpiarSeleccion(); return recargar(); });
        } }));
      });
      barraSel.appendChild(P.btn("Quitar la selección", { tipo: "texto", chico: true, onclick: limpiarSeleccion }));
    }
    function celdaSeleccion(f) {
      var nombre = f.nombre || f.razon_social || f.descripcion || f.producto || ("ID " + f.id);
      var input = h("input", { type: "checkbox", "data-sel": String(f.id), "aria-label": "Elegir " + nombre, onchange: function () {
        alternar(String(f.id), input.checked); pintarSeleccion(); marcarFilas();
      } });
      return h("td.col-sel", h("label.sel-celda", input));
    }
    function cabeceraSeleccion(filas) {
      var input = h("input", { type: "checkbox", "data-sel-todos": "", "aria-label": opciones.seleccion.etiquetaTodos || "Elegir todos los de esta página", onchange: function () {
        if (sel.todos) { limpiarSeleccion(); return; }
        filasElegibles(filas).forEach(function (f) { alternar(String(f.id), input.checked); });
        pintarSeleccion(); marcarFilas();
      } });
      return h("th.col-sel", { scope: "col" }, h("label.sel-celda", input));
    }

    function guardar() {
      if (opciones.recordar !== false) P.cache[claveEstado] = { q: estado.q, orden: estado.orden, dir: estado.dir, pagina: estado.pagina, tam: estado.tam, filtros: estado.filtros };
    }

    function parametros(extra) {
      var p = {};
      Object.keys(estado.filtros).forEach(function (k) {
        if ((opciones.filtrosOcultos || []).indexOf(k) >= 0) return;
        // Una preferencia de una versión anterior no puede dejar filtros invisibles activos.
        if (meta && !(meta.filtros || []).some(function (f) { return f.clave === k; })) return;
        var v = estado.filtros[k];
        if (v !== undefined && v !== null && v !== "") p["f_" + k] = v;
      });
      if (estado.q) p.q = estado.q;
      if (estado.orden) { p.orden = estado.orden; p.dir = estado.dir || "asc"; }
      return Object.assign(p, extra || {}, opciones.filtrosFijos || {});
    }

    var limpiarControles = [];
    var buscar, esperaBusqueda;
    function fijarBusqueda(texto, filtrosNuevos) {
      clearTimeout(esperaBusqueda);
      estado.q = texto.trim();
      estado.pagina = 1;
      if (filtrosNuevos) {
        estado.filtros = Object.assign({}, filtrosNuevos);
        filtrosAbiertos = Object.keys(filtrosNuevos).length > 0;
        if (meta) armarBarra();
      } else if (buscar) buscar.value = texto;
      if (meta) return cargar();
    }
    function armarBarra() {
      // Descartar también los temporizadores de los campos que se reemplazan.
      limpiarControles.forEach(function (limpiar) { limpiar(); });
      limpiarControles = [];
      P.vaciar(barra);
      P.vaciar(panelFiltros);
      if (meta.buscador && opciones.buscador !== false) {
        buscar = P.input({ tipo: "search", valor: estado.q, placeholder: opciones.placeholderBuscar || "Buscar…" });
        limpiarControles.push(function () { clearTimeout(esperaBusqueda); buscar.value = ""; });
        buscar.addEventListener("input", function () {
          clearTimeout(esperaBusqueda);
          estado.q = buscar.value.trim(); estado.pagina = 1;
          esperaBusqueda = setTimeout(cargar, 300);
        });
        buscar.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); clearTimeout(esperaBusqueda); cargar(); } });
        buscar.setAttribute("aria-label", "Buscar en " + meta.titulo);
        barra.appendChild(P.campo(null, buscar, { clase: "tabla-buscar" }));
      }
      var ocultos = opciones.filtrosOcultos || [];
      var gruposFechas = {};
      (meta.filtros || []).forEach(function (f) {
        if (ocultos.indexOf(f.clave) >= 0) return;
        var valor = estado.filtros[f.clave] || "";
        var control;
        if (f.tipo === "opciones") {
          control = P.select(f.opciones, valor, { vacio: f.vacio || "Todos", alCambiar: function (v) { estado.filtros[f.clave] = v; estado.pagina = 1; cargar(); } });
        } else if (f.tipo === "id") {
          control = P.select([], valor, { vacio: "Todos", alCambiar: function (v) { estado.filtros[f.clave] = v; estado.pagina = 1; cargar(); } });
          P.opciones(f.fuente).then(function (ops) {
            ops.forEach(function (o) { var op = h("option", { value: o.valor }, o.texto); if (String(o.valor) === String(estado.filtros[f.clave])) op.selected = true; control.appendChild(op); });
          }).catch(function () {});
        } else if (f.tipo === "numero") {
          control = P.input({ valor: valor, inputmode: "numeric", max: 10, placeholder: "Ej. 000123" });
          var demora;
          var filtrarNumero = function () {
            clearTimeout(demora);
            estado.filtros[f.clave] = control.value.trim();
            estado.pagina = 1;
            cargar();
          };
          control.addEventListener("input", function () { clearTimeout(demora); demora = setTimeout(filtrarNumero, 300); });
          control.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); filtrarNumero(); } });
          limpiarControles.push(function () { clearTimeout(demora); });
        } else if (f.tipo === "desde" || f.tipo === "hasta" || f.tipo === "personalizado") {
          control = P.input({ tipo: "date", valor: valor });
          control.addEventListener("change", function () { estado.filtros[f.clave] = control.value; estado.pagina = 1; cargar(); });
        } else if (f.tipo === "monto") {
          var partes = /^(eq|gte|lte):(.*)$/.exec(valor || "") || [null, "gte", ""];
          var op = P.select([{ valor: "gte", texto: "≥" }, { valor: "lte", texto: "≤" }, { valor: "eq", texto: "=" }], partes[1]);
          op.style.width = "64px";
          op.style.flex = "none";
          var monto = P.input({ inputmode: "decimal", valor: partes[2], placeholder: "Monto" });
          monto.style.width = "110px";
          monto.style.flex = "1 1 80px";
          monto.style.minWidth = "0";
          var aplicar = function () { estado.filtros[f.clave] = monto.value.trim() ? op.value + ":" + P.importeDe(monto.value) : ""; estado.pagina = 1; cargar(); };
          op.addEventListener("change", aplicar);
          var tm = null;
          monto.addEventListener("input", function () { clearTimeout(tm); tm = setTimeout(aplicar, 400); });
          limpiarControles.push(function () { clearTimeout(tm); op.value = "gte"; monto.value = ""; });
          control = h("div.fila", { style: { gap: "6px", flexWrap: "nowrap" } }, op, monto);
        }
        if (control) {
          if (f.tipo !== "monto") limpiarControles.push(function () { control.value = ""; });
          var destino = panelFiltros;
          // El rango completo ocupa una sola posición al reordenarse los filtros.
          var extremo = /(desde|hasta)$/.exec(f.clave);
          if (extremo && (f.tipo === "desde" || f.tipo === "hasta" || f.tipo === "personalizado")) {
            var base = f.clave.slice(0, -extremo[1].length);
            var otraClave = base + (extremo[1] === "desde" ? "hasta" : "desde");
            if (ocultos.indexOf(otraClave) < 0 && meta.filtros.some(function (otro) { return otro.clave === otraClave; })) {
              if (!gruposFechas[base]) {
                gruposFechas[base] = h("div.filtro-rango-fechas", { role: "group", "aria-label": "Rango de fechas" });
                panelFiltros.appendChild(gruposFechas[base]);
              }
              destino = gruposFechas[base];
            }
          }
          destino.appendChild(P.campo(f.titulo, control));
        }
      });
      var extras = (opciones.barra || []).filter(Boolean);
      if (extras.length) panelFiltros.appendChild(h("div.tabla-filtros-acciones", extras));
      if (panelFiltros.childNodes.length) {
        cantidadFiltros = h("span.tabla-filtros-numero", { "aria-hidden": "true", hidden: true });
        botonFiltros = P.btn("Filtros", { tipo: "secundario", icono: "filtro", onclick: function () {
          filtrosAbiertos = !filtrosAbiertos;
          actualizarFiltros();
        } });
        botonFiltros.id = idFiltros + "-boton";
        botonFiltros.classList.add("tabla-boton-filtros");
        botonFiltros.setAttribute("aria-controls", idFiltros);
        botonFiltros.appendChild(cantidadFiltros);
        barra.appendChild(botonFiltros);
      } else { botonFiltros = null; cantidadFiltros = null; filtrosAbiertos = false; }
      if (limpiarControles.length) barra.appendChild(P.botonLimpiarFiltros(function () {
        // Los filtros fijos identifican la vista (caja, afiliado, tarea) y
        // se agregan aparte en parametros(). El orden y tamaño se conservan.
        limpiarControles.forEach(function (limpiar) { limpiar(); });
        estado.q = "";
        estado.filtros = {};
        estado.pagina = 1;
        if (opciones.filtroEnRuta) {
          var consulta = P.ruta.query();
          if (consulta[opciones.filtroEnRuta] !== undefined) {
            delete consulta[opciones.filtroEnRuta];
            history.replaceState(history.state, "", "#" + P.ruta.actual() + P.qs(consulta));
          }
        }
        cargar();
      }));
      if (opciones.exportar !== false && !fuente) {
        var boton = P.btn("Exportar", { tipo: "secundario", icono: "planilla" });
        boton.classList.add("tabla-exportar");
        boton.addEventListener("click", function () {
          var items = [{ texto: "CSV completo (lo filtrado)", icono: "descargar", accion: function () { exportar({ formato: "csv", modo: "completo" }); } }];
          if (meta.resumen.length) {
            items.push("-");
            meta.resumen.forEach(function (g) {
              items.push({ texto: "CSV resumido por " + g.titulo.toLowerCase(), icono: "estadisticas", accion: function () { exportar({ formato: "csv", modo: "resumen", grupo: g.clave }); } });
            });
          }
          P.menuFlotante(boton, items);
        });
        barra.appendChild(boton);
      }
      actualizarFiltros();
    }

    function actualizarFiltros() {
      panelFiltros.hidden = !filtrosAbiertos;
      if (!botonFiltros || !meta) return;
      var ocultos = opciones.filtrosOcultos || [];
      var activos = (meta.filtros || []).filter(function (f) {
        if (ocultos.indexOf(f.clave) >= 0) return false;
        var valor = estado.filtros[f.clave];
        return valor !== undefined && valor !== null && valor !== "" && valor !== "todos";
      }).length;
      cantidadFiltros.textContent = String(activos);
      cantidadFiltros.hidden = !activos;
      botonFiltros.setAttribute("aria-expanded", String(filtrosAbiertos));
      botonFiltros.setAttribute("aria-label", (filtrosAbiertos ? "Ocultar filtros" : "Mostrar filtros") + (activos ? ", " + activos + " activo" + (activos === 1 ? "" : "s") : ""));
    }

    function exportar(extra) {
      P.descargar("/listados/" + nombre + P.qs(parametros(extra)), nombre + ".csv").then(function () {
        P.aviso("Archivo descargado", "ok");
      }).catch(P.error);
    }

    function columnasVisibles() {
      var ocultas = opciones.columnasOcultas || [];
      var forzadas = opciones.columnasVisibles || [];
      return meta.columnas.filter(function (c) {
        var filtro = c.visibleConFiltro;
        var mostrar = !c.oculta || (filtro && estado.filtros[filtro.clave] === filtro.valor);
        return forzadas.indexOf(c.clave) >= 0 || (mostrar && ocultas.indexOf(c.clave) < 0);
      });
    }

    function pintar(datos) {
      var cols = columnasVisibles();
      ultimos = datos;
      if (grupoVisible) {
        var visibles = new Set(filasElegibles(datos.filas).map(function (f) { return String(f.id); }));
        Object.keys(sel.ids).forEach(function (id) { if (!visibles.has(id)) alternar(id, false); });
      }
      observarTabla(null);
      P.vaciar(cuerpo);
      var complemento = opciones.complemento && opciones.complemento(datos);
      if (complemento) cuerpo.appendChild(complemento);
      if (!datos.filas.length) {
        var ayuda = opciones.sinResultados && opciones.sinResultados(datos);
        if (!complemento) cuerpo.appendChild(ayuda || P.vacio(opciones.iconoVacio || "lista", opciones.tituloVacio || "No hay registros", estado.q || Object.keys(estado.filtros).some(function (k) { return estado.filtros[k]; }) ? "Probá con otros filtros o borrá la búsqueda." : opciones.textoVacio));
      } else {
        var thead = h("thead", h("tr", cols.map(function (c) {
          var ordenado = estado.orden === c.clave || (!estado.orden && meta.orden && meta.orden.clave === c.clave);
          var dir = estado.orden === c.clave ? estado.dir : (meta.orden ? meta.orden.dir : "asc");
          return h("th.ordenable" + (ALINEA_DERECHA.indexOf(c.tipo) >= 0 ? ".der" : ""), {
            "aria-sort": ordenado ? (dir === "desc" ? "descending" : "ascending") : null, scope: "col",
            onclick: function () {
              if (estado.orden === c.clave) estado.dir = estado.dir === "asc" ? "desc" : "asc";
              else { estado.orden = c.clave; estado.dir = ALINEA_DERECHA.indexOf(c.tipo) >= 0 || c.tipo === "dt" || c.tipo === "date" ? "desc" : "asc"; }
              cargar();
            },
          }, c.titulo, h("span.flecha", ordenado ? (dir === "desc" ? "▼" : "▲") : "↕"));
        }).concat(opciones.acciones ? [h("th.der.acciones", "")] : [])));
        if (sel) thead.firstChild.insertBefore(cabeceraSeleccion(datos.filas), thead.firstChild.firstChild);
        var tbody = h("tbody", datos.filas.map(function (f) {
          var clicable = opciones.alClickFila && (!opciones.puedeAbrir || opciones.puedeAbrir(f));
          var tr = h("tr" + (clicable ? ".clicable" : ""), {
            onclick: clicable ? function (ev) { if (!ev.target.closest("button, a, input, label")) opciones.alClickFila(f); } : null,
            tabindex: clicable ? 0 : null,
            onkeydown: clicable ? function (ev) {
              if (ev.target === tr && ev.key === "Enter") { ev.preventDefault(); opciones.alClickFila(f); }
            } : null,
          }, sel ? celdaSeleccion(f) : null, cols.map(function (c) {
            var especial = opciones.celdas && opciones.celdas[c.clave];
            var contenido = especial ? especial(f[c.clave], f, c) : P.formatoCelda(c, f[c.clave]);
            var derecha = ALINEA_DERECHA.indexOf(c.tipo) >= 0;
            var sinCorte = derecha || c.tipo === "opcion" || c.tipo === "dt" || c.tipo === "date";
            return h("td" + (derecha ? ".der" : "") + (sinCorte ? ".sin-corte" : ""),
              sinCorte ? contenido : P.textoTabla(contenido));
          }));
          if (opciones.acciones) tr.appendChild(h("td.acciones", opciones.acciones(f, recargar)));
          return tr;
        }));
        var tabla = h("table.tabla", thead, tbody);
        if (datos.totales) {
          tabla.appendChild(h("tfoot", h("tr", sel ? h("td") : null, cols.map(function (c, i) {
            if (i === 0) return h("td.sin-corte", "Total (" + P.f.entero(datos.total) + ")");
            if (c.clave in datos.totales) return h("td" + (ALINEA_DERECHA.indexOf(c.tipo) >= 0 ? ".der" : ""), P.formatoCelda(c, datos.totales[c.clave]));
            return h("td");
          }).concat(opciones.acciones ? [h("td.acciones")] : []))));
        }
        cuerpo.appendChild(tabla);
        observarTabla(tabla);
      }
      marcarFilas();
      pintarSeleccion();
      P.vaciar(pie);
      var desde = datos.total ? (datos.pagina - 1) * datos.tam + 1 : 0;
      var hasta = Math.min(datos.total, datos.pagina * datos.tam);
      pie.appendChild(h("span", datos.total ? desde + "–" + hasta + " de " + P.f.entero(datos.total) : complemento ? "Sin fichas locales" : "Sin resultados"));
      var tam = P.select([10, 25, 50, 100, 200].map(function (n) { return { valor: n, texto: n + " por página" }; }), estado.tam, {
        alCambiar: function (v) { estado.tam = Number(v); estado.pagina = 1; cargar(); },
      });
      tam.classList.add("btn-chico");
      pie.appendChild(h("div.paginador",
        tam,
        P.btn("", { tipo: "texto", chico: true, icono: "volver", etiqueta: "Página anterior", deshabilitado: datos.pagina <= 1, onclick: function () { estado.pagina--; cargar(); } }),
        h("span", "Página " + datos.pagina + " de " + datos.paginas),
        (function () { var b = P.btn("", { tipo: "texto", chico: true, icono: "volver", etiqueta: "Página siguiente", deshabilitado: datos.pagina >= datos.paginas, onclick: function () { estado.pagina++; cargar(); } }); b.firstChild.style.transform = "rotate(180deg)"; return b; })()));
      medirDesliz();
      if (opciones.alCargar) opciones.alCargar(datos);
    }

    function cargar() {
      guardar();
      actualizarFiltros();
      if (sel) {
        var nueva = firmaConsulta();
        if (firma !== null && nueva !== firma) limpiarSeleccion();
        firma = nueva;
      }
      var n = ++pedido;
      cuerpo.style.opacity = ".55";
      return consultar(Object.assign(parametros(), { pagina: estado.pagina, tam: estado.tam })).then(function (datos) {
        if (n !== pedido) return;
        if (estado.pagina !== datos.pagina) { estado.pagina = datos.pagina; guardar(); }
        cuerpo.style.opacity = "";
        pintar(datos);
      }).catch(function (e) {
        cuerpo.style.opacity = "";
        if (n !== pedido) return;
        observarTabla(null);
        if (grupoVisible) { ultimos = null; limpiarSeleccion(); }
        P.reemplazar(cuerpo, h("div", { style: { padding: "16px" } }, P.mensaje(e.message, "error")));
        if (opciones.alError) opciones.alError(e);
      });
    }
    function recargar() { return cargar(); }

    cargarMeta().then(function (m) {
      meta = Object.assign({ filtros: [], resumen: [], columnas: [] }, m);
      Object.keys(estado.filtros).forEach(function (clave) {
        var filtro = meta.filtros.find(function (f) { return f.clave === clave; });
        if (!filtro || (filtro.tipo === "opciones" && !filtro.opciones.some(function (o) {
          return String(o.valor) === String(estado.filtros[clave]);
        }))) delete estado.filtros[clave];
      });
      armarBarra();
      cargar();
    }).catch(function (e) { P.reemplazar(cuerpo, h("div", { style: { padding: "16px" } }, P.mensaje(e.message, "error"))); });

    return {
      el: raiz,
      recargar: recargar,
      fijarBusqueda: fijarBusqueda,
      fijarFiltro: function (clave, valor) { estado.filtros[clave] = valor; estado.pagina = 1; if (meta) { armarBarra(); cargar(); } },
      parametros: function () { return parametros(); },
    };
  };

  // ------------------------------------------------------------------ gráficos (SVG propios, sin librerías)
  P.graficoBarras = function (datos, opciones) {
    opciones = opciones || {};
    var ancho = 720, alto = 220, margenIzq = 64, margenAbajo = 28, margenArriba = 12;
    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + ancho + " " + alto);
    svg.setAttribute("class", "grafico");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", opciones.titulo || "Gráfico de barras");
    function el(tag, attrs, texto) {
      var e = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
      if (texto !== undefined) e.textContent = texto;
      svg.appendChild(e);
      return e;
    }
    var max = Math.max.apply(null, datos.map(function (d) { return Number(d.valor) || 0; }).concat([1]));
    var paso = Math.pow(10, Math.floor(Math.log10(max)));
    var tope = Math.ceil(max / paso) * paso;
    var util = alto - margenAbajo - margenArriba;
    for (var i = 0; i <= 4; i++) {
      var y = margenArriba + util - (util * i) / 4;
      el("line", { x1: margenIzq, x2: ancho, y1: y, y2: y, class: "guia" });
      el("text", { x: margenIzq - 8, y: y + 4, "text-anchor": "end" }, opciones.formatoEje ? opciones.formatoEje((tope * i) / 4) : P.f.entero((tope * i) / 4));
    }
    var n = datos.length || 1;
    var anchoBarra = Math.max(4, Math.min(42, ((ancho - margenIzq) / n) * 0.62));
    var cada = Math.ceil(n / 12);
    datos.forEach(function (d, j) {
      var x = margenIzq + ((ancho - margenIzq) / n) * (j + 0.5) - anchoBarra / 2;
      var hBarra = (util * (Number(d.valor) || 0)) / tope;
      var r = el("rect", { x: x, y: margenArriba + util - hBarra, width: anchoBarra, height: Math.max(0, hBarra), rx: 4, class: "barra-g" });
      var t = document.createElementNS(NS, "title");
      t.textContent = d.etiqueta + ": " + (opciones.formato ? opciones.formato(d.valor) : d.valor);
      r.appendChild(t);
      if (j % cada === 0) el("text", { x: x + anchoBarra / 2, y: alto - 8, "text-anchor": "middle" }, d.corta || d.etiqueta);
    });
    return svg;
  };
  P.barrasH = function (datos, opciones) {
    opciones = opciones || {};
    var max = Math.max.apply(null, datos.map(function (d) { return Number(d.valor) || 0; }).concat([1]));
    if (!datos.length) return h("p.texto-3", "Sin datos en el período.");
    return h("div.barras-h", datos.map(function (d) {
      return h("div.barra-h",
        h("div.barra-h-nombre", { title: d.etiqueta }, d.etiqueta),
        h("div.barra-h-pista", h("div.barra-h-relleno", { style: { width: Math.max(2, (100 * (Number(d.valor) || 0)) / max) + "%" } })),
        h("div.barra-h-valor", opciones.formato ? opciones.formato(d.valor) : P.f.numero(d.valor)));
    }));
  };
})();
