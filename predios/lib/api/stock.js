"use strict";

// Solicitudes internas entre bocas, traspasos directos y bajas de stock.
// Sentido de una solicitud: el producto SALE de la boca de origen (la que lo tiene,
// por ejemplo el almacén) y LLEGA a la boca de destino (la que lo pide o lo consume).
// Flujo: PENDIENTE → (origen despacha) DESPACHADA → (destino confirma) RECIBIDA.

const U = require("../util");
const N = require("../negocio");
const { puedeEnviar } = require("../permiso-envio");
const Porciones = require("../porciones");
const OpcionesBoca = require("../opciones-boca");
const { bloquearPrecios } = require("../precio-boca");
const { MOTIVOS_BAJA } = require("../listados");
const { exigirAdmin, esAdmin, esSupervisor, exigirBoca, bocasDe, autorizar, ROLES_GESTION_CAJA } = require("./comun");
const Conteo = require("./conteo");

const MOTIVOS = MOTIVOS_BAJA.map((m) => m.valor);

async function validarBocas(t, ctx, origenId, destinoId) {
  if (origenId === destinoId) throw U.error("La boca de origen no puede ser la misma que la de destino");
  const origen = await N.exigir(t, ctx, "predio_boca", origenId, "No encontramos la boca de origen");
  const destino = await N.exigir(t, ctx, "predio_boca", destinoId, "No encontramos la boca de destino");
  if (!Number(origen.activo) || !Number(destino.activo)) throw U.error("Alguna de las bocas está inactiva");
  if (!Number(origen.es_origen)) throw U.error(`«${origen.nombre}» no está habilitada como boca de origen`);
  if (!Number(destino.es_destino)) throw U.error(`«${destino.nombre}» no está habilitada como boca de destino`);
  return { origen, destino };
}

// Cada línea es un producto y una cantidad, que puede ser una parte (0,5 = la mitad; en los
// pesables, kilos con gramos). `porciones: true` sólo tiene sentido en un compuesto que sale
// de un insumo: la cantidad son porciones en lugar de unidades (o kilos) del insumo.
function leerLineas(body, { bajaPorLinea = false } = {}) {
  const crudas = Array.isArray(body.lineas) && body.lineas.length
    ? body.lineas
    : [{ producto_id: body.producto_id, cantidad: body.cantidad }];
  const agrupadas = new Map();
  for (const l of crudas) {
    const productoId = U.id(l.producto_id, "El producto");
    const cantidad = U.numero(l.cantidad, { min: 0.001, max: 9999999, decimales: 3, campo: "La cantidad" });
    const porciones = l.porciones === true;
    const baja = bajaPorLinea ? U.bool(l.baja_automatica ?? body.baja_automatica) : 0;
    const clave = `${productoId}:${porciones ? 1 : 0}:${baja}`;
    const previa = agrupadas.get(clave);
    const linea = { producto_id: productoId, cantidad: U.redondear((previa?.cantidad || 0) + cantidad, 3), porciones };
    if (bajaPorLinea) linea.baja_automatica = baja;
    agrupadas.set(clave, linea);
  }
  if (!agrupadas.size) throw U.error("Agregá al menos un producto");
  if (agrupadas.size > 100) throw U.error("Podés pedir hasta 100 productos por vez");
  return [...agrupadas.values()];
}

// Los compuestos con stock propio (quesos, fiambres, medias hormas) se parten tal cual: si
// el almacén tiene 1 kg y manda 0,5 kg a la confitería, quedan 0,5 kg en cada boca. Un
// compuesto que sale de un insumo (p. ej. «Café» de un paquete de café en grano) no tiene stock
// propio: se manda una parte del insumo (en su unidad) o, si se pide en porciones, el insumo
// equivalente, igual que lo descuenta la caja.
async function lineasFisicas(t, ctx, lineas, { soloActivos = false } = {}) {
  const porProducto = new Map();
  const conversiones = [];
  for (const l of lineas) {
    const receta = await Porciones.leer(t, ctx, l.producto_id);
    let productoId = l.producto_id;
    let cantidad = l.cantidad;
    if (receta) {
      const p = await N.exigir(t, ctx, "predio_producto", l.producto_id, "Uno de los productos no existe");
      if (soloActivos && !Number(p.activo)) throw U.error(`«${p.nombre}» está dado de baja`, 409);
      if (!Number(receta.activo)) throw U.error(`El insumo de «${p.nombre}» está dado de baja: elegí el insumo que corresponde.`);
      productoId = Number(receta.insumo_id);
      if (l.porciones) cantidad = Math.ceil(U.redondear(l.cantidad * 1000 / Number(receta.rendimiento), 6)) / 1000;
      conversiones.push({ producto_id: l.producto_id, producto: p.nombre, porciones: l.porciones ? l.cantidad : null, insumo_id: productoId, insumo: receta.nombre, cantidad });
    }
    // Si se manda parte del mismo insumo para consumo y parte para stock,
    // cada parte necesita su propia solicitud y su propia recepción.
    const clave = `${productoId}:${l.baja_automatica || 0}`;
    const fisica = porProducto.get(clave) || { producto_id: productoId, cantidad: 0, baja_automatica: l.baja_automatica };
    fisica.cantidad = U.redondear(fisica.cantidad + cantidad, 3);
    porProducto.set(clave, fisica);
  }
  return { lineas: [...porProducto.values()], porciones: conversiones };
}

