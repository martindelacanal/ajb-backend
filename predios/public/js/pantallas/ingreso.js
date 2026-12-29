/* Ingreso: inicio de sesión, configuración inicial y elección de boca y caja.
   Misma cara que el ingreso de Mi AJB: cabecera blanca, cielo celeste con olas, el formulario en
   una tarjeta y al lado la galería de fotos del sistema general (o el logo si no hay fotos). */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;
  var NS = "http://www.w3.org/2000/svg";

  function olas() {
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 1440 110");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    [
      ["#8ed3f2", ".3", "M0,64 C120,88 260,40 420,52 C580,64 660,96 820,88 C980,80 1080,36 1220,44 C1320,50 1400,70 1440,76 L1440,110 L0,110 Z"],
      ["#cdeaf9", ".75", "M0,80 C160,60 300,92 470,84 C640,76 740,44 900,56 C1060,68 1180,96 1320,88 C1370,85 1420,78 1440,74 L1440,110 L0,110 Z"],
      ["#ffffff", "1", "M0,96 C180,78 340,102 520,94 C700,86 820,66 1000,74 C1180,82 1320,100 1440,92 L1440,110 L0,110 Z"],
    ].forEach(function (o) {
      var p = document.createElementNS(NS, "path");
      p.setAttribute("fill", o[0]);
      p.setAttribute("fill-opacity", o[1]);
      p.setAttribute("d", o[2]);
      svg.appendChild(p);
    });
    return h("div.lg-olas", { "aria-hidden": "true" }, svg);
  }

  function chipConexion(estado) {
    var enLinea = estado && estado.en_linea;
    var texto = enLinea ? "Conectado con Mi AJB" : (estado && estado.vinculado ? "Sin conexión con Mi AJB" : "Red del camping");
    return h("span.conexion.lg-conexion" + (enLinea ? ".en-linea" : ".sin-linea"), { title: texto }, h("i"), h("span", texto));
  }

  // Galería: las fotos que el administrador carga en Mi AJB, guardadas en la notebook.
  // Mientras no hay ninguna (o sin internet la primera vez) se ve el logo completo.
  var INTERVALO_FOTOS = 3000;
  var TRANSICION_FOTOS = 1600;
  function galeria(nombre) {
    var velo = h("div.lg-visual-velo");
    var marco = h("div.lg-visual-marco",
      h("div.lg-visual-respaldo", h("img.lg-visual-logo", { src: "img/logo-completo.webp", alt: "", width: "960", height: "535" })),
      velo,
      h("div.lg-visual-pie", h("p.lg-visual-lema", h("span", nombre + ","), h("span", "siempre en marcha."))));
    var fotos = [];
    var activa = -1;
    var reloj = null;
    function mostrar(i) {
      var anterior = activa >= 0 ? fotos[activa] : null;
      activa = i;
      fotos.forEach(function (f, j) {
        f.classList.toggle("activa", j === i);
        f.classList.toggle("previa", f === anterior);
      });
      if (anterior) setTimeout(function () { anterior.classList.remove("previa"); }, TRANSICION_FOTOS + 100);
      marco.classList.add("con-fotos");
      if (!reloj && fotos.length > 1) reloj = setInterval(siguiente, INTERVALO_FOTOS + TRANSICION_FOTOS);
    }
    function siguiente() {
      if (!document.body.contains(marco)) { clearInterval(reloj); return; }
      for (var k = 1; k < fotos.length; k++) {
        var j = (activa + k) % fotos.length;
        if (fotos[j].cargada) { mostrar(j); return; }
      }
    }
    P.get("/login/imagenes", { sinRedireccion: true }).then(function (r) {
      (r.imagenes || []).forEach(function (im, i) {
        var img = h("img.lg-visual-foto", { alt: "", decoding: "async" });
        img.addEventListener("load", function () { img.cargada = true; if (activa < 0) mostrar(i); });
        marco.insertBefore(img, velo);
        fotos.push(img);
        img.src = P.apiBase + "/" + im.url;
      });
    }).catch(function () { /* queda el logo */ });
    return h("aside.lg-visual", { "aria-hidden": "true" }, marco);
  }

  // Campo con ícono a la izquierda (y, en la contraseña, el ojo adentro del recuadro).
  function campoLg(etiqueta, icono, input, conOjo) {
    input.classList.add("lg-input");
    var control = h("div.lg-control", P.icono(icono, "lg-control-icono"), input);
    if (conOjo) {
      var ojo = h("button.lg-ojo", { type: "button", "aria-label": "Mostrar contraseña", "aria-pressed": "false" }, P.icono("ojo"));
      ojo.addEventListener("click", function () {
        var ver = input.type === "password";
        input.type = ver ? "text" : "password";
        ojo.setAttribute("aria-label", ver ? "Ocultar contraseña" : "Mostrar contraseña");
        ojo.setAttribute("aria-pressed", String(ver));
        P.reemplazar(ojo, P.icono(ver ? "ojo-tachado" : "ojo"));
        input.focus();
      });
      control.appendChild(ojo);
    }
    return h("label.lg-campo", h("span.lg-etiqueta", etiqueta), control);
  }

  function cajaError() {
    var caja = h("p.lg-error", { role: "alert", hidden: true });
    caja.mostrar = function (texto) { P.reemplazar(caja, P.icono("alerta"), h("span", texto)); caja.hidden = false; };
    caja.ocultar = function () { caja.hidden = true; };
    return caja;
  }

  function botonIngresar(texto) {
    return h("button.lg-submit", { type: "submit" }, h("span", texto), P.icono("flecha", "lg-submit-flecha"));
  }

  P.pantallaIngreso = function (app, estado) {
    var nombre = estado.nombre || "Camping";
    var tarjeta;
    if (!estado.configurado && estado.local) tarjeta = formularioPrimerUso();
    else if (!estado.configurado) {
      tarjeta = h("div",
        h("h1.lg-titulo#lg-titulo", "Todavía no está listo"),
        h("p.lg-bajada", "El sistema todavía no está configurado: terminá la configuración inicial en la notebook servidor."));
    } else tarjeta = formularioIngreso(nombre);
    P.reemplazar(app, h("main.lg",
      h("header.lg-cabecera", h("div.lg-cabecera-interior",
        h("div.lg-marca",
          h("img", { src: "img/logo-isotipo-color.png", alt: "", width: "60", height: "72" }),
          h("span.lg-marca-texto", h("strong", nombre), h("span", "Sistema del predio"))),
        chipConexion(estado))),
      h("div.lg-escenario",
        h("div.lg-interior",
          h("section.lg-tarjeta", { "aria-labelledby": "lg-titulo" }, tarjeta),
          galeria(nombre)),
        olas())));
    var primero = app.querySelector(".lg-input");
    if (primero) setTimeout(function () { try { primero.focus(); } catch (e) { /* nada */ } }, 60);
  };

  function formularioIngreso(nombre) {
    var usuario = P.input({ placeholder: "Usuario o DNI", autocomplete: "username" });
    usuario.setAttribute("autocapitalize", "none");
    usuario.setAttribute("spellcheck", "false");
    var clave = P.input({ tipo: "password", placeholder: "Tu contraseña", autocomplete: "current-password" });
    var recordar = h("input.lg-recordar-check", { type: "checkbox", checked: true });
    var error = cajaError();
    var boton = botonIngresar("Ingresar");
    var form = h("form.lg-form", { novalidate: true },
      h("h1.lg-titulo#lg-titulo", (P.saludo ? P.saludo() : "Hola") + "."),
      h("p.lg-bajada", "Ingresá al sistema de " + nombre + " con tu usuario y tu contraseña."),
      campoLg("Usuario", "persona", usuario),
      campoLg("Contraseña", "candado", clave, true),
      h("label.lg-recordar", recordar, h("span", "Mantener sesión iniciada")),
      error,
      boton);
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      error.ocultar();
      if (!usuario.value.trim() || !clave.value) { error.mostrar("Escribí tu usuario y tu contraseña."); (usuario.value.trim() ? clave : usuario).focus(); return; }
      P.ejecutar(boton, function () {
        return P.post("/login", Object.assign({ usuario: usuario.value.trim(), password: clave.value, recordar: recordar.checked }, P.equipo.datos()), { sinRedireccion: true }).then(function (r) {
          P.sesion.guardar(r.token, recordar.checked);
          P.alIngresar(r, clave.value);
        });
      }).catch(function (e) { error.mostrar(e.message); clave.select(); });
    });
    return form;
  }

  function formularioPrimerUso() {
    var nombre = P.input({ placeholder: "Nombre y apellido" });
    var usuario = P.input({ placeholder: "Por ejemplo: administracion" });
    usuario.setAttribute("autocapitalize", "none");
    var clave = P.input({ tipo: "password", placeholder: "Al menos 6 caracteres", autocomplete: "new-password" });
    var repetir = P.input({ tipo: "password", placeholder: "Otra vez la misma", autocomplete: "new-password" });
    var error = cajaError();
    var boton = botonIngresar("Crear administrador e ingresar");
    var form = h("form.lg-form", { novalidate: true },
      h("h1.lg-titulo.lg-titulo-chico#lg-titulo", "Configuración inicial"),
      h("p.lg-bajada", "Todavía no hay usuarios. Este usuario administra el camping: crea los usuarios de cada boca, carga productos y ve la caja."),
      campoLg("Nombre", "persona", nombre),
      campoLg("Usuario", "credencial", usuario),
      campoLg("Contraseña", "candado", clave, true),
      campoLg("Repetí la contraseña", "candado", repetir, true),
      error,
      boton);
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      error.ocultar();
      if (clave.value !== repetir.value) { error.mostrar("Las contraseñas no coinciden."); repetir.focus(); return; }
      P.ejecutar(boton, function () {
        return P.post("/primer-uso", { nombre: nombre.value, usuario: usuario.value, password: clave.value, recordar: true }).then(function (r) {
          P.sesion.guardar(r.token, true);
          P.aviso("¡Listo! Ya podés cargar bocas, cajas, productos y usuarios.", "ok");
          P.alIngresar(r);
        });
      }).catch(function (e) { error.mostrar(e.message); });
    });
    return form;
  }

  P.pantallaCambioClave = function (app, claveDeIngreso) {
    var actual = claveDeIngreso ? null : P.input({ tipo: "password", autocomplete: "current-password" });
    var nueva = P.input({ tipo: "password", autocomplete: "new-password" });
    var repetir = P.input({ tipo: "password", autocomplete: "new-password" });
    var boton = botonIngresar("Guardar mi contraseña");
    var error = cajaError();
    var form = h("form.lg-form", h("h1.lg-titulo.lg-titulo-chico", "Elegí tu contraseña"),
      h("p.lg-bajada", "Usá al menos 6 caracteres. Evitá tu usuario, secuencias y repeticiones."),
      actual ? campoLg("Contraseña temporal", "candado", actual, true) : null,
      campoLg("Nueva contraseña", "candado", nueva, true), campoLg("Repetí la nueva contraseña", "candado", repetir, true), error, boton);
    function cerrar() {
      P.post("/logout", {}, { sinRedireccion: true }).then(reingresar).catch(function (e) {
        if (e.status === 401) reingresar();
        else error.mostrar(e.message);
      });
    }
    function reingresar() {
      P.sesion.borrar();
      if (P.notificarCierreRemoto) P.notificarCierreRemoto();
      else location.reload();
    }
    var salir = P.btn("Cerrar sesión", { tipo: "texto", onclick: cerrar });
    var tarjeta = h("section.lg-tarjeta", form, salir);
    P.reemplazar(app, h("main.lg", h("div.lg-escenario", h("div.lg-interior.lg-interior-centrado", tarjeta))));
    (actual || nueva).focus();
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      error.ocultar();
      if (nueva.value !== repetir.value) { error.mostrar("Las contraseñas no coinciden."); repetir.focus(); return; }
      P.ejecutar(boton, function () {
        return P.post("/sesion/clave", { actual: claveDeIngreso || actual.value, nueva: nueva.value }).then(function (r) {
          if (P.modo === "remoto") {
            P.reemplazar(tarjeta, h("h1.lg-titulo.lg-titulo-chico", r.encolado ? "Cambio pendiente" : "Contraseña actualizada"),
              h("p.lg-bajada", r.encolado ? "Tu cambio quedó pendiente de sincronización con el camping. Cuando se aplique, ingresá con tu nueva contraseña." : "Volvé a ingresar a Mi AJB con tu nueva contraseña."),
              P.btn("Volver al ingreso", { tipo: "primario", onclick: reingresar }));
            return;
          }
          return P.get("/sesion").then(function (ses) { P.alIngresar(ses); });
        });
      }).catch(function (e) { error.mostrar(e.message); });
    });
  };

  // ------------------------------------------------------------------ elegir boca y caja
  P.elegirPuesto = function (boca_id, caja_id, extra) {
    return P.post("/sesion/puesto", Object.assign({ boca_id: boca_id, caja_id: caja_id || null }, extra || {}, P.equipo.datos())).then(function (r) {
      var sesion = Object.assign({}, r);
      delete sesion.relevo;
      P.estado.sesion = Object.assign({}, P.estado.sesion, sesion);
      P.equipo.recordarPuesto(r.puesto);
      return r;
    });
  };

  // El servidor indica si corresponde contar o si sólo cambia la persona que atiende.
  function tomarCaja(boca, caja, datos, entrar) {
    var quien = datos.ocupante || "Otro usuario";
    var contado = datos.contar === false ? null : P.dinero({ placeholder: "Contá el efectivo", autofocus: true });
    return new Promise(function (resolver) {
      var tomar = P.btn(datos.sin_arrastre ? "Cerrar y empezar en cero" : "Tomar la caja", { tipo: "primario", icono: "check", onclick: function () {
        var extra = { relevo: true };
        if (datos.turno_anterior_id != null) extra.turno_anterior_id = datos.turno_anterior_id;
        if (datos.sin_arrastre) extra.sin_arrastre = true;
        if (contado) {
          extra.efectivo_contado = P.leerImporte(contado);
          if (extra.efectivo_contado === null) return;
        }
        P.ejecutar(tomar, function () { return entrar(extra).then(function (r) { m.cerrar(r); }); }).catch(function (e) {
          if (e.codigo === "TURNO_CAMBIADO") m.cerrar();
        });
      } });
      if (contado) {
        contado.addEventListener("input", function () { contado.classList.remove("invalido"); });
        contado.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); tomar.click(); } });
      }
      var m = P.modal({
        titulo: "¿Tomar la caja que dejó " + quien + "?",
        subtitulo: boca + " · " + caja,
        modalFijo: true,
        alCerrar: function (r) { resolver(r || null); },
        contenido: h("div.columna",
          h("p", { style: { margin: 0 } }, "La caja está a nombre de " + quien + (datos.desde ? " desde el " + P.f.fechaHora(datos.desde) : "") + "."
            + (datos.ultima_actividad ? " Su última venta o movimiento fue el " + P.f.fechaHora(datos.ultima_actividad) + "." : " No registró ventas ni movimientos.")),
          datos.continua ? h("p", { style: { margin: 0 } }, "Al tomarla termina su turno y empieza el tuyo. Dejá el efectivo en la caja. El cierre definitivo incluirá las ventas de todos los turnos.") : null,
          h("p", { style: { margin: 0 } }, h("strong", "Tomala sólo si " + quien + " ya no la está usando.")),
          contado ? P.campo("Efectivo que hay en la caja", h("div.campo-con-prefijo.campo-grande", h("span", "$"), contado), { requerido: true,
            ayuda: datos.sin_arrastre ? "Contá y retirá todo el efectivo del turno anterior, incluido el cambio. Entregalo junto con el ticket. Después vas a poder declarar tu cambio inicial."
              : "Contá todos los billetes y monedas. Con eso queda cerrado el turno de " + quien + " y arrancás el tuyo con ese dinero." }) : null),
        acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), tomar],
      });
    });
  }

  // La caja la está usando otra persona en este momento: no se puede tomar. Se explica en una
  // ventana, y no en un aviso que se va solo, qué hace falta para poder tomarla.
  P.cajaEnUso = function (e) {
    var d = (e && e.datos) || {};
    var quien = d.ocupante || "Otra persona";
    var m = P.modal({
      titulo: quien + " está usando esta caja",
      contenido: h("div.columna",
        h("p", { style: { margin: 0 } }, "Registró una venta o un movimiento hace instantes" + (d.ultima_actividad ? " (a las " + P.f.hora(d.ultima_actividad) + ")" : "") + " y sigue con el sistema abierto. Por eso todavía no se puede tomar."),
        P.mensaje(h("div", h("strong", "Cómo seguir:"), h("ul", { style: { margin: "6px 0 0", paddingLeft: "18px" } },
          h("li", "Si ya terminó su turno, que cierre sesión en su pantalla (no hace falta que cierre la caja) y la tomás enseguida."),
          d.disponible_desde ? h("li", "Si ya se fue, vas a poder tomarla a partir de las " + P.f.hora(d.disponible_desde) + ".") : null,
          h("li", "Administración o Supervisión pueden tomarla en cualquier momento."))), "info")),
      acciones: [P.btn("Entendido", { tipo: "primario", icono: "check", onclick: function () { m.cerrar(); } })],
    });
  };

  // Entra a una caja. Devuelve null si la persona decide no tomar una caja ajena o si
  // todavía no puede tomarla porque está en uso.
  P.entrarACaja = function (bocaId, cajaId, nombres) {
    nombres = nombres || {};
    function enUso(e) {
      if (e.codigo !== "CAJA_EN_USO") throw e;
      P.cajaEnUso(e);
      return null;
    }
    return P.elegirPuesto(bocaId, cajaId).catch(function (e) {
      if (e.codigo === "CAJA_EN_USO") return enUso(e);
      if (e.codigo !== "CAJA_OCUPADA" || !(e.datos && e.datos.puede_relevar)) throw e;
      return tomarCaja(nombres.boca || "La boca", nombres.caja || "la caja", e.datos, function (extra) {
        return P.elegirPuesto(bocaId, cajaId, extra).catch(enUso);
      });
    });
  };

  P.pantallaPuesto = function (contenedor) {
    var ses = P.estado.sesion;
    var cajeroMiramar = (P.predioCodigo || ses.predio?.codigo) === "MIRAMAR" && ses.usuario?.rol === "CAJERO";
    var puestos = (ses.puestos || []).filter(function (p) { return P.puedeGestionarCajas() ? p.cajas.length : true; });
    contenedor.appendChild(h("div.pagina-cabecera", h("div",
      h("h1.titulo-pagina", P.puedeGestionarCajas() ? "Trabajar en una caja" : "¿Dónde trabajás hoy?"),
      h("p.subtitulo", P.puedeGestionarCajas() ? "Elegí la caja para operar." :
        (puestos.length > 1 ? "Tu rol es Usuario de boca y se mantiene al cambiar de boca. " : "") +
        (cajeroMiramar ? "Elegí tu boca y caja. Si quedó abierta, podés tomarla y seguir vendiendo sin contar ni retirar el efectivo."
          : "Elegí tu boca y caja. Si quien estaba antes no la cerró, podés tomarla igual: contás el efectivo y seguís.")))));
    if (P.puesto() && P.puesto().caja_id) {
      contenedor.appendChild(P.btn(cajeroMiramar ? "Terminar turno" : "Cerrar " + P.puesto().caja, { tipo: "primario", icono: "candado", onclick: function () { P.cerrarCaja(P.puesto().caja_id); } }));
      return;
    }
    if (!puestos.length) {
      contenedor.appendChild(h("div.hoja.hoja-cuerpo", P.mensaje("No tenés bocas asignadas. Pedile al administrador que te asigne una.", "aviso")));
      return;
    }
    contenedor.appendChild(h("div.puestos", puestos.map(function (p) {
      return h("div.hoja.puesto",
        h("div.fila", { style: { marginTop: 0 } }, h("span.medallon", { style: { width: "42px", height: "42px" } }, P.icono(p.es_almacen ? "stock" : "tienda")), h("h3", p.boca)),
        h("div.fila",
          p.cajas.length ? p.cajas.map(function (c) {
            // Una caja con el turno abierto de otra persona se puede tomar igual.
            var ajena = !!c.ocupante && Number(c.ocupante_id) !== Number(ses.usuario.id);
            var boton = P.btn(c.caja, { tipo: ajena ? "secundario" : "primario", icono: "caja", onclick: function (ev) {
              P.ejecutar(ev.currentTarget, function () {
                return P.entrarACaja(p.boca_id, c.caja_id, { boca: p.boca, caja: c.caja }).then(function (r) { if (r) P.despuesDePuesto(r.relevo); });
              });
            } });
            return ajena ? h("div.puesto-caja", boton,
              h("span.texto-3.chico", "Abierta a nombre de " + c.ocupante + (c.ocupada_desde ? " · desde el " + P.f.fechaHora(c.ocupada_desde) : ""))) : boton;
          }) : P.btn("Entrar (sin caja)", { tipo: "secundario", onclick: function (ev) {
            P.ejecutar(ev.currentTarget, function () { return P.elegirPuesto(p.boca_id, null).then(function () { P.ruta.ir(p.es_almacen ? "/compras" : "/solicitudes"); P.repintarMarco(); }); });
          } })));
    })));
  };

  P.despuesDePuesto = function (relevo) {
    P.repintarMarco();
    P.ruta.ir("/vender");
    if (relevo && P.relevoHecho) { P.relevoHecho(relevo); return; }
    setTimeout(function () { if (P.verificarApertura) P.verificarApertura(false); }, 300);
  };
})();
