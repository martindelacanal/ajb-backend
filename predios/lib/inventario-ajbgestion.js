"use strict";

// Corte de inventario de Miramar. Se parte de los movimientos del período y nunca
// del saldo acumulado de Access. Los traspasos son una sola fila con dos bocas.
const U = require("./util");
const N = require("./negocio");
const PB = require("./precio-boca");
const { verificar } = require("./firma");
const { resolverRevisionProducto } = require("./precios");
const { IMPORTADOR } = require("./importacion");
const DESDE = "2026-12-01";
const ACCION = "Stock inicial de AJBGestion desde el 01/12/2026";

function detalleAlta(hasta, ref) {
  return ACCION + " hasta " + hasta + " · producto " + ref;
}

function exigir(ok, mensaje) {
  if (!ok) throw U.error(mensaje, 409);
}

function fecha(valor) {
  exigir(typeof valor === "string" && /^\d{4}-\d{2}-\d{2}(?: [0-2]\d:[0-5]\d:[0-5]\d)?$/.test(valor) &&
    U.esFechaIso(valor.slice(0, 10)) && (valor.length === 10 || Number(valor.slice(11, 13)) < 24),
    "Fecha de inventario ausente o inválida");
  return valor.length === 10 ? valor + " 00:00:00" : valor;
}

function identificador(valor) {
  exigir(typeof valor === "string" || Number.isSafeInteger(valor), "Falta la referencia de origen");
  const ref = String(valor).trim();
  exigir(ref.length && ref.length <= 140, "Referencia de origen inválida");
  return ref;
}

function unidad(v) {
  exigir(["UN", "KG", "G"].includes(v), "Indicá la unidad de origen (UN, KG o G)");
  return v === "G" ? "KG" : v;
}

// Cantidades enteras en milésimos de unidad o gramos. Sin redondeos por traspaso.
function milesimas(m) {
  const n = m.cantidad;
  const bruto = n * (m.unidad === "G" ? 1 : 1000);
  exigir(typeof n === "number" && n > 0 && Math.abs(bruto - Math.round(bruto)) < 0.000001 &&
    Math.round(bruto) > 0 && bruto <= 9999999000, "Cantidad no representable en el movimiento " + m.id);
  return Math.round(bruto);
}

const clave = v => U.normalizarBusqueda(v).trim().replace(/\s+/g, " ");
function unicos(filas, campo, transformar) {
  const mapa = new Map();
  for (const fila of filas) {
    const k = transformar(fila[campo] ?? "");
    if (k) mapa.set(k, mapa.has(k) ? null : fila);
  }
  return k => {
    const valor = mapa.get(transformar(k));
    exigir(valor !== null, "Hay más de una coincidencia para " + k);
    return valor;
  };
}