function notaPorciones(observaciones, porciones) {
  if (!porciones.length) return observaciones;
  const nota = porciones.map((x) => x.porciones != null
    ? `${x.porciones} ${x.porciones === 1 ? "porción" : "porciones"} de ${x.producto} = ${x.cantidad} de ${x.insumo}`
    : `${x.producto}: se mandan ${x.cantidad} de ${x.insumo}`).join("; ");
  return [observaciones, nota].filter(Boolean).join(" · ").slice(0, 255);
}

async function verificarDisponibles(t, ctx, bocaId, lineas, { mover = false, soloActivos = false } = {}) {
  const faltantes = [];
  // El origen debe tener el total, aunque se hayan separado consumo y stock.
  const porProducto = new Map();
  for (const l of lineas) {
    if (!porProducto.has(l.producto_id)) porProducto.set(l.producto_id, []);
    porProducto.get(l.producto_id).push(l);
  }
  for (const id of [...porProducto.keys()].sort((a, b) => a - b)) {
    const p = await N.exigir(t, ctx, "predio_producto", id, "Uno de los productos no existe");
    if (soloActivos && !Number(p.activo)) throw U.error(`«${p.nombre}» está dado de baja`, 409);
    const disponible = mover ? await N.bloquearSaldoStock(t, ctx, bocaId, id) : await N.stockActual(t, ctx, bocaId, id);
    const grupo = porProducto.get(id);
    for (const l of grupo) l.nombre = p.nombre;
    const pedido = U.redondear(grupo.reduce((n, l) => n + l.cantidad, 0), 3);
    if (pedido > disponible) faltantes.push({ producto_id: id, producto: p.nombre, destino: p.destino, unidad: p.unidad || null, pedido, disponible });
  }
  return faltantes;
}

// Sólo el traspaso de un compuesto físico o de su insumo base admite una
// diferencia de inventario. El pedido, por sí solo, todavía no mueve stock.
async function controlarSalida(t, ctx, bocaId, lineas, confirmarCompuesto, { soloActivos = false } = {}) {
  const faltantes = await verificarDisponibles(t, ctx, bocaId, lineas, { mover: true, soloActivos });
  for (const f of faltantes) {
    const compuestoFisico = f.destino === "VENTA_COMPUESTA" && !await Porciones.leer(t, ctx, f.producto_id);
    if (!compuestoFisico && !await Porciones.esInsumo(t, ctx, f.producto_id)) {
      throw U.error(`Stock insuficiente de «${f.producto}» en el origen: hay ${f.disponible} y se necesitan ${f.pedido}.`, 409, { codigo: "SIN_STOCK", faltantes });
    }
  }
  if (faltantes.length && confirmarCompuesto !== true) throw U.error("El traspaso de estos fraccionables dejará saldo negativo en el origen.", 409,
    { codigo: "STOCK_INSUFICIENTE", faltantes });
  return faltantes;
}

async function disponible(ctx) {
  const bocaId = U.id(ctx.query.boca_id, "La boca");
  const productoId = U.id(ctx.query.producto_id, "El producto");
  await Conteo.exigirSinConteo(ctx.db, ctx);
  // Un compuesto de insumo informa cuánto hay del insumo del que sale.
  const receta = await Porciones.leer(ctx.db, ctx, productoId);
  const cantidad = await N.stockActual(ctx.db, ctx, bocaId, receta ? Number(receta.insumo_id) : productoId);
  return { boca_id: bocaId, producto_id: productoId, cantidad, insumo: receta ? { id: Number(receta.insumo_id), nombre: receta.nombre, rendimiento: Number(receta.rendimiento) } : undefined };
}

