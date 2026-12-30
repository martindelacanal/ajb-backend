"use strict";

// Ventas en las cajas de cada boca. El precio sale siempre del producto (el servidor manda),
// el efectivo genera movimiento de caja y el saldo se descuenta de la cuenta de la estadía.

const U = require("../util");
const { verificarOperador } = require("../turnos-caja");
const N = require("../negocio");
const { registrarVenta, ticketVenta } = require("../tickets-venta");
const Padron = require("./padron");
const Porciones = require("../porciones");
const Balanza = require("../../public/js/balanza");
const { productoEnBoca, bloquearPrecios, precioBocaSql, joinMargenSql } = require("../precio-boca");
const OpcionesBoca = require("../opciones-boca");
const { emitirAviso } = require("../avisos");
const { autorizacionDescuento } = require("../autorizacion-descuento");
const { FORMAS_PAGO } = require("../listados");
const { ROLES_GESTION_CAJA, esAdmin, esSupervisor, puedeGestionarCajas, bocasDe, exigirPuesto, exigirBoca, autorizar, identificacionAfiliado, disponibleAfiliado, turnoDeCaja } = require("./comun");

const FORMAS = FORMAS_PAGO.map((f) => f.valor);
const MAX_DIAS = 365;

// Días de un renglón que se cobra por día. Vacío = el renglón se cobra por cantidad.
function leerDias(valor) {
  if (valor === undefined || valor === null || valor === "") return null;
  const n = typeof valor === "number" ? valor : (/^\d{1,3}$/.test(String(valor).trim()) ? Number(valor) : NaN);
  if (!Number.isInteger(n) || n < 1 || n > MAX_DIAS) throw U.error(`Ingresá una cantidad entera de días, de 1 a ${MAX_DIAS}.`);
  return n;
}

// Días y unidades de un renglón cobrado por día: se guardan junto al renglón.
function leerPorDia(texto) {
  try {
    const guardado = JSON.parse(texto);
    const dias = Number(guardado?.dias);
    const unidades = Number(guardado?.unidades);
    return dias > 0 && unidades > 0 ? { dias, unidades } : null;
  } catch (_e) {
    return null;
  }
}
async function avisarFaltante(t, ctx, { producto, busqueda, cantidad, stock }) {
  const puesto = exigirPuesto(ctx);
  const caja = await N.exigir(t, ctx, "predio_caja", puesto.caja_id, "La caja ya no existe");
  if (!Number(caja.activo) || Number(caja.boca_id) !== Number(puesto.boca_id)) throw U.error("Elegí nuevamente la boca y la caja", 409, { codigo: "SIN_PUESTO" });
  const boca = await N.exigir(t, ctx, "predio_boca", caja.boca_id, "La boca ya no existe");
  const fecha = U.fechaHora();
  const detalle = {
    fecha, boca_id: boca.id, boca: boca.nombre, caja_id: caja.id, caja: caja.nombre,
    usuario_id: ctx.usuario.id, usuario: N.nombreActor(ctx), producto_id: producto?.id || null,
    producto: producto?.nombre || null, codigo: producto?.codigo || null,
    busqueda: busqueda || producto?.codigo || producto?.nombre || null,
    cantidad: cantidad || null, stock: stock ?? null,
  };
  const mensaje = `${N.nombreActor(ctx)} intentó vender «${producto?.nombre || busqueda}» sin stock suficiente en ${boca.nombre} · ${caja.nombre}. Revisá los movimientos de stock.`;
  const id = await emitirAviso(t, ctx, { tipo: "VENTA_SIN_STOCK", titulo: "Intento de venta sin stock", mensaje, detalle });
  await N.auditar(t, ctx, "Intento de venta de producto sin stock", "producto", producto?.id || null, detalle);
  return id;
}

async function avisarSinStock(ctx) {
  const puesto = exigirPuesto(ctx);
  exigirBoca(ctx, puesto.boca_id);
  if (ctx.body.confirmar !== true) throw U.error("Aceptá el aviso para informar al administrador");
  const productoId = ctx.body.producto_id ? U.id(ctx.body.producto_id, "El producto") : null;
  const busqueda = U.texto(ctx.body.busqueda, { max: 160, requerido: !productoId, campo: "El producto o código buscado" });
  const cantidad = U.numero(ctx.body.cantidad ?? 1, { min: 0.001, max: 200 * 99999, decimales: 3, campo: "La cantidad" });
  return ctx.db.tx(async (t) => {
    let producto = null;
    let stock = null;
    if (productoId) {
      producto = await productoEnBoca(t, ctx, productoId, puesto.boca_id);
      if (!producto) throw U.error("No encontramos el producto", 404);
      const avisoInsumo = ctx.body.insumo === true && await Porciones.esInsumo(t, ctx, productoId);
      if ((!Number(producto.activo) || producto.destino === "USO_INTERNO") && !avisoInsumo) throw U.error("Este producto no se puede vender", 409, { codigo: "PRODUCTO_NO_VENDIBLE" });
      const receta = producto.destino === "VENTA_COMPUESTA" ? await Porciones.leer(t, ctx, productoId) : null;
      if (!avisoInsumo && OpcionesBoca.admiteStockNegativo(ctx, producto) && (!receta || Number(receta.activo))) {
        throw U.error("Este producto admite stock negativo. Buscalo en la lista de ventas.", 409, { codigo: "STOCK_DISPONIBLE" });
      }
      stock = await N.stockActual(t, ctx, puesto.boca_id, receta?.insumo_id || productoId);
      if (receta) stock = Number(receta.activo) && stock > 0 ? Porciones.disponibles(stock, receta.rendimiento) : 0;
      if (!Number(producto.activo)) stock = 0;
      if (stock >= cantidad) throw U.error("El producto ya tiene stock suficiente. Volvé a buscarlo en la lista de ventas.", 409, { codigo: "STOCK_DISPONIBLE" });
    }
    const id = await avisarFaltante(t, ctx, { producto, busqueda, cantidad, stock });
    return { id, puede_vender: false, mensaje: "El aviso quedó registrado para el administrador. Si no hay internet, se enviará al sistema general al sincronizar." };
  });
}