function calcularSaldos(datos, bocas) {
  exigir(datos?.origen === "AJBGestion" && datos.predio === "MIRAMAR" && datos.desde === DESDE,
    "El origen debe ser AJBGestion de Miramar y el corte el 01/12/2026");
  exigir(Array.isArray(datos.movimientos) && Array.isArray(datos.productos), "Falta el catálogo o el registro de movimientos");
  const hasta = fecha(datos.hasta);
  exigir(hasta >= DESDE && hasta <= U.fechaHora(), "El fin del período es anterior al corte o está en el futuro");
  const porBoca = unicos(bocas.filter(b => b.activo), "nombre", clave);
  function boca(nombre) {
    const b = porBoca(nombre);
    exigir(b && b.id !== 6 && clave(b.nombre) !== "recepcion", "Boca no habilitada para importar stock: " + nombre);
    return b;
  }

  const saldos = new Map(), referencias = new Map(), usados = new Map();
  const excluidos = { anteriores: 0, posteriores: 0, arrastres: 0, anulados: 0, pendientes: 0, repetidos: 0 };
  function mover(producto, b, cantidad) {
    const k = JSON.stringify([producto, b.id]);
    if (!saldos.has(k)) saldos.set(k, { producto, boca_id: b.id, boca: b.nombre, saldo: 0 });
    const fila = saldos.get(k);
    fila.saldo += cantidad;
    exigir(Number.isSafeInteger(fila.saldo), "Saldo fuera de rango");
  }
  for (const m of datos.movimientos) {
    if (m.tipo === "ARRASTRE") { excluidos.arrastres++; continue; }
    const f = fecha(m.fecha);
    if (f < DESDE) { excluidos.anteriores++; continue; }
    if (f > hasta) { excluidos.posteriores++; continue; }
    const ref = identificador(m.id);
    const firma = JSON.stringify([f, m.tipo, m.estado, m.producto_id, m.cantidad, m.unidad, m.origen, m.destino, m.pedido, m.fecha_despacho]);
    if (referencias.has(ref)) {
      exigir(referencias.get(ref) === firma, "Dos versiones diferentes del movimiento " + ref);
      excluidos.repetidos++;
      continue;
    }
    referencias.set(ref, firma);
    if (m.estado === "ANULADO") { excluidos.anulados++; continue; }
    if (m.estado === "PENDIENTE") { excluidos.pendientes++; continue; }
    exigir(m.estado === "CONFIRMADO", "Estado desconocido del movimiento " + ref);
    const id = identificador(m.producto_id), u = unidad(m.unidad), qty = milesimas(m);
    exigir(!usados.has(id) || usados.get(id) === u, "Se mezclaron kilos y unidades del producto " + id);
    usados.set(id, u);
    const salida = m.origen ? boca(m.origen) : null;
    const entrada = m.destino ? boca(m.destino) : null;
    // La boca puede acreditar un despacho de diciembre sin que la compra forme
    // parte del corte. El recibo sólo acredita esa parte en la boca. Nunca se
    // reconstruye el saldo anterior del depósito ni se le genera un descubierto.
    if (m.tipo === "RECIBO_SIN_COMPRA") {
      const despacho = fecha(m.fecha_despacho);
      exigir(Number.isSafeInteger(m.pedido) && m.pedido > 0 && despacho >= DESDE && despacho <= f &&
        salida?.es_almacen && entrada && !entrada.es_almacen, "Revisá el pedido recibido " + ref);
      mover(id, entrada, qty);
      continue;
    }
    exigir((m.tipo === "INGRESO" && !salida && entrada?.es_almacen) || (m.tipo === "SALIDA" && salida && !entrada) ||
      (m.tipo === "TRASPASO" && salida && entrada && salida.id !== entrada.id), "Revisá las bocas del movimiento " + ref);
    if (salida) mover(id, salida, -qty);
    if (entrada) mover(id, entrada, qty);
  }
  for (const p of datos.productos) {
    if (!p.fecha_alta) continue;
    const f = fecha(p.fecha_alta);
    if (f >= DESDE && f <= hasta && !usados.has(identificador(p.id_anterior))) usados.set(identificador(p.id_anterior), unidad(p.unidad));
  }
  exigir(usados.size, "No hay altas ni movimientos confirmados desde diciembre");
  const filas = Array.from(saldos.values()).filter(r => r.saldo !== 0).map(r => {
    exigir(r.saldo > 0 && r.saldo <= 9999999000, "Revisá el saldo del producto " + r.producto + " en " + r.boca + " (" + r.saldo / 1000 + ")");
    return { producto: r.producto, boca_id: r.boca_id, boca: r.boca, cantidad: r.saldo / 1000 };
  });
  return { hasta, filas, usados, excluidos };
}

function precio(p, campo) {
  const n = p[campo];
  if (n == null) return null;
  const monto = U.redondear(n * (p.unidad === "G" ? 1000 : 1), 2);
  exigir(typeof n === "number" && Number.isFinite(n) && n >= 0 && monto <= 99999999, "Precio inválido de " + p.nombre);
  return campo === "precio_venta" ? PB.redondearVenta(monto) : monto;
}

