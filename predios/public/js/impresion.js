/* Impresión de tickets de Recepción y comprobantes de compras y liquidaciones. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;
  var h = P.h;
  var FORMAS = { SALDO: "Saldo de estadía", MIXTO: "Pago combinado", EFECTIVO: "Efectivo", QR: "QR", TARJETA_DEBITO: "Tarjeta de débito", TARJETA_CREDITO: "Tarjeta de crédito", TRANSFERENCIA: "Transferencia", DESCUENTO: "Descuento por planilla", DESCUENTO_TURISMO: "Descuento Turismo", ORDEN_COMPRA: "Orden de compra", DESCUENTO_HABERES: "Descuento de haberes" };
  P.FORMAS = FORMAS;

  function imprimirHtml(cuerpo, estilo, titulo) {
    return new Promise(function (resolver, rechazar) {
      var marco = h("iframe", { title: "Impresión", style: { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0", visibility: "hidden" } });
      document.body.appendChild(marco);
      var doc = marco.contentWindow.document;
      doc.open();
      doc.write("<!doctype html><html lang='es'><head><meta charset='utf-8'><title></title></head><body></body></html>");
      doc.close();
      doc.title = titulo || "Comprobante";
      var st = doc.createElement("style");
      st.textContent = estilo;
      doc.head.appendChild(st);
      doc.body.appendChild(doc.importNode(cuerpo, true));
      var listo = false;
      // La impresión toma el foco. Tiene que volver a donde estaba: si no, «Nueva venta» no responde a
      // Enter y se pierde lo que se escriba o lea el escáner mientras sale el ticket.
      var anterior = null;
      function devolverFoco() {
        if (document.activeElement !== marco) return;
        window.focus();
        if (!anterior || !anterior.isConnected) marco.blur();
        else if (anterior.restaurarFocoCombo) anterior.restaurarFocoCombo(false);
        else anterior.focus({ preventScroll: true });
      }
      function terminar() { if (listo) return; listo = true; devolverFoco(); setTimeout(function () { marco.remove(); resolver(); }, 600); }
      marco.contentWindow.onafterprint = terminar;
      setTimeout(function () {
        try {
          anterior = document.activeElement;
          marco.contentWindow.focus();
          marco.contentWindow.print();
          devolverFoco();
          if (!listo) setTimeout(terminar, 60000);
        } catch (e) {
          if (listo) return;
          listo = true;
          marco.remove();
          rechazar(new Error("No se pudo imprimir el comprobante. Revisá la tiquetera o impresora y volvé a intentar."));
        }
      }, 120);
    });
  }
  P.imprimirHtml = imprimirHtml;

  function documento(dni) { var d = String(dni || "").replace(/\D/g, ""); return d ? d.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : ""; }
  P.documento = documento;

  var ESTILO_DOCUMENTO = "* { box-sizing: border-box; } body { margin: 0; font-family: 'Segoe UI', Arial, sans-serif; font-size: 12.5px; color: #12344d; }" +
    "h1 { margin: 0; font-size: 20px; color: #0d5482; } h2 { margin: 18px 0 8px; font-size: 14px; color: #0d5482; text-transform: uppercase; letter-spacing: .06em; }" +
    ".cab { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; padding-bottom: 12px; border-bottom: 2px solid #0d5482; }" +
    ".cab .der { text-align: right; } .gris { color: #5d7690; } table { width: 100%; border-collapse: collapse; margin-top: 6px; }" +
    "th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #36556f; border-bottom: 1px solid #bcd9ec; padding: 6px; } td { padding: 6px; border-bottom: 1px solid #e6f1f9; }" +
    ".num { text-align: right; font-variant-numeric: tabular-nums; } .datos { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px 18px; }" +
    ".datos span { display: block; font-size: 11px; color: #5d7690; } .datos strong { font-size: 14px; }" +
    ".totales { margin-left: auto; width: 320px; margin-top: 10px; } .totales div { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #e6f1f9; }" +
    ".totales .final { font-size: 17px; font-weight: 800; color: #0d5482; border-bottom: 0; }" +
    ".autorizacion { margin-top: 22px; padding: 14px; border: 1px solid #bcd9ec; border-radius: 8px; line-height: 1.6; }" +
    ".firmas { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 30px; margin-top: 60px; } .firmas div { border-top: 1px solid #12344d; padding-top: 4px; text-align: center; font-size: 11px; }" +
    ".pie { margin-top: 26px; font-size: 10.5px; color: #5d7690; }";
  var ESTILO_A4 = "@page { size: A4; margin: 16mm 14mm; }" + ESTILO_DOCUMENTO;

  P.imprimirResumenBocas = function (d, tabla) {
    var nodo = h("div", h("div.cab", h("div", h("h1", "Resumen por boca"), d.predio), h("strong.der", d.periodo)),
      tabla.cloneNode(true), d.aviso ? h("p", h("strong", d.aviso)) : null, h("p.gris", d.nota));
    var estilo = ESTILO_A4 + "button { display: none; } tr { break-inside: avoid; } td { overflow-wrap: anywhere; padding: 7px 5px; }" +
      "th div { font-weight: normal; text-transform: none; letter-spacing: normal; } .vendido { font-weight: bold; }" +
      ".por-caja { color: #36556f; font-size: 11px; break-before: avoid; } .por-caja td:first-child { padding-left: 18px; }" +
      ".der { text-align: right; font-variant-numeric: tabular-nums; } .chico { font-size: 11px; color: #854600; }" +
      "tfoot { display: table-row-group; } tfoot td { border-top: 2px solid #0d5482; font-weight: bold; }";
    return imprimirHtml(nodo, estilo, d.archivo);
  };

  P.imprimirDetalleBoca = function (d, contenido) {
    var nodo = h("div", h("div.cab", h("div", h("h1", d.titulo), d.predio, h("div.gris", d.filtro)),
      h("strong.der", d.periodo)), contenido.cloneNode(true));
    var estilo = ESTILO_A4 + ".filtros-envios { display: none; } .columna > div { margin-top: 16px; }" +
      ".der { text-align: right; } tr { break-inside: avoid; } td.der { white-space: nowrap; }" +
      "td, th { padding: 7px 4px; } td:first-child, h1 { overflow-wrap: anywhere; } td div { font-size: 11px; color: #36556f; } .numero { width: 14%; }";
    return imprimirHtml(nodo, estilo, d.archivo);
  };

  // Un único diálogo de impresión. En A5 cada ejemplar comienza en su propia hoja.
  // En A4 se corta por la mitad y, si no entra, el duplicado pasa entero a otra hoja.
  var ESTILO_TICKET = ESTILO_DOCUMENTO +
    "body { overflow-wrap: anywhere; line-height: 1.35; } .cab, tr, .pago { break-inside: avoid; page-break-inside: avoid; }" +
    ".cab { gap: 12px; padding-bottom: 8px; } .cab h1 { font-size: 17px; } .der, .num { white-space: nowrap; }" +
    ".marca { font-weight: 800; color: #0d5482; } .anulada { font-weight: 800; color: #961f1a; }" +
    ".cliente { margin-top: 8px; font-size: 14px; } td, th { padding: 5px 3px; } td { border-color: #bcd9ec; }" +
    ".total { display: flex; justify-content: space-between; font-size: 17px; font-weight: 800; color: #0d5482; border-top: 1px solid; padding: 5px 3px; }" +
    ".nota { margin-top: 6px; } .pie { margin-top: 10px; }" +
    ".comanda { page-break-before: always; break-before: page; }";

  P.imprimirTicketRecepcion = function (datos, reimpresion, comanda) {
    var v = datos.venta, e = datos.empresa || {}, a = datos.afiliado || {};
    var items = datos.items || [];
    var a4 = datos.papel_recepcion === "A4";
    var estilo = ESTILO_TICKET + (a4 ?
      "@page { size: A4 portrait; margin: 8mm 10mm; } .copia { min-height: 135mm; page-break-inside: avoid; break-inside: avoid; }" +
      ".corte { margin: 5mm 0; border-top: 1px dashed #5d7690; }" :
      "@page { size: A5 portrait; margin: 9mm; } .copia + .copia { page-break-before: always; break-before: page; }");
    if (items.length > (a4 ? 4 : 8)) {
      estilo += "body { font-size: 11.5px; line-height: 1.2; } td, th { padding: 2px 3px; } .pie { margin-top: 5px; }";
    }
    var cliente = [a.nombre, a.dni ? "DNI " + documento(a.dni) : null, a.legajo ? "Legajo " + a.legajo : null, a.departamental].filter(Boolean).join(" · ");
    var pago = v.forma_pago === "MIXTO" ? (datos.pagos || []).map(function (p) {
      return (FORMAS[p.forma] || p.forma) + " " + P.f.pesos(p.importe);
    }).join(" · ") : FORMAS[v.forma_pago] || v.forma_pago;
    var anulada = v.estado === "ANULADA";
    function renglon(it) {
      var porDia = it.unidad === "DIA" && Number(it.dias) > 0;
      var cantidad = porDia ? P.f.numero(it.unidades) + " × " + P.f.numero(it.dias) + (Number(it.dias) === 1 ? " día" : " días") : P.f.cantidad(it.cantidad, it.unidad);
      var unidad = porDia ? "/día" : it.unidad === "KG" ? "/kg" : "";
      return h("tr", h("td", it.descripcion), h("td.num", cantidad), h("td.num", P.f.pesos(it.precio_unitario) + unidad), h("td.num", P.f.pesos(it.subtotal)));
    }
    function copia(marca, preparacion) {
      return h(preparacion ? "div.comanda" : "div.copia",
        h("div.cab",
          h("div", h("h1", e.nombre_predio || "AJB"), h("div", e.razon_social),
            h("div.gris", [e.direccion, e.cuit ? "CUIT " + e.cuit : null].filter(Boolean).join(" · ")),
            h("div", [v.boca, v.caja, v.usuario_nombre ? "Atendió " + v.usuario_nombre : null].filter(Boolean).join(" · "))),
          h("div.der", h("h1", "Ticket N° " + String(v.numero_ticket || v.id).padStart(6, "0")), h("div", P.f.fechaHora(v.fecha)),
            h("div.marca", marca), reimpresion ? h("strong", "REIMPRESIÓN") : null, anulada ? h("div.anulada", "VENTA ANULADA") : null)),
        cliente && !preparacion ? h("div.cliente", h("strong", cliente)) : null,
        h("table", h("thead", h("tr", h("th", "Detalle"), h("th.num", "Cantidad"), h("th.num", "Unitario"), h("th.num", "Importe"))),
          h("tbody", items.map(renglon))),
        h("div.pago", h("div.total", h("span", "Total"), h("span", P.f.pesos(v.total))),
          h("div", h("strong", "Pago · "), pago)),
        v.observaciones ? h("div.nota", h("strong", "Nota · "), v.observaciones) : null,
        h("div.pie", "Uso interno · ", e.leyenda || "Comprobante no válido como factura."));
    }
    return imprimirHtml(h("div", copia("ORIGINAL para Recepción"), a4 ? h("div.corte") : null, copia("DUPLICADO para la persona"),
      comanda ? copia("COMANDA · Preparación", true) : null), estilo, "Ticket " + (v.numero_ticket || v.id));
  };

  // La hoja y la consulta manual agrupan las mismas partes del pago.
  // Saldo de estadía y los descuentos no son cobros electrónicos de esta venta.
  var ELECTRONICOS = ["QR", "TRANSFERENCIA", "TARJETA_DEBITO", "TARJETA_CREDITO"];
  P.importesVentasRecepcion = function (pagos) {
    var efectivo = 0, electronico = 0, otros = 0;
    pagos.forEach(function (p) {
      var centavos = Math.round((p.importe == null ? p.total : p.importe) * 100);
      if (p.forma === "EFECTIVO") efectivo += centavos;
      else if (ELECTRONICOS.includes(p.forma)) electronico += centavos;
      else otros += centavos;
    });
    return { efectivo: efectivo / 100, electronico: electronico / 100, otros: otros / 100 };
  };

  // El ticket, la pantalla y la hoja A4 usan el mismo desglose. El QR forma
  // parte del subtotal electrónico, no se vuelve a sumar al total vendido.
  P.desgloseCierre = function (pagos) {
    var medios = pagos.map(function (p) { return { forma: p.forma || p.forma_pago, cantidad: p.cantidad, total: p.total }; });
    var grupos = P.importesVentasRecepcion(medios);
    var electronicos = medios.filter(function (p) { return ELECTRONICOS.includes(p.forma); });
    var otros = medios.filter(function (p) { return p.forma !== "EFECTIVO" && !ELECTRONICOS.includes(p.forma); });
    function incluir(lista, forma) {
      if (!lista.some(function (p) { return p.forma === forma; })) lista.push({ forma: forma, total: 0 });
    }
    incluir(electronicos, "QR");
    incluir(otros, "DESCUENTO");
    incluir(otros, "ORDEN_COMPRA");
    return { grupos: grupos, electronicos: electronicos, otros: otros };
  };

  P.periodoVentasRecepcion = function (datos) {
    var c = datos.cierre, t = datos.turno_actual;
    if (c) return c.caja + " · Cierre N° " + c.id + " · " + P.f.fechaHora(c.fecha);
    if (t) return t.caja + " · " + (t.turno_id ? "Turno actual" + (t.usuario_nombre ? " de " + t.usuario_nombre : "")
      : datos.ventas.length ? "Ventas sin cerrar" : "Sin turno abierto")
      + (t.ultimo_cierre_id ? " · Desde el cierre N° " + t.ultimo_cierre_id : " · Desde la primera apertura");
    return "Historial de todas las cajas y turnos · Del " + P.f.fecha(datos.desde) + " al " + P.f.fecha(datos.hasta);
  };

  // En las jornadas con varios cortes, el saldo que quedó pasa al siguiente.
  // Se suman las diferencias y los retiros, nunca los saldos ni los conteos.
  function arqueoDeCaja(a, importe) {
    var conceptos = {
      SALDO_APERTURA: "Saldo de apertura", INGRESO_DINERO: "Ingreso de dinero", RETIRO_DINERO: "Retiro de dinero",
      VENTA: "Venta en efectivo", ANULACION_VENTA: "Anulación de venta", OTROS: "Ajuste",
      CIERRE_CAJA: "Retiro al cerrar", CIERRE_TEMPORAL: "Retiro al cerrar", COBRO_LIQUIDACION: "Cobro de liquidación",
      SALDO_ESTADIA: "Saldo de estadía", LIQUIDACION_ESTADIA: "Liquidación de estadía", DIFERENCIA_RESERVA: "Diferencia de alojamiento",
      LIQUIDACION_SALIDA: "Liquidación de salida", ADICIONAL_ESTADIA: "Adicional de estadía", NOTA_CREDITO: "Nota de crédito",
    };
    var ingresos = 0, egresos = 0, retiros = 0;
    function centavos(n) { return Math.round(Number(n) * 100); }
    function sumar(clave) {
      if (a.cierres.some(function (x) { return x[clave] == null; })) return null;
      return a.cierres.reduce(function (s, x) { return s + centavos(x[clave]); }, 0);
    }
    function total(etiqueta, valor) { return h("div", etiqueta + " ", h("strong", valor == null ? "—" : P.f.pesos(valor / 100))); }
    function turno(t) {
      return h("tr", h("td", "N° " + t.id), h("td", t.usuario_nombre), h("td", P.f.fechaHora(t.inicio)), h("td", P.f.fechaHora(t.fin) || "—"));
    }
    function corte(x) {
      return h("tbody.corte",
        h("tr", h("td", "N° " + x.id, h("div.gris", P.f.fechaHora(x.fecha))),
          importe(x.saldo_inicial), importe(x.saldo_esperado), importe(x.efectivo_contado), importe(x.diferencia), importe(x.retiro), importe(x.queda_en_caja)),
        h("tr", h("td.nota-corte", { colspan: 7 }, "Cerró " + (x.usuario_nombre || "—"),
          " · Ingresos antes del cierre " + P.f.pesos(x.ingresos) + " · Egresos antes del cierre " + P.f.pesos(x.egresos),
          x.observaciones ? h("div", x.observaciones) : null)));
    }
    function movimiento(m) {
      var entra = m.tipo === "INGRESO", valor = centavos(m.importe);
      if (entra) ingresos += valor;
      else egresos += valor;
      if (m.concepto === "RETIRO_DINERO") retiros += entra ? -valor : valor;
      var concepto = conceptos[m.concepto] || m.concepto;
      var ticket = m.numero_ticket || m.venta_id;
      if (ticket) concepto += " N° " + ticket;
      var nota = m.observaciones;
      if (nota === "Venta N° " + ticket || nota === "Anulación de la venta N° " + ticket) nota = "";
      return h("tr", h("td", String(m.id)), h("td.fecha", P.f.fechaHora(m.fecha)), h("td", String(m.cierre_id)),
        h("td", concepto, m.recibo ? h("div", "Recibo " + m.recibo) : null, nota ? h("div.gris", nota) : null), h("td", m.usuario_nombre || "—"),
        entra ? importe(m.importe) : h("td"), entra ? h("td") : importe(m.importe));
    }
    var filas = a.movimientos.map(movimiento);
    var alCerrar = sumar("retiro");
    return {
      resumen: [
        a.turnos.length ? h("table.arqueo",
          h("thead", h("tr", h("th", "Turno"), h("th", "Cajero"), h("th", "Inicio"), h("th", "Fin"))),
          h("tbody", a.turnos.map(turno))) : null,
        h("h2", "Arqueo de caja ($)"),
        h("table.arqueo", h("thead", h("tr", h("th", "Cierre"), h("th.num", "Saldo anterior"), h("th.num", "Efectivo esperado"),
          h("th.num", "Contado"), h("th.num", "Diferencia"), h("th.num", "Retiro al cerrar"), h("th.num", "Saldo final"))), a.cierres.map(corte)),
      ],
      detalle: [
        h("h2", "Movimientos de caja ($)"),
        filas.length ? h("table.arqueo", h("thead", h("tr", h("th", "N°"), h("th", "Fecha y hora"), h("th", "Cierre"),
          h("th", "Concepto"), h("th", "Usuario"), h("th.num", "Ingreso"), h("th.num", "Egreso"))),
        h("tbody", filas), h("tbody", h("tr.total", h("td", { colspan: 5 }, "Total de movimientos"), importe(ingresos / 100), importe(egresos / 100))))
          : h("p.gris", "Sin movimientos de efectivo."),
        h("div.resumen.balance", total("Diferencia neta", sumar("diferencia")), total("Retiros durante la jornada", retiros),
          total("Retiros al cerrar", alCerrar), total("Total de retiros", alCerrar == null ? null : retiros + alCerrar)),
      ],
    };
  }

  P.imprimirVentasRecepcion = function (datos) {
    var c = datos.cierre, t = datos.turno_actual, empresa = datos.empresa;
    var arqueo = c && c.cierres && datos.arqueo;
    var titulo = arqueo ? "Cierre definitivo · " + c.boca : "Ventas de " + (c && c.boca || "Recepción");
    var periodo = P.periodoVentasRecepcion(datos);
    var formato = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    function importe(n) { return h("td.num", n == null ? "—" : formato.format(n)); }
    function medio(p) { return FORMAS[p.forma] || p.forma; }
    function totalMedio(p) { return h("div", medio(p) + " ", h("strong", P.f.pesos(p.total))); }
    function resumenCierre() {
      var d = P.desgloseCierre(datos.por_forma), grupos = d.grupos;
      return h("div.desglose-cierre",
        totalMedio({ forma: "EFECTIVO", total: grupos.efectivo }),
        h("div", "Pago electrónico ", h("strong", P.f.pesos(grupos.electronico)), h("div.detalle", d.electronicos.map(totalMedio))),
        h("div", "Otros ", h("strong", P.f.pesos(grupos.otros)), h("div.detalle", d.otros.map(totalMedio))),
        h("div", "Total vendido ", h("strong", P.f.pesos(datos.total))));
    }
    function importes(pagos, total) {
      var r = P.importesVentasRecepcion(pagos);
      return [importe(r.efectivo), importe(r.electronico), importe(r.otros), importe(total)];
    }
    function fila(v) {
      return h("tr", h("td", String(v.numero_ticket || v.id).padStart(6, "0")),
        h("td.fecha", P.f.fecha(v.fecha), h("div.gris", P.f.hora(v.fecha))),
        h("td.identidad", v.legajo || (v.dni ? ["DNI ", h("span.fecha", documento(v.dni))] : "—")),
        h("td.nombre", v.nombre || "Sin identificar", v.anulada ? h("div.anulada", "ANULADA") : null,
          v.usuario_nombre ? h("div.gris", "Atendió " + v.usuario_nombre) : null),
        h("td.medio", v.pagos.map(function (p) {
          return h("div", medio(p) + (v.pagos.length > 1 && !v.anulada ? " " + formato.format(p.importe) : ""));
        })),
        importes(v.anulada ? [] : v.pagos, v.anulada ? 0 : v.total));
    }
    var anuladas = datos.ventas.length - datos.confirmadas;
    var estilo = ESTILO_DOCUMENTO + "@page { size: A4 portrait; margin: 12mm 9mm; }" +
      "body { font-size: 11px; line-height: 1.25; } h1 { margin: 4px 0; font-size: 18px; }" +
      ".cab { display: block; padding-bottom: 6px; } thead { display: table-header-group; }" +
      "tr, .resumen { break-inside: avoid; page-break-inside: avoid; } th, td { padding: 3px; vertical-align: top; }" +
      "table { font-size: 8pt; } th { font-size: 7.5pt; letter-spacing: normal; vertical-align: bottom; }" +
      ".identidad { width: 10%; } .nombre { width: 24%; } .medio { width: 14%; } td.identidad, td.nombre { overflow-wrap: anywhere; }" +
      "td.num, .fecha, td:first-child { white-space: nowrap; } td:last-child, .anulada { font-weight: 700; }" +
      ".total td { border-top: 2px solid #0d5482; border-bottom: 0; padding-top: 6px; font-weight: 700; }" +
      ".medios { display: flex; flex-wrap: wrap; gap: 6px 20px; margin-top: 8px; } .anulada { color: #961f1a; }" +
      ".desglose-cierre { display: grid; grid-template-columns: 1fr 1.4fr 1.8fr 1fr; gap: 10px; font-variant-numeric: tabular-nums; }" +
      ".desglose-cierre strong { white-space: nowrap; } .desglose-cierre .detalle { margin-top: 5px; font-size: 10px; line-height: 1.5; }";
    var balance = arqueo && arqueoDeCaja(arqueo, importe);
    if (arqueo) estilo += "h2 { break-after: avoid; margin: 14px 0 4px; font-size: 12px; } .cab, .corte { break-inside: avoid; }" +
      ".arqueo { margin-top: 10px; } .arqueo td { overflow-wrap: anywhere; } .arqueo td:last-child { font-weight: normal; }" +
      ".arqueo .nota-corte { color: #36556f; white-space: normal; padding: 2px 3px 6px; } .corte tr:first-child td { border: none; }" +
      ".balance { display: flex; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 8px; border-top: 2px solid #0d5482; }" +
      ".balance strong { display: block; margin-top: 3px; font-size: 13px; white-space: nowrap; }" +
      "@page { @bottom-left { content: 'Cierre N° " + Number(c.id) + "'; font: 10px Arial; color: #36556f; }" +
      "@bottom-right { content: 'Página ' counter(page) ' de ' counter(pages); font: 10px Arial; color: #36556f; } }";
    var resumen = h("div.resumen", h("h2", "Totales por medio de pago"),
      c && c.cierres ? resumenCierre() : h("div.medios", datos.por_forma.map(totalMedio)),
      anuladas ? h("p.gris", "Las ventas anuladas no suman en los totales.") : null);
    var nodo = h("div",
      h("div.cab", h("div", [empresa.razon_social, empresa.nombre_predio].filter(Boolean).join(" · ")),
        h("h1", titulo), h("strong", periodo),
        arqueo && arqueo.cierres.length ? h("div", "Cerró " + (arqueo.cierres[arqueo.cierres.length - 1].usuario_nombre || "—")) : null,
        c && c.cierres && c.cierres.length > 1 ? h("div", "Incluye los cierres N° " + c.cierres.join(", ")) : null,
        c && c.reemplaza ? h("div", "Reemplaza al cierre N° " + c.reemplaza + ", que quedó anulado. Se conservaron las ventas del turno.") : null),
      balance ? [resumen, balance.resumen, h("h2", "Ventas por ticket")] : null,
      h("table",
        h("thead", h("tr", h("th", "Ticket"), h("th", "Fecha"), h("th", "Legajo / DNI"), h("th", "Apellido y nombre"),
          h("th", "Forma de pago"), h("th.num", "Efectivo"), h("th.num", "Pago electrónico"), h("th.num", "Otros"), h("th.num", "Total ($)"))),
        h("tbody", datos.ventas.map(fila)),
        h("tbody", h("tr.total", h("td", { colspan: 5 }, "Total · " + datos.confirmadas + (datos.confirmadas === 1 ? " confirmada" : " confirmadas") +
          " · " + anuladas + (anuladas === 1 ? " anulada" : " anuladas")),
          importes(datos.por_forma, datos.total)))),
      balance ? balance.detalle : resumen);
    return imprimirHtml(nodo, estilo, titulo + " " + (c ? "cierre " + c.id : t ? t.caja + " sin cerrar" : datos.desde + " al " + datos.hasta));
  };

  P.imprimirLiquidacion = function (datos) {
    var l = datos.liquidacion;
    var a = datos.afiliado || {};
    var e = datos.empresa || {};
    var estadia = datos.estadia;
    var esHaberes = l.forma_pago === "DESCUENTO_HABERES";
    var nodo = h("div",
      h("div.cab",
        h("div", h("h1", (e.razon_social || "Asociación Judicial Bonaerense")), h("div.gris", e.nombre_predio || ""), e.direccion ? h("div.gris", e.direccion) : null),
        h("div.der", h("h1", "Liquidación N° " + l.id), h("div.gris", "Emitida el " + P.f.fechaHora(l.fecha)), h("div", h("strong", l.estado === "PAGADA" ? "PAGADA" : l.estado === "ANULADA" ? "ANULADA" : "PENDIENTE DE PAGO")))),
      h("h2", "Afiliado"),
      h("div.datos",
        h("div", h("span", "Apellido y nombre"), h("strong", a.nombre || "")),
        h("div", h("span", "DNI"), h("strong", documento(a.dni) || "—")),
        h("div", h("span", "Legajo"), h("strong", a.legajo || "—")),
        h("div", h("span", "Departamental"), h("strong", a.departamental || "—")),
        estadia ? h("div", h("span", "Reserva"), h("strong", "T-" + estadia.reserva_id)) : h("div", h("span", "Período de consumos"), h("strong", P.f.fecha(l.desde) + " al " + P.f.fecha(l.hasta))),
        estadia ? null : h("div", h("span", "Consumos"), h("strong", String(l.ventas_cantidad || (datos.ventas || []).length)))),
      h("h2", estadia ? "Detalle del importe de la estadía" : esHaberes ? "Detalle de consumos con descuento de haberes" : "Detalle de consumos"),
      estadia ? h("table", h("thead", h("tr", h("th", "Movimiento"), h("th", "Fecha"), h("th.num", "Importe"))),
        h("tbody", estadia.lineas.map(function (m) {
          return h("tr", h("td", m.concepto), h("td", P.f.fechaHora(m.fecha)), h("td.num", P.f.pesos(m.importe)));
        }))) : h("table", h("thead", h("tr", h("th", "Ticket"), h("th", "Fecha"), h("th", "Boca"), h("th.num", "Importe"))),
        h("tbody", (datos.ventas || []).map(function (v) {
          return h("tr", h("td", "N° " + (v.numero_ticket || v.id)), h("td", P.f.fechaHora(v.fecha)), h("td", v.boca), h("td.num", P.f.pesos(v.total)));
        }))),
      h("div.totales",
        estadia ? null : h("div", h("span", "Total consumido"), h("strong", P.f.pesos(l.total_consumos))),
        Number(l.porcentaje_descuento) ? h("div", h("span", "Descuento (" + P.f.pct(l.porcentaje_descuento) + ")"), h("strong", "− " + P.f.pesos(Number(l.total_consumos) - Number(l.total)))) : null,
        h("div.final", h("span", "Total a pagar"), h("span", P.f.pesos(l.total))),
        h("div", h("span", "Forma de pago"), h("strong", FORMAS[l.forma_pago] || l.forma_pago)),
        esHaberes || Number(l.cuotas) > 1 ? h("div", h("span", "Cuotas"), h("strong", l.cuotas + " de " + P.f.pesos(l.valor_cuota))) : null,
        l.recibo ? h("div", h("span", "Recibo"), h("strong", l.recibo)) : null),
      esHaberes ? h("div.autorizacion",
        h("strong", "Autorización de descuento"), h("br"),
        "Yo, " + (a.nombre || "") + ", DNI " + (documento(a.dni) || "") + (a.legajo ? ", legajo N° " + a.legajo : "") + ". " +
        (e.texto_autorizacion || "") + " Importe total: " + P.f.pesos(l.total) + ", en " + l.cuotas + " cuota" + (Number(l.cuotas) === 1 ? "" : "s") + " de " + P.f.pesos(l.valor_cuota) + ".") : null,
      h("div.firmas", h("div", "Firma del afiliado"), h("div", "Aclaración"), h("div", "Firma y sello AJB")),
      h("div.pie", "Presentar este comprobante en la departamental" + (a.departamental ? " " + a.departamental : "") + " para " + (esHaberes ? "gestionar el descuento en el recibo de haberes." : "registrar el pago.") +
        " Generado por el sistema del predio el " + P.f.fechaHora(l.fecha) + (l.usuario_nombre ? " por " + l.usuario_nombre : "") + "."));
    return imprimirHtml(nodo, ESTILO_A4, "Liquidacion " + l.id);
  };

  // Comprobante de la estadía (no fiscal), con original para el huésped y duplicado para el predio.
  // datos: { reserva, empresa, predio, total, adicionales, cuenta, detalleAlojamiento, manual }
  var ESTILO_COMPROBANTE = ESTILO_A4 + ".copia { page-break-after: always; break-after: page; } .copia:last-child { page-break-after: auto; break-after: auto; }" +
    ".tipo-copia { display: inline-block; margin-top: 6px; padding: 3px 10px; border: 1.5px solid #0d5482; border-radius: 6px; font-weight: 800; letter-spacing: .08em; color: #0d5482; }" +
    ".no-fiscal { margin-top: 4px; font-size: 11px; font-weight: 700; color: #5d7690; text-transform: uppercase; letter-spacing: .04em; }" +
    ".rec-liq-detalle { display: block; font-size: 11px; color: #5d7690; font-weight: 400; } .der { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } tr.rec-liq-subtotal td, tr.rec-liq-subtotal th { font-weight: 800; border-top: 1px solid #bcd9ec; } tfoot td, tfoot th { padding: 9px 6px; font-size: 15px; font-weight: 800; color: #0d5482; border-top: 2px solid #0d5482; }" +
    "tbody th[scope=row] { text-align: left; font-weight: 600; font-size: 12.5px; text-transform: none; letter-spacing: 0; color: #12344d; border-bottom: 1px solid #e6f1f9; }" +
    ".pendiente { margin-top: 14px; padding: 10px 12px; border: 1px solid #f0c27a; border-radius: 8px; background: #fff8ea; }";
  P.imprimirComprobanteEstadia = function (datos) {
    var r = datos.reserva, e = datos.empresa || {}, a = datos.cuenta || { movimientos: [] };
    var emitido = P.f.fechaHora(new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace("T", " "));
    var tabla = P.recepcion.liquidacion(datos).querySelector("table");
    var sinDevolver = (datos.adicionales || []).filter(function (l) { return l.modalidad !== "VENTA" && l.fecha_desde && !l.devuelto; });
    var personas = (r.personas || []).map(function (p) { return p.apellido + ", " + p.nombre; }).join(" · ");
    var ingresaron = (r.personas || []).filter(function (p) { return p.entrada; });
    var salidaReal = ingresaron.length && ingresaron.every(function (p) { return p.salida; }) ? ingresaron.map(function (p) { return p.salida; }).sort().pop() : null;
    function copia(tipo) {
      return h("div.copia",
        h("div.cab",
          h("div", h("h1", e.razon_social || "Asociación Judicial Bonaerense"), h("div.gris", e.nombre_predio || datos.predio || ""), e.direccion ? h("div.gris", e.direccion) : null,
            e.cuit ? h("div.gris", "CUIT " + e.cuit) : null),
          h("div.der", h("h1", "Liquidación de la estadía"), h("div", h("strong", "Reserva T-" + r.id)), h("div.gris", "Emitido el " + emitido),
            h("div.no-fiscal", "Documento no válido como factura"), h("div.tipo-copia", tipo))),
        h("h2", "Titular y estadía"),
        h("div.datos",
          h("div", h("span", "Titular"), h("strong", r.titular_nombre || "")),
          h("div", h("span", "DNI"), h("strong", documento(r.titular_dni) || "—")),
          h("div", h("span", "Servicio"), h("strong", r.servicio || "")),
          h("div", h("span", "Recurso"), h("strong", (r.recursos || []).map(function (x) { return x.nombre; }).join(", ") || r.recurso || "—")),
          h("div", h("span", "Ingreso"), h("strong", P.f.fecha(r.fecha_inicio))),
          h("div", h("span", salidaReal ? "Salida" : "Salida prevista"), h("strong", P.f.fecha(salidaReal || r.fecha_fin)))),
        personas ? h("p", h("span.gris", "Pasajeros: "), personas) : null,
        h("h2", "Detalle"),
        tabla.cloneNode(true),
        sinDevolver.length ? h("div.pendiente", h("strong", "Artículos sin devolver: "), sinDevolver.map(function (l) { return l.nombre + " (" + l.cantidad + ")"; }).join(", ")) : null,
        h("div.firmas", h("div", "Firma del huésped"), h("div", "Aclaración"), h("div", "Firma y sello del predio")),
        h("div.pie", (tipo === "ORIGINAL" ? "Original para el huésped. " : "Duplicado para el predio. ") +
          "Liquidación interna de la estadía; cada pago tiene su recibo numerado. Los importes de la reserva original se verifican en Mi AJB."));
    }
    return imprimirHtml(h("div", copia("ORIGINAL"), copia("DUPLICADO")), ESTILO_COMPROBANTE, "Liquidacion T-" + r.id);
  };

  // ------------------------------------------------------------------ recibos y notas de crédito

  // Importe en letras para el «Son pesos…» del comprobante (hasta 99.999.999,99).
  var UNIDADES = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce",
    "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro",
    "veinticinco", "veintiséis", "veintisiete", "veintiocho", "veintinueve"];
  var DECENAS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
  var CENTENAS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];
  function menorMil(n, apocope) {
    if (!n) return "";
    if (n === 100) return "cien";
    var c = Math.floor(n / 100), r = n % 100, partes = [];
    if (c) partes.push(CENTENAS[c]);
    if (r) {
      var t = r < 30 ? UNIDADES[r] : DECENAS[Math.floor(r / 10)] + (r % 10 ? " y " + UNIDADES[r % 10] : "");
      // «veintiún mil», «treinta y un mil»: delante de «mil» y «millones» va la forma corta.
      if (apocope) t = t.replace(/veintiuno$/, "veintiún").replace(/uno$/, "un");
      partes.push(t);
    }
    return partes.join(" ");
  }
  function enLetras(importe) {
    var centavos = Math.round(Math.abs(Number(importe) || 0) * 100);
    var n = Math.floor(centavos / 100), resto = centavos % 100;
    var millones = Math.floor(n / 1000000), miles = Math.floor((n % 1000000) / 1000), unidades = n % 1000, partes = [];
    if (millones) partes.push(millones === 1 ? "un millón" : menorMil(millones, true) + " millones");
    if (miles) partes.push(miles === 1 ? "mil" : menorMil(miles, true) + " mil");
    if (unidades) partes.push(menorMil(unidades, false));
    return (partes.length ? partes.join(" ") : "cero") + " con " + ("0" + resto).slice(-2) + "/100";
  }
  P.enLetras = enLetras;

  // Original y duplicado entran en una A4 con línea de corte (como el talonario); si hay muchos renglones, el duplicado pasa a otra hoja.
  var ESTILO_RECIBO = "@page { size: A4; margin: 8mm 10mm; } * { box-sizing: border-box; } body { margin: 0; font-family: 'Segoe UI', Arial, sans-serif; font-size: 10px; color: #12344d; }" +
    ".copia { position: relative; border: 1.3px solid #0d5482; border-radius: 9px; padding: 7px 10px 6px; break-inside: avoid; page-break-inside: avoid; overflow: hidden; }" +
    ".corte { margin: 4mm 0; border-top: 1px dashed #7b8ea3; text-align: center; line-height: 0; } .corte span { background: #fff; padding: 0 8px; font-size: 8px; color: #7b8ea3; letter-spacing: .08em; }" +
    ".cab { display: grid; grid-template-columns: 1.35fr 1fr; gap: 10px; align-items: stretch; }" +
    ".emisor h1 { margin: 0; font-size: 13px; letter-spacing: .03em; text-transform: uppercase; color: #0d5482; } .emisor div { line-height: 1.3; color: #36556f; }" +
    ".emisor .predio { margin-top: 3px; font-size: 11.5px; font-weight: 800; color: #12344d; } .emisor .iva { margin-top: 2px; font-weight: 700; text-transform: uppercase; font-size: 8.5px; letter-spacing: .05em; }" +
    ".doc { border: 1.3px solid #0d5482; border-radius: 7px; padding: 5px 9px; line-height: 1.3; } .doc .tipo { font-size: 14px; font-weight: 800; letter-spacing: .08em; color: #0d5482; }" +
    ".doc .numero { font-size: 14.5px; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: .02em; } .doc .no-fiscal { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #5d7690; }" +
    ".copia-tipo { display: inline-block; margin-top: 3px; padding: 0 8px; border: 1.3px solid #0d5482; border-radius: 5px; font-size: 8.5px; font-weight: 800; letter-spacing: .1em; color: #0d5482; }" +
    ".cliente { margin-top: 6px; display: grid; grid-template-columns: 1.7fr 1fr 1fr 1.2fr; gap: 2px 10px; padding: 5px 9px; border: 1px solid #bcd9ec; border-radius: 7px; }" +
    ".cliente span { display: block; font-size: 8px; text-transform: uppercase; letter-spacing: .05em; color: #5d7690; } .cliente strong { font-size: 10.5px; }" +
    ".estadia, .corrige, .observacion { margin-top: 4px; line-height: 1.35; } .estadia b, .corrige b, .observacion b { color: #36556f; }" +
    ".corrige { padding: 3px 8px; border-left: 3px solid #0d5482; background: #f3f8fc; }" +
    "table { width: 100%; border-collapse: collapse; margin-top: 5px; } th { text-align: left; font-size: 8px; text-transform: uppercase; letter-spacing: .05em; color: #36556f; border-bottom: 1.3px solid #0d5482; padding: 2px 6px; }" +
    "td { padding: 3px 6px; border-bottom: 1px solid #e6f1f9; vertical-align: top; } .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } td small { display: block; color: #5d7690; font-size: 8.5px; }" +
    "tfoot td { border-bottom: 0; border-top: 1.6px solid #0d5482; font-size: 12.5px; font-weight: 800; color: #0d5482; padding-top: 4px; }" +
    ".letras { margin-top: 3px; font-style: italic; } .saldo { margin-top: 2px; color: #36556f; }" +
    ".firmas { display: grid; grid-template-columns: 1fr 1fr; gap: 34px; margin-top: 22px; } .firmas div { border-top: 1px solid #12344d; padding-top: 2px; text-align: center; font-size: 8.5px; color: #36556f; }" +
    ".pie { margin-top: 5px; display: flex; justify-content: space-between; gap: 12px; font-size: 8px; color: #5d7690; } .pie .leyenda { font-weight: 700; }" +
    ".sello { position: absolute; top: 46%; left: 50%; transform: translate(-50%, -50%) rotate(-14deg); padding: 2px 20px; border: 4px solid rgba(179, 38, 30, .28); border-radius: 12px;" +
    " font-size: 44px; font-weight: 900; letter-spacing: .14em; color: rgba(179, 38, 30, .28); white-space: nowrap; }";

  function dato(etiqueta, valor) { return h("div", h("span", etiqueta), h("strong", valor === null || valor === undefined || valor === "" ? "—" : valor)); }

  /**
   * Recibo o nota de crédito (no fiscal) con original para el titular y duplicado para el predio, uno debajo
   * del otro con línea de corte (si no entran, el duplicado sale en otra hoja).
   * c: GET /contable/comprobantes/:id o `datos` de la operación recién hecha. opciones: { reimpresion }
   */
  P.imprimirComprobante = function (c, opciones) {
    opciones = opciones || {};
    var e = c.emisor || {}, cl = c.cliente || {}, es = c.estadia || {}, nc = c.tipo === "NOTA_CREDITO";
    var ahora = P.f.fechaHora(new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace("T", " "));
    var medio = FORMAS[c.medio] || c.medio || "—";
    var recurso = [es.recurso, es.numero_parcela ? (/parcela/i.test(es.recurso || "") ? "N° " : "Parcela ") + es.numero_parcela : null].filter(Boolean).join(" ");
    var estadia = [es.servicio, recurso || null, es.ubicacion ? "Ubicación: " + es.ubicacion : null,
      es.fecha_inicio ? "del " + P.f.fecha(es.fecha_inicio) + " al " + P.f.fecha(es.fecha_fin) : null,
      es.personas ? es.personas + (es.personas === 1 ? " persona" : " personas") : null].filter(Boolean).join(" · ");
    var vehiculos = (es.vehiculos || []).map(function (v) { return v.patente + (v.sector ? " (sector " + v.sector + ")" : ""); }).join(", ");
    var saldo = c.saldo ? Number(c.saldo.total) : null;
    var devoluciones = (c.notas_credito || []).filter(function (n) { return n.estado === "EMITIDO"; });
    var sello = c.estado === "ANULADO" ? (nc ? "ANULADA" : "ANULADO") : null;
    function renglon(l) {
      var a = l.articulo;
      var extra = a ? [a.modalidad === "VENTA" ? "Compra" : "Alquiler", P.recepcion ? P.recepcion.detalleArticulo(a) : null, a.fecha_desde && P.recepcion ? P.recepcion.periodo(a) : null].filter(Boolean).join(" · ") : l.detalle;
      return h("tr", h("td", l.texto, extra ? h("small", extra) : null), h("td.num", P.f.pesos(l.importe)));
    }
    function copia(tipo) {
      return h("div.copia",
        sello ? h("div.sello", sello) : null,
        h("div.cab",
          h("div.emisor",
            h("h1", e.razon_social || "Asociación Judicial Bonaerense"),
            e.domicilio_legal ? h("div", e.domicilio_legal) : null,
            e.telefono || e.correo ? h("div", [e.telefono ? "Tel. " + e.telefono : null, e.correo].filter(Boolean).join(" · ")) : null,
            h("div.predio", e.nombre_predio || ""),
            e.direccion ? h("div", e.direccion) : null,
            e.condicion_iva ? h("div.iva", e.condicion_iva) : null),
          h("div.doc",
            h("div.tipo", nc ? "NOTA DE CRÉDITO" : "RECIBO"),
            h("div.numero", "N° " + c.codigo),
            h("div", "Fecha: " + P.f.fechaHora(c.fecha)),
            e.cuit ? h("div", "CUIT: " + e.cuit) : null,
            e.iibb ? h("div", "Ingresos Brutos (Conv. Multilateral): " + e.iibb) : null,
            e.inicio_actividades ? h("div", "Inicio de actividades: " + e.inicio_actividades) : null,
            h("div.no-fiscal", "Comprobante no válido como factura"),
            h("div.copia-tipo", tipo))),
        h("div.cliente",
          dato("Señor/a", cl.nombre ? cl.nombre + (cl.afiliado ? " (afiliado)" : " (particular)") : null), dato("DNI", documento(cl.dni) || null), dato("Legajo", cl.legajo),
          dato("Condición frente al IVA", cl.condicion_iva || "Consumidor final"),
          dato("Domicilio", cl.domicilio), dato(cl.afiliado ? "Departamental" : "Localidad", cl.departamental),
          dato(nc ? "Se devuelve en" : "Forma de pago", medio), dato("Reserva", es.reserva_id ? "T-" + es.reserva_id : null)),
        estadia || vehiculos ? h("div.estadia", estadia ? [h("b", "Estadía: "), estadia] : null, vehiculos ? [estadia ? " · " : null, h("b", "Vehículos: "), vehiculos] : null) : null,
        nc && (c.origen || c.motivo) ? h("div.corrige", c.origen ? [h("b", "Corrige al recibo "), c.origen.codigo + " del " + P.f.fecha(c.origen.fecha) + " por " + P.f.pesos(c.origen.total) + ". "] : null,
          c.motivo ? [h("b", "Motivo: "), c.motivo] : null) : null,
        h("table", h("thead", h("tr", h("th", nc ? "Concepto devuelto" : "Concepto"), h("th.num", "Importe"))),
          h("tbody", (c.renglones || []).map(renglon)),
          h("tfoot", h("tr", h("td", nc ? "Total devuelto" : "Total recibido"), h("td.num", P.f.pesos(c.total))))),
        h("div.letras", (nc ? "Se devuelve la suma de pesos " : "Recibimos la suma de pesos ") + enLetras(c.total) + "."),
        saldo == null ? null : h("div.saldo", "Saldo de la estadía después de este comprobante: " +
          (Math.abs(saldo) < 0.005 ? "saldada." : saldo > 0 ? P.f.pesos(saldo) + " por cobrar." : P.f.pesos(-saldo) + " a favor del titular.")),
        devoluciones.length ? h("div.saldo", "Devoluciones de este recibo: " + devoluciones.map(function (n) { return n.codigo + " por " + P.f.pesos(n.total); }).join(", ") + ".") : null,
        c.observacion ? h("div.observacion", h("b", "Observación: "), c.observacion) : null,
        h("div.firmas", nc ? [h("div", "Recibí conforme la devolución · Firma y aclaración del titular"), h("div", "Firma y sello por el predio")]
          : [h("div", "Firma y aclaración de quien recibe por el predio"), h("div", "Sello del predio")]),
        h("div.pie", h("span.leyenda", e.leyenda_comprobante || "Documento no válido como factura."),
          h("span", (tipo === "ORIGINAL" ? "Original para el titular" : "Duplicado para el predio") + (c.usuario_nombre ? " · Emitió " + c.usuario_nombre : "") +
            (opciones.reimpresion ? " · Reimpreso el " + ahora : ""))));
    }
    return imprimirHtml(h("div", copia("ORIGINAL"), h("div.corte", h("span", "✂ CORTAR AQUÍ")), copia("DUPLICADO")), ESTILO_RECIBO, c.nombre + " " + c.codigo);
  };

  // La pantalla y el impreso comparten los datos originales. Un faltante no equivale a cero.
  P.presentarCompraAnterior = function (datos) {
    var c = datos.compra;
    var unitario = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2, maximumFractionDigits: 6 });
    function dinero(v) { return v == null ? "Sin dato" : P.f.pesos(v); }
    function fecha(v) { return v ? (P.f.hora(v) ? P.f.fechaHora(v) : P.f.fecha(v)) : "Sin dato"; }
    return {
      titulo: "Compra N° " + c.codigo + " · Sistema anterior",
      proveedor: c.proveedor || "Proveedor sin registrar",
      anulada: c.estado === "ANULADA" ? "Compra anulada" + (c.anulada_fecha ? " el " + fecha(c.anulada_fecha) : "") : null,
      campos: [
        ["Fecha de carga", fecha(c.fecha_carga)], ["Boca", c.boca || "Sin dato"], ["Empresa", c.empresa],
        ["Factura", c.factura || "Sin dato"], ["Fecha de factura", fecha(c.fecha_factura)], ["Total original", dinero(c.total)],
        ["Remito", c.remito || "Sin dato"], ["Fecha de remito", fecha(c.fecha_remito)],
      ],
      items: (datos.items || []).map(function (i) {
        return { producto: i.producto || "Producto sin identificar", cantidad: i.cantidad == null ? "Sin dato" : P.f.numero(i.cantidad),
          unitario: i.precio_unitario == null ? "Sin dato" : unitario.format(i.precio_unitario), subtotal: dinero(i.subtotal),
          anulado: i.anulada_fecha ? "Anulado el " + fecha(i.anulada_fecha) : null };
      }),
      suma: dinero(c.total_items), observaciones: c.observaciones,
    };
  };

  P.imprimirCompraAnterior = function (datos) {
    var d = P.presentarCompraAnterior(datos);
    var nodo = h("div",
      h("div.cab", h("div", h("h1", d.titulo), h("strong", d.proveedor)), h("div.der", "Consulta histórica · Miramar")),
      d.anulada ? h("p", h("strong", d.anulada)) : null,
      h("div.datos", d.campos.map(function (campo) { return h("div", h("span", campo[0]), h("strong", campo[1])); })),
      h("h2", "Productos en sus unidades originales"),
      h("table", h("thead", h("tr", h("th", "Producto"), h("th.num", "Cantidad"), h("th.num", "Precio unitario"), h("th.num", "Subtotal"))),
        h("tbody", d.items.map(function (i) {
          return h("tr", h("td", i.producto, i.anulado ? h("div", h("strong", i.anulado)) : null),
            h("td.num", i.cantidad), h("td.num", i.unitario), h("td.num", i.subtotal));
        }))),
      h("div.totales", h("div", h("span", "Suma de renglones sin anular"), h("strong", d.suma))),
      d.observaciones ? h("p", d.observaciones) : null);
    return P.imprimirHtml(nodo, ESTILO_A4 + ".datos,tr,.totales { break-inside: avoid; } body { overflow-wrap: anywhere; }", d.titulo);
  };

  P.imprimirCompra = function (datos) {
    var c = datos.compra;
    var temporal = c.estado === "TEMPORAL" || c.estado === "DESCARTADA";
    var conFactura = !temporal && c.total_factura != null;
    var ajuste = conFactura ? P.redondear(Number(c.total_factura) - Number(c.total_items), 2) : 0;
    var nodo = h("div",
      h("div.cab", h("div", h("h1", (temporal ? "Recepción temporal N° " : "Compra N° ") + c.id), h("div.gris", c.proveedor + (c.proveedor_cuit ? " · CUIT " + c.proveedor_cuit : ""))),
        h("div.der", c.factura ? h("div", "Factura " + c.factura + " del " + P.f.fecha(c.fecha_factura)) : null, c.remito ? h("div", "Remito " + c.remito + " del " + P.f.fecha(c.fecha_remito)) : null,
          h("div.gris", "Cargada el " + P.f.fechaHora(c.fecha_creacion) + " por " + (c.creado_por || "")))),
      c.estado === "TEMPORAL" ? h("p", "Mercadería recibida. Pendiente de factura definitiva.") : null,
      c.estado === "ANULADA" || c.estado === "DESCARTADA" ? h("p", h("strong", c.estado + " · " + (c.anulacion_motivo || ""))) : null,
      h("table", h("thead", h("tr", h("th", "Producto"), h("th.num", "Cantidad"), h("th.num", "Unitario"), h("th.num", "Anterior"), h("th.num", "Margen"), h("th.num", "Total"))),
        h("tbody", (datos.items || []).map(function (i) {
          return h("tr", h("td", i.producto), h("td.num", P.f.numero(i.cantidad)), h("td.num", P.f.costo(i.precio_unitario)), h("td.num", P.f.costo(i.precio_anterior)), h("td.num", P.f.pct(i.margen)), h("td.num", P.f.pesos(i.subtotal)));
        }))),
      h("div.totales",
        ajuste ? h("div", h("span", "Suma de productos"), h("strong", P.f.pesos(c.total_items))) : null,
        ajuste ? h("div", h("span", "Redondeo"), h("strong", P.f.pesos(ajuste))) : null,
        h("div.final", h("span", temporal ? "Total provisorio" : conFactura ? "Total de la factura" : "Total"), h("span", P.f.pesos(conFactura ? c.total_factura : c.total_items)))),
      c.observaciones ? h("p", c.observaciones) : null);
    return P.imprimirHtml(nodo, ESTILO_A4, "Compra " + c.id);
  };
})();
