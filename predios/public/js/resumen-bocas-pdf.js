/* Resumen A4 sin conexión. Los importes y aclaraciones son los que se ven en pantalla. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P, carga;

  function cargarPDF() {
    if (!carga) carga = new Promise(function (resolver, rechazar) {
      var script = P.h("script", { src: "js/vendor/pdf-lib-1.17.1.min.js?v=" + encodeURIComponent(document.documentElement.dataset.version || "") });
      function fallar() {
        carga = null;
        script.remove();
        rechazar(Error("No se pudo cargar la herramienta para crear el PDF. Volvé a intentar."));
      }
      script.onload = function () { if (window.PDFLib) resolver(window.PDFLib); else fallar(); };
      script.onerror = fallar;
      document.head.appendChild(script);
    });
    return carga;
  }

  P.descargarResumenBocas = function (datos) { return descargar(datos, false); };
  P.descargarDetalleBoca = function (datos) { return descargar(datos, true); };

  async function descargar(datos, detalle) {
    var pdf = await cargarPDF();
    var doc = await pdf.PDFDocument.create();
    var normal = await doc.embedFont(pdf.StandardFonts.Helvetica);
    var negrita = await doc.embedFont(pdf.StandardFonts.HelveticaBold);
    var caracteres = new Set(normal.getCharacterSet());
    var azul = pdf.rgb(0.05, 0.33, 0.51), tinta = pdf.rgb(0.07, 0.20, 0.30);
    var gris = pdf.rgb(0.27, 0.37, 0.45), borde = pdf.rgb(0.78, 0.84, 0.88), alerta = pdf.rgb(0.57, 0.28, 0);
    var hoja, y;
    var xCosto = datos.corte ? 282 : 392;
    var anchoCosto = datos.corte ? 100 : 148;
    doc.setTitle(detalle ? datos.titulo : "Resumen por boca");
    doc.setAuthor("AJB");

    // Las fuentes estándar del PDF usan WinAnsi. Un carácter ajeno al alfabeto
    // de la fuente en el nombre de una boca no debe impedir descargar el informe.
    function limpiar(texto) {
      return Array.from(texto.normalize("NFC").replace(/\s+/g, " "), function (c) {
        return caracteres.has(c.codePointAt(0)) ? c : "?";
      }).join("");
    }
    function lineas(texto, ancho, fuente, tam) {
      var resto = limpiar(texto).trim(), resultado = [];
      while (resto) {
        var fin = resto.length;
        while (fin > 1 && fuente.widthOfTextAtSize(resto.slice(0, fin), tam) > ancho) fin--;
        if (fin < resto.length && resto.lastIndexOf(" ", fin) > 0) fin = resto.lastIndexOf(" ", fin);
        resultado.push(resto.slice(0, fin));
        resto = resto.slice(fin).trimStart();
      }
      return resultado;
    }
    function texto(valor, x, base, fuente, tam, color, derecha, ancho) {
      valor = limpiar(valor);
      if (ancho) tam = Math.min(tam, ancho / fuente.widthOfTextAtSize(valor, 1));
      if (derecha) x -= fuente.widthOfTextAtSize(valor, tam);
      hoja.drawText(valor, { x: x, y: base, font: fuente, size: tam, color: color });
    }
    function regla(base, color, grosor) {
      hoja.drawLine({ start: { x: 40, y: base }, end: { x: 555, y: base }, color: color, thickness: grosor });
    }
    async function guardar() {
      doc.getPages().forEach(function (p, i, paginas) {
        hoja = p;
        regla(52, borde, 0.8);
        texto("AJB  ·  Resumen por boca", 40, 35, normal, 9, gris);
        texto("Página " + (i + 1) + " de " + paginas.length, 555, 35, normal, 9, gris, true);
      });
      P.guardarArchivo(new Blob([await doc.save()], { type: "application/pdf" }), datos.archivo + ".pdf");
    }

    function paginaDetalle() {
      hoja = doc.addPage(pdf.PageSizes.A4);
      texto(datos.predio, 40, 793, negrita, 10, azul, false, 515);
      y = 786;
      lineas(datos.titulo, 515, negrita, 19).forEach(function (s) { texto(s, 40, y -= 23, negrita, 19, tinta); });
      texto(datos.periodo + " · " + datos.filtro, 40, y -= 20, normal, 11, gris, false, 515);
      y -= 15;
      hoja.drawRectangle({ x: 40, y: y - 45, width: 515, height: 45, color: pdf.rgb(0.93, 0.96, 0.98) });
      regla(y, azul, 1.2);
      datos.totales.forEach(function (t, i) {
        var x = 48 + 166 * i, ancho = i === 2 ? 167 : 154;
        texto(t.texto, x, y - 15, normal, 9, gris, false, ancho);
        texto(t.valor, x, y - 33, negrita, 12, tinta, false, ancho);
      });
      y -= 50;
      avisos.forEach(function (s) { texto(s, 40, y -= 14, negrita, 10, alerta); });
      notas.forEach(function (s) { texto(s, 40, y -= 14, normal, 10, gris); });
      y -= 26;
      texto("Producto", 46, y, negrita, 9, azul);
      texto("Cantidad", 284, y, negrita, 9, azul, true);
      texto("Envío", 298, y, negrita, 9, azul);
      texto("Recepción", 357, y, negrita, 9, azul);
      texto("Costo unitario", 472, y, negrita, 9, azul, true);
      texto("Costo total", 549, y, negrita, 9, azul, true);
      regla(y -= 9, borde, 0.8);
    }
    function fechaHora(valor, x, base) {
      var partes = valor.split(" ");
      texto(partes[0], x, base, normal, 9, partes[1] ? tinta : alerta, false, 50);
      if (partes[1]) texto(partes[1], x, base - 12, normal, 9, gris);
    }
    function producto(fila) {
      var nombre = lineas(fila.producto, 174, negrita, 9.5);
      var referencia = lineas(fila.referencia, 174, normal, 8.5);
      var alto = 12 + 12 * Math.max(2, nombre.length + referencia.length);
      if (y - alto < 65) paginaDetalle();
      var base = y - 15;
      nombre.forEach(function (s, i) { texto(s, 46, base - 12 * i, negrita, 9.5, tinta); });
      referencia.forEach(function (s, i) { texto(s, 46, base - 12 * (nombre.length + i), normal, 8.5, gris); });
      texto(fila.cantidad, 284, base, normal, 9.5, tinta, true, 54);
      fechaHora(fila.envio, 298, base);
      fechaHora(fila.recepcion, 357, base);
      texto(fila.unitario, 472, base, normal, 9.5, tinta, true, 58);
      texto(fila.costo, 549, base, negrita, 9.5, tinta, true, 69);
      regla(y -= alto, borde, 0.6);
    }

    function pagina() {
      hoja = doc.addPage(pdf.PageSizes.A4);
      texto(datos.predio, 40, 793, negrita, 10, azul);
      texto("Resumen por boca", 40, 763, negrita, 21, tinta);
      texto(datos.periodo, 40, 743, normal, 11, gris);
      regla(727, azul, 1.5);
      texto("Boca / Caja", 46, 708, negrita, 10, azul);
      texto(datos.tituloCosto, xCosto, 708, negrita, 10, azul, true, anchoCosto);
      if (datos.corte) {
        texto("Mediodía", 371, 708, negrita, 10, azul, true);
        texto("Antes de " + datos.corte, 371, 695, normal, 9, gris, true);
        texto("Noche", 460, 708, negrita, 10, azul, true);
        texto("Desde las " + datos.corte, 460, 695, normal, 9, gris, true);
      }
      texto("Vendido", 549, 708, negrita, 10, azul, true);
      y = datos.corte ? 686 : 699;
      regla(y, borde, 0.8);
    }

    var notas = lineas(datos.nota, 510, normal, 10);
    var avisos = lineas(datos.aviso, 510, negrita, 10);
    if (detalle) {
      paginaDetalle();
      datos.filas.forEach(producto);
      return guardar();
    }
    var filas = datos.filas.concat(datos.total).map(function (fila, i) {
      var total = i === datos.filas.length, fuente = total ? negrita : normal;
      var tam = fila.esCaja ? 9 : datos.corte ? 10 : 11;
      var sangria = fila.esCaja ? 13 : 0;
      var nombre = lineas(fila.boca, xCosto - anchoCosto - 54 - sangria, fuente, tam);
      var alto = (fila.esCaja ? 18 : 23) + 12 * (Math.max(nombre.length, fila.faltante ? 2 : 1) - 1);
      return { fila: fila, total: total, fuente: fuente, nombre: nombre, alto: alto, tam: tam, sangria: sangria };
    });
    // Mantenemos juntas las cajas de cada boca siempre que el grupo entre en una página.
    // Al final también se reserva espacio para el total y las aclaraciones.
    var cierre = filas[filas.length - 1].alto + 24 + 14 * (notas.length + avisos.length);
    pagina();
    var disponible = y - 65;
    filas.forEach(function (r, i) {
      var altura = r.alto, fin = i;
      if (!r.fila.esCaja) {
        while (filas[fin + 1]?.fila.esCaja) altura += filas[++fin].alto;
      }
      if (fin === filas.length - 2) altura += cierre;
      if (altura > disponible) altura = r.alto + (filas[i + 1]?.fila.esCaja ? filas[i + 1].alto : 0);
      if (y - altura < 65) pagina();
      var color = r.total ? azul : r.fila.esCaja ? gris : tinta;
      var base = y - (r.fila.esCaja ? 12 : 15);
      if (r.total) {
        hoja.drawRectangle({ x: 40, y: y - r.alto, width: 515, height: r.alto, color: pdf.rgb(0.93, 0.96, 0.98) });
        regla(y, azul, 1.2);
      }
      r.nombre.forEach(function (s, j) { texto(s, 46 + r.sangria, base - 12 * j, r.fuente, r.tam, color); });
      if (r.fila.costo) texto(r.fila.costo, xCosto, base, r.fuente, r.tam, color, true, anchoCosto);
      if (r.fila.faltante) texto(r.fila.faltante, xCosto, base - 12, normal, 9, alerta, true, anchoCosto);
      if (datos.corte) {
        texto(r.fila.mediodia, 371, base, r.fuente, r.tam, color, true, 81);
        texto(r.fila.noche, 460, base, r.fuente, r.tam, color, true, 81);
      }
      texto(r.fila.vendido, 549, base, r.fuente, r.tam, color, true, datos.corte ? 81 : 148);
      y -= r.alto;
      regla(y, borde, 0.6);
    });
    y -= 10;
    avisos.forEach(function (s) { texto(s, 40, y -= 14, negrita, 10, alerta); });
    if (avisos.length) y -= 5;
    notas.forEach(function (s) { texto(s, 40, y -= 14, normal, 10, gris); });
    return guardar();
  }
})();