function conciliar(datos, destino) {
  const calculo = calcularSaldos(datos, destino.bocas);
  const porId = unicos(datos.productos, "id_anterior", v => String(v).trim());
  const porNombre = unicos(destino.productos, "nombre", clave);
  const porCodigo = unicos(destino.productos, "codigo", v => String(v).trim().toUpperCase());
  const elegidos = new Set(), codigos = new Set(), nombres = new Set();
  const operados = new Set([...destino.movimientos, ...destino.stock, ...(destino.pedidos || [])].map(r => Number(r.producto_id)));
  const conHistorial = new Set([...(destino.ventas || []), ...(destino.compras || []), ...(destino.solicitudes || [])]
    .map(r => Number(r.producto_id)));
  const porciones = new Set((destino.recetas || []).filter(r => r.clave.startsWith("porcion.insumo."))
    .map(r => Number(r.clave.slice("porcion.insumo.".length))));
  const insumos = new Set((destino.recetas || []).map(r => Number(r.valor)));
  const conteos = new Set((destino.conteos || []).map(r => Number(r.boca_id)));
  for (const fila of calculo.filas) exigir(!conteos.has(fila.boca_id), "Hay un conteo abierto en " + fila.boca);
  const editados = new Set(destino.editados.map(r => Number(r.producto_id)));
  const importados = new Map();
  for (const h of destino.preciosImportados || []) {
    const id = Number(h.producto_id);
    if (!importados.has(id)) importados.set(id, []);
    importados.get(id).push(h);
  }
  const productos = [];
  for (const [ref, u] of calculo.usados) {
    const p = porId(ref);
    exigir(p && unidad(p.unidad) === u, "Revisá la ficha y la unidad del producto " + ref);
    const nombre = U.texto(p.nombre, { requerido: true, max: 160, campo: "Nombre" });
    exigir(!/^viejo\b/i.test(nombre), "Un movimiento usa un producto marcado como viejo: " + ref);
    exigir(p.codigo == null || typeof p.codigo === "string", "El código debe ser texto para conservar los ceros iniciales");
    const codigo = U.texto(p.codigo, { max: 60, campo: "Código" });
    const destinoProducto = U.opcion(p.destino, ["VENTA_DIRECTA", "VENTA_COMPUESTA", "USO_INTERNO"], "Destino de " + nombre);
    const coincidente = porNombre(nombre), b = codigo ? porCodigo(codigo) : null;
    // En Access se reutilizaron fichas de la temporada pasada. Un código por sí
    // solo no autoriza a renombrar una ficha o cambiar cómo se mide el stock.
    const previa = p.ficha_previa;
    if (previa != null) {
      exigir(b && codigo !== "0" && b.id === previa.id && b.codigo === codigo && b.codigo === previa.codigo &&
        b.nombre === previa.nombre && b.destino === previa.destino && (b.unidad || "UN") === previa.unidad &&
        (!coincidente || coincidente.id === b.id), "Revisá la ficha previa de " + nombre);
    }
    const a = previa != null ? b : coincidente;
    exigir(!b || b.id === a?.id, "El código de " + nombre + " ya identifica otro producto");
    exigir(!a?.codigo || !codigo || a.codigo === codigo, "El código de " + nombre + " cambió");
    exigir(!nombres.has(clave(nombre)) && (!codigo || !codigos.has(codigo.toUpperCase())), "Producto o código repetido: " + nombre);
    nombres.add(clave(nombre));
    if (codigo) codigos.add(codigo.toUpperCase());
    const costo = precio(p, "precio_compra"), venta = precio(p, "precio_venta");
    const margen = p.margen == null ? null : U.numero(p.margen, { min: -100, max: 10000, campo: "Margen" });
    // Una edición de prueba pudo dividir por 1000 el precio de un producto
    // por unidad. Exigir constancia de ambos montos originales en el historial.
    const correccion = p.corregir_escala === true;
    if (correccion) {
      exigir(a && !previa && codigo && a.codigo === codigo && a.creado_por === IMPORTADOR &&
        a.fecha_modificacion && a.fecha_modificacion < DESDE && editados.has(a.id) && !conHistorial.has(a.id) &&
        !insumos.has(a.id) && u === "UN" && a.destino === "VENTA_DIRECTA" && a.precio_compra > 0 && a.precio_venta > 0 &&
        costo > a.precio_compra * 100 && venta > a.precio_venta * 100 &&
        importados.get(a.id)?.some(h => h.precio_compra === U.redondear(a.precio_compra * 1000, 2) &&
          h.precio_venta === U.redondear(a.precio_venta * 1000, 2)), "Revisá la escala de precios de " + nombre);
    }
    if (!a) {
      productos.push({ ref, alta: { nombre, codigo, destino: destinoProducto, unidad: u === "KG" ? "KG" : null,
        precio_compra: costo || 0, precio_venta: venta || 0, margen: margen ?? 0, perecedero: U.bool(p.perecedero) } });
      continue;
    }
    exigir(a.activo && a.destino !== "ALQUILER" && (previa != null || ((a.unidad || "UN") === u && a.destino === destinoProducto)),
      "Cambió la unidad, el destino o el estado de " + nombre);
    exigir(!porciones.has(a.id), "La porción " + nombre + " descuenta stock de su insumo");
    exigir(!elegidos.has(a.id) && !operados.has(a.id), "Ya hay operaciones de stock para " + nombre);
    elegidos.add(a.id);
    const cambios = {};
    // No deshacer un cambio de precio, código o unidad realizado en el sistema nuevo.
    const local = a.creado_por !== IMPORTADOR || (editados.has(a.id) && !correccion) || a.fecha_modificacion >= DESDE;
    if (previa != null) {
      exigir(!local && !conHistorial.has(a.id) && !insumos.has(a.id),
        "La ficha tiene actividad local y no se puede redefinir: " + a.nombre);
      if (nombre !== a.nombre) cambios.nombre = nombre;
      if (destinoProducto !== a.destino) cambios.destino = destinoProducto;
      if (p.perecedero != null && Number(a.perecedero) !== U.bool(p.perecedero)) cambios.perecedero = U.bool(p.perecedero);
      if ((a.unidad || "UN") !== u) {
        exigir(!a.unidad && !Number(a.stock_minimo) && p.unidad === "G" && costo > 0 &&
          (venta > 0 || !a.precio_venta || (destinoProducto === "USO_INTERNO" && venta === 0)),
          "Faltan condiciones para pasar a kilos " + nombre);
        cambios.unidad = "KG";
        // Un insumo sin venta no puede conservar un precio por gramo como precio por kilo.
        if (a.precio_venta && venta === 0) cambios.precio_venta = 0;
      }
    }
    if (!local) {
      if (!a.codigo && codigo) cambios.codigo = codigo;
      if (costo > 0 && costo !== a.precio_compra) cambios.precio_compra = costo;
      if (venta > 0 && venta !== a.precio_venta) cambios.precio_venta = venta;
      if (costo > 0 && margen != null && margen !== a.margen) cambios.margen = margen;
    }
    productos.push({ ref, id: a.id, nombre: a.nombre, local, cambios, anterior: {
      precio_compra: a.precio_compra, precio_venta: a.precio_venta, codigo: a.codigo, margen: a.margen,
      ...(previa != null ? { nombre: a.nombre, destino: a.destino, unidad: a.unidad || null, perecedero: a.perecedero } : {}),
    } });
  }
  // La revisión debe ser idéntica con las configuraciones regionales de Windows y Linux.
  const comparar = (a, b) => a === b ? 0 : a < b ? -1 : 1;
  const saldos = calculo.filas.sort((a, b) => a.boca_id - b.boca_id || comparar(a.producto, b.producto));
  productos.sort((a, b) => comparar(a.ref, b.ref));
  const porBoca = new Map();
  for (const s of saldos) {
    if (!porBoca.has(s.boca_id)) porBoca.set(s.boca_id, { boca: s.boca, productos: 0, unidades: 0, kilos: 0 });
    const total = porBoca.get(s.boca_id);
    total.productos++;
    const campo = calculo.usados.get(s.producto) === "KG" ? "kilos" : "unidades";
    total[campo] = U.redondear(total[campo] + s.cantidad, 3);
  }
  const resumen = {
    desde: DESDE, hasta: calculo.hasta, productos: productos.length,
    altas: productos.filter(p => p.alta).length, actualizaciones: productos.filter(p => p.id && Object.keys(p.cambios).length).length,
    locales_conservados: productos.filter(p => p.local).length, saldos: saldos.length,
    por_boca: [...porBoca.values()], excluidos: calculo.excluidos,
  };
  return { productos, saldos, resumen, revision: U.sha256(JSON.stringify([datos, resumen, productos, saldos])) };
}