async function datosTicket(db, ctx, ventaId) {
  const v = await db.get(
    `SELECT v.*, ${ticketVenta.numero} AS numero_ticket, b.nombre AS boca, c.nombre AS caja, c.ancho_ticket, c.imprimir_comanda
     FROM predio_venta v
     ${ticketVenta.union}
     JOIN predio_boca b ON b.predio_id = v.predio_id AND b.id = v.boca_id
     JOIN predio_caja c ON c.predio_id = v.predio_id AND c.id = v.caja_id
     WHERE v.predio_id = ? AND v.id = ?`, [ctx.pid, ventaId]);
  if (!v) throw U.error("No encontramos la venta", 404);
  const items = await db.all("SELECT * FROM predio_venta_item WHERE predio_id = ? AND venta_id = ? ORDER BY id", [ctx.pid, ventaId]);
  for (const it of items) {
    if (it.unidad === "DIA") Object.assign(it, leerPorDia(it.etiquetas));
  }
  const config = await N.leerConfig(db, ctx);
  // Las ventas anteriores a la captura de la autorización conservan el total original.
  const pagos = await db.all("SELECT forma,importe FROM predio_venta_pago WHERE predio_id=? AND venta_id=? ORDER BY id", [ctx.pid,ventaId]);
  const orden = v.forma_pago === "ORDEN_COMPRA" || pagos.some(p => p.forma === "ORDEN_COMPRA");
  const esDescuento = orden || Number(v.importe_haberes)>0 || ["DESCUENTO", "DESCUENTO_HABERES"].includes(v.forma_pago);
  const autorizacion = esDescuento ? (v.autorizacion_descuento ?? autorizacionDescuento(config, v.importe_haberes || v.total)) : config.texto_autorizacion;
  const { recepcion } = await OpcionesBoca.leer(db, ctx, v.boca_id, v.boca);
  return {
    venta: v,
    ...(recepcion ? { recepcion: true, papel_recepcion: Number(v.ancho_ticket) === 210 ? "A4" : "A5" } : {}),
    ...(orden ? { orden_compra: true } : {}),
    pagos,
    items,
    afiliado: v.afiliado_id || v.afiliado_nombre ? {
      id: v.afiliado_id, nombre: v.afiliado_nombre, dni: v.afiliado_dni, legajo: v.afiliado_legajo,
      departamental: v.afiliado_departamental, disponible: recepcion || v.saldo_disponible == null ? null : Number(v.saldo_disponible),
    } : null,
    imprimir_comanda: !!Number(v.imprimir_comanda),
    ancho: Number(v.ancho_ticket) === 58 ? 58 : 80,
    empresa: {
      nombre_predio: config.nombre_predio,
      razon_social: config.razon_social,
      cuit: config.cuit,
      direccion: config.direccion,
      leyenda: config.leyenda_ticket,
      texto_autorizacion: autorizacion,
    },
  };
}

function puedeVerVenta(ctx, v) {
  if (esAdmin(ctx)) return true;
  return bocasDe(ctx).includes(Number(v.boca_id));
}

function reciboVenta(ctx, puesto, body) {
  if (body.operacion === undefined) return null;
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(body.operacion)) throw U.error("El identificador de la venta no es válido.");
  // La huella sigue reconociendo reintentos de clientes anteriores.
  const { confirmar_sin_stock, ...pedido } = body;
  return {
    clave: "venta:" + U.sha256(body.operacion).slice(0, 58),
    huella: U.sha256(JSON.stringify([ctx.usuario.id, puesto.caja_id, pedido])),
  };
}

// Una persona que no está en el padrón queda identificada únicamente en esta venta.
function clienteManual(cliente) {
  if (!cliente || typeof cliente !== "object" || Array.isArray(cliente)) throw U.error("Ingresá el DNI o legajo del cliente.");
  if ([cliente.dni, cliente.legajo].some(n => n != null && !["string", "number"].includes(typeof n))) {
    throw U.error("Revisá el DNI o legajo del cliente.");
  }
  const dni = U.texto(cliente.dni, { max: 12, campo: "El DNI" })?.replace(/[.\s-]/g, "") || null;
  const legajo = U.texto(cliente.legajo, { max: 30, campo: "El legajo" });
  if (!!dni === !!legajo) throw U.error("Ingresá el DNI o legajo del cliente.");
  if (dni && !/^[1-9]\d{5,7}$/.test(dni)) throw U.error("El DNI tiene que tener entre 6 y 8 números.");
  if (legajo && (!/\d/.test(legajo) || !/^[\p{L}\d./ -]+$/u.test(legajo))) throw U.error("Revisá el número de legajo.");
  const nombre = U.texto(cliente.nombre, { max: 160, campo: "El nombre y apellido", requerido: true });
  if (typeof cliente.nombre !== "string" || nombre.split(" ").filter(p => /\p{L}/u.test(p)).length < 2) {
    throw U.error("Ingresá nombre y apellido del cliente.");
  }
  return { dni, legajo, nombre };
}