async function crearSolicitud(ctx) {
  const b = ctx.body;
  const origenId = U.id(b.boca_origen_id, "La boca de origen");
  const destinoId = U.id(b.boca_destino_id, "La boca de destino");
  const pedidas = leerLineas(b);
  const bajaAutomatica = esAdmin(ctx) ? U.bool(b.baja_automatica) : 0;
  let observaciones = U.texto(b.observaciones, { max: 255 });
  if (!esAdmin(ctx)) {
    const mias = bocasDe(ctx);
    if (!mias.includes(origenId) && !mias.includes(destinoId)) throw U.error("Sólo podés pedir para tus bocas", 403);
  }
  return ctx.db.tx(async (t) => {
    const { lineas, porciones } = await lineasFisicas(t, ctx, pedidas);
    observaciones = notaPorciones(observaciones, porciones);
    await validarBocas(t, ctx, origenId, destinoId);
    const faltantes = await verificarDisponibles(t, ctx, origenId, lineas);
    if (faltantes.length && !b.confirmar_sin_stock) {
      throw U.error("Hay productos con menos stock que lo pedido", 409, { codigo: "STOCK_INSUFICIENTE", faltantes });
    }
    const autorizacion = await autorizar(t, ctx, "SOLICITUD_PRODUCTO", { permisoId: b.permiso_id });
    const ahora = U.fechaHora();
    const ids = [];
    let lote = null;
    for (const l of lineas) {
      const id = await N.insertar(t, ctx, "predio_solicitud", {
        lote, producto_id: l.producto_id, cantidad: l.cantidad, boca_origen_id: origenId, boca_destino_id: destinoId,
        estado: "PENDIENTE", baja_automatica: bajaAutomatica, observaciones, fecha_solicitud: ahora,
        usuario_solicitud_id: ctx.usuario.id, usuario_solicitud: N.nombreActor(ctx), autorizacion: autorizacion.metodo,
      });
      if (lote === null) {
        lote = id;
        await t.run("UPDATE predio_solicitud SET lote = ? WHERE predio_id = ? AND id = ?", [lote, ctx.pid, id]);
      }
      ids.push(id);
    }
    await N.auditar(t, ctx, "Solicitud de productos", "solicitud", lote, {
      origen: origenId, destino: destinoId, lineas, baja_automatica: bajaAutomatica, autorizacion: autorizacion.metodo,
      sin_stock: faltantes.length ? faltantes : undefined, porciones: porciones.length ? porciones : undefined,
    });
    return { ids, lote, mensaje: ids.length === 1 ? "Solicitud enviada" : `${ids.length} solicitudes enviadas` };
  });
}

async function despachar(ctx) {
  const id = U.id(ctx.params.id);
  return ctx.db.tx(async (t) => {
    if (t.forUpdate) await bloquearPrecios(t, ctx);
    const s = await N.exigir(t, ctx, "predio_solicitud", id, "No encontramos la solicitud", { bloquear: true });
    if (s.estado !== "PENDIENTE") throw U.error("La solicitud ya no está pendiente", 409);
    if (!esAdmin(ctx) && !bocasDe(ctx).includes(Number(s.boca_origen_id))) {
      throw U.error("La despacha la boca de origen o un administrador", 403);
    }
    let cantidad = Number(s.cantidad);
    if (ctx.body.cantidad !== undefined && ctx.body.cantidad !== null && ctx.body.cantidad !== "") {
      cantidad = U.numero(ctx.body.cantidad, { min: 0.001, max: 9999999, decimales: 3, campo: "La cantidad a despachar" });
    }
    const p = await N.exigir(t, ctx, "predio_producto", s.producto_id);
    const faltantes = await controlarSalida(t, ctx, s.boca_origen_id, [{ producto_id: s.producto_id, cantidad }], ctx.body.confirmar_fraccionado);
    await N.moverStock(t, ctx, {
      bocaId: s.boca_origen_id, productoId: s.producto_id, cantidad: -cantidad, tipo: "TRASPASO_SALIDA",
      referenciaTipo: "solicitud", referenciaId: id, detalle: `Solicitud N° ${id}`,
    });
    await N.actualizar(t, ctx, "predio_solicitud", id, {
      estado: "DESPACHADA", cantidad, fecha_despacho: U.fechaHora(), usuario_despacho_id: ctx.usuario.id, usuario_despacho: N.nombreActor(ctx),
    });
    // Los materiales de uso interno no esperan la confirmación del destino: quedan recibidos al despacharlos.
    const recibida = p.destino === "USO_INTERNO";
    if (recibida) await recibirInterno(t, ctx, await N.obtener(t, ctx, "predio_solicitud", id), { permitirCualquiera: true });
    await N.auditar(t, ctx, "Despacho de solicitud", "solicitud", id, { producto: p.nombre, cantidad, pedida: Number(s.cantidad), sin_stock: faltantes.length ? faltantes : undefined,
      recibida_al_despachar: recibida || undefined });
    return {
      id, recibida,
      mensaje: recibida
        ? `Despachaste ${cantidad} × ${p.nombre}. Como es de uso interno, ya quedó recibido en el destino.`
        : `Despachaste ${cantidad} × ${p.nombre}`,
    };
  });
}

