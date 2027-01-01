"use strict";
(function () {
  const $ = id => document.getElementById(id);
  const perfil = new URLSearchParams(location.search).get("perfil");
  const nombres = new Map([["afiliado", "Afiliados AJB"], ["convenio", "Convenios y SUTEBA"], ["particular", "Particulares"]]);
  const fecha = d => d.split("-").reverse().join("/");
  const moneda = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
  const titulo = document.querySelector("h1");
  let acceso, datos, titular, viaja, servicio, recurso, regimen, salida, tarifa, esperando = false;
  $("fecha").textContent = new Date().toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long", timeZone: "America/Argentina/Buenos_Aires" });
  if (!nombres.has(perfil)) {
    $("ingresar").hidden = true;
    $("problema").textContent = "Escaneá el QR de tu perfil en Recepción.";
    return;
  }
  $("perfil").textContent = nombres.get(perfil);
  function el(tag, texto, clase) {
    const e = document.createElement(tag);
    if (texto) e.textContent = texto;
    if (clase) e.className = clase;
    return e;
  }
  function boton(texto, accion, estilo = "secundario") {
    const b = el("button", texto, "btn btn-" + estilo);
    b.type = "button";
    b.onclick = accion;
    return b;
  }
  function control(padre, etiqueta, tipo, attrs = {}) {
    const label = el("label", "", "campo");
    const e = el(tipo === "select" ? tipo : "input", "", "campo-control");
    if (tipo !== "select") e.type = tipo;
    e.required = true;
    Object.assign(e, attrs);
    label.append(el("span", etiqueta, "campo-etiqueta"), e);
    padre.append(label);
    return e;
  }
  function llenar(select, opciones) {
    select.replaceChildren();
    if (opciones.length !== 1) select.add(new Option(opciones.length ? "Elegí una opción" : "Sin opciones", ""));
    for (const o of opciones) select.add(new Option(o.nombre, o.id));
  }
  function mostrar(id, encabezado) {
    for (const seccion of ["ingresar", "cotizar", "revision"]) $(seccion).hidden = seccion !== id;
    $("salir").hidden = id === "ingresar";
    $("problema").textContent = "";
    titulo.textContent = encabezado;
    titulo.focus();
  }
  async function pedir(accion, extra, aplicar) {
    if (esperando) return;
    esperando = true;
    const estado = $("problema");
    estado.textContent = "";
    const destino = document.querySelector("article");
    destino.setAttribute("aria-busy", "true");
    destino.inert = true;
    const controlador = new AbortController();
    const vencimiento = setTimeout(() => controlador.abort(), 60000);
    try {
      const r = await fetch("dia/" + accion, { method: "POST", credentials: "omit", cache: "no-store",
        signal: controlador.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...acceso, ...extra }) });
      const respuesta = await r.json();
      destino.inert = false;
      if (!r.ok) {
        estado.textContent = respuesta.mensaje || "No se pudo continuar. Consultá a Recepción.";
        estado.scrollIntoView({ block: "nearest" });
        return;
      }
      aplicar(respuesta);
    } catch (_) {
      estado.textContent = accion === "reservar" ? "No recibimos confirmación. Reintentá con este código o consultá a Recepción antes de reservar otra vez."
        : "No hay conexión con Mi AJB. Volvé a intentar.";
    } finally {
      esperando = false;
      clearTimeout(vencimiento);
      destino.inert = false;
      destino.removeAttribute("aria-busy");
    }
  }
  function camposPersona(padre, campos) {
    const obj = {};
    if (campos.includes("dni")) obj.dni = control(padre, "DNI", "text", { inputMode: "numeric", pattern: "[0-9]{6,8}", maxLength: 8 });
    if (campos.includes("nombre")) obj.nombre = control(padre, "Nombre", "text", { maxLength: 45 });
    if (campos.includes("apellido")) obj.apellido = control(padre, "Apellido", "text", { maxLength: 45 });
    if (campos.includes("fecha_nacimiento")) obj.fecha_nacimiento = control(padre, "Nacimiento", "date", { max: datos.hoy });
    return () => Object.fromEntries(Object.entries(obj).map(([k,v]) => [k, v.value.trim()]));
  }
  function agregar() {
    const caja = el("fieldset", "", "columna");
    caja.append(el("legend", "Acompañante"));
    caja.persona = camposPersona(caja, ["dni", "nombre", "apellido", "fecha_nacimiento"]);
    caja.append(boton("Quitar acompañante", () => { caja.remove(); $("agregar").focus(); }, "texto"));
    $("acompanantes").append(caja);
    caja.querySelector("input").focus();
  }
  function estancia() {
    const r = datos.servicios.find(x => x.id === Number(servicio.value));
    llenar(recurso, datos.recursos.filter(v => v.servicio_id === r?.id));
    const ids = datos.vinculos.filter(v => v.servicio_id === r?.id).map(v => v.regimen_id);
    llenar(regimen, datos.regimenes.filter(v => ids.includes(v.id)));
    regimen.parentElement.hidden = regimen.disabled = !r || r.modelo_tarifa === "PRECIO_UNICO";
    recurso.parentElement.hidden = recurso.disabled = !r;
  }
  function formulario(respuesta) {
    datos = respuesta;
    $("ingresar").reset();
    const d = $("persona"), o = $("opciones");
    titular = camposPersona(d, datos.completar);
    if (perfil === "afiliado") {
      viaja = el("input");
      viaja.type = "checkbox";
      viaja.checked = true;
      const label = el("label", "", "check");
      label.append(viaja, "Viajo en esta reserva");
      d.append(label);
    }
    if (perfil === "convenio") {
      tarifa = control(o, "Mi tarifa", "select");
      llenar(tarifa, datos.convenios);
    }
    servicio = control(o, "Servicio", "select");
    recurso = control(o, "Alojamiento", "select");
    regimen = control(o, "Régimen", "select");
    servicio.onchange = estancia;
    llenar(servicio, datos.servicios);
    estancia();
    const manana = new Date(Date.parse(datos.hoy) + 86400000).toISOString().slice(0,10);
    salida = control(o, "Salida prevista", "date", { value: manana, min: manana });
    const aviso = el("span", "", "campo-ayuda");
    o.append(aviso);
    function horarios() {
      const regla = d => datos.horarios.periodos.find(p => p.desde <= d && d <= p.hasta) || datos.horarios.base;
      const a = regla(datos.hoy), b = regla(salida.value);
      aviso.textContent = "Ingreso hoy desde las " + a.ingreso + ". Salida hasta las " + b.salida + "." +
        (a.porcentaje_ingreso ? " Ingreso anticipado: " + a.porcentaje_ingreso + " % después de " + a.tolerancia_ingreso + " min de tolerancia." : "") +
        (b.porcentaje_salida ? " Salida tardía: " + b.porcentaje_salida + " % después de " + b.tolerancia_salida + " min de tolerancia." : "");
    }
    salida.onchange = horarios;
    horarios();
    mostrar("cotizar", "Elegí tu estadía");
  }
  function confirmar(reserva, cot) {
    const revision = $("revision");
    revision.replaceChildren(
      el("strong", servicio.selectedOptions[0].text + " · " + recurso.selectedOptions[0].text),
      el("p", "Del " + fecha(datos.hoy) + " al " + fecha(reserva.salida) + " · Personas: " + (reserva.invitados.length + Number(reserva.viaja))),
      el("p", "Tarifa · " + cot.tarifa),
      el("strong", moneda.format(cot.total), "importe"),
      el("p", "Los consumos y los recargos por horario se liquidan en Recepción."),
      boton("Confirmar reserva", () => pedir("reservar", { reserva, revision: cot.revision }, r => {
        acceso = datos = null;
        for (const id of ["ingresar", "cotizar"]) $(id).replaceChildren();
        revision.replaceChildren(el("strong", "Reserva T-" + r.id, "importe"), el("p", "Presentá este número y tu DNI en Recepción para registrar el ingreso."));
        mostrar("revision", "Reserva confirmada");
        $("salir").textContent = "Terminar";
      }), "primario"),
      boton("Volver a editar", () => mostrar("cotizar", "Elegí tu estadía")));
    mostrar("revision", "Revisá tu reserva");
  }
  $("ingresar").onsubmit = e => {
    e.preventDefault();
    acceso = { perfil, dni: $("dni").value.trim(), codigo: $("codigo").value.trim() };
    pedir("ingresar", {}, formulario);
  };
  $("agregar").onclick = agregar;
  $("cotizar").onsubmit = e => {
    e.preventDefault();
    const reserva = {
      persona: titular(), invitados: Array.from($("acompanantes").children, c => c.persona()),
      viaja: viaja?.checked ?? true, ingreso: datos.hoy, salida: salida.value,
      servicio_id: servicio.value, recurso_id: recurso.value, regimen_id: regimen.disabled ? null : regimen.value,
      convenio_id: tarifa?.value
    };
    pedir("cotizar", { reserva }, cot => confirmar(reserva, cot));
  };
  $("salir").onclick = () => location.replace(location.href);
  window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
})();