async function identificarCliente(t, ctx, pagos, recepcion) {
  const pagoSaldo = pagos.find(p => p.forma === "SALDO");
  const planilla = pagos.find(p => p.forma === "DESCUENTO");
  // Turismo ya se pagó en otra departamental. Comparte la identificación
  // de Recepción, pero sólo la planilla local genera importe de haberes.
  const descuentoRecepcion = !!planilla || pagos.some(p => p.forma === "DESCUENTO_TURISMO");
  const orden = pagos.find(p => p.forma === "ORDEN_COMPRA");
  const haberes = orden || planilla;
  const { cliente } = ctx.body;
  let id = ctx.body.afiliado_id;
  let persona = null;
  if (recepcion && pagoSaldo) {
    // La cuenta y la identificación del ticket deben pertenecer a la misma persona.
    if (cliente || id) throw U.error("Para cobrar con saldo usá sólo los datos del huésped.");
    const h = await N.exigir(t, ctx, "predio_huesped", U.id(pagoSaldo.huesped_id), "No encontramos al huésped", { bloquear: true });
    persona = { dni: h.dni, nombre: h.nombre, legajo: h.legajo };
  } else if (recepcion || orden) {
    if (id && cliente) throw U.error("Elegí una sola persona para la venta.");
    id = cliente?.afiliado_id || id;
    if (orden && !id) throw U.error("Para usar una orden de compra elegí una ficha de Gestión > Afiliados.");
    if (cliente?.padron_id != null) {
      if (!recepcion || id || orden) throw U.error("Para una orden de compra necesitás una ficha de Gestión.");
      persona = await Padron.seleccion(ctx, t, cliente);
    } else if (!id) {
      persona = clienteManual(cliente);
      if (descuentoRecepcion) {
        // Si la ficha apareció después de la búsqueda, usar la identidad vigente.
        const filtro = identificacionAfiliado(t, persona.dni || persona.legajo);
        const existe = await t.get(`SELECT a.id FROM predio_afiliado a WHERE a.predio_id = ? AND ${filtro.sql} LIMIT 1${t.forUpdate}`,
          [ctx.pid, ...filtro.params]);
        if (existe || (await Padron.buscar(ctx, t, persona.dni || persona.legajo)).length) {
          throw U.error("El DNI o legajo figura en el padrón. Tocá Cambiar y volvé a buscarlo para usar su ficha.", 409);
        }
      }
    }
  }
  let departamental = null;
  let disponible = null;
  if (id) {
    // Bloquear antes de consultar el disponible para que dos cajas no gasten el mismo cupo.
    persona = await N.exigir(t, ctx, "predio_afiliado", U.id(id, "El afiliado"), "No encontramos al afiliado", { bloquear: true });
    if (orden) {
      const disp = await disponibleAfiliado(t, ctx, persona.id);
      if (!disp.habilitado) throw U.error("El afiliado no está habilitado para órdenes de compra en Gestión.", 409);
      if (disp.disponible < orden.importe) throw U.error(`El disponible para órdenes de compra es ${U.pesos(disp.disponible)}. Revisá el importe.`, 409,
        { codigo: "SIN_DISPONIBLE", disponible: disp.disponible });
      disponible = U.redondear(disp.disponible - orden.importe);
    } else if (!recepcion) disponible = (await disponibleAfiliado(t, ctx, persona.id)).disponible;
  }
  if (persona?.departamental_id) departamental = await N.obtener(t, ctx, "predio_departamental", persona.departamental_id);
  if ((recepcion || orden) && ![persona.dni, persona.legajo].some(n => /\d/.test(n || ""))) throw U.error("El cliente necesita DNI o legajo.");
  return {
    // En ambos descuentos el padrón sólo completa el ticket.
    afiliado_id: descuentoRecepcion ? null : persona?.id || null, afiliado_dni: persona?.dni || null, afiliado_legajo: persona?.legajo || null,
    afiliado_nombre: persona?.nombre || null, afiliado_departamental: departamental?.nombre || null, saldo_disponible: disponible,
    importe_haberes: haberes?.importe ?? null,
    autorizacion_descuento: haberes ? autorizacionDescuento(await N.leerConfig(t, ctx), haberes.importe) : null,
  };
}

// Fuera de Recepción se suma el mismo artículo cuando también coinciden los días.
function agruparRenglones(renglones) {
  const grupos = new Map();
  for (const r of renglones) {
    const clave = `${r.productoId}|${r.dias || 0}`;
    const grupo = grupos.get(clave);
    if (grupo) {
      grupo.cantidad = U.redondear(grupo.cantidad + r.cantidad, 3);
      grupo.etiquetas.push(...r.etiquetas);
    } else {
      grupos.set(clave, { ...r, etiquetas: [...r.etiquetas] });
    }
  }
  return grupos.values();
}