async function recibirInterno(t, ctx, s, { permitirCualquiera = false } = {}) {
  if (s.estado !== "DESPACHADA") throw U.error("La solicitud todavía no fue despachada", 409);
  if (!permitirCualquiera && !esAdmin(ctx) && !bocasDe(ctx).includes(Number(s.boca_destino_id))) {
    throw U.error("La recibe la boca de destino o un administrador", 403);
  }
  const cantidad = Number(s.cantidad);
  const recibido = await N.moverStock(t, ctx, {
    bocaId: s.boca_destino_id, productoId: s.producto_id, cantidad, tipo: "TRASPASO_ENTRADA",
    referenciaTipo: "solicitud", referenciaId: s.id, detalle: `Solicitud N° ${s.id}`,
  });
  if (Number(s.baja_automatica)) {
    // En Miramar la venta de compuestos puede haber dejado negativo el saldo
    // del producto o de su insumo. Entrada y consumo conservan ese saldo.
    if (recibido < cantidad) {
      const p = await N.exigir(t, ctx, "predio_producto", s.producto_id);
      if (!OpcionesBoca.admiteStockNegativo(ctx, p) && !(ctx.codigoPredio === "MIRAMAR" && await Porciones.esInsumo(t, ctx, p.id))) {
        throw U.error("El consumo automático dejaría stock negativo en la boca de destino. Revisá sus existencias.", 409, { codigo: "SIN_STOCK" });
      }
    }
    await N.insertar(t, ctx, "predio_baja", {
      fecha: U.fechaHora(), boca_id: s.boca_destino_id, producto_id: s.producto_id, cantidad, motivo: "CONSUMO_DESTINO",
      observaciones: `Baja automática al recibir la solicitud N° ${s.id}`, usuario_id: ctx.usuario?.id || null,
      usuario_nombre: N.nombreActor(ctx), solicitud_id: s.id,
    });
    await N.moverStock(t, ctx, {
      bocaId: s.boca_destino_id, productoId: s.producto_id, cantidad: -cantidad, tipo: "BAJA", motivo: "CONSUMO_DESTINO",
      referenciaTipo: "solicitud", referenciaId: s.id, detalle: `Consumo en destino (solicitud N° ${s.id})`,
    });
  }
  await N.actualizar(t, ctx, "predio_solicitud", s.id, {
    estado: "RECIBIDA", fecha_recepcion: U.fechaHora(), usuario_recepcion_id: ctx.usuario?.id || null, usuario_recepcion: N.nombreActor(ctx),
  });
}

async function confirmarRecepcion(t, ctx, s, producto, seleccion) {
  await recibirInterno(t, ctx, s);
  await N.auditar(t, ctx, "Recepción de solicitud", "solicitud", s.id, {
    producto, cantidad: Number(s.cantidad), baja_automatica: Number(s.baja_automatica), seleccion,
  });
}

async function recibir(ctx) {
  const id = U.id(ctx.params.id);
  return ctx.db.tx(async (t) => {
    const s = await N.exigir(t, ctx, "predio_solicitud", id, "No encontramos la solicitud", { bloquear: true });
    const p = await N.obtener(t, ctx, "predio_producto", s.producto_id);
    await confirmarRecepcion(t, ctx, s, p?.nombre);
    return { id, mensaje: `Recibiste ${Number(s.cantidad)} × ${p?.nombre || "producto"}` };
  });
}

function seleccionConfirmada({ confirmar, lineas }) {
  if (confirmar !== true || !Array.isArray(lineas) || !lineas.length || lineas.length > 200) {
    throw U.error("Revisá y confirmá entre 1 y 200 renglones de una misma boca");
  }
  const elegidas = new Map(lineas.map(f => [U.id(f?.id, "La solicitud"), f]));
  if (elegidas.size !== lineas.length) throw U.error("Hay solicitudes repetidas en la selección");
  return elegidas;
}

function coincideRenglon(s, f) {
  return f && f.producto_id === Number(s.producto_id) && f.producto === s.producto &&
    f.unidad === s.unidad && f.cantidad === Number(s.cantidad) && f.boca_origen_id === Number(s.boca_origen_id) &&
    f.baja_automatica === Number(s.baja_automatica);
}

// Sólo se acreditan los renglones que el destino revisó. Una página puede reunir varios envíos.
async function recibirSeleccion(ctx) {
  const destino = U.id(ctx.body.boca_destino_id, "La boca de destino");
  exigirBoca(ctx, destino);
  const elegidas = seleccionConfirmada(ctx.body);
  return ctx.db.tx(async t => {
    const filas = await t.all(`SELECT s.*, p.nombre AS producto, p.unidad FROM predio_solicitud s
      JOIN predio_producto p ON p.predio_id = s.predio_id AND p.id = s.producto_id
      WHERE s.predio_id = ? AND s.id IN (${t.lista(elegidas.size)}) ORDER BY s.id${t.forUpdate}`,
    [ctx.pid, ...elegidas.keys()]);
    if (filas.length !== elegidas.size) throw U.error("Cambió la selección. Revisá los productos pendientes.", 409);
    for (const s of filas) {
      const f = elegidas.get(Number(s.id));
      exigirBoca(ctx, s.boca_destino_id);
      if (Number(s.boca_destino_id) !== destino) throw U.error("Elegí una sola boca de destino");
      if (s.estado !== "DESPACHADA" || !coincideRenglon(s, f)) {
        throw U.error(`La solicitud N° ${s.id} cambió o ya fue recibida. Revisá la selección. No se registró esta recepción.`, 409);
      }
    }
    const ids = filas.map(s => Number(s.id));
    const seleccion = { primera_solicitud: ids[0], renglones: ids.length };
    for (const s of filas) await confirmarRecepcion(t, ctx, s, s.producto, seleccion);
    return { ids, mensaje: ids.length === 1 ? "Recibiste un renglón" : `Recibiste ${ids.length} renglones` };
  });
}

