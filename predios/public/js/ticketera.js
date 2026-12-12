/* Los controladores de texto de las cajas sólo comparten el juego ASCII.
   Armar renglones reales permite conservar espacios, columnas y separadores en papel. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P;

  function imprimible(valor) {
    return String(valor == null ? "" : valor).toUpperCase()
      .replace(/N[º°]/g, "NRO.").replace(/[¡¿]/g, "").replace(/×/g, "X")
      .replace(/[·•–—−]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
      .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/\u2044/g, "/")
      .replace(/[^ -~]/g, " ").replace(/\s+/g, " ").trim();
  }

  function Papel(ancho) {
    this.columnas = Number(ancho) === 58 ? 32 : 40;
    this.lineas = [];
  }

  Papel.prototype.texto = function (valor, alinear) {
    var resto = imprimible(valor);
    while (resto) {
      var corte = resto.length;
      if (corte > this.columnas) {
        corte = resto.lastIndexOf(" ", this.columnas);
        if (corte < 1) corte = this.columnas;
      }
      var renglon = resto.slice(0, corte);
      var libre = this.columnas - renglon.length;
      var margen = alinear === "derecha" ? libre : alinear === "centro" ? Math.floor(libre / 2) : 0;
      this.lineas.push(" ".repeat(margen) + renglon);
      resto = resto.slice(corte).trim();
    }
  };

  Papel.prototype.par = function (izquierda, derecha) {
    var izq = imprimible(izquierda);
    var der = imprimible(derecha);
    var espacio = this.columnas - izq.length - der.length;
    if (izq && der && espacio > 0) this.lineas.push(izq + " ".repeat(espacio) + der);
    else {
      this.texto(izq);
      this.texto(der, "derecha");
    }
  };

  Papel.prototype.separar = function () { this.lineas.push("-".repeat(this.columnas)); };

  Papel.prototype.firma = function (etiqueta) {
    this.lineas.push("", "", "");
    this.lineas.push(etiqueta + ": " + "_".repeat(this.columnas - etiqueta.length - 2));
  };

  Papel.prototype.terminar = function (clase) {
    // La marca final obliga a avanzar el rollo aunque el driver suprima márgenes vacíos.
    var corte = "-" + " ".repeat(this.columnas - 2) + "-";
    return P.h("pre." + clase, this.lineas.concat(["", "", "", "", "", "", corte]).join("\n"));
  };

  function encabezado(p, e, v, marca) {
    p.par("AJB-GESTION", e.nombre_predio);
    p.texto("USO INTERNO", "centro");
    if (marca) p.texto(marca, "centro");
    p.par(v.boca, v.caja);
  }

  function fechaHora(p, fecha) {
    p.par("FECHA: " + P.f.fecha(fecha), "HORA: " + P.f.hora(fecha));
  }

  function referenciaVenta(p, v, reimpresion) {
    p.separar();
    p.texto("TICKET NRO: " + String(v.id).padStart(6, "0"));
    fechaHora(p, v.fecha);
    if (reimpresion) p.texto("*** REIMPRESION ***", "centro");
    if (v.estado === "ANULADA") p.texto("*** VENTA ANULADA ***", "centro");
  }

  function datosAfiliado(p, a) {
    if (a.nombre) p.texto("AFILIADO: " + a.nombre);
    if (a.legajo) p.texto("LEGAJO: " + a.legajo);
    if (a.dni) p.texto("DNI: " + P.documento(a.dni));
    if (a.departamental) p.texto("DEPARTAMENTAL: " + a.departamental);
  }

  function saldoDisponible(p, v, a) {
    if (v.estado !== "ANULADA" && a.disponible != null) p.par("SALDO DISPONIBLE", P.f.pesos(a.disponible));
  }

  function columnasProducto(p, cantidad, unitario, total) {
    var finUnitario = Math.round(p.columnas * 0.62);
    // Ante importes grandes, acortar primero los espacios y conservar cada cifra.
    finUnitario = Math.max(finUnitario, cantidad.length + 1 + unitario.length);
    finUnitario = Math.min(finUnitario, p.columnas - 1 - total.length);
    var espacio = finUnitario - cantidad.length - unitario.length;
    if (espacio >= 1) {
      p.lineas.push(cantidad + " ".repeat(espacio) + unitario + total.padStart(p.columnas - finUnitario));
    } else {
      p.par("CANTIDAD", cantidad);
      p.par("IMP.UNIT.", unitario);
      p.par("IMP.TOTAL", total);
    }
  }

  function importeDetalle(importe) { return imprimible(P.f.pesos(importe)).replace(/^\$\s*/, ""); }

  function comprobante(datos, reimpresion, marca, talon) {
    var p = new Papel(datos.ancho);
    var v = datos.venta, e = datos.empresa || {};
    var preparacion = marca === "COMANDA - PREPARACION";
    encabezado(p, e, v, marca);
    var forma = P.FORMAS[v.forma_pago] || v.forma_pago;
    if (talon && v.forma_pago !== "MIXTO") forma = talon.orden ? P.FORMAS.ORDEN_COMPRA : "DESCUENTO";
    p.texto("PAGO: " + forma);
    referenciaVenta(p, v, reimpresion);
    if (v.usuario_nombre) p.texto("ATENDIO: " + v.usuario_nombre);
    p.separar();
    p.texto("DETALLE");
    columnasProducto(p, "CANTIDAD", "IMP.UNIT.", "IMP.TOTAL");
    p.separar();
    (datos.items || []).forEach(function (it) {
      p.texto(it.descripcion);
      // Los pesables salen en kilos con precio por kilo (0,485 KG  22.000,00/KG  10.670,00).
      var kg = it.unidad === "KG";
      // Los alquileres, por día: unidades y días con el precio de cada día (2 X 3 DIAS  10.000,00/DIA  60.000,00).
      var porDia = it.unidad === "DIA" && Number(it.dias) > 0;
      var cantidad = porDia ? P.f.numero(it.unidades) + " X " + P.f.numero(it.dias) + (Number(it.dias) === 1 ? " DIA" : " DIAS")
        : kg ? P.f.kilos(it.cantidad).toUpperCase() : P.f.numero(it.cantidad);
      columnasProducto(p, imprimible(cantidad),
        importeDetalle(it.precio_unitario) + (kg ? "/KG" : porDia ? "/DIA" : ""), importeDetalle(it.subtotal));
    });
    p.separar();
    p.par("IMPORTE TOTAL", P.f.pesos(v.total));
    (datos.pagos || []).forEach(function (pago) { if (v.forma_pago === "MIXTO") p.par(P.FORMAS[pago.forma] || pago.forma, P.f.pesos(pago.importe)); });
    if (v.recibido != null) {
      p.par("RECIBIDO", P.f.pesos(v.recibido));
      p.par("VUELTO", P.f.pesos(v.vuelto || 0));
    }
    if (v.codigo_pago) p.texto("CODIGO DE PAGO: " + v.codigo_pago);
    if (v.observaciones) { p.separar(); p.texto("NOTA: " + v.observaciones); }
    if (datos.afiliado && !preparacion && (!talon || talon.orden)) {
      p.separar();
      datosAfiliado(p, datos.afiliado);
      if (talon) saldoDisponible(p, v, datos.afiliado);
    }
    if (e.razon_social || e.cuit || e.direccion || e.leyenda) {
      p.separar();
      p.texto(e.razon_social);
      if (e.cuit) p.texto("CUIT: " + e.cuit);
      p.texto(e.direccion);
      p.texto(e.leyenda);
    }
    return p.terminar(preparacion ? "comanda" : "cliente");
  }

  function talonDescuento(datos, reimpresion, talon) {
    var p = new Papel(datos.ancho);
    var v = datos.venta, e = datos.empresa || {}, a = datos.afiliado || {};
    encabezado(p, e, v, talon.orden ? "ORDEN DE COMPRA" : "TALON DE DESCUENTO");
    referenciaVenta(p, v, reimpresion);
    p.par("IMPORTE", P.f.pesos(talon.importe));
    saldoDisponible(p, v, a);
    p.separar();
    if (v.estado === "ANULADA") p.texto(talon.orden ? "ORDEN DE COMPRA ANULADA" : "DESCUENTO ANULADO", "centro");
    else String(e.texto_autorizacion || "").split(/\r?\n/).forEach(function (linea) { p.texto(linea); });
    p.separar();
    datosAfiliado(p, a);
    if (v.estado !== "ANULADA") p.firma("FIRMA");
    return p.terminar("talon");
  }

  function imprimir(partes, ancho, titulo) {
    var angosto = Number(ancho) === 58;
    var estilo = "@page { size: auto; margin: 0; } * { box-sizing: border-box; }" +
      "html, body { padding: 0; margin: 0; color: #000; background: white; }" +
      "pre { width: " + (angosto ? 48 : 72) + "mm; margin: 0 auto; padding: 2mm 0 0; " +
      "font: " + (angosto ? "7pt" : "8.4pt") + "/4mm 'Courier New', monospace; white-space: pre; orphans: 1; widows: 1; }" +
      ".comanda, .corte { page-break-before: always; break-before: page; }";
    return P.imprimirHtml(P.h("div", partes), estilo, titulo);
  }

  P.imprimirTicket = function (datos, opciones) {
    opciones = opciones || {};
    var comanda = opciones.comanda === undefined ? datos.imprimir_comanda : opciones.comanda;
    var reimpresion = opciones.reimpresion || datos.reimpresion;
    var descuento = Number(datos.venta.importe_haberes)>0 || ["DESCUENTO", "DESCUENTO_HABERES"].includes(datos.venta.forma_pago);
    if (datos.recepcion) return P.imprimirTicketRecepcion(datos, reimpresion, descuento, comanda);
    // En un pago combinado se firma sólo la parte de la orden.
    var parteOrden = (datos.pagos || []).find(function (p) { return p.forma === "ORDEN_COMPRA"; });
    var orden = !!parteOrden || datos.venta.forma_pago === "ORDEN_COMPRA" || datos.orden_compra;
    var talon = orden || descuento ? { orden: orden, importe: parteOrden ? parteOrden.importe : datos.venta.importe_haberes || datos.venta.total } : null;
    var partes = [comprobante(datos, reimpresion, comanda ? "CLIENTE" : "", talon)];
    if (talon) partes.push(talonDescuento(datos, reimpresion, talon));
    if (comanda) partes.push(comprobante(datos, reimpresion, "COMANDA - PREPARACION", talon));
    return imprimir(partes, datos.ancho, "Ticket " + datos.venta.id);
  };

  // ------------------------------------------------------------------ cierres de caja
  function negativo(importe) { return "- " + P.f.pesos(importe); }

  function lineaDiferencia(p, diferencia, prefijo) {
    var d = Number(diferencia) || 0;
    p.par((prefijo ? prefijo + " " : "") + (d === 0 ? "SIN DIFERENCIA" : d > 0 ? "SOBRANTE" : "FALTANTE"), P.f.pesos(Math.abs(d)));
  }

  function esRelevo(c) { return c.tipo === "TEMPORAL" && c.autorizacion === "RELEVO"; }

  function datosDelCierre(p, c) {
    var relevo = esRelevo(c);
    p.texto((relevo ? "RELEVO SIN CIERRE NRO: " : c.tipo === "TEMPORAL" ? "CIERRE TEMPORAL NRO: " : "CIERRE DE CAJA NRO: ") + String(c.id).padStart(6, "0"));
    fechaHora(p, c.fecha);
    if (relevo && c.turno_usuario_nombre) p.texto("TURNO DE: " + c.turno_usuario_nombre);
    if (c.usuario_nombre) p.texto((relevo ? "TOMO LA CAJA: " : "CERRO: ") + c.usuario_nombre);
    if (c.turno_inicio) p.texto("TURNO DESDE: " + P.f.fechaHora(c.turno_inicio));
  }

  function estadoDelCierre(p, c) {
    if (c.tipo === "TEMPORAL" && c.estado !== "CERRADO") {
      p.texto("FALTA EL CIERRE DEFINITIVO", "centro");
      p.texto("LO HACE UN ADMINISTRADOR", "centro");
      p.texto(esRelevo(c) ? "AL RECIBIR LA BOLSA" : "AL RECIBIR LAS BOLSAS", "centro");
    } else if (c.definitivo_usuario_nombre && (c.tipo === "TEMPORAL" || c.definitivo_usuario_nombre !== c.usuario_nombre)) {
      p.texto((c.tipo === "TEMPORAL" ? "CIERRE DEFINITIVO: " : "AUTORIZO: ") + c.definitivo_usuario_nombre);
      if (c.tipo === "TEMPORAL" && c.definitivo_fecha) p.texto("EL " + P.f.fechaHora(c.definitivo_fecha));
    }
  }

  // Ticket de una bolsa del cierre temporal: va adentro de la bolsa, con los billetes.
  function etiquetaBolsa(datos, cual, ancho, corte) {
    var c = datos.cierre, e = datos.empresa || {}, ef = datos.efectivo || {};
    var ventas = cual === "ventas";
    var p = new Papel(ancho);
    encabezado(p, e, c, "BOLSA " + (ventas ? "1" : "2") + " DE 2");
    p.texto(ventas ? "RECAUDACION (VENTAS Y COBROS)" : "CAMBIO (SALDO INICIAL Y AGREGADOS)", "centro");
    p.separar();
    datosDelCierre(p, c);
    p.separar();
    if (ventas) {
      p.par("VENTAS EN EFECTIVO", P.f.pesos(ef.ventas || 0));
      if (Number(ef.anulaciones)) p.par("ANULACIONES", negativo(ef.anulaciones));
      if (Number(ef.otros_cobros)) p.par("OTROS COBROS", P.f.pesos(ef.otros_cobros));
      if (Number(ef.retiros)) p.par("RETIROS DEL DIA", negativo(ef.retiros));
    } else {
      p.par("SALDO INICIAL", P.f.pesos(ef.saldo_inicial || 0));
      if (Number(ef.agregados)) p.par("AGREGADOS EN EL DIA", P.f.pesos(ef.agregados));
    }
    var esperado = Number(ventas ? c.esperado_ventas : c.esperado_cambio) || 0;
    var declarado = Number(ventas ? c.efectivo_ventas : c.efectivo_cambio) || 0;
    p.par("ESPERADO EN LA BOLSA", P.f.pesos(esperado));
    p.separar();
    p.texto("EN ESTA BOLSA", "centro");
    p.texto(P.f.pesos(declarado), "centro");
    lineaDiferencia(p, declarado - esperado);
    if (c.estado === "CERRADO") {
      var recibido = ventas ? c.recibido_ventas : c.recibido_cambio;
      p.separar();
      p.texto("RECIBIDA POR: " + (c.definitivo_usuario_nombre || ""));
      if (recibido != null) p.par("RECIBIDO", P.f.pesos(recibido));
    } else {
      p.separar();
      p.texto("GUARDAR CON LOS BILLETES HASTA QUE UN ADMINISTRADOR LA RECIBA", "centro");
    }
    p.firma("FIRMA DEL CAJERO");
    p.firma("FIRMA DE QUIEN RECIBE");
    return p.terminar(corte ? "cierre.corte" : "cierre");
  }

  // Ticket de la bolsa única de un relevo sin cierre: todo el efectivo que esperaba el
  // sistema, sin contar. Lo guarda quien tomó la caja hasta que Administración lo recibe.
  function etiquetaRelevo(datos, ancho, corte) {
    var c = datos.cierre, e = datos.empresa || {}, ef = datos.efectivo || {};
    var p = new Papel(ancho);
    encabezado(p, e, c, "BOLSA UNICA - SIN CONTAR");
    p.texto("RELEVO SIN CIERRE", "centro");
    p.separar();
    datosDelCierre(p, c);
    p.separar();
    p.par("SALDO INICIAL", P.f.pesos(ef.saldo_inicial || 0));
    if (Number(ef.agregados)) p.par("AGREGADOS EN EL DIA", P.f.pesos(ef.agregados));
    p.par("VENTAS EN EFECTIVO", P.f.pesos(ef.ventas || 0));
    if (Number(ef.anulaciones)) p.par("ANULACIONES", negativo(ef.anulaciones));
    if (Number(ef.otros_cobros)) p.par("OTROS COBROS", P.f.pesos(ef.otros_cobros));
    if (Number(ef.retiros)) p.par("RETIROS DEL DIA", negativo(ef.retiros));
    p.separar();
    p.texto("EFECTIVO ESPERADO EN ESTA BOLSA", "centro");
    p.texto(P.f.pesos(c.efectivo_ventas), "centro");
    p.texto("NADIE LO CONTO TODAVIA", "centro");
    p.separar();
    if (c.estado === "CERRADO") {
      p.texto("RECIBIDA POR: " + (c.definitivo_usuario_nombre || ""));
      if (c.recibido_ventas != null) p.par("RECIBIDO", P.f.pesos(c.recibido_ventas));
    } else {
      p.texto("GUARDAR CON LOS BILLETES HASTA QUE UN ADMINISTRADOR LA RECIBA Y LA CUENTE", "centro");
    }
    p.firma("FIRMA DE QUIEN TOMO LA CAJA");
    p.firma("FIRMA DE QUIEN RECIBE");
    return p.terminar(corte ? "cierre.corte" : "cierre");
  }

  function resumenCierre(datos, ancho) {
    var c = datos.cierre, e = datos.empresa || {}, ef = datos.efectivo;
    var temporal = c.tipo === "TEMPORAL";
    var relevo = esRelevo(c);
    var p = new Papel(ancho);
    encabezado(p, e, c, relevo ? "*** RELEVO SIN CIERRE ***" : temporal ? "*** CIERRE TEMPORAL ***" : "CIERRE DE CAJA");
    datosDelCierre(p, c);
    estadoDelCierre(p, c);
    p.separar();
    if (ef) {
      p.texto("EFECTIVO DE CAMBIO");
      p.par("SALDO INICIAL", P.f.pesos(ef.saldo_inicial));
      p.par("AGREGADOS EN EL DIA", P.f.pesos(ef.agregados));
      p.par("TOTAL CAMBIO", P.f.pesos(ef.cambio));
      p.separar();
      p.texto("EFECTIVO DE VENTAS Y COBROS");
      p.par("VENTAS EN EFECTIVO", P.f.pesos(ef.ventas));
      if (Number(ef.anulaciones)) p.par("ANULACIONES", negativo(ef.anulaciones));
      if (Number(ef.otros_cobros)) p.par("OTROS COBROS", P.f.pesos(ef.otros_cobros));
      p.par("TOTAL VENTAS Y COBROS", P.f.pesos(ef.cobros));
      if (Number(ef.retiros)) { p.separar(); p.par("RETIROS DEL DIA", negativo(ef.retiros)); }
    } else {
      p.par("SALDO INICIAL", P.f.pesos(c.saldo_inicial));
      p.par("INGRESOS", P.f.pesos(c.ingresos));
      p.par("EGRESOS", P.f.pesos(c.egresos));
    }
    p.separar();
    p.par("EFECTIVO ESPERADO", P.f.pesos(c.saldo_esperado));
    if (relevo) {
      p.par("BOLSA UNICA SIN CONTAR", P.f.pesos(c.efectivo_ventas));
      p.par("QUEDA EN CAJA", P.f.pesos(0));
      if (c.estado === "CERRADO") {
        p.separar();
        p.texto("RECIBIDO EN EL CIERRE DEFINITIVO");
        p.par("BOLSA UNICA", P.f.pesos(c.recibido_ventas));
        lineaDiferencia(p, c.diferencia_recepcion, "VS. ESPERADO:");
        if (c.observaciones_definitivo) p.texto("OBS.: " + c.observaciones_definitivo);
      }
    } else if (temporal) {
      p.par("BOLSA 1 RECAUDACION", P.f.pesos(c.efectivo_ventas));
      p.par("BOLSA 2 CAMBIO", P.f.pesos(c.efectivo_cambio));
      p.par("TOTAL EN LAS BOLSAS", P.f.pesos(c.efectivo_contado));
      lineaDiferencia(p, c.diferencia);
      p.par("QUEDA EN CAJA", P.f.pesos(0));
      if (c.estado === "CERRADO") {
        p.separar();
        p.texto("RECIBIDO EN EL CIERRE DEFINITIVO");
        p.par("BOLSA 1 RECAUDACION", P.f.pesos(c.recibido_ventas));
        p.par("BOLSA 2 CAMBIO", P.f.pesos(c.recibido_cambio));
        lineaDiferencia(p, c.diferencia_recepcion, "VS. DECLARADO:");
        if (c.observaciones_definitivo) p.texto("OBS.: " + c.observaciones_definitivo);
      }
    } else {
      p.par("EFECTIVO CONTADO", P.f.pesos(c.efectivo_contado));
      lineaDiferencia(p, c.diferencia);
      p.par("RETIRO", P.f.pesos(c.retiro));
      p.par("QUEDA EN CAJA", P.f.pesos(c.queda_en_caja));
    }
    p.separar();
    p.par("VENTAS (" + c.ventas_cantidad + ")", P.f.pesos(c.ventas_total));
    (datos.ventas_por_forma || []).forEach(function (v) {
      p.par((P.FORMAS[v.forma_pago] || v.forma_pago) + " (" + v.cantidad + ")", P.f.pesos(v.total));
    });
    if (c.observaciones) { p.separar(); p.texto("OBSERVACIONES: " + c.observaciones); }
    p.firma(relevo ? "FIRMA DE QUIEN TOMO LA CAJA" : "FIRMA DEL CAJERO");
    p.firma(temporal && c.estado !== "CERRADO" ? "FIRMA DEL ADMINISTRADOR" : "FIRMA DE QUIEN RECIBE");
    return p.terminar("cierre");
  }

  // opciones.resumen (por defecto sí) y opciones.bolsas (sólo cierres temporales).
  P.imprimirCierre = function (datos, opciones) {
    opciones = opciones || {};
    var c = datos.cierre;
    var ancho = datos.ancho || (P.puesto() || {}).ancho_ticket;
    var partes = [];
    if (opciones.resumen !== false) partes.push(resumenCierre(datos, ancho));
    // Cada bolsa sale en su propio papel; el primero arranca donde está el rollo.
    if (opciones.bolsas && esRelevo(c)) partes.push(etiquetaRelevo(datos, ancho, partes.length > 0));
    else if (opciones.bolsas && c.tipo === "TEMPORAL") partes.push(etiquetaBolsa(datos, "ventas", ancho, partes.length > 0), etiquetaBolsa(datos, "cambio", ancho, true));
    return imprimir(partes, ancho, (esRelevo(c) ? "Relevo sin cierre " : c.tipo === "TEMPORAL" ? "Cierre temporal " : "Cierre ") + c.id);
  };
})();