async function crearVenta(ctx) {
  const puesto = exigirPuesto(ctx);
  exigirBoca(ctx, puesto.boca_id);
  const b = ctx.body;
  const recibo = reciboVenta(ctx, puesto, b);
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw U.error("Agregá al menos un producto a la venta");
  if (items.length > 200) throw U.error("Una venta puede tener hasta 200 renglones");

  const preciosEsperados = new Map();
  const renglones = items.map(it => {
    if (!it || typeof it !== "object") throw U.error("Revisá los productos de la venta.");
    const productoId = U.id(it.producto_id, "El producto");
    if (it.precio_unitario != null) {
      const esperado = U.numero(it.precio_unitario, { min: 0, campo: "El precio mostrado en caja" });
      if (preciosEsperados.has(productoId) && preciosEsperados.get(productoId) !== esperado)
        throw U.error("Hay dos precios distintos para el mismo producto. Volvé a agregarlo al carrito.", 409);
      preciosEsperados.set(productoId, esperado);
    }
    const cantidad = U.numero(it.cantidad, { min: 0.001, max: 99999, decimales: 3, campo: "La cantidad" });
    // Un alquiler (cabaña, acampe, silla…) lleva unidades enteras y la cantidad de días.
    const dias = leerDias(it.dias);
    if (dias && !Number.isInteger(cantidad)) throw U.error("En los alquileres ingresá una cantidad entera: cuántas unidades se llevan.");
    const etiquetas = [];
    if (it.etiqueta !== undefined && it.etiqueta !== null && it.etiqueta !== "") {
      if (dias) throw U.error("Un renglón que se cobra por día no lleva etiqueta de balanza.");
      const codigo = String(it.etiqueta).trim();
      if (!/^\d{13}$/.test(codigo)) throw U.error("La etiqueta de balanza no es válida. Volvé a escanearla.", 400, { codigo: "ETIQUETA_INVALIDA" });
      etiquetas.push({ codigo, kg: cantidad });
    }
    return { productoId, dias, cantidad, etiquetas };
  });

  return ctx.db.tx(async (t) => {
    if (recibo) {
      const previa = await t.get("SELECT huella,respuesta FROM predio_recepcion_recibo WHERE predio_id=? AND clave=?" + t.forUpdate, [ctx.pid, recibo.clave]);
      if (previa) {
        if (previa.huella !== recibo.huella) throw U.error("El comprobante corresponde a otra venta.", 409);
        const respuesta = JSON.parse(previa.respuesta);
        const ticket = await datosTicket(t, ctx, respuesta.id);
        return { ...respuesta, numero_ticket: ticket.venta.numero_ticket, ticket };
      }
    }
    const forma = U.opcion(b.forma_pago || "EFECTIVO", FORMAS, "La forma de pago");
    if (forma === "MIXTO" && (!Array.isArray(b.pagos) || b.pagos.length !== 2)) throw U.error("Elegí las dos formas de pago.");
    const codigoPago = ["QR", "TARJETA_DEBITO", "TARJETA_CREDITO", "TRANSFERENCIA"].includes(forma)
      ? U.texto(b.codigo_pago, { max: 60, campo: "El código de pago" }) : null;
    // Compras y cambios de margen bloquean primero la configuración, luego el
    // producto y el stock. La caja obtiene el precio vigente en ese mismo orden.
    if (t.forUpdate) await bloquearPrecios(t, ctx);
    const caja = await N.exigir(t, ctx, "predio_caja", puesto.caja_id, "La caja ya no existe");
    if (!Number(caja.activo)) throw U.error("La caja está deshabilitada", 409);
    await verificarOperador(t, ctx, caja.id);
    if (Number(caja.boca_id) !== Number(puesto.boca_id)) throw U.error("Elegí nuevamente la boca y la caja", 409, { codigo: "SIN_PUESTO" });
    // La transferencia, el cobro dividido y los alquileres por día se habilitan por boca.
    const opcionesBoca = await OpcionesBoca.paraVenta(t, ctx, caja.boca_id);
    const formasPedidas = [forma, ...(Array.isArray(b.pagos) ? b.pagos.map(p => p?.forma) : [])];
    if (U.bool(b.devolucion) || (!opcionesBoca.recepcion && formasPedidas.includes("DESCUENTO"))) {
      throw U.error("Elegí Saldo y seleccioná al huésped. El descuento de haberes se liquida al salir.");
    }
    if (!opcionesBoca.recepcion && formasPedidas.includes("DESCUENTO_TURISMO")) {
      throw U.error("Descuento Turismo sólo se usa en Recepción de Miramar.", 409, { codigo: "FORMA_NO_HABILITADA", forma: "DESCUENTO_TURISMO" });
    }
    if (formasPedidas.includes("ORDEN_COMPRA")) {
      if (!opcionesBoca.orden_compra) throw U.error("En esta boca no se cobra con orden de compra.", 409, { codigo: "FORMA_NO_HABILITADA" });
      if (formasPedidas.includes("SALDO")) throw U.error("No se puede combinar una orden de compra con el saldo de una estadía.");
    }
    if (!opcionesBoca.transferencia && formasPedidas.includes("TRANSFERENCIA")) {
      throw U.error("En esta boca no se cobra por transferencia. Elegí otro medio de pago.", 409, { codigo: "FORMA_NO_HABILITADA", forma: "TRANSFERENCIA" });
    }
    if (!opcionesBoca.dividir && forma === "MIXTO") {
      throw U.error("En esta boca el cobro se hace con un solo medio de pago.", 409, { codigo: "FORMA_NO_HABILITADA", forma: "MIXTO" });
    }
    const lineas = [];
    const preciosCambiaron = [];
    const faltantes = [];
    const productos = new Map();
    const requeridos = new Map();
    // Todas las cajas bloquean los productos en el mismo orden. Se conserva el
    // orden del carrito para el ticket y se evitan bloqueos cruzados entre cajas.
    for (const productoId of [...new Set(renglones.map(r => r.productoId))].sort((a, b) => a - b)) {
      const p = await productoEnBoca(t, ctx, productoId, caja.boca_id, { bloquear: true, opcionesBoca });
      if (!p) throw U.error("Uno de los productos no existe", 404);
      productos.set(productoId, p);
      if (preciosEsperados.has(productoId) && preciosEsperados.get(productoId) !== Number(p.precio_caja))
        preciosCambiaron.push({ producto_id: productoId, precio_venta: Number(p.precio_caja) });
    }
    if (renglones.some(r => r.etiquetas.length)) {
      // La etiqueta tiene que ser de ese producto (mismo código) y traer exactamente ese peso.
      const config = await N.leerConfig(t, ctx);
      for (const { productoId, etiquetas } of renglones) {
        const p = productos.get(productoId);
        for (const e of etiquetas) {
          const leida = Balanza.leer(e.codigo, config);
          if (!leida || p.unidad !== "KG" || leida.codigo !== String(p.codigo || "") || Math.abs(leida.kg - e.kg) > 0.0005) {
            throw U.error(`La etiqueta ${e.codigo} no corresponde a «${p.nombre}» o a ese peso. Sacá el renglón y volvé a escanearla.`, 409, { codigo: "ETIQUETA_INVALIDA" });
          }
        }
      }
    }
    // En Recepción cada renglón puede corresponder a una persona distinta. El
    // control de stock más abajo sigue sumando todo lo pedido por insumo.
    const detalle = opcionesBoca.recepcion ? renglones : agruparRenglones(renglones);
    for (const { productoId, dias, cantidad: pedida, etiquetas } of detalle) {
      const p = productos.get(productoId);
      if (!Number(p.activo)) throw U.error(`«${p.nombre}» está dado de baja`);
      if (p.destino === "USO_INTERNO") throw U.error(`«${p.nombre}» es de uso interno y no se vende`);
      // En las bocas que alquilan, un alquiler se cobra por día (precio × unidades × días) y
      // no depende del stock: el que tenga cargado sólo dice cuántas unidades existen.
      const porDia = p.destino === "ALQUILER" && opcionesBoca.alquileres;
      if (dias && !porDia) {
        throw U.error(`«${p.nombre}» no se cobra por día en esta boca. Sacalo del carrito y volvé a agregarlo.`, 409, { codigo: "SIN_COBRO_POR_DIA" });
      }
      if (porDia && !Number.isInteger(pedida)) throw U.error(`Ingresá una cantidad entera de «${p.nombre}».`);
      const diasLinea = porDia ? dias || 1 : null;
      const cantidad = porDia ? pedida * diasLinea : pedida;
      if (cantidad > 99999) throw U.error(`Revisá la cantidad y los días de «${p.nombre}»: son demasiados para un solo renglón.`);
      const precio = Number(p.precio_caja);
      if (precio <= 0) throw U.error(`«${p.nombre}» no tiene precio de venta: pedile al administrador que lo cargue`, 409, { codigo: "SIN_PRECIO" });
      const receta = p.destino === "VENTA_COMPUESTA" ? await Porciones.leer(t, ctx, productoId) : null;
      if (receta && !Number.isInteger(cantidad)) throw U.error(`Ingresá una cantidad entera de porciones para «${p.nombre}».`);
      const stockId = Number(receta?.insumo_id || productoId);
      const admiteNegativo = OpcionesBoca.admiteStockNegativo(ctx, p);
      const linea = { producto: p, cantidad, precio, stockId, admiteNegativo, rendimiento: receta?.rendimiento, subtotal: U.redondear(precio * cantidad, 2),
        dias: diasLinea, unidades: porDia ? pedida : null, etiquetas };
      lineas.push(linea);
      if (porDia) continue;
      const grupo = requeridos.get(stockId) || { producto: receta?.nombre || p.nombre, unidad: (receta || p).unidad || null, lineas: [] };
      grupo.lineas.push(linea);
      if (receta) {
        grupo.insumo = true;
        grupo.inactivo = !Number(receta.activo);
      }
      requeridos.set(stockId, grupo);
    }
    if (preciosCambiaron.length) throw U.error("Cambiaron precios del carrito. Revisá el total antes de cobrar.", 409,
      { codigo: "PRECIOS_CAMBIARON", precios: preciosCambiaron });
    const movimientos = [];
    for (const stockId of [...requeridos.keys()].sort((a, b) => a - b)) {
      const grupo = requeridos.get(stockId);
      const saldo = await N.bloquearSaldoStock(t, ctx, caja.boca_id, stockId);
      const disponible = grupo.inactivo ? 0 : saldo;
      // El mismo paquete puede venderse directamente y usarse en una receta.
      // Reservar primero la venta directa sin cambiar el orden del ticket.
      grupo.lineas.sort((a, b) => Number(a.admiteNegativo) - Number(b.admiteNegativo));
      let consumoTotal = 0;
      let pedido = 0;
      for (const linea of grupo.lineas) {
        linea.consumo = linea.rendimiento
          ? Porciones.consumo(U.redondear(disponible - consumoTotal, 3), linea.rendimiento, linea.cantidad, linea.admiteNegativo)
          : linea.cantidad;
        consumoTotal = U.redondear(consumoTotal + linea.consumo, 3);
        if (!linea.admiteNegativo || grupo.inactivo) pedido = U.redondear(pedido + linea.consumo, 3);
        if (linea.producto.destino !== "ALQUILER") movimientos.push(linea);
      }
      if (pedido > 0 && pedido > disponible) faltantes.push({ producto_id: stockId, producto: grupo.producto, unidad: grupo.unidad, insumo: grupo.insumo, pedido, disponible });
    }
    if (faltantes.length) throw U.error(`No hay stock suficiente de «${faltantes[0].producto}» en esta boca`, 409, { codigo: "SIN_STOCK", faltantes });
    const total = U.redondear(lineas.reduce((s, l) => s + l.subtotal, 0), 2);
    if (total <= 0 && forma !== "EFECTIVO") throw U.error("El total de la venta tiene que ser mayor que cero");

    const partes = b.pagos === undefined ? [{ forma, importe: total, huesped_id: b.huesped_id || null }] : b.pagos;
    if (!Array.isArray(partes) || partes.length !== (forma === "MIXTO" ? 2 : 1)) throw U.error("Revisá los medios de pago.");
    const pagos = partes.map(p => {
      if (!p || !FORMAS.includes(p.forma) || p.forma === "MIXTO" || (partes.length === 1 && p.forma !== forma)) throw U.error("El medio de pago no es válido.");
      return { forma: p.forma, huesped_id: p.huesped_id || null, importe: U.numero(p.importe, { min: 0.01, max: 99999999, campo: "La parte del pago" }) };
    });
    if (new Set(pagos.map(p => p.forma)).size !== pagos.length) throw U.error("Elegí dos medios distintos.");
    const centavos = pagos.reduce((suma, p) => suma + Math.round(p.importe * 100), 0);
    if (centavos !== Math.round(total * 100)) throw U.error("Las partes del pago deben sumar el total de la venta.");
    const efectivo=pagos.find(p=>p.forma==="EFECTIVO")?.importe||0;
    const cliente = await identificarCliente(t, ctx, pagos, opcionesBoca.recepcion);

    let recibido = null;
    let vuelto = null;
    if (efectivo) {
      recibido = b.recibido === undefined || b.recibido === null || b.recibido === "" ? efectivo : U.numero(b.recibido, { min: 0, max: 99999999, campo: "El efectivo recibido" });
      if (recibido < efectivo) throw U.error(`El efectivo recibido (${U.pesos(recibido)}) no alcanza para la parte en efectivo (${U.pesos(efectivo)})`);
      vuelto = U.redondear(recibido - efectivo, 2);
    }

    const ahora = U.fechaHora();
    const { id: ventaId, numero_ticket: numero } = await registrarVenta(t, ctx, {
      boca_id: caja.boca_id, caja_id: caja.id, turno_id: puesto.turno_id || null, usuario_id: ctx.usuario.id,
      usuario_nombre: N.nombreActor(ctx), fecha: ahora, ...cliente,
      forma_pago: forma, codigo_pago: codigoPago, total, recibido, vuelto, estado: "CONFIRMADA", impresiones: 0,
      observaciones: U.texto(b.observaciones, { max: 255 }),
    });
    for (const p of pagos) {
      if(p.forma==="SALDO")await require("./recepcion").aplicarVenta(t,ctx,p.huesped_id,p.importe,ventaId);
      await N.insertar(t,ctx,"predio_venta_pago",{venta_id:ventaId,forma:p.forma,importe:p.importe,huesped_id:p.forma==="SALDO"?p.huesped_id:null});
    }
    for (const l of lineas) {
      await N.insertar(t, ctx, "predio_venta_item", {
        venta_id: ventaId, producto_id: l.producto.id, descripcion: l.producto.nombre, codigo: l.producto.codigo,
        cantidad: l.cantidad, precio_unitario: l.precio, subtotal: l.subtotal, destino: l.producto.destino,
        unidad: l.dias ? "DIA" : (l.producto.unidad === "KG" ? "KG" : null),
        etiquetas: l.dias ? JSON.stringify({ dias: l.dias, unidades: l.unidades })
          : (l.etiquetas.length ? JSON.stringify(l.etiquetas) : null),
      });
    }
    for (const l of movimientos) {
      await N.moverStock(t, ctx, {
        bocaId: caja.boca_id, productoId: l.stockId, cantidad: -l.consumo, tipo: "VENTA",
        referenciaTipo: "venta", referenciaId: ventaId, motivo: l.stockId !== l.producto.id ? "CONSUMO_ESTIMADO" : null,
        detalle: l.stockId !== l.producto.id ? `Venta N° ${numero} · ${l.cantidad} × ${l.producto.nombre} (consumo estimado)` : `Venta N° ${numero}`,
      });
    }
    if (efectivo > 0) {
      await N.insertar(t, ctx, "predio_caja_movimiento", {
        caja_id: caja.id, boca_id: caja.boca_id, fecha: ahora, concepto: "VENTA", tipo: "INGRESO", importe: efectivo,
        observaciones: `Venta N° ${numero}`, venta_id: ventaId, turno_id: puesto.turno_id || null,
        usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
      });
    }
    const respuesta = { id: ventaId, numero_ticket: numero, total, vuelto, mensaje: `Venta N° ${numero} registrada` };
    if (recibo) await N.insertar(t, ctx, "predio_recepcion_recibo", { ...recibo, respuesta: JSON.stringify(respuesta) });
    return { ...respuesta, ticket: await datosTicket(t, ctx, ventaId) };
  });
}