function exigirAccionEnvio(ctx, solicitud, accion) {
  if (!puedeGestionarEnvio(ctx)) throw U.error("Tu cuenta no puede gestionar envíos en este predio.", 403);
  const origen = Number(solicitud.boca_origen_id), destino = Number(solicitud.boca_destino_id);
  if (accion === "cancelar") exigirBoca(ctx, origen, "Sólo el origen puede cancelar el envío.");
  else if (accion === "recibir") exigirBoca(ctx, destino, "Sólo el destino puede recibir el envío.");
  else if (!esAdmin(ctx) && !bocasDe(ctx).includes(origen) && !bocasDe(ctx).includes(destino)) {
    throw U.error("No tenés acceso a este envío", 403);
  }
}

// A partir de cualquier renglón se revisa el lote, sin depender de la página
// ni de los filtros de la tabla. Un despacho antiguo sin lote se trata solo.
async function leerEnvio(t, ctx, accion) {
  const ref = await N.exigir(t, ctx, "predio_solicitud", U.id(ctx.params.id), "No encontramos el envío");
  exigirAccionEnvio(ctx, ref, accion);
  const boca_origen_id = Number(ref.boca_origen_id), boca_destino_id = Number(ref.boca_destino_id);
  const lote = Number(ref.lote || ref.id);
  const filas = await t.all(`SELECT s.id, s.estado, s.producto_id, p.nombre AS producto, p.unidad, s.cantidad,
      s.baja_automatica, bo.nombre AS origen, bd.nombre AS destino
    FROM predio_solicitud s
    JOIN predio_producto p ON p.predio_id = s.predio_id AND p.id = s.producto_id
    JOIN predio_boca bo ON bo.predio_id = s.predio_id AND bo.id = s.boca_origen_id
    JOIN predio_boca bd ON bd.predio_id = s.predio_id AND bd.id = s.boca_destino_id
    WHERE s.predio_id = ? AND s.${ref.lote ? "lote" : "id"} = ? AND s.estado = 'DESPACHADA'
      AND s.boca_origen_id = ? AND s.boca_destino_id = ? ORDER BY s.id${accion ? t.forUpdate : ""}`,
  [ctx.pid, lote, boca_origen_id, boca_destino_id]);
  if (!filas.length) throw U.error("Este envío ya no tiene productos en camino. Actualizá la lista.", 409);
  const { origen, destino } = filas[0];
  const lineas = filas.map(f => ({
    id: Number(f.id), estado: f.estado, lote, boca_origen_id, boca_destino_id, origen, destino,
    producto_id: Number(f.producto_id), producto: f.producto, unidad: f.unidad,
    cantidad: Number(f.cantidad), baja_automatica: Number(f.baja_automatica),
  }));
  return { lote, boca_origen_id, boca_destino_id, origen, destino, lineas };
}

async function confirmarEnvio(ctx, accion) {
  const elegidas = seleccionConfirmada(ctx.body);
  const motivo = accion === "cancelar" ? U.texto(ctx.body.motivo, { requerido: true, max: 255, campo: "El motivo" }) : null;
  return ctx.db.tx(async t => {
    const { lote, lineas } = await leerEnvio(t, ctx, accion);
    // La revisión se vuelve a comparar bajo bloqueo, incluso si el comando
    // vino encolado desde la central y la boca ya recibió parte del envío.
    if (lineas.length !== elegidas.size || lineas.some(s => {
      const f = elegidas.get(s.id);
      return !coincideRenglon(s, f) || f.lote !== lote || f.boca_destino_id !== s.boca_destino_id ||
        f.origen !== s.origen || f.destino !== s.destino;
    })) throw U.error("Cambió el envío. Volvé a revisar los productos en camino.", 409);
    const ids = lineas.map(s => s.id);
    const seleccion = { lote, primera_solicitud: ids[0], renglones: ids.length };
    if (accion === "recibir") {
      for (const s of lineas) await confirmarRecepcion(t, ctx, s, s.producto, seleccion);
      return { ids, lote, mensaje: `Recibiste el envío N° ${lote}` };
    }
    const ahora = U.fechaHora();
    for (const s of lineas) {
      await N.moverStock(t, ctx, {
        bocaId: s.boca_origen_id, productoId: s.producto_id, cantidad: s.cantidad, tipo: "ANULACION_ENVIO",
        referenciaTipo: "solicitud", referenciaId: s.id, detalle: `Envío N° ${lote} cancelado · ${motivo}`,
      });
      await N.actualizar(t, ctx, "predio_solicitud", s.id, {
        estado: "ANULADA", fecha_anulacion: ahora, usuario_anulacion: N.nombreActor(ctx), motivo_anulacion: motivo,
      });
      await N.auditar(t, ctx, "Envío cancelado", "solicitud", s.id, {
        producto: s.producto, cantidad: s.cantidad, origen: s.boca_origen_id, destino: s.boca_destino_id, motivo, seleccion,
      });
    }
    return { ids, lote, mensaje: `Envío N° ${lote} cancelado. El stock volvió a ${lineas[0].origen}.` };
  });
}