async function estado(db, pid) {
  const filas = (tabla, campos, filtro = "") => db.all("SELECT " + campos + " FROM " + tabla + " WHERE predio_id = ? " + filtro, [pid]);
  return {
    bocas: await filas("predio_boca", "id,nombre,activo,es_almacen"),
    productos: await filas("predio_producto", "id,nombre,codigo,precio_compra,margen,precio_venta,unidad,activo,destino,perecedero,stock_minimo,creado_por,fecha_modificacion"),
    stock: await filas("predio_stock", "DISTINCT producto_id"),
    movimientos: await filas("predio_movimiento", "DISTINCT producto_id"),
    pedidos: await filas("predio_solicitud", "DISTINCT producto_id", "AND estado IN ('PENDIENTE','DESPACHADA')"),
    ventas: await filas("predio_venta_item", "DISTINCT producto_id"),
    compras: await filas("predio_compra_item", "DISTINCT producto_id"),
    solicitudes: await filas("predio_solicitud", "DISTINCT producto_id"),
    conteos: await filas("predio_conteo", "DISTINCT boca_id", "AND estado = 'PENDIENTE'"),
    recetas: await filas("predio_config", "clave,valor", "AND clave LIKE 'porcion.insumo.%'"),
    editados: await filas("predio_precio_historial", "DISTINCT producto_id", "AND origen NOT IN ('IMPORTACION','VENTA_POR_KILO')"),
    preciosImportados: await filas("predio_precio_historial", "producto_id,precio_compra,precio_venta",
      "AND origen='IMPORTACION' AND boca_id IS NULL"),
  };
}