async function verVenta(ctx) {
  const id = U.id(ctx.params.id);
  const datos = await datosTicket(ctx.db, ctx, id);
  if (!puedeVerVenta(ctx, datos.venta)) throw U.error("No tenés acceso a esta venta", 403);
  if (datos.venta.estado === "CONFIRMADA") {
    datos.venta.solicitud_anulacion = await solicitudPendiente(ctx.db, ctx, id) || null;
  }
  return datos;
}

// Nota de la venta: quién se lo llevó, qué cabaña o parcela, lo que falte completar. Se puede
// escribir al cobrar y corregir después, sin tocar los importes.
async function guardarNota(ctx) {
  const id = U.id(ctx.params.id);
  const nota = U.texto(ctx.body.nota, { max: 255, campo: "La nota" });
  return ctx.db.tx(async (t) => {
    const v = await N.exigir(t, ctx, "predio_venta", id, "No encontramos la venta", { bloquear: true });
    if (!puedeVerVenta(ctx, v)) throw U.error("No tenés acceso a esta venta", 403);
    const antes = v.observaciones || null;
    if (antes === nota) return { id, observaciones: nota, mensaje: "La nota ya estaba guardada" };
    await N.actualizar(t, ctx, "predio_venta", id, { observaciones: nota });
    await N.auditar(t, ctx, "Nota de la venta", "venta", id, { antes, despues: nota });
    return { id, observaciones: nota, mensaje: nota ? "Nota guardada" : "Nota borrada" };
  });
}