async function rechazarOAnular(ctx, accion) {
  const id = U.id(ctx.params.id);
  const motivo = U.texto(ctx.body.motivo, { max: 255, campo: "El motivo" });
  return ctx.db.tx(async (t) => {
    const s = await N.exigir(t, ctx, "predio_solicitud", id, "No encontramos la solicitud", { bloquear: true });
    if (s.estado !== "PENDIENTE") throw U.error("Sólo se puede cambiar una solicitud pendiente", 409);
    if (accion === "RECHAZADA" && !esAdmin(ctx) && !bocasDe(ctx).includes(Number(s.boca_origen_id))) {
      throw U.error("La rechaza la boca de origen o un administrador", 403);
    }
    if (accion === "ANULADA" && !esAdmin(ctx) && Number(s.usuario_solicitud_id) !== Number(ctx.usuario.id)) {
      throw U.error("Sólo quien la pidió o un administrador puede anularla", 403);
    }
    await N.actualizar(t, ctx, "predio_solicitud", id, {
      estado: accion, fecha_anulacion: U.fechaHora(), usuario_anulacion: N.nombreActor(ctx), motivo_anulacion: motivo,
    });
    await N.auditar(t, ctx, accion === "RECHAZADA" ? "Solicitud rechazada" : "Solicitud anulada", "solicitud", id, { motivo });
    return { id, mensaje: accion === "RECHAZADA" ? "Solicitud rechazada" : "Solicitud anulada" };
  });
}

function puedeGestionarEnvio(ctx) {
  return esAdmin(ctx) || (esSupervisor(ctx) && ctx.codigoPredio === "MIRAMAR");
}

// Un traspaso directo equivale a despachar y recibir en un solo paso.
// Se comprueban las dos asignaciones al encolar y de nuevo al aplicar la orden.
function exigirTraspasoDirecto(ctx, body) {
  if (!puedeGestionarEnvio(ctx)) throw U.error("Tu cuenta no puede realizar traspasos directos en este predio.", 403);
  exigirBoca(ctx, body.boca_origen_id, "No tenés asignada la boca de origen.");
  exigirBoca(ctx, body.boca_destino_id, "No tenés asignada la boca de destino.");
}