async function guardarProducto(t, c, item) {
  const { alta, cambios, anterior } = item;
  if (!alta && !Object.keys(cambios).length) return item.id;
  const ahora = U.fechaHora();
  const antes = alta ? [] : await PB.preciosDeProducto(t, c, item.id);
  const id = alta ? await N.insertar(t, c, "predio_producto", {
    ...alta, stock_minimo: 0, fecha_revision_precio: ahora, activo: 1, creado_por: IMPORTADOR,
  }) : item.id;
  const precioNuevo = alta || ["precio_compra", "precio_venta", "margen", "unidad"].some(k => k in cambios);
  if (!alta) {
    await N.actualizar(t, c, "predio_producto", id, precioNuevo ? { ...cambios, fecha_revision_precio: ahora } : cambios);
    await N.auditar(t, c, "Actualización desde AJBGestion", "producto", id, { origen: item.ref, anterior, cambios });
  }
  if (precioNuevo) {
    const p = alta || { ...anterior, ...cambios };
    await N.insertar(t, c, "predio_precio_historial", {
      producto_id: id, fecha: ahora, precio_compra: p.precio_compra, margen: p.margen,
      precio_venta: p.precio_venta, origen: "IMPORTACION", usuario_nombre: N.nombreActor(c),
    });
    await PB.registrarCambioProducto(t, c, id, antes, "IMPORTACION_BOCA");
    if (!alta) await resolverRevisionProducto(t, c, id);
  }
  return id;
}

// La réplica de Mi AJB y la notebook usan el mismo cálculo. Sólo la segunda
// puede aplicar el resultado, siempre dentro de la transacción de la orden.
async function simularInventario(t, datos) {
  exigir(t.predioId === 1, "El inventario pertenece a Miramar");
  const previo = await t.get("SELECT detalle FROM predio_auditoria WHERE predio_id = ? AND entidad = 'stock' AND accion = ? LIMIT 1", [1, ACCION]);
  if (previo) {
    const registro = JSON.parse(previo.detalle);
    exigir(registro.archivo === U.sha256(JSON.stringify(datos)), "Ya se migró el stock de este período con otro archivo");
    return { aplicado: true, repetido: true, ...registro };
  }
  return { aplicado: false, ...conciliar(datos, await estado(t, 1)) };
}