// Alquileres de la boca: cuántas unidades hay de cada uno y cuántas quedan libres hoy. Una
// venta por día ocupa sus unidades desde el día del cobro hasta completar los días cobrados.
async function alquileres(ctx) {
  const puesto = exigirPuesto(ctx);
  exigirBoca(ctx, puesto.boca_id);
  const db = ctx.db;
  const opcionesBoca = await OpcionesBoca.leer(db, ctx, puesto.boca_id);
  if (!opcionesBoca.alquileres) return { habilitado: false, fecha: U.hoy(), productos: [] };
  const hoy = U.hoy();
  const productos = await db.all(
    `SELECT p.id, p.nombre, p.codigo, ${precioBocaSql} AS precio_venta, COALESCE(s.cantidad, 0) AS existentes
     FROM predio_producto p JOIN predio_boca b ON b.predio_id = p.predio_id AND b.id = ? ${joinMargenSql}
     LEFT JOIN predio_stock s ON s.predio_id = p.predio_id AND s.producto_id = p.id AND s.boca_id = b.id
     WHERE p.predio_id = ? AND p.activo = 1 AND p.destino = 'ALQUILER' ORDER BY p.nombre`, [puesto.boca_id, ctx.pid]);
  const ventas = await db.all(
    `SELECT i.producto_id, i.etiquetas, v.id AS venta_id, v.fecha, v.observaciones
     FROM predio_venta_item i JOIN predio_venta v ON v.predio_id = i.predio_id AND v.id = i.venta_id
     WHERE i.predio_id = ? AND i.unidad = 'DIA' AND v.estado = 'CONFIRMADA' AND v.boca_id = ? AND v.fecha >= ?
     ORDER BY v.id`, [ctx.pid, puesto.boca_id, `${U.sumarDias(hoy, -MAX_DIAS)} 00:00:00`]);
  const ocupacion = new Map();
  for (const v of ventas) {
    const porDia = leerPorDia(v.etiquetas);
    if (!porDia) continue;
    const hasta = U.sumarDias(String(v.fecha).slice(0, 10), porDia.dias);
    if (hasta <= hoy) continue;
    const lista = ocupacion.get(Number(v.producto_id)) || [];
    lista.push({ venta_id: v.venta_id, unidades: porDia.unidades, dias: porDia.dias, desde: String(v.fecha).slice(0, 10), hasta, nota: v.observaciones || null });
    ocupacion.set(Number(v.producto_id), lista);
  }
  return {
    habilitado: true,
    fecha: hoy,
    productos: productos.map((p) => {
      const vigentes = ocupacion.get(Number(p.id)) || [];
      const ocupados = vigentes.reduce((suma, o) => suma + o.unidades, 0);
      const existentes = Math.max(0, Math.floor(Number(p.existentes || 0)));
      return {
        id: p.id, nombre: p.nombre, codigo: p.codigo, precio_venta: Number(p.precio_venta || 0),
        // Sin unidades cargadas no hay tope: se informa sólo cuántas están cobradas.
        existentes: existentes || null, ocupados, libres: existentes ? Math.max(0, existentes - ocupados) : null,
        excedido: existentes > 0 && ocupados > existentes, vigentes,
      };
    }),
  };
}