// El envío desde Almacén sólo acredita el destino cuando éste confirma la recepción.
async function traspaso(ctx, directo) {
  const b = ctx.body;
  if (directo) exigirTraspasoDirecto(ctx, b);
  const origenId = U.id(b.boca_origen_id, "La boca de origen");
  const destinoId = U.id(b.boca_destino_id, "La boca de destino");
  if (!directo) exigirBoca(ctx, origenId, "Necesitás tener asignado el Almacén para enviar mercadería");
  const pedidas = leerLineas(b, { bajaPorLinea: puedeGestionarEnvio(ctx) });
  let observaciones = U.texto(b.observaciones, { max: 255 });
  return ctx.db.tx(async (t) => {
    if (!directo && ctx.usuario.rol === "CAJERO" && !await puedeEnviar(t, ctx, ctx.usuario)) {
      throw U.error("Pedile al administrador que habilite Enviar mercadería desde Almacén en tu cuenta.", 403);
    }
    if (t.forUpdate) await bloquearPrecios(t, ctx);
    const { origen, destino } = await validarBocas(t, ctx, origenId, destinoId);
    if (!directo && !Number(origen.es_almacen)) throw U.error("Los envíos salen del Almacén", 403);
    const soloActivos = directo && esSupervisor(ctx);
    const { lineas, porciones } = await lineasFisicas(t, ctx, pedidas, { soloActivos });
    observaciones = notaPorciones(observaciones, porciones);
    const faltantes = directo ? await controlarSalida(t, ctx, origenId, lineas, b.confirmar_fraccionado, { soloActivos })
      : await verificarDisponibles(t, ctx, origenId, lineas, { mover: true, soloActivos: true });
    if (!directo && faltantes.length) {
      const f = faltantes[0];
      // Un envío físico sí exige saldo. Si solo querían habilitar un plato,
      // indicar dónde cobrarlo sin registrar un movimiento ficticio.
      if (OpcionesBoca.admiteStockNegativo(ctx, f) && !porciones.some(p => p.insumo_id === f.producto_id)
          && await t.get("SELECT id FROM predio_caja WHERE predio_id = ? AND boca_id = ? AND activo = 1 LIMIT 1", [ctx.pid, destinoId])) {
        throw U.error(`Stock insuficiente para despachar «${f.producto}». En ${destino.nombre} podés buscarlo en Vender sin enviarlo desde Almacén. Verificá que tenga precio de venta.`, 409,
          { codigo: "SIN_STOCK", faltantes });
      }
      throw U.error(`Stock insuficiente de «${f.producto}». Hay ${f.disponible} y se necesitan ${f.pedido}.`, 409, { codigo: "SIN_STOCK", faltantes });
    }
    const ahora = U.fechaHora();
    const ids = [];
    let lote = null;
    for (const l of lineas) {
      const id = await N.insertar(t, ctx, "predio_solicitud", {
        lote, producto_id: l.producto_id, cantidad: l.cantidad, boca_origen_id: origenId, boca_destino_id: destinoId,
        estado: "DESPACHADA", baja_automatica: l.baja_automatica || 0, observaciones: observaciones || (directo ? "Traspaso directo entre bocas" : null),
        fecha_solicitud: ahora, usuario_solicitud_id: ctx.usuario.id, usuario_solicitud: N.nombreActor(ctx),
        fecha_despacho: ahora, usuario_despacho_id: ctx.usuario.id, usuario_despacho: N.nombreActor(ctx), autorizacion: ctx.usuario.rol,
      });
      if (lote === null) {
        lote = id;
        await t.run("UPDATE predio_solicitud SET lote = ? WHERE predio_id = ? AND id = ?", [lote, ctx.pid, id]);
      }
      await N.moverStock(t, ctx, {
        bocaId: origenId, productoId: l.producto_id, cantidad: -l.cantidad, tipo: "TRASPASO_SALIDA",
        referenciaTipo: "solicitud", referenciaId: id, detalle: directo ? `Traspaso directo N° ${id}` : `Envío N° ${id} a ${destino.nombre}`,
      });
      if (directo) {
        const s = await N.obtener(t, ctx, "predio_solicitud", id);
        await recibirInterno(t, ctx, s);
      }
      ids.push(id);
    }
    await N.auditar(t, ctx, directo ? "Traspaso directo entre bocas" : "Envío desde Almacén", "solicitud", lote, { origen: origenId, destino: destinoId, lineas, baja_automatica: lineas.every(l => l.baja_automatica) ? 1 : 0,
      sin_stock: faltantes.length ? faltantes : undefined, porciones: porciones.length ? porciones : undefined });
    if (!directo) return { ids, lote, mensaje: `Envío N° ${lote} despachado. Falta que ${destino.nombre} confirme la recepción.` };
    return { ids, lote, mensaje: `Traspaso registrado (${ids.length} producto${ids.length === 1 ? "" : "s"})` };
  });
}

async function registrarAlta(ctx) {
  exigirAdmin(ctx);
  const { body } = ctx;
  const bocaId = U.id(body.boca_id, "La boca");
  const lineas = leerLineas(body);
  const motivo = U.opcion(body.motivo, ["DONACION", "RECUENTO", "OTROS"], "El motivo");
  const observaciones = U.texto(body.observaciones, { max: 255, requerido: motivo === "OTROS", campo: "La observación" });
  const descripcion = { DONACION: "Donación", RECUENTO: "Diferencia de recuento", OTROS: "Otro ingreso" }[motivo];
  return ctx.db.tx(async (t) => {
    if (t.forUpdate) await bloquearPrecios(t, ctx);
    const boca = await N.exigir(t, ctx, "predio_boca", bocaId, "No encontramos la boca");
    if (!Number(boca.activo)) throw U.error("Elegí una boca activa");
    for (const linea of lineas) {
      const p = await N.exigir(t, ctx, "predio_producto", linea.producto_id, "No encontramos el producto", { bloquear: true });
      if (!Number(p.activo)) throw U.error("Elegí un producto activo");
      await N.moverStock(t, ctx, {
        bocaId, productoId: p.id, cantidad: linea.cantidad, tipo: "ALTA", motivo, referenciaTipo: "producto", referenciaId: p.id,
        detalle: observaciones ? descripcion + " · " + observaciones : descripcion,
      });
    }
    await N.auditar(t, ctx, "Alta de stock", "producto", lineas[0].producto_id, { boca: bocaId, motivo, lineas, observaciones });
    return { mensaje: "Alta de stock registrada" };
  });
}

