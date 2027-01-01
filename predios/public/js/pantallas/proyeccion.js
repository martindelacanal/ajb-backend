/* El informe y la descarga calculan las compras producto por producto. */
(function () {
  "use strict";
  if (window.__SIN_SOPORTE) return;
  var P = window.P, h = P.h;
  var medidas = ["vendido", "importe", "stock", "estimado", "necesario", "compra"];
  var titulos = ["Vendido", "Importe", "Stock actual", "Venta prevista", "Consumo previsto", "A comprar"];
  function normalizar(s) { return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim(); }
  function nombreCategoria(f) { return f.categoria || "Sin categoría"; }
  function agrupar(filas) {
    var grupos = new Map();
    filas.forEach(function (f) {
      var k = nombreCategoria(f) + "|" + f.unidad;
      if (!grupos.has(k)) grupos.set(k, { producto: nombreCategoria(f), unidad: f.unidad, productos: 0 });
      var grupo = grupos.get(k);
      grupo.productos++;
      medidas.forEach(function (m) { grupo[m] = Math.round(((grupo[m] || 0) + f[m]) * 1000) / 1000; });
    });
    return Array.from(grupos.values());
  }

  function csv(filas, d, agrupado) {
    function celda(v) {
      if (typeof v === "number") return String(v).replace(".", ",");
      var s = String(v || "").replace(/[\r\n\t]/g, " ");
      if (/^\s*[=+@-]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    }
    var cabecera = ["Desde", "Hasta", "Días previstos", "Boca", "Categoría", "Producto", "Código", "Unidad"].concat(titulos);
    var lineas = filas.map(function (f) {
      return [d.desde, d.hasta, d.dias, d.boca, agrupado ? f.producto : nombreCategoria(f), agrupado ? "" : f.producto, f.codigo, f.unidad]
        .concat(medidas.map(function (m) { return f[m]; })).map(celda).join(";");
    });
    var blob = new Blob(["\uFEFF", [cabecera.join(";")].concat(lineas).join("\r\n")], { type: "text/csv;charset=utf-8" });
    P.guardarArchivo(blob, "compras-" + d.desde + "-al-" + d.hasta + ".csv");
  }

  function cambiarCategoria(ids, categorias, despues) {
    var campo = P.input({ placeholder: "Ej. Gaseosas", max: 60, autofocus: true });
    campo.setAttribute("list", "categorias-stock");
    var sugerencias = h("datalist#categorias-stock", categorias.map(function (v) { return h("option", { value: v }); }));
    var m = P.modal({ titulo: "Asignar categoría", subtitulo: P.f.cuantos(ids.length, "producto seleccionado", "productos seleccionados"),
      contenido: h("div.columna", P.campo("Categoría para todas las bocas", campo, { ayuda: "Elegí una existente o escribí una nueva. Dejá el campo vacío para quitarla." }), sugerencias),
      acciones: [P.btn("Cancelar", { onclick: function () { m.cerrar(); } }),
        P.btn("Guardar", { tipo: "primario", icono: "check", onclick: function (ev) {
          P.ejecutar(ev.currentTarget, function () {
            return P.put("/productos/categoria/lote", { productos: ids, categoria: campo.value }).then(function (res) {
              m.cerrar();
              if (!res.encolado) P.aviso(res.mensaje, "ok");
              despues();
            });
          }).catch(function () {});
        } })] });
  }

  P.ruta.registrar(/^\/inicio\/proyeccion$/, function (c) {
    var hoy = P.hoy(), inicio = P.input({ tipo: "date", valor: P.sumarDias(hoy, -28), requerido: true });
    var fin = P.input({ tipo: "date", valor: P.sumarDias(hoy, -1), requerido: true });
    inicio.max = fin.max = hoy;
    var dias = P.input({ valor: "7", inputmode: "numeric", max: 3, requerido: true });
    var boca = P.select([], "", { vacio: "Todas las bocas" });
    var zona = h("div"), solicitud = 0;
    var buscar = P.input({ tipo: "search", placeholder: "Ej. Coca o código" });
    var categoria = P.select([], "", { vacio: "Todas" });
    var grupo = P.select([{ valor: "producto", texto: "Producto" }, { valor: "categoria", texto: "Categoría" }], "producto");
    var orden = P.select([{ valor: "compra", texto: "Mayor faltante" }, { valor: "vendido", texto: "Más vendidos" },
      { valor: "importe", texto: "Mayor importe" }, { valor: "producto", texto: "Nombre" }], "compra");
    var comprar = P.check("Solo faltantes"), d, pagina = 0, elegidos = new Set(), categorias = [];
    var tabla = h("div"), conteo = h("p.texto-2", { role: "status" }), max = 40, filas = [];
    var exportar = P.btn("Descargar CSV", { icono: "descargar", onclick: function () { csv(filas, d, grupo.value === "categoria"); } });
    var asignar = P.btn("Asignar categoría", { icono: "tag", onclick: function () {
      cambiarCategoria(Array.from(elegidos), categorias, cargar);
    } });
    function seleccion() {
      asignar.disabled = !elegidos.size;
      asignar.textContent = "Asignar categoría" + (elegidos.size ? " (" + elegidos.size + ")" : "");
    }
    function render() {
      if (!d) return;
      var q = normalizar(buscar.value).split(/\s+/), agrupado = grupo.value === "categoria", edita = P.esAdmin() && !agrupado;
      filas = d.filas.filter(function (f) {
        var nombre = normalizar(f.producto + " " + f.codigo + " " + nombreCategoria(f));
        return q.every(function (s) { return nombre.includes(s); }) && (!categoria.value || categoria.value === nombreCategoria(f))
          && (!comprar.input.checked || f.compra > 0);
      });
      if (agrupado) filas = agrupar(filas);
      filas.sort(function (a, b) {
        return (orden.value === "producto" ? 0 : b[orden.value] - a[orden.value]) || a.producto.localeCompare(b.producto, "es");
      });
      var visibles = filas.slice(pagina * max, (pagina + 1) * max);
      var importe = filas.reduce(function (s, f) { return s + f.importe; }, 0);
      conteo.textContent = P.f.cuantos(filas.length, "resultado", "resultados") + " · " + P.f.pesos(importe) + " en ventas confirmadas";
      exportar.disabled = !filas.length;
      asignar.hidden = !edita;
      seleccion();
      if (!filas.length) { P.reemplazar(tabla, P.mensaje("No hay productos con estos filtros. Probá otra boca o período.", "info")); return; }
      function casilla(etiqueta, ids) {
        return h("input", { type: "checkbox", "aria-label": etiqueta, checked: ids.every(function (id) { return elegidos.has(id); }),
          onchange: function (ev) {
            var marcar = ev.target.checked;
            if (marcar && new Set(Array.from(elegidos).concat(ids)).size > 250) {
              ev.target.checked = false;
              P.aviso("Podés asignar hasta 250 productos por vez.", "info");
              return;
            }
            ids.forEach(function (id) { if (marcar) elegidos.add(id); else elegidos.delete(id); });
            if (ev.target === todos) render();
            else { seleccion(); todos.checked = visibles.every(function (f) { return elegidos.has(f.id); }); }
          } });
      }
      var todos = edita ? casilla("Seleccionar esta página", visibles.map(function (f) { return f.id; })) : null;
      function fila(f) {
        var detalle = agrupado ? P.f.cuantos(f.productos, "producto", "productos")
          : [nombreCategoria(f), f.codigo, f.activo ? "" : "Inactivo"].filter(Boolean).join(" · ");
        return h("tr", edita ? h("td", casilla("Seleccionar " + f.producto, [f.id])) : null,
          h("td.producto-proyeccion", h("strong", f.producto), h("div.chico.texto-3", detalle)),
          medidas.map(function (m) {
            var n = f[m], texto = m === "importe" ? P.f.pesos(n) : f.unidad === "kg" ? P.f.kilos(n) : P.f.numero(n) + " u";
            return h("td.der", m === "compra" && n > 0 ? h("strong", texto) : texto);
          }));
      }
      var anterior = P.btn("Anterior", { chico: true, onclick: function () { pagina--; render(); } });
      var siguiente = P.btn("Siguiente", { chico: true, onclick: function () { pagina++; render(); } });
      anterior.disabled = !pagina;
      siguiente.disabled = (pagina + 1) * max >= filas.length;
      P.reemplazar(tabla, h("div.proyeccion-tabla", { role: "region", tabindex: 0, "aria-label": "Ventas y compras por " + (agrupado ? "categoría" : "producto") },
        h("table.tabla", h("thead", h("tr", edita ? h("th", todos) : null, h("th", agrupado ? "Categoría" : "Producto"),
          titulos.map(function (texto) { return h("th.der", texto); }))), h("tbody", visibles.map(fila)))),
        filas.length > max ? h("div.fila.hoja-cuerpo", anterior, "Página " + (pagina + 1) + " de " + Math.ceil(filas.length / max), siguiente) : null);
    }
    function filtrar() { pagina = 0; elegidos.clear(); render(); }
    [buscar, comprar.input, categoria, grupo, orden].forEach(function (el) { el.addEventListener(el === buscar ? "input" : "change", filtrar); });
    function cargar() {
      var n = ++solicitud, parametros = { desde: inicio.value, hasta: fin.value, dias: dias.value, boca_id: boca.value };
      P.reemplazar(zona, P.cargando());
      return P.get("/estadisticas/proyeccion" + P.qs(parametros)).then(function (datos) {
        if (solicitud !== n) return;
        d = datos;
        while (boca.options.length > 1) boca.remove(1);
        d.bocas.forEach(function (b) { boca.appendChild(h("option", { value: b.id }, b.nombre + (Number(b.activo) ? "" : " (inactiva)"))); });
        boca.value = parametros.boca_id;
        d.boca = boca.options[boca.selectedIndex].textContent;
        categorias = Array.from(new Set(d.filas.map(function (f) { return f.categoria; }).filter(Boolean))).sort();
        var anterior = categoria.value;
        while (categoria.options.length > 1) categoria.remove(1);
        categorias.concat(["Sin categoría"]).forEach(function (v) { categoria.appendChild(h("option", { value: v }, v)); });
        categoria.value = categorias.includes(anterior) || anterior === "Sin categoría" ? anterior : "";
        P.reemplazar(zona, h("section.hoja",
          h("div.hoja-cuerpo.columna",
            h("h2.seccion-titulo", d.boca + " · " + P.f.fecha(d.desde) + " al " + P.f.fecha(d.hasta)),
            h("div.grilla.grilla-4", P.campo("Producto o código", buscar), P.campo("Categoría", categoria), P.campo("Agrupar por", grupo), P.campo("Orden", orden)),
            h("div.fila-separada", comprar, h("div.fila", asignar, exportar)),
            h("p.texto-2", "El promedio de " + P.f.cuantos(d.muestra, "día", "días") + " se proyecta a " + P.f.cuantos(d.dias, "día", "días") +
              ". Para comprar, se descuenta el stock de cada producto del consumo previsto. Las porciones cuentan en su insumo. Se excluyen anulaciones y alquileres."),
            conteo), tabla));
        filtrar();
      }).catch(function (e) { if (n === solicitud) P.reemplazar(zona, P.mensaje(e.message, "error"), P.btn("Reintentar", { onclick: cargar })); });
    }
    c.appendChild(P.cabeceraConAcciones("Ventas y compras previstas", null, P.btn("Volver al inicio", { onclick: function () { P.ruta.ir("/inicio"); } })));
    c.appendChild(h("form.tabla-filtros.tabla-periodo-controles.filtros-bocas", { onsubmit: function (ev) { ev.preventDefault(); cargar(); } },
      h("div.filtro-rango-fechas", P.campo("Ventas desde", inicio), P.campo("Hasta", fin)),
      P.campo("Boca", boca), P.campo("Días a proyectar", dias), P.btn("Calcular", { submit: true, tipo: "primario" })));
    c.appendChild(zona);
    return cargar();
  }, { cajas: true, titulo: "Ventas y compras previstas" });
})();