async function registrarImpresion(ctx) {
  const id = U.id(ctx.params.id);
  return ctx.db.tx(async (t) => {
    const v = await N.exigir(t, ctx, "predio_venta", id, "No encontramos la venta");
    if (!puedeVerVenta(ctx, v)) throw U.error("No tenés acceso a esta venta", 403);
    const impresiones = Number(v.impresiones || 0) + 1;
    await t.run("UPDATE predio_venta SET impresiones = ? WHERE predio_id = ? AND id = ?", [impresiones, ctx.pid, id]);
    if (impresiones > 1) await N.auditar(t, ctx, "Reimpresión de ticket", "venta", id, { impresion: impresiones });
    const datos = await datosTicket(t, ctx, id);
    datos.reimpresion = impresiones > 1;
    return datos;
  });
}

function solicitudPendiente(t, ctx, id, bloquear = false) {
  return t.get(`SELECT id, usuario_nombre, detalle, fecha_solicitud FROM predio_permiso
    WHERE predio_id=? AND tipo='ANULAR_VENTA' AND referencia_id=? AND estado='PENDIENTE'
    ORDER BY id DESC LIMIT 1${bloquear ? t.forUpdate : ""}`, [ctx.pid, id]);
}

async function ventaParaAnulacion(t, ctx, id, directa = false) {
  // El cierre y la anulación deben ver el resultado de la operación que tomó la caja primero.
  if (t.forUpdate) await t.get(`SELECT id FROM predio_caja WHERE predio_id=? AND id=(
    SELECT caja_id FROM predio_venta WHERE predio_id=? AND id=?)${t.forUpdate}`, [ctx.pid, ctx.pid, id]);
  const v = await t.get(`SELECT v.*, ${ticketVenta.numero} AS numero_ticket
    FROM predio_venta v ${ticketVenta.union} WHERE v.predio_id=? AND v.id=?${t.forUpdate}`, [ctx.pid, id]);
  if (!v) throw U.error("No encontramos la venta", 404);
  if (!esAdmin(ctx)) {
    exigirBoca(ctx, v.boca_id);
    if (!directa || !esSupervisor(ctx)) {
      if (Number(v.caja_id) !== Number(ctx.sesion?.caja_id)) throw U.error("Sólo podés anular ventas de la caja en la que estás trabajando", 403);
      await verificarOperador(t, ctx, v.caja_id);
    }
  }
  if (v.estado === "ANULADA") throw U.error("La venta ya está anulada", 409);
  if (v.liquidacion_id) throw U.error("La venta ya está incluida en una liquidación del afiliado: anulá primero la liquidación", 409);
  const cierre = await require("./caja").ultimoCierre(t, ctx.pid, v.caja_id);
  if (cierre && (cierre.ultima_venta_id !== undefined ? Number(id) <= cierre.ultima_venta_id : cierre.fecha >= v.fecha)) {
    throw U.error(`La caja se cerró después de esta venta (cierre N° ${cierre.id}): ya no se puede anular`, 409);
  }
  return v;
}

async function solicitarAnulacion(ctx, ventaId, detalle) {
  const motivo = U.texto(detalle, { max: 255, campo: "El motivo de la anulación", requerido: true });
  return ctx.db.tx(async t => {
    const v = await ventaParaAnulacion(t, ctx, ventaId);
    const abierta = await solicitudPendiente(t, ctx, v.id, true);
    if (abierta) return { id: abierta.id, mensaje: "La venta ya está pendiente de anulación." };
    const saldos = await t.all("SELECT huesped_id FROM predio_venta_pago WHERE predio_id=? AND venta_id=? AND forma='SALDO' ORDER BY huesped_id", [ctx.pid, v.id]);
    for (const pago of saldos) await require("./recepcion").huespedParaDevolucion(t, ctx, pago.huesped_id, v.id);
    const id = await N.insertar(t, ctx, "predio_permiso", {
      tipo: "ANULAR_VENTA", estado: "PENDIENTE", referencia_id: v.id, detalle: motivo,
      boca_id: v.boca_id, caja_id: v.caja_id, usuario_id: ctx.usuario.id,
      usuario_nombre: N.nombreActor(ctx), fecha_solicitud: U.fechaHora(),
    });
    await N.auditar(t, ctx, "Solicitud de anulación de venta", "venta", v.id, { permiso_id: id, motivo });
    return { id, mensaje: `El administrador recibió el pedido de anulación de la venta N° ${v.numero_ticket}.` };
  });
}

