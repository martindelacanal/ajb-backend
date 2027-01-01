/* Arranque y marco de la aplicación: menú del administrador, cabecera de caja, rutas y avisos. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;
  var app = document.getElementById("app");
  var limpiezas = [];
  var temporizadores = [];
  var pagina = null;
  var ultimoPermisoVisto = 0;
  var ultimoAvisoVisto = 0;
  var aperturaAvisada = null;
  var avisoAcceso = null;

  P.alSalir = function (fn) { limpiezas.push(fn); };
  P.intervalo = function (fn, ms) { var t = setInterval(fn, ms); limpiezas.push(function () { clearInterval(t); }); return t; };

  // ------------------------------------------------------------------ navegación
  var itemVehiculos = { ruta: "/vehiculos", texto: "Vehículos en el predio", icono: "qr" };

  function esSeguridad() {
    return P.estado.sesion?.usuario?.rol === "SEGURIDAD";
  }

  function itemsGestion() {
    var items = [
      { ruta: "/inicio", texto: "Inicio", icono: "inicio" },
      // Desde el sistema general «Vender» muestra las cajas sin registrar cobros (vender.js).
      { ruta: "/vender", texto: "Vender", icono: "vender" },
      { ruta: "/caja", texto: "Caja", icono: "caja", contador: "caja" },
      { ruta: "/compras", texto: "Compras", icono: "compras" },
      { ruta: "/gestion/solicitudes", texto: "Solicitudes", icono: "solicitud", contador: "solicitudes" },
      { ruta: "/gestion", texto: "Gestión", icono: "gestion" },
      P.puedeGestionarReservas() ? { ruta: "/recepcion", texto: "Reservas y estadías", icono: "usuarios" } : null,
      P.esAdmin() ? { ruta: "/contable", texto: "Contable", icono: "planilla" } : null,
      P.puedeGestionarReservas() ? itemVehiculos : null,
      P.esAdmin() ? { ruta: "/usuarios", texto: "Usuarios", icono: "usuarios" } : null,
      P.esAdmin() ? { ruta: "/estadisticas", texto: "Estadísticas", icono: "estadisticas" } : null,
      P.esAdmin() ? { ruta: "/sistema", texto: "Sistema", icono: "sistema" } : null,
    ];
    return items.filter(Boolean);
  }
  function itemsCajero() {
    var puesto = P.puesto() || {};
    var ses = P.estado.sesion;
    var almacen = (ses.puestos || []).some(function (p) { return p.es_almacen; });
    return [
      ses.usuario.gestionar_reservas ? { ruta: "/recepcion", texto: "Reservas y estadías", icono: "usuarios" } : null,
      puesto.caja_id ? { ruta: "/vender", texto: "Vender", icono: "vender" } : null,
      { ruta: "/solicitudes", texto: "Solicitudes", icono: "solicitud", contador: "solicitudes" },
      { ruta: "/stock", texto: "Stock", icono: "stock" },
      puesto.caja_id ? { ruta: "/mi-caja", texto: "Mi caja", icono: "caja" } : null,
      almacen ? { ruta: "/compras", texto: "Compras", icono: "compras" } : null,
    ].filter(Boolean);
  }

  function activo(ruta) {
    var actual = P.ruta.actual();
    if (actual === "/gestion/solicitudes") return ruta === actual;
    if (actual === "/mis-ventas" || actual === "/mi-caja") return ruta === (P.puedeGestionarCajas() ? "/caja" : "/mi-caja");
    return actual === ruta || actual.indexOf(ruta + "/") === 0 || (ruta === "/gestion" && /^\/(afiliados|productos)/.test(actual));
  }

  function chipConexion() {
    return h("span.conexion#conexion", h("i"), h("span", "…"));
  }
  function actualizarConexion() {
    var el = document.getElementById("conexion");
    if (!el) return;
    var c = P.estado.conexion;
    el.classList.remove("en-linea", "sin-linea");
    var texto;
    if (P.modo === "remoto") {
      var r = P.estado.remoto || {};
      el.classList.add(r.en_linea ? "en-linea" : "sin-linea");
      texto = r.escritor === "CENTRAL" ? "Camping sin instalar" : r.en_linea ? "Camping conectado" : "Camping sin conexión";
    } else if (!c || !c.vinculado) { texto = "Red local"; }
    else {
      el.classList.add(c.en_linea ? "en-linea" : "sin-linea");
      texto = c.en_linea ? "Sincronizado" : "Sin conexión con Mi AJB";
    }
    el.lastChild.textContent = texto;
    el.title = P.modo === "remoto" ? "Último contacto del camping: " + P.f.relativo((P.estado.remoto || {}).ultima_conexion)
      : c && c.vinculado ? (c.en_linea ? "Conectado con Mi AJB" : "Las operaciones se guardan en el camping y se suben al restablecerse la comunicación con Mi AJB.") : "Sin vincular al sistema general";
  }

  function menuUsuario(boton) {
    var ses = P.estado.sesion;
    var items = [];
    if (P.modo === "local") {
      if (!esSeguridad() && !(P.puesto() && P.puesto().caja_id)) items.push({ texto: P.puedeGestionarCajas() ? "Trabajar en una caja" : "Elegir boca o caja", icono: "caja", accion: function () { P.ruta.ir("/puesto"); } });
      if (P.puesto() && P.puesto().caja_id) items.push({ texto: ses.predio?.codigo === "MIRAMAR" && !P.puedeGestionarCajas() ? "Terminar turno" : "Cerrar mi caja", icono: "candado", accion: function () { P.cerrarCaja(P.puesto().caja_id); } });
      if (P.puesto() && P.puesto().caja_id) items.push({ texto: "Saldo de apertura", icono: "efectivo", accion: function () { P.verificarApertura(true); } });
      if (P.puesto() && P.puesto().caja_id) items.push({ texto: "Cargar dinero recibido", icono: "mas", accion: function () { P.cargarDineroRecibido(); } });
      if (!ses.usuario.es_admin_general) items.push({ texto: "Cambiar mi contraseña", icono: "candado", accion: cambiarClave });
      items.push("-");
      items.push({ texto: "Cerrar sesión", icono: "salir", accion: salir });
    } else {
      items.push({ texto: "Actualizar datos", icono: "refrescar", accion: function () { P.ruta.ir(P.ruta.actual()); } });
    }
    P.menuFlotante(boton, items);
  }

  function cambiarClave() {
    var actual = P.inputClave({ autocomplete: "current-password" });
    var nueva = P.inputClave();
    var repetir = P.inputClave();
    var m = P.modal({
      titulo: "Cambiar mi contraseña",
      contenido: h("div.columna", P.campo("Contraseña actual", actual), P.campo("Contraseña nueva", nueva, { ayuda: "Al menos 6 caracteres. Evitá tu usuario, secuencias y repeticiones." }), P.campo("Repetí la nueva", repetir)),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar", { tipo: "primario", onclick: function (ev) {
        if (nueva.input.value !== repetir.input.value) { P.aviso("Las contraseñas nuevas no coinciden", "error"); return; }
        P.ejecutar(ev.currentTarget, function () {
          return P.post("/sesion/clave", { actual: actual.input.value, nueva: nueva.input.value }).then(function (r) { P.aviso(r.mensaje, "ok"); m.cerrar(); });
        });
      } })],
    });
  }

  P.salir = function () { salir(); };
  function salir() {
    P.post("/logout", {}, { sinRedireccion: true }).then(function (r) {
      P.sesion.borrar();
      P.estado.sesion = null;
      if (typeof P.notificarCierreRemoto === "function") P.notificarCierreRemoto();
      location.hash = "";
      // Salir no cierra la caja: el turno queda abierto y se retoma al volver a ingresar.
      var abierto = r && r.turno_abierto;
      if (abierto) {
        P.aviso("Tu caja (" + [abierto.boca, abierto.caja].filter(Boolean).join(" · ") + ") sigue abierta a tu nombre. Cuando vuelvas a ingresar seguís en el mismo turno.", "info", 10000);
      }
      iniciar();
    }).catch(function (e) { if (e.status === 401) P.sesionVencida(); else P.error(e); });
  }

  function botonUsuario(oscuro) {
    var ses = P.estado.sesion;
    var rol = P.nombreRol(ses.usuario);
    var b = h("button.usuario-boton", { type: "button", "aria-haspopup": "menu", "aria-label": "Menú de " + ses.usuario.nombre + " · " + rol },
      h("span.avatar", P.iniciales(ses.usuario.nombre)),
      h("span.usuario-nombre", ses.usuario.nombre.replace(" (sistema general)", ""), h("small", rol)));
    b.addEventListener("click", function () { menuUsuario(b); });
    return b;
  }

  function campana() {
    var b = h("button.btn.btn-texto.btn-icono.campana#campana", { type: "button", "aria-label": "Avisos" }, P.icono("campana"));
    b.addEventListener("click", function () { panelAvisos(b); });
    return b;
  }

  function ticketDelPedido(p) {
    return (p.numero_ticket || p.referencia_id) + (p.boca ? " (" + p.boca + ")" : "");
  }

  function panelAvisos(ancla) {
    var a = P.estado.avisos || {};
    var items = [];
    if (P.puedeGestionarReservas() && P.estado.estadiasVencidas) items.push({
      texto: P.textoEstadiasVencidas(), icono: "reloj", accion: function () { P.ruta.ir("/recepcion?ocupacion=VENCIDA"); }
    });
    if (P.puedeGestionarReservas() && P.estado.adicionalesPendientes) items.push({
      texto: P.textoAdicionalesPendientes(), icono: "tag", accion: function () { P.ruta.ir("/recepcion/adicionales/pendientes"); }
    });
    (a.recientes || a.notificaciones || []).slice(0, 10).forEach(function (n) {
      items.push({ texto: h("span.aviso-resumen" + (!n.leido && !n.resuelto_fecha ? ".aviso-no-leido" : ""),
        h("strong", n.titulo), h("span.chico.texto-3", P.f.fechaHora(n.fecha) + " · " + (n.resuelto_fecha ? "Resuelta" : n.leido ? "Leída" : "Sin leer"))),
        icono: n.leido || n.resuelto_fecha ? "check" : "alerta", accion: function () { verNotificacion(n); } });
    });
    if (items.length) items.push("-");
    (a.permisos || []).forEach(function (p) {
      var texto = p.tipo === "ANULAR_VENTA" ? p.usuario_nombre + " pide anular la venta N° " + (p.numero_ticket || p.referencia_id) : p.usuario_nombre + " pide autorización";
      items.push({ texto: texto + " (" + (p.boca || "") + ")", icono: "llave", accion: function () { P.resolverPermiso(p); } });
    });
    (a.aperturas || []).forEach(function (x) {
      items.push({ texto: x.boca + " · " + x.caja + ": el saldo de apertura no coincide", icono: "alerta", accion: function () { P.ruta.ir("/caja"); } });
    });
    if (a.cierres_temporales) items.push({ texto: P.f.cuantos(a.cierres_temporales, "cierre de caja anterior", "cierres de caja anteriores") + " por completar", icono: "caja", accion: function () { P.ruta.ir("/caja"); } });
    if (a.conteos_diferencia) items.push({ texto: a.conteos_diferencia + (a.conteos_diferencia === 1 ? " conteo de stock tiene" : " conteos de stock tienen") + " diferencias para revisar", icono: "stock", accion: function () { P.ruta.ir("/gestion/conteos?estado=CON_DIFERENCIAS"); } });
    if (a.solicitudes_despachar) items.push({ texto: P.f.cuantos(a.solicitudes_despachar, "solicitud", "solicitudes") + " para despachar", icono: "despachar", accion: function () { P.irASolicitudes("despachar"); } });
    if (a.solicitudes_recibir) items.push({ texto: P.f.cuantos(a.solicitudes_recibir, "solicitud", "solicitudes") + " para recibir", icono: "recibir", accion: function () { P.irASolicitudes("recibir"); } });
    if (a.vencimientos) items.push({ texto: P.f.cuantos(a.vencimientos, "producto vencido", "productos vencidos") + " o por vencer", icono: "reloj", accion: function () { P.cache["tabla:productos"] = { filtros: { vencimiento: "aviso" } }; P.ruta.ir("/gestion/productos"); } });
    if (a.stock_negativo) items.push({ texto: P.f.cuantos(a.stock_negativo, "producto", "productos") + " con stock negativo en alguna boca", icono: "alerta", accion: function () { P.cache["tabla:stock"] = { filtros: { estado: "negativo" } }; P.ruta.ir("/gestion/stock"); } });
    (a.mis_permisos || []).filter(function (p) { return p.tipo === "ANULAR_VENTA"; }).forEach(function (p) {
      items.push({ texto: p.estado === "PENDIENTE" ? "Esperando que autoricen anular la venta N° " + ticketDelPedido(p)
        : p.estado === "RECHAZADO" ? "No autorizaron anular la venta N° " + ticketDelPedido(p) : "Venta N° " + ticketDelPedido(p) + " anulada",
      icono: p.estado === "PENDIENTE" ? "reloj" : p.estado === "RECHAZADO" ? "alerta" : "check", accion: function () { P.verVenta(p.referencia_id); } });
    });
    if (items[items.length - 1] === "-") items.pop();
    if (!items.length) items.push({ texto: "Todavía no hay notificaciones", icono: "check", accion: function () {} });
    items.push({ texto: "Ver historial de notificaciones", icono: "lista", accion: function () { P.ruta.ir("/notificaciones"); } });
    P.menuFlotante(ancla, items);
    var menu = document.querySelector(".menu-flotante");
    if (menu) {
      menu.classList.add("menu-avisos");
      menu.lastElementChild.classList.add("menu-avisos-historial");
      menu.setAttribute("aria-label", "Notificaciones recientes y avisos pendientes");
      var r = ancla.getBoundingClientRect();
      menu.style.left = Math.max(12, Math.min(window.innerWidth - menu.offsetWidth - 12, r.right - menu.offsetWidth)) + "px";
      menu.style.top = (Math.max(12, Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 12)) + window.scrollY) + "px";
      var primero = menu.querySelector("button");
      if (primero) primero.focus();
    }
  }

  function verNotificacion(n, alLeer) {
    var d = n.detalle || {};
    var m = P.modal({
      titulo: n.titulo, subtitulo: P.f.fechaHora(n.fecha) + " · Hora de Argentina",
      contenido: h("div.columna", h("p", n.mensaje),
        d.intentos_recientes && d.intentos_recientes.length ? h("div.columna",
          h("strong", "Intentos registrados"),
          d.intentos_recientes.map(function (x) {
            return h("p.chico", P.f.fechaHora(x.fecha) + " · " + (x.boca || "Sin boca registrada") + (x.caja ? " · " + x.caja : "") + " · IP " + (x.ip || "sin datos"));
          })) : null,
        d.origen_puesto ? h("p.texto-3.chico", d.origen_puesto + (d.puesto_registrado_en ? ": " + P.f.fechaHora(d.puesto_registrado_en) : "") + ". Esta referencia identifica el último puesto usado; no confirma quién intentó ingresar.") : null,
        d.agente ? h("p.texto-3.chico", "Navegador: " + d.agente) : null),
      acciones: [
        P.btn("Cerrar", { onclick: function () { m.cerrar(); } }),
        (n.tipo === "CIERRE_CAJA" || n.tipo === "CIERRE_TEMPORAL") && d.cierre_id && P.puedeGestionarCajas() ? P.btn("Ver el cierre", { tipo: "secundario", icono: "caja", onclick: function () {
          m.cerrar();
          // Si se corrige desde acá, la pantalla de cajas que quedó atrás tiene que mostrar lo nuevo.
          P.verCierre(d.cierre_id, function () { if (/^\/(caja|inicio)(?:\/|$)/.test(P.ruta.actual())) navegar(); });
        } }) : null,
        n.tipo === "CONTEO_DIFERENCIA" && d.conteo_id && P.puedeGestionarCajas() ? P.btn("Revisar el conteo", { tipo: "primario", icono: "stock", onclick: function () { m.cerrar(); P.verConteo(d.conteo_id); } }) : null,
        !n.leido ? P.btn("Marcar como leída", { tipo: "primario", onclick: function (ev) {
          P.ejecutar(ev.currentTarget, function () {
            return P.post("/avisos/" + n.id + "/leer", {}).then(function (r) {
              m.cerrar();
              if (!r.encolado) {
                consultarAvisos();
                if (alLeer) alLeer();
              }
            });
          });
        } }) : null,
      ],
    });
  }
  P.verNotificacion = verNotificacion;

  P.resolverPermiso = function (p) {
    var esAnulacion = p.tipo === "ANULAR_VENTA";
    var tipos = { SOLICITUD_PRODUCTO: "pedir productos", ANULAR_VENTA: "anular una venta", VER_VENTAS_CAJA: "ver todas las ventas de su caja" };
    var m = P.modal({
      titulo: esAnulacion ? "Anulación de la venta N° " + (p.numero_ticket || p.referencia_id) : "Autorización pedida",
      subtitulo: p.usuario_nombre + (p.boca ? " · " + p.boca : "") + (p.caja ? " · " + p.caja : ""),
      contenido: h("div.columna", esAnulacion ? h("p", "Al confirmar, se anula el ticket y se registran las devoluciones.") : h("p", { style: { margin: 0 } }, "Pide permiso para ", h("strong", tipos[p.tipo] || p.tipo), "."), p.detalle ? P.mensaje(p.detalle) : null,
        h("p.texto-3.chico", "Pedido " + P.f.relativo(p.fecha_solicitud) + ".")),
      acciones: [
        P.btn("Rechazar", { tipo: "peligro", onclick: function (ev) { resolver(ev.currentTarget, false); } }),
        P.btn(esAnulacion ? "Confirmar anulación" : "Aprobar", { tipo: "ok", icono: "check", onclick: function (ev) { resolver(ev.currentTarget, true); } }),
      ],
    });
    function resolver(b, aprobar) {
      P.ejecutar(b, function () {
        return P.post("/permisos/" + p.id + "/resolver", { aprobar: aprobar }).then(function (r) {
          if (!r.encolado) P.aviso(r.mensaje + (r.devolver_efectivo ? ". Corresponde devolver " + P.f.pesos(r.devolver_efectivo) + " en efectivo." : ""), "ok");
          m.cerrar();
          consultarAvisos();
        });
      });
    }
  };

  function contadorNav(clave) {
    var a = P.estado.avisos || {};
    if (clave === "inicio") return (a.permisos || []).length + (a.aperturas || []).length + (a.cierres_temporales || 0);
    if (clave === "caja") return a.cierres_temporales || 0;
    if (clave === "solicitudes") return (a.solicitudes_despachar || 0) + (a.solicitudes_recibir || 0);
    return 0;
  }

  function pintarContadores() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-contador]"), function (el) {
      var n = contadorNav(el.getAttribute("data-contador"));
      el.textContent = n > 99 ? "99+" : String(n);
      el.hidden = !n;
    });
    var c = document.getElementById("campana");
    if (c) {
      var viejo = c.querySelector(".campana-numero");
      if (viejo) viejo.remove();
      var a = P.estado.avisos || {};
      var total = (typeof a.notificaciones_no_leidas === "number" ? a.notificaciones_no_leidas : (a.notificaciones || []).length) + (a.permisos || []).length + (a.aperturas || []).length + (a.solicitudes_despachar || 0) + (a.solicitudes_recibir || 0);
      if (P.puedeGestionarReservas()) total += (P.estado.estadiasVencidas || 0) + (P.estado.adicionalesPendientes || 0);
      if (total) c.appendChild(h("span.campana-numero", total > 99 ? "99+" : String(total)));
    }
  }
  P.textoEstadiasVencidas = function () {
    var n = P.estado.estadiasVencidas;
    return n === 1 ? "1 estadía vencida sin salida" : n + " estadías vencidas sin salida";
  };
  P.textoAdicionalesPendientes = function (cantidad) {
    var n = cantidad === undefined ? P.estado.adicionalesPendientes : Number(cantidad);
    return n === 1 ? "1 artículo alquilado vencido o sin pagar" : n + " artículos alquilados vencidos o sin pagar";
  };
  // Un valor undefined conserva el último conocido (cada pantalla actualiza lo que consultó).
  P.actualizarEstadiasVencidas = function (cantidad, adicionales) {
    if (!P.puedeGestionarReservas()) return;
    if (cantidad !== undefined) P.estado.estadiasVencidas = Number(cantidad) || 0;
    if (adicionales !== undefined) P.estado.adicionalesPendientes = Number(adicionales) || 0;
    pintarContadores();
    var zona = document.getElementById("inicio-estadias-vencidas");
    if (zona) {
      zona.hidden = !P.estado.estadiasVencidas;
      zona.querySelector("strong").textContent = P.textoEstadiasVencidas();
    }
    var zonaArticulos = document.getElementById("inicio-adicionales-pendientes");
    if (zonaArticulos) {
      zonaArticulos.hidden = !P.estado.adicionalesPendientes;
      zonaArticulos.querySelector("strong").textContent = P.textoAdicionalesPendientes();
    }
  };
  function consultarEstadiasVencidas() {
    var sesion = P.estado.sesion;
    if (!P.puedeGestionarReservas()) return;
    return P.get("/recepcion/vencidas", { sinRedireccion: true }).then(function (r) {
      if (sesion === P.estado.sesion) P.actualizarEstadiasVencidas(r.cantidad, r.adicionales || 0);
    }).catch(function () {});
  }

  // Quien pidió anular una venta se entera de la respuesta donde esté, sin ir a buscarla.
  var CLAVE_PEDIDOS = "predio.anulaciones-pedidas";
  function avisarAnulaciones(permisos) {
    var esperaba = [], espera = [];
    try { esperaba = JSON.parse(sessionStorage.getItem(CLAVE_PEDIDOS) || "[]"); } catch (e) { /* sin almacenamiento */ }
    (permisos || []).forEach(function (p) {
      if (p.tipo !== "ANULAR_VENTA") return;
      if (p.estado === "PENDIENTE") { espera.push(p.id); return; }
      if (esperaba.indexOf(p.id) < 0) return;
      if (p.estado === "RECHAZADO") { P.aviso("No autorizaron anular la venta N° " + ticketDelPedido(p) + ": sigue cobrada.", "error", 15000); return; }
      P.aviso("Venta N° " + ticketDelPedido(p) + " anulada." + (Number(p.devolver_efectivo) > 0 ? " Devolvé " + P.f.pesos(p.devolver_efectivo) + " en efectivo." : ""),
        "ok", 25000, { texto: "Ver la venta", onclick: function () { P.verVenta(p.referencia_id); } });
    });
    try { sessionStorage.setItem(CLAVE_PEDIDOS, JSON.stringify(espera)); } catch (e) { /* sin almacenamiento */ }
  }

  function permisosDelMenu(u) {
    return JSON.stringify([u.rol, !!Number(u.gestionar_reservas), !!Number(u.puede_anular_ticket), !!Number(u.puede_enviar_mercaderia),
      (u.bocas || []).map(Number).sort(function (a, b) { return a - b; })]);
  }

  // Repintar el marco reemplaza la página. No interrumpir ventas, formularios ni ventanas abiertas.
  function puedeRenovarMenu() {
    return ["/inicio", "/puesto", "/solicitudes", "/gestion/solicitudes", "/compras", "/stock", "/gestion/productos", "/usuarios"].indexOf(P.ruta.actual()) >= 0 &&
      !P.hayVentana() && !P.hayTrabajoEnCurso() && !P.continuidad.aplicandoCampos();
  }

  function renovarMenu(sesion) {
    return P.get("/sesion", { sinRedireccion: true }).then(function (actual) {
      if (P.estado.sesion !== sesion || actual.usuario.id !== sesion.usuario.id || !puedeRenovarMenu() ||
          permisosDelMenu(actual.usuario) === permisosDelMenu(sesion.usuario)) return;
      P.alIngresar(actual, null, { conservarPuesto: true });
      P.aviso("Se actualizaron tus permisos. Tu rol es " + P.nombreRol(actual.usuario) + ".", "ok", 8000);
    });
  }

  function consultarAvisos() {
    if (!P.estado.sesion) return;
    var sesion = P.estado.sesion;
    var turnoAlConsultar = P.puesto() && P.puesto().turno_id;
    return P.get("/avisos", { sinRedireccion: true }).then(function (a) {
      if (P.estado.sesion !== sesion || (a.acceso && a.acceso.id !== sesion.usuario.id)) return;
      if (turnoAlConsultar && P.puesto() && P.puesto().turno_id === turnoAlConsultar && a.turno_id === null) {
        P.estado.sesion.puesto = null;
        P.repintarMarco();
        P.ruta.ir(P.puedeGestionarCajas() ? "/caja" : "/puesto");
        P.aviso("Tu sesión dejó de operar en esta caja: el turno se cerró o la tomó otra persona.", "info", 9000);
      }
      var antes = P.estado.avisos;
      P.estado.avisos = a;
      pintarContadores();
      avisarAnulaciones(a.mis_permisos);
      if (a.notificaciones && a.notificaciones.length) {
        var aviso = a.notificaciones[0];
        if (aviso.id > ultimoAvisoVisto) {
          P.aviso(aviso.titulo + ". Tocá la campana para ver el detalle.", "cola", 10000);
          ultimoAvisoVisto = aviso.id;
        }
      }
      if (a.permisos && a.permisos.length) {
        var max = Math.max.apply(null, a.permisos.map(function (p) { return p.id; }));
        if (antes && max > ultimoPermisoVisto) {
          var p = a.permisos.filter(function (x) { return x.id === max; })[0];
          var accion = p.tipo === "ANULAR_VENTA" ? " pide anular la venta N° " + ticketDelPedido(p) : " pide autorización";
          P.aviso(p.usuario_nombre + accion + ". Tocá la campana para responder.", "cola", 8000);
        }
        ultimoPermisoVisto = Math.max(ultimoPermisoVisto, max);
      }
      var saldo = document.getElementById("saldo-apertura");
      if (saldo && P.puesto() && turnoAlConsultar === P.puesto().turno_id) {
        saldo.textContent = a.apertura ? "Apertura " + P.f.pesos(a.apertura.importe) : "Saldo de apertura";
      }
      if (!P.esAdmin() && a.apertura && a.apertura.verificacion === "PENDIENTE" && P.puesto() && P.puesto().caja_id) {
        var clave = a.apertura.id + ":" + a.apertura.importe;
        if (clave !== aperturaAvisada && !P.hayVentana() && P.verificarApertura) {
          aperturaAvisada = clave;
          P.aviso("El administrador cargó el saldo de apertura: contá el cambio y confirmalo.", "info", 8000);
          P.verificarApertura(false);
        }
      }
      if (P.alAvisos) P.alAvisos(a);
      // Procesar siempre los avisos aunque la consulta de sesión tarde o falle.
      if (P.modo === "local" && a.acceso && permisosDelMenu(a.acceso) !== permisosDelMenu(sesion.usuario)) {
        if (puedeRenovarMenu()) return renovarMenu(sesion);
        if (avisoAcceso !== sesion) {
          avisoAcceso = sesion;
          P.aviso("Cambiaron tus permisos. Cuando termines, abrí Solicitudes o volvé a ingresar para ver el menú actualizado.", "info", 10000);
        }
      } else avisoAcceso = null;
    }).catch(function () {});
  }
  P.consultarAvisos = consultarAvisos;

  function consultarConexion() {
    if (P.modo === "remoto") {
      if (esSeguridad()) return;
      return P.get("/estado-remoto", { sinRedireccion: true }).then(function (r) { P.estado.remoto = r; actualizarConexion(); pintarBandaRemota(); }).catch(function () {});
    }
    return P.get("/estado-publico", { sinRedireccion: true }).then(function (r) {
      P.estado.conexion = r;
      actualizarConexion();
      P.continuidad.comprobar(r);
    }).catch(function () {
      P.estado.conexion = null;
      var el = document.getElementById("conexion");
      if (el) { el.classList.remove("en-linea"); el.classList.add("sin-linea"); el.lastChild.textContent = "Sin servidor"; }
    });
  }

  function pintarBandaRemota() {
    var banda = document.getElementById("banda-remota");
    if (!banda) return;
    var r = P.estado.remoto || {};
    var estado = r.escritor === "CENTRAL"
      ? "Todavía no hay notebook instalada en el camping: los cambios se guardan directo en el sistema general."
      : r.en_linea ? "El camping está conectado: los cambios se aplican allá en segundos."
        : "El camping está sin conexión (último contacto " + P.f.relativo(r.ultima_conexion) + "). Lo que ves es lo último que subió; los cambios quedan en cola.";
    P.reemplazar(banda, P.icono("nube"), h("span", h("strong", "Vista remota de " + (r.nombre || "el predio") + ". "), estado),
      r.cambios_en_cola ? h("span.chip.chip-accion", P.f.cuantos(r.cambios_en_cola, "cambio", "cambios") + " en cola") : null);
  }

  // ------------------------------------------------------------------ marco
  function marco() {
    var ses = P.estado.sesion;
    var seguridad = esSeguridad();
    var items = seguridad ? [itemVehiculos] : P.puedeGestionarCajas() ? itemsGestion() : itemsCajero();
    var riel = h("nav.riel#riel", { "aria-label": "Menú principal" },
      h("a.riel-marca", { href: "#/" }, h("img", { src: "img/logo-blanco-isotipo.png", alt: "" }), h("span", h("strong", ses.predio.nombre || "Predio"), h("span", "Sistema del predio · AJB"))),
      h("div.nav", items.map(function (it) {
        var clave = it.ruta === "/inicio" ? "inicio" : it.contador;
        var contador = clave ? h("span.nav-contador", { "data-contador": clave, hidden: true }) : null;
        return h("a.nav-item", { href: "#" + it.ruta, "data-ruta": it.ruta, onclick: function () { cerrarMenu(); } }, P.icono(it.icono), it.texto, contador);
      })),
      h("div.riel-pie", P.modo === "remoto" ? "Abierto desde Mi AJB" : [
        h("div", h("strong", P.nombreRol(ses.usuario) + " · Cuenta " + ses.usuario.id)), "Funciona en la red del camping"]));
    // En el celular el menú es un cajón: se cierra tocando afuera, arrastrándolo a la izquierda o con Escape.
    var veloMenu = h("div.riel-velo", { "aria-hidden": "true", onclick: function () { cerrarMenu(); } });
    function abrirMenu() { riel.classList.add("abierto"); veloMenu.classList.add("abierto"); botonMenu.setAttribute("aria-expanded", "true"); }
    function cerrarMenu() {
      riel.classList.remove("abierto");
      veloMenu.classList.remove("abierto");
      riel.style.transform = "";
      veloMenu.style.opacity = "";
      botonMenu.setAttribute("aria-expanded", "false");
    }
    var toque = null;
    riel.addEventListener("touchstart", function (ev) {
      if (!riel.classList.contains("abierto") || ev.touches.length !== 1) return;
      toque = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, dx: 0, horizontal: null };
    }, { passive: true });
    riel.addEventListener("touchmove", function (ev) {
      if (!toque) return;
      var dx = ev.touches[0].clientX - toque.x;
      var dy = ev.touches[0].clientY - toque.y;
      if (toque.horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        toque.horizontal = Math.abs(dx) > Math.abs(dy);
        if (toque.horizontal) riel.classList.add("arrastrando");
      }
      if (!toque.horizontal) return;
      toque.dx = Math.min(0, dx);
      riel.style.transform = "translateX(" + toque.dx + "px)";
      veloMenu.style.opacity = String(Math.max(0, 1 + toque.dx / (riel.offsetWidth || 280)));
    }, { passive: true });
    function soltar() {
      if (!toque) return;
      var dx = toque.dx;
      toque = null;
      riel.classList.remove("arrastrando");
      if (dx < -60) cerrarMenu();
      else { riel.style.transform = ""; veloMenu.style.opacity = ""; }
    }
    riel.addEventListener("touchend", soltar);
    riel.addEventListener("touchcancel", soltar);
    var botonMenu = P.btn("", { tipo: "texto", icono: "menu", etiqueta: "Menú", onclick: function () {
      if (riel.classList.contains("abierto")) cerrarMenu(); else abrirMenu();
    } });
    botonMenu.classList.add("barra-menu");
    botonMenu.setAttribute("aria-controls", "riel");
    botonMenu.setAttribute("aria-expanded", "false");
    P.abrirMenu = abrirMenu;
    P.cerrarMenu = cerrarMenu;
    var puesto = P.puesto();
    var etiquetaPuesto = puesto && [puesto.boca, puesto.caja].filter(Boolean).join(" · ");
    pagina = h("div#pagina");
    return h("div.estructura", riel, veloMenu, h("div.contenido",
      P.modo === "remoto" && !seguridad ? h("div.remoto#banda-remota") : null,
      h("header.barra", botonMenu,
        etiquetaPuesto ? h("span.puesto-chip", { title: "Boca de trabajo · " + etiquetaPuesto }, P.icono("caja"), h("span", h("small", "Boca · "), etiquetaPuesto)) : null,
        puesto && puesto.caja_id && P.modo === "local" ? h("button.apertura-barra#saldo-apertura", {
          type: "button", title: "Ver saldo de apertura", onclick: function () { P.verificarApertura(true); }
        }, "Saldo de apertura") : null,
        h("div.espacio"), seguridad && P.modo === "remoto" ? null : chipConexion(), seguridad ? null : campana(), botonUsuario()),
      pagina));
  }

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && P.cerrarMenu && document.querySelector(".riel.abierto") && !P.hayVentana()) P.cerrarMenu();
  });

  P.repintarMarco = function () {
    var ses = P.estado.sesion;
    if (!ses) return;
    P.reemplazar(app, marco());
    actualizarConexion();
    pintarContadores();
    if (P.modo === "remoto") pintarBandaRemota();
  };

  // ------------------------------------------------------------------ rutas
  function marcarActivo() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-ruta]"), function (el) {
      if (activo(el.getAttribute("data-ruta"))) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
    });
  }

  function navegar() {
    if (!P.estado.sesion || P.estado.sesion.usuario.debe_cambiar_clave) return;
    limpiezas.splice(0).forEach(function (fn) { try { fn(); } catch (e) { /* nada */ } });
    var ruta = P.ruta.actual();
    if (esSeguridad() && ruta !== "/vehiculos") {
      P.ruta.ir("/vehiculos");
      return;
    }
    // Un acceso directo o una pestaña que cambió de rol puede tener la ruta anterior.
    if (ruta === "/solicitudes" || ruta === "/gestion/solicitudes") {
      var solicitudes = P.puedeGestionarCajas() ? "/gestion/solicitudes" : "/solicitudes";
      if (ruta !== solicitudes) { location.replace("#" + solicitudes); return; }
    }
    if (ruta === "/vehiculos" && !esSeguridad() && !(P.puedeGestionarCajas() && P.puedeGestionarReservas())) {
      P.ruta.ir("/");
      return;
    }
    if (ruta === "/" || ruta === "") {
      P.ruta.ir(P.puedeGestionarCajas() ? "/inicio" : (P.puesto() && P.puesto().caja_id ? "/vender" : P.puesto() ? "/solicitudes" : "/puesto"));
      return;
    }
    var encontrada = null;
    var params = null;
    for (var i = 0; i < P.rutas.length; i++) {
      var m = P.rutas[i].patron.exec(ruta);
      if (m) { encontrada = P.rutas[i]; params = m.slice(1); break; }
    }
    if (!pagina || !document.body.contains(pagina)) P.repintarMarco();
    var nueva = h("div.pagina");
    P.reemplazar(pagina, nueva);
    P.continuidad.entrar(nueva);
    marcarActivo();
    window.scrollTo(0, 0);
    if (!encontrada) {
      nueva.appendChild(P.vacio("info", "No encontramos esa pantalla", "", P.btn("Ir al inicio", { tipo: "primario", onclick: function () { P.ruta.ir("/"); } })));
      P.continuidad.montada();
      return;
    }
    if (encontrada.admin && !P.esAdmin() || encontrada.cajas && !P.puedeGestionarCajas() ||
        /^\/recepcion(?:\/|$)/.test(ruta) && !P.puedeGestionarReservas()) {
      nueva.appendChild(P.vacio("candado", "Tu cuenta no tiene permiso para esta sección", ""));
      P.continuidad.montada();
      return;
    }
    if (encontrada.local && P.modo !== "local") {
      nueva.appendChild(P.vacio("info", "Esta pantalla se usa en las PCs del camping", "Desde el sistema general podés ver las ventas en Estadísticas o en Caja."));
      P.continuidad.montada();
      return;
    }
    if (encontrada.titulo) document.title = encontrada.titulo + " · " + ((P.estado.sesion.predio || {}).nombre || "Predio");
    try {
      var r = encontrada.pantalla(nueva, params, P.ruta.query());
      if (r && r.catch) r.catch(function (e) { P.reemplazar(nueva, P.mensaje(e.message, "error")); });
    } catch (e) {
      P.reemplazar(nueva, P.mensaje("No se pudo mostrar la pantalla: " + e.message, "error"));
      if (window.console) console.error(e);
    } finally {
      P.continuidad.montada(r);
    }
  }
  window.addEventListener("hashchange", navegar);
  P.ruta.registrar(/^\/puesto$/, function (c) { P.pantallaPuesto(c); }, { titulo: "Elegir caja", local: true });

  // ------------------------------------------------------------------ sesión
  P.sesionVencida = function (mensaje) {
    if (!P.estado.sesion) return;
    P.sesion.borrar();
    P.estado.sesion = null;
    if (P.modo === "remoto") {
      P.reemplazar(app, h("div.pagina", P.vacio("candado", "La sesión remota terminó", mensaje || "Volvé a abrir el predio desde Mi AJB > Predios.")));
      return;
    }
    P.aviso(mensaje || "Tu sesión terminó. Volvé a ingresar.", "error");
    iniciar();
  };

  P.alIngresar = function (r, claveDeIngreso, opciones) {
    P.olvidarOpciones();
    avisoAcceso = null;
    P.estado.avisos = null;
    P.estado.estadiasVencidas = 0;
    P.estado.adicionalesPendientes = 0;
    ultimoAvisoVisto = 0;
    P.estado.sesion = r;
    if (r.usuario.debe_cambiar_clave) {
      temporizadores.forEach(clearInterval);
      temporizadores = [];
      P.pantallaCambioClave(app, claveDeIngreso);
      P.continuidad.entrar(app);
      P.continuidad.montada();
      return;
    }
    P.equipo.recordarPuesto(r.puesto);
    var ses = r;
    if (ses.usuario.rol === "CAJERO" && !ses.puesto) {
      var puestos = ses.puestos || [];
      if (!opciones?.conservarPuesto && puestos.length === 1 && puestos[0].cajas.length <= 1) {
        return P.elegirPuesto(puestos[0].boca_id, puestos[0].cajas[0] ? puestos[0].cajas[0].caja_id : null).then(function () {
          arrancarMarco();
          if (P.puesto().caja_id) { P.ruta.ir("/vender"); setTimeout(function () { P.verificarApertura(false); }, 400); }
          else P.ruta.ir("/solicitudes");
        }).catch(function (e) {
          // Si otra persona tiene abierta la única caja, la pantalla de puestos ofrece tomarla
          // (o explica por qué todavía no se puede, si la está usando en este momento).
          if (!(e.codigo === "CAJA_EN_USO" || (e.codigo === "CAJA_OCUPADA" && e.datos && e.datos.puede_relevar))) P.error(e);
          arrancarMarco();
          P.ruta.ir("/puesto");
        });
      }
      arrancarMarco();
      P.ruta.ir("/puesto");
      return;
    }
    arrancarMarco();
    if (esSeguridad() && P.ruta.actual() !== "/vehiculos") P.ruta.ir("/vehiculos");
    else if (!location.hash || location.hash === "#" || location.hash === "#/") P.ruta.ir(P.puedeGestionarCajas() ? "/inicio" : "/vender");
    else navegar();
    // Quien vuelve a su caja sin haber declarado el cambio inicial lo ve una vez al entrar.
    if (!opciones?.conservarPuesto && !P.puedeGestionarCajas() && P.puesto() && P.puesto().caja_id) {
      setTimeout(function () { if (P.verificarApertura && !P.hayVentana()) P.verificarApertura(false); }, 600);
    }
  };

  function arrancarMarco() {
    temporizadores.forEach(clearInterval);
    temporizadores = [];
    P.repintarMarco();
    if (!esSeguridad()) {
      consultarAvisos();
      temporizadores.push(setInterval(consultarAvisos, 10000));
    }
    if (P.puedeGestionarReservas()) {
      consultarEstadiasVencidas();
      temporizadores.push(setInterval(consultarEstadiasVencidas, 120000));
    }
    consultarConexion();
    if (P.modo === "remoto" && !esSeguridad()) {
      temporizadores.push(setInterval(consultarConexion, 10000));
    }
  }

  function mostrarIngreso(estado) {
    P.pantallaIngreso(app, estado);
    P.continuidad.entrar(app);
    P.continuidad.montada();
  }

  function iniciar() {
    temporizadores.forEach(clearInterval);
    temporizadores = [];
    P.continuidad.desmontar();
    P.reemplazar(app, P.cargando("Abriendo el sistema del predio…"));
    if (P.modo === "remoto") {
      if (!P.sesion.token()) {
        P.reemplazar(app, h("div.pagina", P.vacio("candado", "Abrí el predio desde Mi AJB", "Entrá a Mi AJB > Predios y tocá «Abrir el panel del predio».")));
        return;
      }
      P.get("/sesion").then(function (r) {
        P.estado.remoto = r.remoto;
        P.alIngresar(r);
      }).catch(function (e) { if (e.status !== 401) P.reemplazar(app, h("div.pagina", P.mensaje(e.message, "error"))); });
      return;
    }
    P.get("/estado-publico", { sinRedireccion: true }).then(function (estado) {
      P.estado.conexion = estado;
      document.title = (estado.nombre || "Predio") + " · AJB";
      if (!P.sesion.token()) { mostrarIngreso(estado); return; }
      return P.get("/sesion", { sinRedireccion: true }).then(function (r) { P.alIngresar(r); }).catch(function () {
        P.sesion.borrar();
        mostrarIngreso(estado);
      });
    }).catch(function (e) {
      P.reemplazar(app, h("div.pagina", P.vacio("alerta", "No se puede conectar con el servidor del camping", e.message,
        P.btn("Reintentar", { tipo: "primario", icono: "refrescar", onclick: iniciar }))));
      P.continuidad.entrar(app);
      P.continuidad.montada();
    });
  }

  P.alRenovarSesionRemota = function () {
    if (P.modo === "remoto" && !P.estado.sesion) iniciar();
  };
  if (P.modo === "local") {
    setInterval(consultarConexion, 20000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) consultarConexion(); });
  }
  iniciar();
})();