async function importarInventario(ctx, datos, revision = null) {
  const { db, pid } = ctx;
  exigir(ctx.codigoPredio === "MIRAMAR" && ctx.modo === "local" && db.dialecto === "sqlite" &&
    pid === 1 && db.predioId === pid && ctx.usuario?.rol === "ADMIN", "Sólo Administración en la instalación local de Miramar");
  const operar = async t => {
    const plan = await simularInventario(t, datos);
    if (revision === null || plan.aplicado) return plan;
    exigir(revision === plan.revision, "Cambió el origen o el destino desde la simulación");
    const c = { ...ctx, db: t, origen: "SISTEMA" };
    const ids = new Map();
    for (const producto of plan.productos) ids.set(producto.ref, await guardarProducto(t, c, producto));
    for (const s of plan.saldos) {
      const productoId = ids.get(s.producto);
      const saldo = await N.moverStock(t, c, {
        bocaId: s.boca_id, productoId, cantidad: s.cantidad, tipo: "ALTA_INICIAL",
        referenciaTipo: "producto", referenciaId: productoId, motivo: "IMPORTACION",
        detalle: detalleAlta(plan.resumen.hasta, s.producto),
      });
      exigir(saldo === s.cantidad, "El saldo cambió durante la importación");
    }
    const comprobante = { archivo: U.sha256(JSON.stringify(datos)), revision, resumen: plan.resumen };
    await N.auditar(t, c, ACCION, "stock", null, comprobante);
    return { aplicado: true, repetido: false, ...comprobante };
  };
  return revision === null ? operar(db) : db.tx(operar);
}