async function anularVenta(ctx, permiso = null) {
  if (!esAdmin(ctx) && !Number(ctx.usuario.puede_anular_ticket)) {
    throw U.error("Pedí la anulación del ticket para que la confirme el administrador.", 403);
  }
  const id = permiso ? permiso.referencia_id : U.id(ctx.params.id);
  return ctx.db.tx(async t => {
    const v = await ventaParaAnulacion(t, ctx, id, true);
    const solicitudId = permiso?.id || ctx.body.solicitud_id;
    if (solicitudId) {
      const actual = await N.exigir(t, ctx, "predio_permiso", U.id(solicitudId), "No encontramos el pedido", { bloquear: true });
      if (actual.tipo !== "ANULAR_VENTA" || Number(actual.referencia_id) !== Number(id)) throw U.error("El pedido no corresponde a esta venta", 409);
      if (actual.estado !== "PENDIENTE") throw U.error("Ese pedido ya fue resuelto", 409);
    }
    const motivo = U.texto(permiso ? permiso.detalle || `Solicitud N° ${permiso.id}` : ctx.body.motivo,
      { max: 255, campo: "El motivo de la anulación", requerido: true });
    const metodo = puedeGestionarCajas(ctx) ? ctx.usuario.rol : "DELEGADO";
    // Las porciones pueden cambiar de rendimiento después de cobrarse. El kardex
    // conserva tanto el insumo como la cantidad exacta que salió en esa venta.
    const movimientos = await t.all(`SELECT producto_id, cantidad FROM predio_movimiento
      WHERE predio_id = ? AND boca_id = ? AND referencia_tipo = 'venta' AND referencia_id = ? AND tipo = 'VENTA' ORDER BY producto_id,id`, [ctx.pid, v.boca_id, id]);
    for (const mov of movimientos) {
      await N.moverStock(t, ctx, {
        bocaId: v.boca_id, productoId: mov.producto_id, cantidad: -Number(mov.cantidad), tipo: "ANULACION_VENTA",
        referenciaTipo: "venta", referenciaId: id, detalle: `Anulación de la venta N° ${v.numero_ticket}`,
      });
    }
    const pagos = await t.all("SELECT * FROM predio_venta_pago WHERE predio_id=? AND venta_id=?", [ctx.pid, id]);
    const efectivo = pagos.length ? Number(pagos.find(p => p.forma === "EFECTIVO")?.importe || 0) : (v.forma_pago === "EFECTIVO" ? Number(v.total) : 0);
    for (const p of pagos) {
      if (p.forma === "SALDO") await require("./recepcion").aplicarVenta(t, ctx, p.huesped_id, Number(p.importe), id, true);
    }
    const fecha = U.fechaHora();
    if (efectivo > 0) {
      await N.insertar(t, ctx, "predio_caja_movimiento", {
        caja_id: v.caja_id, boca_id: v.boca_id, fecha, concepto: "ANULACION_VENTA", tipo: "EGRESO", importe: efectivo,
        observaciones: `Anulación de la venta N° ${v.numero_ticket}`, venta_id: id, turno_id: turnoDeCaja(ctx, v.caja_id),
        usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
      });
    }
    await N.actualizar(t, ctx, "predio_venta", id, {
      estado: "ANULADA", anulada_fecha: fecha, anulada_por: N.nombreActor(ctx), anulacion_motivo: motivo, anulacion_autorizacion: metodo,
    });
    await t.run(`UPDATE predio_permiso SET estado='USADO', resuelto_por=?, resuelto_fecha=?, usado_fecha=?, metodo=?
      WHERE predio_id=? AND tipo='ANULAR_VENTA' AND referencia_id=? AND estado='PENDIENTE'`,
    [N.nombreActor(ctx), fecha, fecha, metodo, ctx.pid, id]);
    await N.auditar(t, ctx, "Anulación de venta", "venta", id, { motivo, total: Number(v.total), forma_pago: v.forma_pago, autorizacion: metodo });
    return { id, numero_ticket: v.numero_ticket, mensaje: `Venta N° ${v.numero_ticket} anulada`, devolver_efectivo: efectivo };
  });
}

// Cajas de venta con lo que cobra cada boca y quién las atiende. La usa la pantalla «Vender»
// abierta desde el sistema general para elegir qué caja mirar: allá se ve lo mismo que ve quien
// cobra (productos, precios, alquileres y medios de pago), sin registrar ventas.
async function puestosDeVenta(ctx) {
  const db = ctx.db;
  const todas = esAdmin(ctx);
  const bocas = bocasDe(ctx);
  if (!todas && !bocas.length) return [];
  const filas = await db.all(
    `SELECT b.id AS boca_id, b.nombre AS boca, b.es_almacen, c.id AS caja_id, c.nombre AS caja, c.imprimir_comanda,
            tu.usuario_nombre AS ocupante, tu.inicio AS ocupada_desde
     FROM predio_caja c JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
     LEFT JOIN predio_turno tu ON tu.predio_id = c.predio_id AND tu.caja_id = c.id AND tu.estado = 'ABIERTO'
     WHERE c.predio_id = ? AND c.activo = 1 AND b.activo = 1${todas ? "" : ` AND b.id IN (${bocas.map(() => "?").join(", ")})`}
     ORDER BY b.nombre, b.id, c.nombre, c.id, tu.id`, [ctx.pid, ...(todas ? [] : bocas)]);
  const mapa = new Map();
  for (const f of filas) {
    if (!mapa.has(Number(f.boca_id))) {
      const opciones = await OpcionesBoca.paraVenta(db, ctx, f.boca_id, f.boca);
      mapa.set(Number(f.boca_id), { boca_id: Number(f.boca_id), boca: f.boca, es_almacen: !!Number(f.es_almacen),
        opciones, cajas: [] });
    }
    const cajas = mapa.get(Number(f.boca_id)).cajas;
    const caja = { caja_id: Number(f.caja_id), caja: f.caja, imprimir_comanda: !!Number(f.imprimir_comanda),
      ocupante: f.ocupante ?? null, ocupada_desde: f.ocupada_desde ?? null };
    const i = cajas.findIndex((c) => c.caja_id === caja.caja_id);
    if (i < 0) cajas.push(caja);
    else cajas[i] = caja;
  }
  return [...mapa.values()];
}

// Permite a un cajero ver todas las ventas de su caja (con autorización) durante un rato.
async function habilitarVerCaja(ctx) {
  const puesto = exigirPuesto(ctx);
  if (puedeGestionarCajas(ctx)) {
    exigirBoca(ctx, puesto.boca_id);
    return { ok: true };
  }
  return ctx.db.tx(async (t) => {
    const r = await autorizar(t, ctx, "VER_VENTAS_CAJA", { permisoId: ctx.body.permiso_id, referenciaId: ctx.sesion.caja_id });
    return { ok: true, permiso_id: r.permisoId };
  });
}

module.exports = {
  datosTicket,
  solicitarAnulacion,
  anularVenta,
  rutas: [
    { m: "POST", p: "/ventas/avisar-sin-stock", h: avisarSinStock, escritura: true, soloLocal: true },
    { m: "POST", p: "/ventas", h: crearVenta, escritura: true, soloLocal: true },
    { m: "GET", p: "/ventas/alquileres", h: alquileres, soloLocal: true, vistaRemota: true },
    { m: "GET", p: "/ventas/puestos", h: puestosDeVenta, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/ventas/:id", h: verVenta },
    { m: "POST", p: "/ventas/:id/nota", h: guardarNota, escritura: true },
    { m: "POST", p: "/ventas/:id/impresion", h: registrarImpresion, escritura: true },
    { m: "POST", p: "/ventas/:id/anular", h: anularVenta, escritura: true },
    { m: "POST", p: "/ventas/ver-caja", h: habilitarVerCaja, escritura: true, soloLocal: true },
  ],
};