async function bajar(ctx) {
  exigirAdmin(ctx);
  const b = ctx.body;
  const bocaId = U.id(b.boca_id, "La boca");
  const lineas = leerLineas(b);
  const motivo = U.opcion(b.motivo, MOTIVOS, "El motivo");
  const observaciones = U.texto(b.observaciones, { max: 255 });
  if (motivo === "OTROS" && !observaciones) throw U.error("Contá brevemente el motivo en las observaciones");
  return ctx.db.tx(async (t) => {
    if (t.forUpdate) await bloquearPrecios(t, ctx);
    await N.exigir(t, ctx, "predio_boca", bocaId, "No encontramos la boca");
    const faltantes = await verificarDisponibles(t, ctx, bocaId, lineas, { mover: true });
    if (faltantes.length) throw U.error(`La baja supera el stock de «${faltantes[0].producto}» en esta boca (${faltantes[0].disponible}).`, 409,
      { codigo: "SIN_STOCK", faltantes });
    const ids = [];
    for (const l of lineas) {
      const id = await N.insertar(t, ctx, "predio_baja", {
        fecha: U.fechaHora(), boca_id: bocaId, producto_id: l.producto_id, cantidad: l.cantidad, motivo, observaciones,
        usuario_id: ctx.usuario.id, usuario_nombre: N.nombreActor(ctx),
      });
      await N.moverStock(t, ctx, {
        bocaId, productoId: l.producto_id, cantidad: -l.cantidad, tipo: "BAJA", motivo, referenciaTipo: "baja", referenciaId: id,
        detalle: observaciones || `Baja por ${motivo.toLowerCase().replace("_", " ")}`,
      });
      ids.push(id);
    }
    await N.auditar(t, ctx, "Baja de stock", "producto", lineas[0].producto_id, { boca: bocaId, motivo, lineas, observaciones });
    return { ids, mensaje: "Baja registrada" };
  });
}

async function detalleSolicitud(ctx) {
  const id = U.id(ctx.params.id);
  const s = await ctx.db.get(
    `SELECT s.*, p.nombre AS producto, p.codigo, bo.nombre AS origen, bd.nombre AS destino
     FROM predio_solicitud s
     JOIN predio_producto p ON p.predio_id = s.predio_id AND p.id = s.producto_id
     JOIN predio_boca bo ON bo.predio_id = s.predio_id AND bo.id = s.boca_origen_id
     JOIN predio_boca bd ON bd.predio_id = s.predio_id AND bd.id = s.boca_destino_id
     WHERE s.predio_id = ? AND s.id = ?`, [ctx.pid, id]);
  if (!s) throw U.error("No encontramos la solicitud", 404);
  if (!esAdmin(ctx) && !bocasDe(ctx).includes(Number(s.boca_origen_id)) && !bocasDe(ctx).includes(Number(s.boca_destino_id))) {
    throw U.error("No tenés acceso a esta solicitud", 403);
  }
  const oculto = !!(await Conteo.conteoEnCurso(ctx.db, ctx));
  const stockOrigen = oculto ? null : await N.stockActual(ctx.db, ctx, s.boca_origen_id, s.producto_id);
  return { solicitud: s, stock_origen: stockOrigen, stock_oculto: oculto || undefined };
}

module.exports = {
  exigirTraspasoDirecto, exigirAccionEnvio,
  rutas: [
    { m: "GET", p: "/stock/disponible", h: disponible },
    { m: "POST", p: "/solicitudes", h: crearSolicitud, escritura: true },
    { m: "GET", p: "/solicitudes/:id", h: detalleSolicitud },
    { m: "POST", p: "/solicitudes/:id/despachar", h: despachar, escritura: true },
    { m: "POST", p: "/solicitudes/:id/recibir", h: recibir, escritura: true },
    { m: "POST", p: "/solicitudes/recibir", h: recibirSeleccion, escritura: true },
    { m: "POST", p: "/solicitudes/:id/rechazar", h: (ctx) => rechazarOAnular(ctx, "RECHAZADA"), escritura: true },
    { m: "POST", p: "/solicitudes/:id/anular", h: (ctx) => rechazarOAnular(ctx, "ANULADA"), escritura: true },
    { m: "POST", p: "/envios", h: ctx => traspaso(ctx, false), escritura: true, roles: [...ROLES_GESTION_CAJA, "CAJERO"] },
    { m: "GET", p: "/envios/:id", h: ctx => leerEnvio(ctx.db, ctx), roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/envios/:id/recibir", h: ctx => confirmarEnvio(ctx, "recibir"), escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/envios/:id/cancelar", h: ctx => confirmarEnvio(ctx, "cancelar"), escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/traspasos", h: ctx => traspaso(ctx, true), escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/bajas", h: bajar, escritura: true, roles: ["ADMIN"] },
    { m: "POST", p: "/altas", h: registrarAlta, escritura: true, roles: ["ADMIN"] },
  ],
};