// Segunda etapa del corte. Sólo procesa pedidos indicados expresamente del
// mismo archivo ya aplicado. No reconstruye compras ni ajusta saldos a mano.
const DESPACHOS = "Despachos pendientes de AJBGestion desde el 01/12/2026";
async function simularDespachos(t, datos, pedidos) {
  exigir(Array.isArray(pedidos) && pedidos.length > 0 && new Set(pedidos).size === pedidos.length &&
    pedidos.every(n => Number.isSafeInteger(n) && n > 0), "Indicá los números de pedido sin repetir");
  const corte = await simularInventario(t, datos);
  exigir(corte.aplicado, "Primero debe estar aplicado el inventario del mismo corte");
  const numeros = [...pedidos].sort((a, b) => a - b);
  const previas = await t.all("SELECT detalle FROM predio_auditoria WHERE predio_id = 1 AND entidad = 'stock' AND accion = ?", [DESPACHOS]);
  for (const fila of previas) {
    const anterior = JSON.parse(fila.detalle);
    if (anterior.archivo !== corte.archivo) continue;
    if (JSON.stringify(anterior.pedidos) === JSON.stringify(numeros)) return { ...anterior, aplicado: true, repetido: true };
    exigir(!anterior.pedidos.some(n => numeros.includes(n)), "Hay pedidos ya despachados del mismo corte");
  }

  const bocas = unicos(await t.all("SELECT id,nombre,es_origen,es_destino,es_almacen FROM predio_boca WHERE predio_id=1 AND activo=1"), "nombre", clave);
  const fichas = unicos(datos.productos, "id_anterior", String);
  const pendientes = datos.movimientos.filter(m => m.tipo === "TRASPASO" && m.estado === "PENDIENTE");
  const disponibles = new Map(), envios = [], resumen = [];
  for (const pedido of numeros) {
    const filas = pendientes.filter(m => String(m.id).startsWith("S-" + pedido + "-"));
    exigir(filas.length && filas.length <= 100, "Revisá los renglones pendientes del pedido " + pedido);
    const origen = bocas(filas[0].origen), destino = bocas(filas[0].destino);
    exigir(origen?.es_almacen && origen.es_origen && destino?.es_destino && !destino.es_almacen &&
      ["comedor", "proveeduria"].includes(clave(destino.nombre)), "Revisá las bocas del pedido " + pedido);
    const o = Number(origen.id), d = Number(destino.id);
    exigir(!await t.get("SELECT id FROM predio_conteo WHERE predio_id=1 AND estado='PENDIENTE' AND boca_id IN (?,?) LIMIT 1", [o,d]),
      "Hay un conteo abierto en una boca del pedido " + pedido);
    const lineas = [];
    for (const m of filas) {
      const ficha = fichas(m.producto_id);
      exigir(m.id === `S-${pedido}-${m.producto_id}` && m.origen === filas[0].origen && m.destino === filas[0].destino &&
        m.fecha === filas[0].fecha && fecha(m.fecha) >= DESDE && fecha(m.fecha) <= corte.resumen.hasta &&
        ficha?.codigo && ficha.unidad === "UN" && m.unidad === "UN" && Number.isSafeInteger(m.cantidad) && m.cantidad > 0,
        "Revisá el producto y la fecha del pedido " + pedido);
      // El alta del corte vincula la referencia de Access con el producto local.
      const alta = detalleAlta(corte.resumen.hasta, m.producto_id);
      const coincidencias = await t.all(`SELECT p.id,p.codigo,p.unidad,p.destino,p.activo,s.cantidad
        FROM predio_movimiento m JOIN predio_producto p ON p.predio_id=m.predio_id AND p.id=m.producto_id
        JOIN predio_stock s ON s.predio_id=m.predio_id AND s.producto_id=m.producto_id AND s.boca_id=m.boca_id
        WHERE m.predio_id=1 AND m.tipo='ALTA_INICIAL' AND m.motivo='IMPORTACION' AND m.boca_id=? AND m.detalle=?`, [o,alta]);
      const p = coincidencias[0];
      exigir(coincidencias.length === 1 && p.activo && p.codigo === ficha.codigo && (p.unidad || "UN") === "UN" &&
        ["VENTA_DIRECTA", "VENTA_COMPUESTA"].includes(p.destino), "No se pudo verificar el alta en Almacén de " + m.id);
      const id = Number(p.id);
      const receta = await t.get("SELECT id FROM predio_config WHERE predio_id=1 AND clave=?", ["porcion.insumo." + id]);
      exigir(!lineas.some(l => l.producto_id === id) && !receta,
        "Producto repetido o convertido en porciones en " + m.id);
      exigir(!await t.get(`SELECT id FROM predio_solicitud WHERE predio_id=1 AND boca_origen_id=? AND boca_destino_id=?
        AND producto_id=? AND estado IN ('PENDIENTE','DESPACHADA','RECIBIDA') LIMIT 1`, [o,d,id]),
        "Ya existe una solicitud de ese producto al destino de " + m.id);
      const saldo = disponibles.get(id) ?? Number(p.cantidad);
      exigir(saldo >= m.cantidad, "Stock insuficiente en Almacén para " + m.id);
      disponibles.set(id, saldo - m.cantidad);
      lineas.push({ producto_id: id, cantidad: m.cantidad, saldo });
    }
    envios.push({ pedido, boca_origen_id: o, boca_destino_id: d, lineas,
      observaciones: `AJBGestion · Pedido N° ${pedido} · ${filas[0].fecha.slice(0, 10)}` });
    resumen.push({ pedido, destino: destino.nombre, renglones: lineas.length, unidades: lineas.reduce((n, l) => n + l.cantidad, 0) });
  }
  return { aplicado: false, archivo: corte.archivo, pedidos: numeros, envios, resumen,
    revision: U.sha256(JSON.stringify([DESPACHOS, corte.archivo, envios, resumen])) };
}

async function despacharPendientes(ctx, datos, pedidos, revision) {
  const t = ctx.db;
  exigir(t.dialecto === "sqlite" && ctx.origen === "SISTEMA", "Los despachos se aplican en la notebook");
  const plan = await simularDespachos(t, datos, pedidos);
  if (plan.aplicado) return plan;
  exigir(plan.revision === revision, "Cambió el stock o el pedido desde la simulación");
  const lotes = [];
  for (const envio of plan.envios) {
    const { lote, ids } = await require("./api").ejecutar({ ...ctx, body: envio }, "POST", "/envios");
    exigir(ids.length === envio.lineas.length, "Cambió la composición del envío");
    for (const l of envio.lineas) {
      const saldo = await N.stockActual(t, ctx, envio.boca_origen_id, l.producto_id);
      exigir(saldo === l.saldo - l.cantidad, "El despacho no coincide con el saldo previsto");
    }
    lotes.push({ pedido: envio.pedido, lote, ids });
  }
  const comprobante = { archivo: plan.archivo, pedidos: plan.pedidos, revision, resumen: plan.resumen, lotes };
  await N.auditar(t, ctx, DESPACHOS, "stock", null, comprobante);
  return { aplicado: true, repetido: false, ...comprobante };
}

