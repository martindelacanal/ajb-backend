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
    if (clase === "cierre") {
      var corte = "-" + " ".repeat(this.columnas - 2) + "-";
      return P.h("pre.cierre", this.lineas.concat(["", "", "", "", "", "", corte]).join("\n"));
    }
    // Generic / Text Only omite las líneas vacías. Un punto en el margen hace
    // avanzar cada renglón, incluso al final del trabajo, antes de arrancar el papel.
    var inicio = clase === "cliente" ? [] : Array(5).fill(".");
    var guia = "- ".repeat(this.columnas / 2).trimEnd();
    return P.h("pre." + clase, inicio.concat(this.lineas, Array(8).fill("."), guia).join("\n"));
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
    p.texto("TICKET NRO: " + String(v.numero_ticket || v.id).padStart(6, "0"));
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
      ".comanda { page-break-before: always; break-before: page; }";
    // La TM-U220 imprime 63,34 mm en rollos de 76 mm (3 pulgadas). Cada celda
    // mide 1,54 mm aun si falta Consolas. Se conservan los 40 caracteres y el avance.
    if (!angosto) estilo += "@media print and (min-width: 75mm) and (max-width: 77mm) {" +
      "pre { width: 61.6mm; font: bold 8pt/4mm Consolas, 'Courier New', monospace; letter-spacing: calc(1.54mm - 1ch); } }";
    return P.imprimirHtml(P.h("div", partes), estilo, titulo);
  }

  P.imprimirTicket = function (datos, opciones) {
    opciones = opciones || {};
    var comanda = opciones.comanda === undefined ? datos.imprimir_comanda : opciones.comanda;
    var reimpresion = opciones.reimpresion || datos.reimpresion;
    if (datos.recepcion) return P.imprimirTicketRecepcion(datos, reimpresion, comanda);
    var descuento = Number(datos.venta.importe_haberes)>0 || ["DESCUENTO", "DESCUENTO_HABERES"].includes(datos.venta.forma_pago);
    // En un pago combinado se firma sólo la parte de la orden.
    var parteOrden = (datos.pagos || []).find(function (p) { return p.forma === "ORDEN_COMPRA"; });
    var orden = !!parteOrden || datos.venta.forma_pago === "ORDEN_COMPRA" || datos.orden_compra;
    var talon = orden || descuento ? { orden: orden, importe: parteOrden ? parteOrden.importe : datos.venta.importe_haberes || datos.venta.total } : null;
    var partes = [comprobante(datos, reimpresion, comanda ? "CLIENTE" : "", talon)];
    if (talon) partes.push(talonDescuento(datos, reimpresion, talon));
    if (comanda) partes.push(comprobante(datos, reimpresion, "COMANDA - PREPARACION", talon));
    return imprimir(partes, datos.ancho, "Ticket " + (datos.venta.numero_ticket || datos.venta.id));
  };

  // ------------------------------------------------------------------ cierres de caja
  function negativo(importe) { return "- " + P.f.pesos(importe); }
  function conSigno(importe) { return importe < 0 ? negativo(Math.abs(importe)) : P.f.pesos(importe); }

  function lineaDiferencia(p, diferencia) {
    var d = Number(diferencia) || 0;
    p.par(d === 0 ? "SIN DIFERENCIA" : d > 0 ? "SOBRANTE" : "FALTANTE", P.f.pesos(Math.abs(d)));
  }

  function ventasDeJornada(p, jornada) {
    p.texto("VENTAS DE LA CAJA", "centro");
    if (jornada.cierres.length > 1) p.texto("INCLUYE CIERRES NRO " + jornada.cierres.join(", "));
    if (jornada.completo) {
      var d = P.desgloseCierre(jornada.ventas_por_forma);
      p.par("EFECTIVO DE VENTAS", P.f.pesos(d.grupos.efectivo));
      p.par("PAGO ELECTRONICO", P.f.pesos(d.grupos.electronico));
      d.electronicos.forEach(function (m) { p.par("  - " + P.FORMAS[m.forma], P.f.pesos(m.total)); });
      d.otros.forEach(function (m) { p.par(P.FORMAS[m.forma] || m.forma, P.f.pesos(m.total)); });
    } else p.texto("DESGLOSE HISTORICO INCOMPLETO");
    p.par("TOTAL VENDIDO (" + jornada.ventas_cantidad + ")", P.f.pesos(jornada.ventas_total));
  }

  function resumenCierre(datos, ancho) {
    var c = datos.cierre, e = datos.empresa || {}, ef = datos.efectivo;
    var temporal = c.tipo === "TEMPORAL", relevo = c.autorizacion === "RELEVO";
    var anulado = c.estado === "ANULADO", pendiente = c.estado === "PENDIENTE";
    var corregido = !anulado && (datos.correcciones || []).length > 0;
    // Uno hecho de nuevo dice a cuál reemplaza, y el anulado, cuál vale en su lugar.
    var despues = !anulado && !!datos.reemplaza && c.definitivo_fecha !== c.fecha;
    // Quien cuenta a ciegas recibe el mismo papel, sin lo que esperaba el sistema.
    var control = c.saldo_esperado != null;
    var p = new Papel(ancho);
    encabezado(p, e, c, anulado ? "*** CIERRE ANULADO ***" : corregido ? "*** CIERRE CORREGIDO ***" : "CIERRE DE CAJA");
    p.texto("CIERRE DE CAJA NRO: " + String(c.id).padStart(6, "0"));
    fechaHora(p, c.fecha);
    if (c.turno_usuario_nombre && c.turno_usuario_nombre !== c.usuario_nombre) p.texto("TURNO DE: " + c.turno_usuario_nombre);
    if (c.usuario_nombre) p.texto((despues ? "LO HIZO DE NUEVO: " : !relevo ? "CERRO: " : temporal ? "TOMO LA CAJA: " : "CONTO AL TOMAR LA CAJA: ") + c.usuario_nombre);
    if (despues) p.texto("EL " + P.f.fechaHora(c.definitivo_fecha));
    if (c.turno_inicio) p.texto("TURNO DESDE: " + P.f.fechaHora(c.turno_inicio));
    if (datos.reemplaza && !anulado) {
      p.texto("REEMPLAZA AL CIERRE NRO " + datos.reemplaza + ", QUE QUEDO ANULADO");
      if (c.observaciones_definitivo) p.texto("MOTIVO: " + c.observaciones_definitivo);
    }
    if (datos.reemplazado_por) p.texto("EN SU LUGAR VALE EL CIERRE NRO " + datos.reemplazado_por);
    if (anulado && (datos.pendiente_id || datos.por_rehacer)) {
      p.texto("FALTA HACER DE NUEVO EL CIERRE NRO " + (datos.pendiente_id || c.id));
      p.texto("LAS VENTAS SIGUEN REGISTRADAS");
    }
    if (corregido) p.texto("SIGUE CERRADO CON EL MISMO NUMERO");
    if (anulado || corregido) {
      p.texto((anulado ? "ANULADO POR: " : "CORREGIDO POR: ") + (c.definitivo_usuario_nombre || "ADMINISTRACION"));
      p.texto("EL " + P.f.fechaHora(c.definitivo_fecha));
      if (c.observaciones_definitivo) p.texto("MOTIVO: " + c.observaciones_definitivo);
    } else if (pendiente) p.texto("FALTA ANOTAR EL EFECTIVO RECIBIDO", "centro");
    p.separar();
    if (control && ef) {
      p.texto("EFECTIVO DE CAMBIO");
      p.par("SALDO INICIAL", P.f.pesos(ef.saldo_inicial));
      p.par("AGREGADOS EN EL DIA", P.f.pesos(ef.agregados));
      p.par("TOTAL CAMBIO", P.f.pesos(ef.cambio));
      p.separar();
      p.texto("EFECTIVO DE VENTAS Y COBROS");
      p.par("VENTAS EN EFECTIVO", P.f.pesos(ef.ventas));
      if (Number(ef.anulaciones)) p.par("VENTAS ANULADAS", negativo(ef.anulaciones));
      if (Number(ef.otros_cobros)) p.par("OTROS COBROS", P.f.pesos(ef.otros_cobros));
      p.par("TOTAL VENTAS Y COBROS", P.f.pesos(ef.cobros));
      if (Number(ef.retiros)) { p.separar(); p.par("RETIROS DEL DIA", negativo(ef.retiros)); }
    } else if (control) {
      p.par("SALDO INICIAL", P.f.pesos(c.saldo_inicial));
      p.par("INGRESOS", P.f.pesos(c.ingresos));
      p.par("EGRESOS", P.f.pesos(c.egresos));
    }
    if (control) {
      p.separar();
      p.par("EFECTIVO ESPERADO", P.f.pesos(c.saldo_esperado));
    }
    if (temporal) {
      if (!relevo && c.efectivo_contado != null) p.par("DECLARADO AL CERRAR", P.f.pesos(c.efectivo_contado));
      if (control && c.estado === "CERRADO") {
        var recibido = (Number(c.recibido_ventas) || 0) + (Number(c.recibido_cambio) || 0);
        if (!relevo && c.diferencia != null) p.par("DECLARADO - ESPERADO", conSigno(c.diferencia));
        p.par("EFECTIVO RECIBIDO", P.f.pesos(recibido));
        if (!relevo) p.par("RECIBIDO - DECLARADO", conSigno(c.diferencia_recepcion));
        p.par("RECIBIDO - ESPERADO", conSigno(Math.round((recibido - Number(c.saldo_esperado)) * 100) / 100));
        if (!corregido && c.definitivo_usuario_nombre) p.texto("LO RECIBIO: " + c.definitivo_usuario_nombre);
      }
    } else if (c.efectivo_contado != null) {
      p.par("EFECTIVO CONTADO", P.f.pesos(c.efectivo_contado));
      if (control) lineaDiferencia(p, c.diferencia);
      p.par("SE RETIRA", P.f.pesos(c.retiro));
      p.par("QUEDA EN CAJA", P.f.pesos(c.queda_en_caja));
    }
    p.separar();
    if (control && datos.jornada) ventasDeJornada(p, datos.jornada);
    else {
      if (control) p.par("VENTAS (" + c.ventas_cantidad + ")", P.f.pesos(c.ventas_total));
      else p.texto("VENTAS (" + c.ventas_cantidad + ")");
      (datos.ventas_por_forma || []).forEach(function (v) {
        if (!control && (v.forma_pago === "EFECTIVO" || v.forma_pago === "MIXTO")) return;
        p.par((P.FORMAS[v.forma_pago] || v.forma_pago) + " (" + v.cantidad + ")", P.f.pesos(v.total));
      });
    }
    if (control) (datos.anulaciones_efectivo || []).forEach(function (a) {
      p.texto("VENTA NRO " + (a.numero_ticket || a.venta_id) + " ANULADA. LOS MOVIMIENTOS " + a.ingreso_id + " Y " + a.egreso_id + " SE COMPENSAN.");
    });
    if (c.observaciones) { p.separar(); p.texto("OBSERVACIONES: " + c.observaciones); }
    if (!anulado) {
      p.firma(relevo ? "FIRMA DE QUIEN TOMO LA CAJA" : "FIRMA DE QUIEN CIERRA");
      p.firma("FIRMA DE QUIEN RECIBE");
    }
    return p.terminar("cierre");
  }

  P.imprimirCierre = function (datos) {
    var ancho = datos.ancho || (P.puesto() || {}).ancho_ticket;
    return imprimir([resumenCierre(datos, ancho)], ancho, "Cierre " + datos.cierre.id);
  };
})();
