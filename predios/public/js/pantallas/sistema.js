/* Sistema: sincronización con el sistema general, archivos para pendrive, actualizaciones,
   respaldos, configuración del predio, autorizaciones y auditoría. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;

  function solapas(c, actual) {
    var items = [
      { ruta: "/sistema", texto: P.modo === "local" ? "Estado y sincronización" : "Estado" },
      { ruta: "/sistema/configuracion", texto: "Configuración" },
      { ruta: "/sistema/autorizaciones", texto: "Autorizaciones" },
      { ruta: "/sistema/auditoria", texto: "Auditoría" },
    ];
    c.appendChild(h("div.pagina-cabecera", h("h1.titulo-pagina", "Sistema")));
    c.appendChild(h("nav.solapas", items.map(function (s) { return h("a.solapa", { href: "#" + s.ruta, "aria-current": actual === s.ruta ? "page" : null }, s.texto); })));
  }

  // Nombre de la notebook en la red: las PCs entran con http://nombre:puerto en lugar de la IP.
  function reiniciarNotebook() {
    P.confirmar("La notebook se reinicia en 20 segundos. Mientras tanto nadie puede vender ni cobrar; el sistema vuelve solo en uno o dos minutos.", { titulo: "¿Reiniciar la notebook ahora?", aceptar: "Reiniciar ahora", peligro: true }).then(function (ok) {
      if (!ok) return;
      P.post("/sistema/reiniciar-equipo").then(function (r) { P.aviso(r.mensaje, "ok", 15000); }).catch(P.error);
    });
  }
  function formNombreRed(red, alGuardar) {
    var puerto = (/:(\d+)$/.exec(red.por_nombre) || [])[1];
    var input = P.input({ valor: red.pendiente || red.nombre, max: 15, placeholder: "Por ejemplo: CAMPING" });
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("spellcheck", "false");
    var vista = h("strong");
    function pintarVista() { vista.textContent = "http://" + (input.value.trim() || "nombre").toLowerCase() + (puerto ? ":" + puerto : ""); }
    input.addEventListener("input", pintarVista);
    pintarVista();
    var m = P.modal({
      titulo: "Nombre de la notebook en la red",
      subtitulo: "Las PCs del camping van a poder entrar escribiendo el nombre en lugar de los números de la IP.",
      contenido: h("div.columna",
        P.campo("Nombre", input, { ayuda: "De 2 a 15 letras, números o guiones, empezando con una letra." }),
        h("p", { style: { margin: 0 } }, "Las PCs van a entrar a: ", vista),
        P.mensaje("Para que tome el nombre nuevo hay que reiniciar la notebook (tarda uno o dos minutos y el sistema vuelve solo). Si en alguna PC no abre con el nombre, sigue funcionando con la IP.", "info")),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), P.btn("Guardar nombre", { tipo: "primario", icono: "check", onclick: function (ev) {
        P.ejecutar(ev.currentTarget, function () {
          return P.post("/sistema/red", { nombre: input.value.trim() }).then(function (r) {
            m.cerrar();
            P.aviso(r.mensaje, "ok", 9000);
            if (alGuardar) alGuardar();
            if (r.pendiente) reiniciarNotebook();
          });
        }).catch(function () {});
      } })],
    });
  }

  function tamano(b) {
    if (b > 1024 * 1024) return P.f.numero(P.redondear(b / 1024 / 1024, 1)) + " MB";
    return P.f.entero(b / 1024) + " KB";
  }

  function descargarRespaldoCompleto() {
    var clave = P.inputClave({ requerido: true, max: 1024, autofocus: true });
    var repetir = P.inputClave({ requerido: true, max: 1024 });
    var error = P.mensaje("", "error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    function limpiarClaves() {
      [clave.input, repetir.input].forEach(function (input) { input.value = ""; input.type = "password"; });
    }
    function invalido(texto, input) {
      P.reemplazar(error, P.icono("alerta"), h("div", texto));
      error.hidden = false;
      input.classList.add("invalido");
      input.setAttribute("aria-invalid", "true");
      input.focus();
    }
    var descargar = P.btn("Descargar respaldo completo", { tipo: "primario", icono: "descargar", onclick: function (ev) {
      if (clave.input.value.length < 12 || clave.input.value.length > 1024) {
        invalido("Elegí una clave de recuperación de al menos 12 caracteres.", clave.input);
        return;
      }
      if (clave.input.value !== repetir.input.value) {
        invalido("Las claves no coinciden. Volvé a escribir la misma clave.", repetir.input);
        return;
      }
      P.ejecutar(ev.currentTarget, function () {
        return P.descargarPost("/sistema/respaldo-completo", { clave: clave.input.value }, "predio.ajbrespaldo").then(function () {
          m.cerrar();
          P.aviso("Respaldo completo descargado. Conservá el archivo y la clave de recuperación.", "ok", 9000);
        });
      }).catch(function () {});
    } });
    [clave.input, repetir.input].forEach(function (input) {
      input.addEventListener("input", function () {
        error.hidden = true;
        input.classList.remove("invalido");
        input.removeAttribute("aria-invalid");
      });
      input.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") { ev.preventDefault(); descargar.click(); }
      });
    });
    var m = P.modal({
      titulo: "Respaldo completo para otra PC",
      contenido: h("div.columna",
        h("p", { style: { margin: 0 } }, "Conserva los datos del predio y los cambios pendientes de sincronizar, también sin internet."),
        h("p.texto-3", { style: { margin: 0 } }, "El archivo .ajbrespaldo queda protegido con esta clave. La vas a necesitar para recuperarlo en otra PC."),
        P.campo("Clave de recuperación", clave, { requerido: true, ayuda: "Al menos 12 caracteres. Guardala para poder recuperar el respaldo." }),
        P.campo("Repetí la clave", repetir, { requerido: true }), error),
      alCerrar: limpiarClaves,
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }), descargar],
    });
    P.alSalir(function () { m.cerrar(); limpiarClaves(); });
  }

  function enlaceServidor(url, texto) {
    return /^https?:\/\/[^\s]+$/i.test(String(url || ""))
      ? h("a", { href: url, style: { overflowWrap: "anywhere" } }, texto || url)
      : h("span", texto || url || "—");
  }

  function conexionSegura(d, cargar) {
    var seguro = d.https || {};
    var huella = String(seguro.huella_sha256 || "");
    var comando = /^[a-f0-9]{64}$/i.test(huella) && /^https:\/\/[a-z0-9.-]+:\d{1,5}\/?$/i.test(seguro.url)
      ? "powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\confiar-certificado.ps1 -Certificado .\\autoridad.cer -HuellaSha256 " + huella + " -DireccionCaja " + seguro.url : null;
    return h("div.columna",
      h("div.fila-separada", h("h3.seccion-titulo", "Conexión segura para las PCs"), P.chip(seguro.activo ? "HTTPS activo" : seguro.preparado ? "HTTPS preparado" : "HTTPS pendiente", seguro.activo ? "CONFIRMADA" : "PENDIENTE")),
      seguro.activo ? h("p", { style: { margin: 0 } }, "Usá ", enlaceServidor(seguro.url), " después de configurar la confianza en cada PC.")
        : h("p.texto-3", { style: { margin: 0 } }, "Prepará HTTPS en la notebook servidor y configurá la confianza una vez en cada PC de caja."),
      seguro.error ? P.mensaje(seguro.error, "aviso") : null,
      seguro.preparado ? h("div.columna",
        h("div.datos", P.dato("Huella SHA-256 del certificado", h("span.numero", { style: { overflowWrap: "anywhere" } }, huella || "—")),
          P.dato("Vigencia de la autoridad", P.f.fecha(seguro.raiz_vence))),
        h("ol", { style: { margin: 0, paddingLeft: "22px" } },
          h("li", "En la notebook servidor, copiá la carpeta ", h("strong", { style: { overflowWrap: "anywhere" } }, seguro.carpeta_certificados || "certificados-PCs"), " completa a cada PC de caja."),
          h("li", "Comprobá que la huella del certificado coincida con la que muestra esta pantalla en la notebook servidor."),
          h("li", "En cada PC, hacé clic derecho en CONFIAR-EN-ESTA-PC.bat y elegí Ejecutar como administrador."),
          h("li", "Dejá la tiquetera como predeterminada de Windows. Para vender, abrí «Sistema del Camping - Caja» en el escritorio. Para documentos A4, usá el navegador habitual.")),
        comando ? h("pre", { style: { margin: 0, padding: "12px", background: "var(--papel)", borderRadius: "8px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: "12px" } }, comando) : null,
        h("p.texto-3.chico", { style: { margin: 0 } }, "La confianza se configura en cada PC. Preparar HTTPS en el servidor no instala el certificado en las demás computadoras.")) : null,
      h("div.fila",
        seguro.preparado ? P.btn("Descargar certificado público", { tipo: "secundario", chico: true, icono: "descargar", onclick: function () { P.descargar("/sistema/https/certificado", "autoridad.cer").catch(P.error); } }) : null,
        P.btn(seguro.preparado ? "Revisar HTTPS" : "Preparar HTTPS", { tipo: "secundario", chico: true, icono: "escudo", deshabilitado: !(d.runtime && d.runtime.disponible), onclick: function (ev) {
          P.ejecutar(ev.currentTarget, function () { return P.post("/sistema/https/preparar", {}).then(function (r) { P.aviso(r.mensaje, "ok"); return cargar(); }); }).catch(function () {});
        } })));
  }

  P.ruta.registrar(/^\/sistema$/, function (c) {
    solapas(c, "/sistema");
    if (P.modo === "remoto") {
      var r = P.estado.remoto || {};
      c.appendChild(h("div.hoja.hoja-cuerpo", h("div.datos",
        P.dato("Estado del camping", r.escritor === "CENTRAL" ? "Sin notebook instalada" : r.en_linea ? "Conectado" : "Sin conexión"),
        P.dato("Último contacto", P.f.relativo(r.ultima_conexion)), P.dato("Última subida de datos", P.f.relativo(r.ultimo_push)),
        P.dato("Equipo", r.equipo), P.dato("Versión instalada", String(r.version_local || "—").split("+")[0]),
        P.dato("Cambios en cola para el camping", String(r.cambios_en_cola || 0))),
        h("p.texto-3", { style: { marginBottom: 0 } }, "Para actualizar, reiniciar, descargar el instalador o mover datos por pendrive, usá los botones de Mi AJB > Predios (fuera de este panel).")));
      return;
    }
    var zona = h("div.columna", P.cargando());
    var relevo = P.avisoRelevoLan();
    c.appendChild(h("div.columna.sistema-estado", relevo.elemento, P.panelGrupoLocal ? P.panelGrupoLocal() : null, zona));
    var accionServidor = false;
    var temporizadorReinicio = null;
    var inicioServidor = null;
    var inicioAntesDeReiniciar = null;
    P.alSalir(function () { clearTimeout(temporizadorReinicio); });
    function servidorDetenido() {
      P.reemplazar(zona, h("div.hoja.hoja-cuerpo.columna", { role: "status" },
        h("h2.seccion-titulo", "Servidor detenido"),
        P.mensaje("El servidor quedó apagado y el inicio automático está desactivado. Las PCs del camping no podrán operar hasta que lo vuelvas a iniciar.", "info"),
        h("p", { style: { margin: 0 } }, "En la notebook servidor, abrí la carpeta de instalación y ejecutá ", h("strong", "herramientas\\iniciar-servidor.bat"), "."),
        h("p.texto-3", { style: { margin: 0 } }, "Para iniciar y volver a activar el arranque automático, ejecutá herramientas\\reiniciar-servidor.bat. Después recargá esta página.")));
    }
    function esperarReinicio(intentos) {
      if (P.ruta.actual() !== "/sistema") return;
      P.get("/sistema/estado", { sinRedireccion: true }).then(function (d) {
        if (!d.servidor || d.servidor.iniciado === inicioAntesDeReiniciar) throw new Error("El servidor anterior todavía está cerrando");
        accionServidor = false; cargar();
      }).catch(function () {
        if (intentos >= 30) {
          P.reemplazar(zona, h("div.hoja.hoja-cuerpo", P.mensaje("El servidor todavía no responde. Revisá la notebook servidor y recargá esta página cuando vuelva a estar en marcha.", "aviso")));
          return;
        }
        temporizadorReinicio = setTimeout(function () { esperarReinicio(intentos + 1); }, 2000);
      });
    }
    function controlarServidor(accion, boton) {
      if (accionServidor) return;
      var detener = accion === "detener";
      P.confirmar(detener
        ? "Se detiene el servidor de este predio y se desactiva su inicio automático. Para volver a operar tendrás que iniciarlo desde la notebook servidor."
        : "Se reinicia el servidor del predio y se vuelve a activar su inicio automático. Las PCs tendrán una interrupción de unos segundos.", {
        titulo: detener ? "¿Detener el servidor?" : "¿Reiniciar el servidor?", aceptar: detener ? "Detener servidor" : "Reiniciar servidor", peligro: detener,
      }).then(function (ok) {
        if (!ok || accionServidor) return;
        accionServidor = true;
        inicioAntesDeReiniciar = inicioServidor;
        P.ejecutar(boton, function () {
          return P.post("/sistema/servidor/" + accion, {}).then(function () {
            relevo.actualizar(null);
            if (detener) { servidorDetenido(); return; }
            P.reemplazar(zona, h("div.hoja.hoja-cuerpo", P.cargando("Reiniciando el servidor. Esperando que vuelva a responder…")));
            temporizadorReinicio = setTimeout(function () { esperarReinicio(0); }, 2500);
          });
        }).catch(function () { accionServidor = false; });
      });
    }
    function controlServidor(d) {
      var rt = d.runtime || {};
      var escritura = d.escritura || {};
      var automatico = P.check("Iniciar automáticamente con Windows", !!rt.autoarranque, "Si lo desactivás, el servidor sigue funcionando hasta que lo detengas o apagues la notebook.", function (valor) {
        automatico.input.disabled = true;
        P.post("/sistema/arranque", { automatico: valor }).then(function (r) { P.aviso(r.mensaje, "ok"); return cargar(); })
          .catch(function (e) { automatico.input.checked = !!rt.autoarranque; P.error(e); }).finally(function () { automatico.input.disabled = !rt.disponible; });
      });
      automatico.input.disabled = !rt.disponible;
      return h("div.hoja.hoja-cuerpo.columna",
        h("div.fila-separada", h("h2.seccion-titulo", "Servidor de este predio"),
          P.chip(escritura.autorizado === false ? "Modo consulta" : "En marcha", escritura.autorizado === false ? "PENDIENTE" : "CONFIRMADA")),
        escritura.motivo ? P.mensaje(escritura.motivo, escritura.autorizado === false ? "aviso" : "info") : null,
        escritura.otro_servidor && escritura.otro_servidor.url ? h("p", { style: { margin: 0 } }, "Servidor detectado en la red: ", enlaceServidor(escritura.otro_servidor.url, "Abrir el servidor del predio")) : null,
        h("div.datos", P.dato("Notebook", d.equipo.nombre), P.dato("Inicio automático", rt.autoarranque ? "Activado" : "Desactivado"),
          P.dato("Control de los datos", escritura.autorizado === false ? "Esta PC sólo consulta" : "Este servidor puede operar")),
        automatico,
        !rt.disponible ? h("p.texto-3.chico", { style: { margin: 0 } }, "Los controles de Windows están disponibles en la instalación portable de la notebook servidor.") : null,
        h("div.fila",
          P.btn("Reiniciar servidor", { tipo: "secundario", icono: "refrescar", deshabilitado: !rt.disponible, onclick: function (ev) { controlarServidor("reiniciar", ev.currentTarget); } }),
          P.btn("Detener servidor", { tipo: "peligro", icono: "salir", deshabilitado: !rt.disponible, onclick: function (ev) { controlarServidor("detener", ev.currentTarget); } })));
    }
    function cargar() {
      if (accionServidor) return Promise.resolve();
      return P.get("/sistema/estado").then(function (d) {
        relevo.actualizar(d.relevo_lan);
        inicioServidor = d.servidor.iniciado;
        var s = d.sincronizacion;
        var versionInstalada = String(s.version || "").split("+")[0];
        var hayNueva = s.version_disponible && s.version_disponible !== s.version;
        var archivo = h("input", { type: "file", accept: ".ajbpaquete,application/octet-stream", hidden: true });
        archivo.addEventListener("change", function () {
          var f = archivo.files[0];
          if (!f) return;
          P.confirmar("Se van a cargar los datos del archivo «" + f.name + "» (afiliados, cambios pendientes y, si trae, la versión nueva). Antes se hace un respaldo automático.", { aceptar: "Cargar paquete" }).then(function (ok) {
            if (!ok) { archivo.value = ""; return; }
            P.api("POST", "/sistema/importar", f).then(function (r) {
              var x = r.resumen || {};
              P.aviso("Paquete aplicado: " + (x.maestros ? P.f.cuantos(x.maestros.afiliados_nuevos + x.maestros.afiliados_unidos + x.maestros.afiliados_actualizados, "afiliado actualizado", "afiliados actualizados") + ", " : "") + P.f.cuantos(x.comandos, "cambio aplicado", "cambios aplicados") + (x.errores ? " (" + x.errores + " con error)" : "") + (x.actualizacion && x.actualizacion.actualizado ? ". Se instaló una versión nueva: el sistema se reinicia." : ""), "ok", 10000);
              archivo.value = "";
              cargar();
            }).catch(function (e) { archivo.value = ""; P.error(e); });
          });
        });
        P.reemplazar(zona,
          controlServidor(d),
          h("div.grilla.grilla-2",
            h("div.hoja.hoja-cuerpo",
              h("div.fila-separada", h("h2.seccion-titulo", "Sincronización con el sistema general"),
                !s.vinculado ? P.chip("Sin vincular", "VENCIDO") : s.en_linea ? P.chip("Conectado", "CONFIRMADA") : P.chip("Sin conexión con Mi AJB", "PENDIENTE")),
              s.conflicto ? h("div", { style: { marginTop: "12px" } }, P.mensaje(s.conflicto, "error")) : null,
              !s.vinculado ? h("p.texto-3", "Esta instalación no tiene la clave del sistema general. Descargá el instalador desde Mi AJB > Predios para vincularla.") : null,
              h("div.datos", { style: { marginTop: "14px" } },
                P.dato("Último contacto", P.f.relativo(s.ultimo_contacto)),
                P.dato("Última subida", P.f.relativo(s.ultima_subida)),
                P.dato("Cambios por subir", P.f.entero(s.pendientes)),
                P.dato("Afiliados con reserva", s.maestros ? P.f.entero(s.maestros.afiliados) + " (" + P.f.relativo(s.maestros.fecha) + ")" : "—"),
                s.padron ? P.dato("Legajos de Mi AJB", s.padron.total ? P.f.entero(s.padron.total) + " (" + P.f.relativo(s.padron.fecha) + ")" :
                  s.padron.actualizando ? "Descargando…" : "Sin copia local") : null),
              s.padron?.error ? P.mensaje(s.padron.total ? "No se pudo actualizar el padrón. Se conserva la última copia." :
                "Todavía no se pudo descargar el padrón. Se reintentará automáticamente.", "aviso") : null,
              s.ultimo_error && !s.en_linea ? h("p.texto-3.chico", "Último error: " + s.ultimo_error) : null,
              h("p.texto-3.chico", d.escritura && d.escritura.autorizado === false ? "Esta instalación está en modo consulta. Usá el servidor autorizado para cargar ventas y movimientos." : "Si Mi AJB no responde, las operaciones se guardan en el camping y se suben al restablecerse la comunicación."),
              h("div.fila", { style: { marginTop: "6px" } },
                P.btn("Sincronizar ahora", { tipo: "primario", icono: "refrescar", deshabilitado: !s.vinculado, onclick: function (ev) {
                  P.ejecutar(ev.currentTarget, function () { return P.post("/sistema/sincronizar").then(function (r) { P.aviso(r.mensaje, "ok"); cargar(); }); }).catch(function () {});
                } }))),
            h("div.hoja.hoja-cuerpo",
              h("div.fila-separada", h("h2.seccion-titulo", "Versión"), hayNueva ? P.chip("Hay una versión nueva", "PENDIENTE") : P.chip("Al día", "CONFIRMADA")),
              h("div.datos", { style: { marginTop: "14px" } },
                P.dato("Instalada", versionInstalada), P.dato("Disponible", s.version_disponible ? String(s.version_disponible).split("+")[0] : "—"),
                P.dato("Actualización automática", s.actualizaciones_automaticas ? "Sí" : "No"), P.dato("En marcha desde", P.f.fechaHora(d.servidor.iniciado))),
              h("p.texto-3.chico", "Las actualizaciones llegan solas desde el sistema general y se instalan con un reinicio de segundos. Si una versión falla, vuelve sola a la anterior."),
              P.btn("Buscar actualización ahora", { tipo: "secundario", icono: "descargar", deshabilitado: !s.vinculado, onclick: function (ev) {
                P.ejecutar(ev.currentTarget, function () {
                  return P.post("/sistema/actualizar").then(function (r) {
                    P.aviso(r.mensaje, "ok", 9000);
                  });
                }).catch(function () {});
              } }))),
          h("div.grilla.grilla-2",
            h("div.hoja.hoja-cuerpo",
              h("h2.seccion-titulo", "Sin internet: pasar datos en pendrive"),
              h("p.texto-3", d.grupo_local && d.grupo_local.habilitado ? "Con respaldo automático, los cambios se suben desde la PC en servicio cuando vuelve internet. Podés cargar un paquete del sistema general para actualizar afiliados, órdenes y código." : "Exportá los datos del camping para subirlos en Mi AJB > Predios, o cargá el paquete que bajaste de ahí (afiliados con reserva, cambios hechos a distancia y actualizaciones)."),
              h("div.fila",
                P.btn("Exportar datos para el sistema general", { tipo: "primario", icono: "descargar", deshabilitado: !!(d.grupo_local && d.grupo_local.habilitado), onclick: function (ev) {
                  P.ejecutar(ev.currentTarget, function () { return P.descargar("/sistema/exportar", "predio.ajbpredio").then(function () { P.aviso("Archivo generado. Copialo al pendrive.", "ok"); }); }).catch(function () {});
                } }),
                P.btn("Cargar paquete del sistema general", { tipo: "secundario", icono: "subir", onclick: function () { archivo.click(); } }), archivo)),
            h("div.hoja.hoja-cuerpo",
              h("h2.seccion-titulo", "Direcciones para las PCs del camping"),
              h("p.texto-3", "Las direcciones HTTP permiten llegar al servidor. Para operar con conexión segura, configurá HTTPS como se indica debajo."),
              h("ul.lista-simple",
                d.red ? h("li", h("strong", d.red.por_nombre), h("span.texto-3.chico", "con el nombre de la notebook")) : null,
                d.servidor.direcciones.map(function (x) { return h("li", h("strong", x.url), h("span.texto-3.chico", "IP · " + x.interfaz)); })),
              d.red && d.red.pendiente ? h("div", { style: { marginTop: "10px" } }, P.mensaje(h("span", "El nombre nuevo, ", h("strong", d.red.pendiente), ", se aplica cuando se reinicie la notebook."), "aviso")) : null,
              h("div", { style: { marginTop: "16px" } }, conexionSegura(d, cargar)),
              h("div.fila", { style: { marginTop: "12px" } },
                P.btn("Cambiar el nombre en la red", { tipo: "secundario", icono: "red", deshabilitado: !(d.red && d.red.puede_cambiar), onclick: function () { formNombreRed(d.red, cargar); } }),
                d.red && d.red.pendiente ? P.btn("Reiniciar la notebook", { tipo: "texto", icono: "refrescar", onclick: reiniciarNotebook }) : null),
              h("p.texto-3.chico", { style: { marginBottom: 0 } }, "Equipo " + d.equipo.nombre + " · " + d.equipo.sistema + " · Node " + d.equipo.node))),
          h("div.hoja.hoja-cuerpo.columna",
            h("h2.seccion-titulo", "Respaldo completo para otra PC"),
            h("p.texto-3", { style: { margin: 0 } }, "Guardá una copia protegida de los datos del predio, incluidos los cambios pendientes de sincronizar, aunque no haya internet."),
            h("p.texto-3.chico", { style: { margin: 0 } }, "Para recuperar el archivo .ajbrespaldo en otra PC, ejecutá herramientas\\RECUPERAR-RESPALDO.bat y elegí el archivo, su clave y una carpeta nueva. La copia se recupera detenida, lista para revisar e incorporar al grupo."),
            h("div.fila", P.btn("Descargar respaldo completo", { tipo: "primario", icono: "descargar", onclick: descargarRespaldoCompleto }))),
          h("div.hoja.hoja-cuerpo",
            h("div.fila-separada", h("h2.seccion-titulo", "Respaldos de la base de datos"),
              P.btn("Crear respaldo ahora", { tipo: "secundario", icono: "historial", onclick: function (ev) {
                P.ejecutar(ev.currentTarget, function () { return P.post("/sistema/respaldo").then(function (r) { P.aviso(r.mensaje, "ok"); cargar(); }); }).catch(function () {});
              } })),
            h("p.texto-3", "Se crea una copia diaria. Se conservan los 30 respaldos más recientes, incluidos los manuales. Base actual: " + tamano(d.base_datos.tamano) + "."),
            d.respaldos.length ? h("ul.lista-simple", d.respaldos.slice(0, 12).map(function (x) {
              return h("li", h("span", x.nombre), h("div.fila", h("span.texto-3.chico", tamano(x.tamano)),
                P.btn("", { tipo: "texto", chico: true, icono: "descargar", etiqueta: "Descargar", onclick: function () { P.descargar("/sistema/respaldos/" + encodeURIComponent(x.nombre), x.nombre).catch(P.error); } })));
            })) : h("p.texto-3", "Todavía no hay respaldos.")));
      }).catch(function (e) { relevo.actualizar(null); P.reemplazar(zona, P.mensaje(e.message, "error")); });
    }
    P.intervalo(function () { cargar(); }, 15000);
    return cargar();
  }, { admin: true, titulo: "Sistema" });

  function editarHorarios(cf) {
    var inicial = JSON.parse(cf.reservas_horarios);
    var lista = h("div.columna");
    var especiales = [];
    function fila(datos, especial) {
      var entradas = {};
      function campo(k, titulo, tipo, paso) {
        var el = P.input({ tipo: tipo, valor: datos[k], requerido: true, min: tipo === "number" ? "0" : undefined, step: paso });
        if (tipo === "number") el.max = k.indexOf("tolerancia") === 0 ? 1439 : 100;
        entradas[k] = el;
        return P.campo(titulo, el);
      }
      var fechas = especial ? h("div.grilla.grilla-2", campo("desde", "Desde", "date"), campo("hasta", "Hasta inclusive", "date")) : null;
      var vista = h("div.columna.horario-regla", fechas,
        h("div.grilla.grilla-2", ["ingreso", "salida"].map(function (k) {
          return h("div.columna",
            campo(k, k === "ingreso" ? "Hora de ingreso" : "Hora de salida", "time"),
            h("div.grilla.grilla-2",
              campo("tolerancia_" + k, "Tolerancia (min)", "number", "1"),
              campo("porcentaje_" + k, k === "ingreso" ? "Ingreso anticipado (%)" : "Salida tardía (%)", "number", "0.01")));
        })), especial ? P.btn("Quitar período", { tipo: "texto", onclick: function () {
          especiales.splice(especiales.indexOf(f), 1);
          lista.removeChild(vista);
        } }) : null);
      var f = { vista: vista, entradas: entradas, leer: function () {
        var salida = {};
        Object.keys(entradas).forEach(function (k) {
          var v = entradas[k];
          salida[k] = v.type === "number" && v.value !== "" ? Number(v.value) : v.value;
        });
        return salida;
      } };
      return f;
    }
    var base = fila(inicial.base, false);
    function sumar(d) {
      var f = fila(d, true);
      especiales.push(f);
      lista.appendChild(f.vista);
      return f;
    }
    inicial.periodos.forEach(sumar);
    return {
      vista: h("div.columna.horario-config",
        h("h2.seccion-titulo", "Horarios y recargos de estadía"),
        h("p.texto-3", "Si se supera la tolerancia, se cobra una sola vez el porcentaje de una noche promedio de alojamiento sin artículos. Dejá 0 % para no cobrar. Los horarios especiales reemplazan a los habituales en esas fechas."),
        base.vista, lista, h("div.fila", P.btn("Agregar período especial", { onclick: function () {
          sumar(base.leer()).entradas.desde.focus();
        } }))),
      leer: function () { return JSON.stringify({ base: base.leer(), periodos: especiales.map(function (r) { return r.leer(); }) }); }
    };
  }

  P.ruta.registrar(/^\/sistema\/configuracion$/, function (c) {
    solapas(c, "/sistema/configuracion");
    return Promise.all([P.get("/config"), P.opciones("bocas", true), P.opciones("cajas", true)]).then(function (datos) {
      var cf = datos[0].config;
      var horarios = cf.reservas_horarios && (P.estado.sesion.predio || {}).codigo === "MIRAMAR" ? editarHorarios(cf) : null;
      var bocas = datos[1].filter(function (b) {
        return datos[2].some(function (caja) { return Number(caja.boca_id) === Number(b.valor); });
      });
      if (cf.reservas_boca_id && !bocas.some(function (b) { return Number(b.valor) === Number(cf.reservas_boca_id); })) {
        bocas.push({ valor: cf.reservas_boca_id, texto: "Boca sin cajas activas. Elegí otra." });
      }
      var campos = {
        reservas_boca_id: P.select(bocas, cf.reservas_boca_id, { vacio: "Todas las bocas habilitadas" }),
        nombre_predio: P.input({ valor: cf.nombre_predio, max: 120 }),
        razon_social: P.input({ valor: cf.razon_social, max: 160 }),
        cuit: P.input({ valor: cf.cuit, max: 13, inputmode: "numeric", documento: true }),
        direccion: P.input({ valor: cf.direccion, max: 200 }),
        leyenda_ticket: P.input({ valor: cf.leyenda_ticket, max: 200 }),
        texto_autorizacion: h("textarea.campo-control", { maxlength: 1000 }, cf.texto_autorizacion || ""),
        minutos_permiso: P.input({ valor: cf.minutos_permiso, inputmode: "numeric", max: 4 }),
        iibb: P.input({ valor: cf.iibb, max: 40 }),
        inicio_actividades: P.input({ valor: cf.inicio_actividades, max: 20, placeholder: "dd/mm/aaaa" }),
        condicion_iva: P.input({ valor: cf.condicion_iva, max: 80 }),
        domicilio_legal: P.input({ valor: cf.domicilio_legal, max: 160 }),
        telefono: P.input({ valor: cf.telefono, max: 40 }),
        correo: P.input({ valor: cf.correo, max: 120, tipo: "email" }),
        leyenda_comprobante: h("textarea.campo-control", { maxlength: 300, rows: 2 }, cf.leyenda_comprobante || ""),
        conteo_cierre_porcentaje: P.input({ valor: cf.conteo_cierre_porcentaje, inputmode: "numeric", max: 3 }),
        conteo_tolerancia_peso: P.input({ valor: String(cf.conteo_tolerancia_peso || "").replace(".", ","), inputmode: "decimal", max: 4 }),
        balanza_prefijo: P.input({ valor: cf.balanza_prefijo, inputmode: "numeric", max: 2 }),
        balanza_digitos_codigo: P.input({ valor: cf.balanza_digitos_codigo, inputmode: "numeric", max: 1 }),
      };
      // Conteo de stock al cerrar la caja (a ciegas, por rondas) y lectura de etiquetas de balanza.
      var conteoActivo = P.check("Pedir un conteo de stock al cerrar cada caja", String(cf.conteo_cierre_activo) === "1",
        "Antes de cerrar la caja, el cajero cuenta una parte de los productos de su boca sin ver lo que dice el sistema. No se repiten productos hasta completar todo el stock de la boca.");
      var balanzaActiva = P.check("Leer las etiquetas de la balanza en la caja", String(cf.balanza_activa) !== "0",
        "Al escanear la etiqueta, la caja carga el producto con su peso y calcula el precio por kilo.");
      var pruebaEtiqueta = P.input({ inputmode: "numeric", max: 13, placeholder: "Ej.: 2000140004850" });
      var resultadoPrueba = h("span.campo-ayuda", "Escaneá o escribí una etiqueta para ver cómo la lee el sistema.");
      function probarEtiqueta() {
        var config = { balanza_activa: "1", balanza_prefijo: campos.balanza_prefijo.value, balanza_digitos_codigo: campos.balanza_digitos_codigo.value };
        var texto = pruebaEtiqueta.value.trim();
        if (!texto) { resultadoPrueba.textContent = "Escaneá o escribí una etiqueta para ver cómo la lee el sistema."; return; }
        var e = P.balanza.leer(texto, config);
        resultadoPrueba.textContent = e
          ? "Código del producto " + e.codigo + (e.plu ? " (PLU " + e.plu + " de la balanza)" : "") + " · " + P.f.kilos(e.kg) + "."
          : "No es una etiqueta de balanza con este formato (13 dígitos, empieza con el prefijo y el último dígito verifica el resto).";
      }
      [pruebaEtiqueta, campos.balanza_prefijo, campos.balanza_digitos_codigo].forEach(function (x) { x.addEventListener("input", probarEtiqueta); });
      c.appendChild(h("div.hoja.hoja-cuerpo",
        h("div.grilla.grilla-2",
          P.campo("Boca de reservas y estadías", campos.reservas_boca_id, { ayuda: "Los cobros y devoluciones en efectivo de Recepción usan las cajas activas de esta boca." }),
          P.campo("Nombre del predio", campos.nombre_predio, { ayuda: "Aparece en el ingreso y en los tickets." }),
          P.campo("Razón social", campos.razon_social),
          P.campo("CUIT", campos.cuit), P.campo("Dirección", campos.direccion)),
        h("div", { style: { marginTop: "14px" } }, P.campo("Leyenda al pie del ticket", campos.leyenda_ticket)),
        h("div", { style: { marginTop: "14px" } }, P.campo("Texto de autorización del descuento de haberes", campos.texto_autorizacion, { ayuda: "Sale en el ticket de las compras con descuento y en la liquidación." })),
        h("div.grilla.grilla-2", { style: { marginTop: "14px" } }, P.campo("Minutos que dura una autorización aprobada", campos.minutos_permiso)),
        horarios ? horarios.vista : null,
        h("h2.seccion-titulo", { style: { marginTop: "22px" } }, "Recibos y notas de crédito"),
        h("p.texto-3", "Salen en el encabezado de cada recibo y nota de crédito de la recepción, junto con la razón social, el CUIT, el nombre y la dirección del predio."),
        h("div.grilla.grilla-2",
          P.campo("Ingresos Brutos (Convenio Multilateral)", campos.iibb), P.campo("Inicio de actividades", campos.inicio_actividades),
          P.campo("Condición frente al IVA", campos.condicion_iva), P.campo("Domicilio legal", campos.domicilio_legal),
          P.campo("Teléfono", campos.telefono), P.campo("Correo", campos.correo)),
        h("div", { style: { marginTop: "14px" } }, P.campo("Leyenda al pie del recibo", campos.leyenda_comprobante, { ayuda: "Por ejemplo, que no es válido como factura y la resolución que exceptúa de emitir comprobantes." })),
        h("h2.seccion-titulo", { style: { marginTop: "22px" } }, "Conteo de stock al cerrar la caja"),
        conteoActivo,
        h("div.grilla.grilla-2", { style: { marginTop: "10px" } },
          P.campo("Porcentaje del stock de la boca a contar en cada cierre", campos.conteo_cierre_porcentaje,
            { ayuda: "De 1 a 100. Con 10 %, una boca con 200 productos pide 20 por cierre y completa la vuelta en 10 cierres." }),
          P.campo("Tolerancia para los productos por peso (%)", campos.conteo_tolerancia_peso,
            { ayuda: "Diferencia aceptada al pesar (por ejemplo, 2 %). En los productos por unidad tiene que coincidir exacto." })),
        h("p.texto-3.chico", "Si lo contado no coincide, se avisa a Supervisión de la boca y a Administración, que deciden si ajustar el stock. Los conteos se revisan en Gestión → Productos y stock → Más → Conteos de stock."),
        h("h2.seccion-titulo", { style: { marginTop: "22px" } }, "Etiquetas de balanza"),
        balanzaActiva,
        h("div.grilla.grilla-2", { style: { marginTop: "10px" } },
          P.campo("Prefijo de las etiquetas", campos.balanza_prefijo, { ayuda: "Primer dígito de las etiquetas de la balanza (normalmente 2)." }),
          P.campo("Dígitos del código del producto", campos.balanza_digitos_codigo,
            { ayuda: "Con 7, la etiqueta 2000140 00485 0 es el producto 2000140 (PLU 14) y pesa 485 g. Los demás dígitos son los gramos y el verificador." })),
        h("div", { style: { marginTop: "10px" } }, P.campo("Probar una etiqueta", h("div", pruebaEtiqueta, resultadoPrueba))),
        h("div.fila", { style: { marginTop: "18px", justifyContent: "flex-end" } }, P.btn("Guardar configuración", { tipo: "primario", icono: "check", onclick: function (ev) {
          var cuerpo = {};
          Object.keys(campos).forEach(function (k) { cuerpo[k] = campos[k].value; });
          if (horarios) cuerpo.reservas_horarios = horarios.leer();
          cuerpo.conteo_tolerancia_peso = String(cuerpo.conteo_tolerancia_peso || "").replace(",", ".");
          cuerpo.conteo_cierre_activo = conteoActivo.input.checked ? "1" : "0";
          cuerpo.balanza_activa = balanzaActiva.input.checked ? "1" : "0";
          // Sólo viajan las claves que cambiaron: así una notebook sin actualizar no recibe claves que no conoce.
          Object.keys(cuerpo).forEach(function (k) { if (String(cuerpo[k] == null ? "" : cuerpo[k]) === String(cf[k] == null ? "" : cf[k])) delete cuerpo[k]; });
          if (!Object.keys(cuerpo).length) { P.aviso("No hay cambios para guardar"); return; }
          P.ejecutar(ev.currentTarget, function () {
            return P.put("/config", cuerpo).then(function (x) { Object.assign(cf, cuerpo); if (!x.encolado) P.aviso(x.mensaje, "ok"); });
          }).catch(function () {});
        } }))));
    });
  }, { admin: true, titulo: "Configuración" });

  P.ruta.registrar(/^\/sistema\/autorizaciones$/, function (c) {
    solapas(c, "/sistema/autorizaciones");
    var t = P.tabla({
      listado: "permisos",
      acciones: function (f, recargar) {
        if (f.estado !== "PENDIENTE") return [];
        return [P.btn("Responder", { tipo: "primario", chico: true, onclick: function () {
          P.resolverPermiso(Object.assign({}, f));
          setTimeout(recargar, 2500);
        } })];
      },
    });
    c.appendChild(t.el);
  }, { admin: true, titulo: "Autorizaciones" });

  P.ruta.registrar(/^\/sistema\/auditoria$/, function (c) {
    solapas(c, "/sistema/auditoria");
    c.appendChild(P.tabla({
      listado: "auditoria",
      alClickFila: function (f) {
        var detalle = f.detalle;
        try { detalle = JSON.stringify(JSON.parse(f.detalle), null, 2); } catch (e) { /* texto */ }
        P.modal({ titulo: f.accion, subtitulo: P.f.fechaHora(f.fecha) + " · " + f.usuario_nombre + (f.entidad ? " · " + f.entidad + " " + (f.entidad_id || "") : ""), ancho: "ancha",
          contenido: h("pre", { style: { margin: 0, padding: "14px", background: "var(--papel)", borderRadius: "8px", whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: "13px" } }, detalle || "Sin detalle") });
      },
    }).el);
  }, { admin: true, titulo: "Auditoría" });
})();