// La orden viaja por el canal existente de Mi AJB. No hay un endpoint de carga en
// la LAN. La firma cubre los datos, la revisión, la instalación y la vigencia.
async function ejecutarOrden(t, cuerpo, { config, equipoId, instancia, consultarQuorum, grupo }) {
  const { contenido, firma } = cuerpo || {};
  if (typeof contenido !== "string" || !verificar(contenido, firma, config.clave_publica)) {
    throw U.error("Falta la firma válida del sistema general para este inventario", 403);
  }
  const orden = JSON.parse(contenido);
  exigir(orden.accion === "INVENTARIO_AJBGESTION_MIRAMAR" && orden.predio === "MIRAMAR" &&
    config.predio_codigo === orden.predio && Number(config.predio_id) === 1 &&
    equipoId && equipoId === orden.equipo && instancia && instancia === orden.instancia,
    "El inventario pertenece a otra instalación");
  const ahora = Date.now();
  exigir(Number.isSafeInteger(orden.vence) && orden.vence > ahora && orden.vence <= ahora + 3600000,
    "La autorización de inventario venció o supera una hora");
  exigir(typeof orden.revision === "string" && /^[a-f0-9]{64}$/.test(orden.revision),
    "Falta la revisión simulada del inventario");
  exigir(grupo?.habilitado && grupo.escritor && grupo.nodoId === equipoId && !grupo.degradado &&
    !grupo.pendiente && grupo.miembros?.some(m => m.id === equipoId && m.preferido),
    "El inventario requiere la notebook principal en servicio");
  const q = await consultarQuorum?.();
  exigir(q?.solo_principal === true && q.regreso_automatico === false && !q.degradado &&
    q.escritor === equipoId && q.votantes?.length === 1 && q.votantes[0] === equipoId,
    "El inventario requiere la notebook como único servidor con escritura");
  const ctx = { db: t, pid: 1, codigoPredio: config.predio_codigo, modo: "local", origen: "SISTEMA",
    usuario: { id: null, rol: "ADMIN", nombre: "Migración de AJBGestion" } };
  if (orden.recuento !== undefined) {
    // La orden original de las Coca sólo identificaba la salida a Eventos.
    const lote = orden.recuento === 7287 ? { eventos: 7287, proveeduria: 7291 } : orden.recuento;
    exigir(lote?.eventos === 7287 && Number.isSafeInteger(lote.proveeduria) &&
      orden.noviembre === undefined && orden.compras === undefined && orden.despachar === undefined,
      "El recuento del pedido 7287 debe viajar solo");
    return require("./recuento-ajbgestion").aplicar(ctx, orden.datos, orden.revision, lote.proveeduria);
  }
  if (orden.noviembre !== undefined) {
    exigir(orden.noviembre === true && orden.compras === undefined && orden.despachar === undefined,
      "El complemento de noviembre debe viajar solo");
    const complemento = require("./complemento-ajbgestion");
    return complemento.importar(ctx, complemento.verificarLote(orden.datos), orden.revision);
  }
  if (orden.compras !== undefined) {
    exigir(orden.compras === true && orden.despachar === undefined, "La orden de compras debe viajar sola");
    return require("./compras-ajbgestion").importarCompras(ctx, orden.datos, orden.revision);
  }
  if (orden.despachar !== undefined) return despacharPendientes(ctx, orden.datos, orden.despachar, orden.revision);
  return importarInventario(ctx, orden.datos, orden.revision);
}

module.exports = { DESDE, calcularSaldos, conciliar, simularInventario, simularDespachos, importarInventario, ejecutarOrden,
  guardarProducto, detalleAlta };
