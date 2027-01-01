"use strict";

const clavesUsuario = require("../claves-usuario");

// Catálogo: productos, proveedores, bocas, cajas, usuarios, configuración y
// las listas de opciones de los desplegables.

const U = require("../util");
const N = require("../negocio");
const Porciones = require("../porciones");
const PB = require("../precio-boca");
const OpcionesBoca = require("../opciones-boca");
const { puedeEnviar, guardarEnvio } = require("../permiso-envio");
const Conteo = require("./conteo");
const { DESTINOS } = require("../listados");
const { gtinValido, proximidadCodigo, resolverLectura } = require("../codigo-barras");
const { resolverRevisionProducto } = require("../precios");
const { revisarProducto: revisarStockMinimoProducto, bloquearStockProducto } = require("../stock-minimo");
const { turnoUsuario } = require("../turnos-caja");
const { ROLES_GESTION_CAJA, exigirAdmin, esAdmin, esSupervisor, bocasDe, exigirPuesto, exigirBoca } = require("./comun");

const DESTINOS_VALIDOS = DESTINOS.map((d) => d.valor);

// El costo de compra y el margen los ve el administrador y quien carga compras (el almacén).
async function veCostos(db, ctx) {
  if (esAdmin(ctx)) return true;
  const bocas = bocasDe(ctx);
  if (!bocas.length) return false;
  const fila = await db.get(
    `SELECT COUNT(*) AS n FROM predio_boca WHERE predio_id = ? AND es_almacen = 1 AND id IN (${bocas.map(() => "?").join(", ")})`,
    [ctx.pid, ...bocas]);
  return Number(fila?.n || 0) > 0;
}

// Los cajeros que también trabajan en Almacén necesitan el buscador general
// al cargar compras. En Vender siempre rige la boca del puesto, para todo rol.
function cajeroDeMostrador(ctx, costos) {
  return ctx.codigoPredio === "MIRAMAR" && ctx.usuario.rol === "CAJERO" && !!ctx.sesion?.caja_id && !costos;
}

// ------------------------------------------------------------------ opciones

async function opciones(ctx) {
  const fuente = ctx.params.fuente;
  const db = ctx.db;
  const pid = ctx.pid;
  const supervisor = esSupervisor(ctx);
  const asignadas = supervisor ? bocasDe(ctx) : [];
  switch (fuente) {
    case "bocas":
    case "bocas_producto":
    case "bocas_origen":
    case "bocas_destino":
    case "bocas_venta": {
      if (fuente === "bocas_producto" && !supervisor) exigirAdmin(ctx);
      let extra = "";
      if (fuente === "bocas_origen") extra = " AND b.es_origen = 1";
      if (fuente === "bocas_destino") extra = " AND b.es_destino = 1";
      if (fuente === "bocas_venta") extra = " AND EXISTS (SELECT 1 FROM predio_caja c WHERE c.predio_id = b.predio_id AND c.boca_id = b.id AND c.activo = 1)";
      const filas = await db.all(
        `SELECT b.id, b.nombre, b.es_origen, b.es_destino, b.es_almacen, b.margen_venta, o.valor AS opciones FROM predio_boca b
         LEFT JOIN predio_config o ON o.predio_id = b.predio_id AND o.clave = CONCAT(?, b.id)
         WHERE b.predio_id = ? AND b.activo = 1${extra} ORDER BY b.nombre`, [OpcionesBoca.PREFIJO, pid]);
      const limitar = supervisor && (fuente === "bocas_venta" || fuente === "bocas_producto");
      return filas.filter(f => !limitar || asignadas.includes(Number(f.id)))
        .map((f) => ({ valor: f.id, texto: f.nombre, es_origen: !!Number(f.es_origen), es_destino: !!Number(f.es_destino),
          es_almacen: !!Number(f.es_almacen), margen_venta: esAdmin(ctx) || fuente === "bocas_producto" ? f.margen_venta : undefined,
          recepcion: OpcionesBoca.resolver(ctx, f.nombre, f.opciones).recepcion }));
    }
    case "cajas":
    case "cajas_reserva": {
      const reserva = fuente === "cajas_reserva";
      if (reserva) require("./recepcion").permiso(ctx);
      const vinculada = reserva ? await require("../reservas-config").bocaReservas(db, ctx) : null;
      const filas = await db.all(
        `SELECT c.id, c.nombre, c.boca_id, b.nombre AS boca FROM predio_caja c
         JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id
         WHERE c.predio_id = ? AND c.activo = 1 AND b.activo = 1 ORDER BY b.nombre, c.nombre`, [pid]);
      return filas.filter(f => (!supervisor || asignadas.includes(Number(f.boca_id)))
          && (!vinculada || vinculada === Number(f.boca_id))
          && (!reserva || ctx.usuario.rol !== "CAJERO" || Number(f.id) === Number(ctx.sesion?.caja_id)))
        .map((f) => ({ valor: f.id, texto: `${f.boca} · ${f.nombre}`, boca_id: f.boca_id }));
    }
    case "proveedores": {
      const filas = await db.all(
        "SELECT id, razon_social, codigo, cuit FROM predio_proveedor WHERE predio_id = ? AND activo = 1 ORDER BY razon_social", [pid]);
      return filas.map((f) => ({ valor: f.id, texto: f.razon_social, detalle: [f.codigo, f.cuit].filter(Boolean).join(" · ") }));
    }
    case "productos": {
      const costos = await veCostos(db, ctx);
      const limitar = cajeroDeMostrador(ctx, costos);
      let uniones = "", filtro = "";
      const parametros = [pid];
      if (limitar) {
        const puesto = exigirPuesto(ctx);
        exigirBoca(ctx, puesto.boca_id);
        const opciones = await OpcionesBoca.paraVenta(db, ctx, puesto.boca_id);
        uniones = `JOIN predio_boca b ON b.predio_id = p.predio_id AND b.id = ? ${Porciones.joinStockVenta}`;
        filtro = ` AND ${OpcionesBoca.catalogoVentaSql(ctx, opciones)}`;
        parametros.unshift(puesto.boca_id);
      }
      const filas = await db.all(
        `SELECT p.id, p.nombre, p.codigo, p.precio_venta, p.precio_compra, p.margen, p.destino
         FROM predio_producto p ${uniones} WHERE p.predio_id = ? AND p.activo = 1${filtro} ORDER BY p.nombre`, parametros);
      return filas.map((f) => ({
        valor: f.id, texto: f.nombre, codigo: f.codigo, precio_venta: PB.redondearVenta(f.precio_venta),
        precio_compra: costos ? Number(f.precio_compra || 0) : undefined, margen: costos ? Number(f.margen || 0) : undefined, destino: f.destino,
      }));
    }
    case "usuarios": {
      if (supervisor && !asignadas.length) return [];
      const filtro = supervisor ? `AND EXISTS (SELECT 1 FROM predio_venta v WHERE v.predio_id = u.predio_id
        AND v.usuario_id = u.id AND v.boca_id IN (${db.lista(asignadas.length)}))` : "";
      const filas = await db.all(`SELECT u.id, u.nombre FROM predio_usuario u WHERE u.predio_id = ? ${filtro} ORDER BY u.nombre`, [pid, ...asignadas]);
      return filas.map((f) => ({ valor: f.id, texto: f.nombre }));
    }
    case "departamentales": {
      const filas = await db.all("SELECT id, nombre FROM predio_departamental WHERE predio_id = ? AND activo = 1 ORDER BY nombre", [pid]);
      return filas.map((f) => ({ valor: f.id, texto: f.nombre }));
    }
    default:
      throw U.error("Lista desconocida", 404);
  }
}

// ------------------------------------------------------------------ productos

// Compartir el criterio entre el filtro previo al LIMIT, la lista y el escáner.
// Una receta con el insumo dado de baja sigue sin poder venderse.
const compuestoConNegativoSql = "(p.destino = 'VENTA_COMPUESTA' AND (ri.id IS NULL OR ins.activo = 1))";

function presentarBusqueda(f, { q, costos, catalogoAviso, ocultarStock, etiqueta, idImportado, confirmar, opcionesBoca }) {
  // En una boca que alquila, el alquiler se cobra por día y no depende del stock.
  const porDia = opcionesBoca?.alquileres && f.destino === "ALQUILER";
  const admiteNegativo = opcionesBoca?.compuestos_sin_stock && Number(f.admite_negativo) === 1;
  const exacto = !!etiqueta || (!!idImportado && !confirmar) || (!!q && f.codigo === q);
  const aproximado = !exacto && !!q && proximidadCodigo(f.codigo, q) !== null;
  const coincidencia = idImportado ? (confirmar ? "GTIN_POR_CONFIRMAR" : "GTIN_IMPORTADO")
    : etiqueta ? "ETIQUETA" : exacto ? "EXACTA" : aproximado ? "CODIGO_APROXIMADO" : "TEXTO";
  const stock = Number(f.stock_boca || 0);
  const peso = etiqueta && f.unidad === "KG" ? etiqueta.kg : null;
  return {
    id: f.id, nombre: f.nombre, codigo: f.codigo, precio_venta: Number(f.precio_venta || 0),
    ultimo_costo: costos ? (f.ultimo_costo == null ? null : Number(f.ultimo_costo)) : undefined,
    precio_compra: costos ? Number(f.precio_compra || 0) : undefined, margen: costos ? Number(f.margen || 0) : undefined, destino: f.destino,
    unidad: f.unidad === "KG" ? "KG" : null,
    perecedero: !!Number(f.perecedero), fecha_caducidad: f.fecha_caducidad,
    // Mientras el cajero cuenta a ciegas, el servidor sigue filtrando lo vendible pero no dice cuánto hay.
    stock_boca: ocultarStock ? null : stock, stock_oculto: ocultarStock || undefined,
    por_dia: porDia || undefined,
    sin_control_stock: admiteNegativo || undefined,
    receta: f.insumo_id ? { insumo_id: Number(f.insumo_id), nombre: f.insumo_nombre, rendimiento: Number(f.rendimiento), unidad: f.insumo_unidad === "KG" ? "KG" : null } : undefined,
    etiqueta: etiqueta ? etiqueta.etiqueta : undefined, peso: etiqueta ? etiqueta.kg : undefined,
    exacto,
    sugerido: aproximado,
    coincidencia,
    estado_venta: catalogoAviso ? (f.destino === "USO_INTERNO" ? "USO_INTERNO" : Number(f.precio_venta || 0) <= 0 ? "SIN_PRECIO"
      : !porDia && !admiteNegativo && (stock <= 0 || (peso && stock < peso)) ? "SIN_STOCK" : "DISPONIBLE") : undefined,
  };
}

// Búsqueda rápida para los desplegables con escáner: el código exacto va primero.
// Una etiqueta de balanza (2 + código del producto + gramos) trae el producto y su peso.
async function buscarProductos(ctx) {
  const q = String(ctx.query.q || "").trim().slice(0, 80);
  const db = ctx.db;
  const costos = await veCostos(db, ctx);
  let bocaId = Number(ctx.query.boca_id) || null;
  const soloVenta = ctx.query.venta === "1";
  const catalogoAviso = ctx.query.contexto === "aviso";
  const enCaja = soloVenta || catalogoAviso || (cajeroDeMostrador(ctx, costos) && ctx.query.contexto !== "pedido");
  const sinStock = soloVenta && ctx.query.sin_stock === "1";
  if (enCaja) {
    const puesto = exigirPuesto(ctx);
    if (bocaId && bocaId !== Number(puesto.boca_id)) throw U.error("La búsqueda de ventas corresponde a la boca de tu caja", 403);
    bocaId = Number(puesto.boca_id);
    exigirBoca(ctx, bocaId);
    // Los productos agotados no forman un catálogo alternativo de ventas.
    if (sinStock) return [];
  } else if (bocaId) {
    // Para pedir productos se busca en la boca de origen (casi siempre Almacén), que no suele ser
    // una boca propia: alcanza con que entregue mercadería, como las que ofrece el formulario.
    const origen = ctx.query.contexto === "pedido"
      && await ctx.db.get("SELECT id FROM predio_boca WHERE predio_id = ? AND id = ? AND activo = 1 AND es_origen = 1", [ctx.pid, bocaId]);
    if (!origen) exigirBoca(ctx, bocaId);
  }
  const opcionesBoca = enCaja ? await OpcionesBoca.paraVenta(db, ctx, bocaId) : null;
  const lectura = await resolverLectura(ctx, q);
  if ((soloVenta || (enCaja && ctx.codigoPredio === "MIRAMAR")) && /^\d{1,60}$/.test(q)) {
    const puntual = await consultarCodigo({ ...ctx, query: { codigo: q } }, lectura, opcionesBoca);
    // Un código exacto de otra boca tampoco debe sugerir un artículo parecido.
    if (puntual.estado === "FUERA_DE_BOCA") return [];
    // Un código exacto no vendible debe explicar su problema; no sugerir otro
    // producto de código parecido como si el escaneo no hubiera encontrado nada.
    if (soloVenta && ["SIN_PRECIO", "SIN_STOCK", "CODIGO_DUPLICADO"].includes(puntual.estado)) return [];
  }
  const params = [bocaId || -1, ctx.pid];
  const stockSql = enCaja ? Porciones.stockVentaSql : "COALESCE(s.cantidad, 0)";
  const uniones = `LEFT JOIN predio_boca b ON b.predio_id = p.predio_id AND b.id = ?
    ${PB.joinMargenSql} ${enCaja ? Porciones.joinStockVenta : `${Porciones.joinReceta}
    LEFT JOIN predio_stock s ON s.predio_id = p.predio_id AND s.producto_id = p.id AND s.boca_id = b.id`}`;
  const ocultarStock = !!(await Conteo.conteoEnCurso(db, ctx));
  const ultimoCosto = costos && !soloVenta && !catalogoAviso
    ? `(SELECT ci.precio_unitario FROM predio_compra_item ci JOIN predio_compra c ON c.predio_id = ci.predio_id AND c.id = ci.compra_id
        WHERE ci.predio_id = p.predio_id AND ci.producto_id = p.id AND c.estado = 'CARGADA' ORDER BY ci.id DESC LIMIT 1)` : "NULL";
  const columnas = `p.id, p.nombre, p.codigo, ${PB.precioBocaSql} AS precio_venta, p.precio_compra, ${ultimoCosto} AS ultimo_costo,
    p.margen, p.destino, p.unidad, p.perecedero, p.fecha_caducidad, ${stockSql} AS stock_boca,
    ${compuestoConNegativoSql} AS admite_negativo, ri.valor + 0 AS insumo_id,
    rr.valor + 0 AS rendimiento, ins.nombre AS insumo_nombre, ins.unidad AS insumo_unidad`;
  let where = "p.predio_id = ? AND p.activo = 1";
  if (enCaja) where += ` AND ${OpcionesBoca.catalogoVentaSql(ctx, opcionesBoca)}`;
  if (soloVenta) {
    where += ` AND p.destino <> 'USO_INTERNO' AND (${PB.precioBocaSql}) > 0`;
    const disponibles = [`(${stockSql}) > 0`];
    if (opcionesBoca.alquileres) disponibles.push("p.destino = 'ALQUILER'");
    if (opcionesBoca.compuestos_sin_stock) disponibles.push(compuestoConNegativoSql);
    where += ` AND (${disponibles.join(" OR ")})`;
  }
  const baseWhere = where;
  const opcionesPresentar = { q, costos, catalogoAviso, ocultarStock, opcionesBoca };
  if (lectura.etiqueta || lectura.idImportado) {
    const filas = await db.all(`SELECT ${columnas} FROM predio_producto p ${uniones} WHERE ${baseWhere} AND p.codigo = ? ORDER BY p.nombre LIMIT 2`,
      [...params, lectura.codigo]);
    if (lectura.idImportado && (filas.length !== 1 || filas[0].id !== lectura.idImportado)) return [];
    // Dos productos con el mismo código: se muestran los dos para elegir, sin cargar ninguno solo.
    return filas.map((f) => presentarBusqueda(f, filas.length === 1 ? { ...opcionesPresentar, ...lectura } : { ...opcionesPresentar, q: "" }));
  }
  let orden = "p.nombre";
  if (q) {
    const palabras = q.split(/\s+/).slice(0, 5);
    const condiciones = palabras.map(() => `(${db.buscar("p.nombre")} LIKE ? OR p.codigo LIKE ?)`);
    where += ` AND (p.codigo = ? OR (${condiciones.join(" AND ")}))`;
    params.push(q);
    for (const p of palabras) params.push(`%${db.normParam(p)}%`, `${p}%`);
    orden = "CASE WHEN p.codigo = ? THEN 0 ELSE 1 END, p.nombre";
  }
  const sql = `SELECT ${columnas} FROM predio_producto p ${uniones}
    WHERE ${where} ORDER BY ${orden} LIMIT 30`;
  if (q) params.push(q);
  const filas = await db.all(sql, params);
  // La consulta normal conserva su contrato. Al escanear un código más largo que
  // el importado, se agregan como máximo ocho sugerencias, nunca coincidencias exactas.
  if (/^\d{8,60}$/.test(q) && !filas.some((f) => f.codigo === q)) {
    const candidatos = await db.all(
      `SELECT ${columnas} FROM predio_producto p ${uniones}
       WHERE ${baseWhere} AND p.codigo IS NOT NULL AND LENGTH(p.codigo) BETWEEN ? AND ?`,
      [bocaId || -1, ctx.pid, Math.max(6, q.length - 6), Math.min(60, q.length + 1)]);
    const ids = new Set(filas.map((f) => Number(f.id)));
    const cercanos = candidatos.map((f) => ({ fila: f, distancia: proximidadCodigo(f.codigo, q) }))
      .filter((f) => f.distancia !== null && f.distancia > 0 && !ids.has(Number(f.fila.id)))
      .sort((a, b) => a.distancia - b.distancia || a.fila.nombre.localeCompare(b.fila.nombre))
      .slice(0, 8).map((f) => f.fila);
    filas.push(...cercanos);
  }
  return filas.slice(0, 30).map((f) => presentarBusqueda(f, opcionesPresentar));
}

// Diagnóstico puntual del código leído, sin enumerar los productos excluidos.
// Una etiqueta de balanza se resuelve por el código del producto y trae el peso.
async function consultarCodigo(ctx, lectura, opcionesBoca) {
  const puesto = exigirPuesto(ctx);
  exigirBoca(ctx, puesto.boca_id);
  const codigo = U.texto(ctx.query.codigo, { max: 60, requerido: true, campo: "El código escaneado" });
  const { codigo: guardado, etiqueta, idImportado, confirmar } = lectura || await resolverLectura(ctx, codigo);
  opcionesBoca ??= await OpcionesBoca.paraVenta(ctx.db, ctx, puesto.boca_id);
  const filas = await ctx.db.all(
    `SELECT p.id, p.nombre, p.codigo, ${PB.precioBocaSql} AS precio_venta, p.destino, p.unidad, ${Porciones.stockVentaSql} AS stock_boca,
       ${compuestoConNegativoSql} AS admite_negativo, ${OpcionesBoca.catalogoVentaSql(ctx, opcionesBoca)} AS en_boca
     FROM predio_producto p JOIN predio_boca b ON b.predio_id = p.predio_id AND b.id = ? ${PB.joinMargenSql}
     ${Porciones.joinStockVenta}
     WHERE p.predio_id = ? AND p.activo = 1 AND p.destino <> 'USO_INTERNO' AND p.codigo = ? LIMIT 2`, [puesto.boca_id, ctx.pid, guardado]);
  if (filas.length && !filas.some(f => Number(f.en_boca))) {
    return { producto: null, estado: lectura ? "FUERA_DE_BOCA" : "NO_ENCONTRADO" };
  }
  if (filas.length !== 1) return { producto: null, estado: filas.length ? "CODIGO_DUPLICADO" : "NO_ENCONTRADO" };
  if (confirmar) return { producto: null, estado: "REQUIERE_CONFIRMACION" };
  const { admite_negativo, en_boca, ...p } = filas[0];
  if (idImportado && p.id !== idImportado) return { producto: null, estado: "NO_ENCONTRADO" };
  p.precio_venta = Number(p.precio_venta || 0);
  p.stock_boca = Number(p.stock_boca || 0);
  p.unidad = p.unidad === "KG" ? "KG" : null;
  const peso = etiqueta && p.unidad === "KG" ? etiqueta.kg : null;
  if (etiqueta) Object.assign(p, { etiqueta: etiqueta.etiqueta, peso: etiqueta.kg });
  if (p.destino === "ALQUILER" && opcionesBoca.alquileres) p.por_dia = true;
  if (Number(admite_negativo) === 1 && OpcionesBoca.admiteStockNegativo(ctx, p)) p.sin_control_stock = true;
  const estado = p.precio_venta <= 0 ? "SIN_PRECIO" : (!p.por_dia && !p.sin_control_stock && (p.stock_boca <= 0 || (peso && p.stock_boca < peso)) ? "SIN_STOCK" : "DISPONIBLE");
  if (await Conteo.conteoEnCurso(ctx.db, ctx)) { p.stock_boca = null; p.stock_oculto = true; }
  return { producto: p, estado };
}

// Serializa todas las altas/ediciones de códigos del catálogo en los dos motores.
// No se usa un índice UNIQUE: el catálogo histórico puede contener repetidos inactivos.
async function bloquearCodigos(t, ctx) {
  await t.run(`${t.insertIgnore} INTO predio_secuencia (predio_id, tabla, ultimo) VALUES (?, 'codigos_producto', 0)`, [ctx.pid]);
  await t.get(`SELECT ultimo FROM predio_secuencia WHERE predio_id = ? AND tabla = 'codigos_producto'${t.forUpdate}`, [ctx.pid]);
}

async function corregirCodigoBarras(ctx) {
  if (ctx.body.confirmar !== true) throw U.error("Confirmá que cotejaste el producto y su código con el envase");
  const id = U.id(ctx.params.id);
  const anterior = U.texto(ctx.body.codigo_anterior, { max: 60, requerido: true, campo: "El código anterior" });
  const nuevo = U.texto(ctx.body.codigo_nuevo, { max: 60, requerido: true, campo: "El código escaneado" });
  // Quien puede editar la ficha también puede cotejar el código desde Compras sin abrir caja.
  const requierePuesto = !ROLES_GESTION_CAJA.includes(ctx.usuario?.rol);
  if (requierePuesto) {
    const puesto = exigirPuesto(ctx);
    exigirBoca(ctx, puesto.boca_id);
  }
  if (!/^\d{8,60}$/.test(nuevo)) throw U.error("Volvé a escanear el código completo del envase");
  if ([8, 12, 13, 14].includes(nuevo.length) && !gtinValido(nuevo)) {
    throw U.error("El dígito de control del código escaneado no es válido. Revisá el envase y volvé a escanear.", 400, { codigo: "CODIGO_BARRAS_INVALIDO" });
  }
  return ctx.db.tx(async (t) => {
    await bloquearCodigos(t, ctx);
    if (requierePuesto) {
      const caja = await N.exigir(t, ctx, "predio_caja", ctx.sesion.caja_id, "La caja ya no existe");
      const boca = await N.exigir(t, ctx, "predio_boca", ctx.sesion.boca_id, "La boca ya no existe");
      if (!Number(caja.activo) || !Number(boca.activo) || Number(caja.boca_id) !== Number(boca.id)) {
        throw U.error("Elegí nuevamente la boca y la caja", 409, { codigo: "SIN_PUESTO" });
      }
    }
    const p = await N.exigir(t, ctx, "predio_producto", id, "No encontramos el producto", { bloquear: true });
    if (!Number(p.activo)) throw U.error("El producto está dado de baja", 409);
    if (String(p.codigo || "") !== anterior) throw U.error("El código del producto cambió mientras lo revisabas. Volvé a buscarlo.", 409, { codigo: "CODIGO_MODIFICADO", codigo_actual: p.codigo });
    if (requierePuesto && p.destino === "USO_INTERNO") throw U.error("Este producto se corrige desde Gestión", 403);
    if (proximidadCodigo(anterior, nuevo) === null) throw U.error("El código no es próximo al guardado. Pedile al administrador que revise la ficha del producto.", 409);
    const dup = await codigoDuplicado(t, ctx, nuevo, id);
    if (dup) throw U.error(`Ese código ya pertenece a «${dup.nombre}». No se modificó el producto.`, 409, { codigo: "CODIGO_DUPLICADO" });
    if (nuevo !== anterior) {
      await N.actualizar(t, ctx, "predio_producto", id, { codigo: nuevo });
      await N.auditar(t, ctx, "Corrección de código de barras cotejado con el envase", "producto", id, {
        producto: p.nombre, codigo: { antes: anterior, despues: nuevo },
        boca_id: ctx.sesion?.boca_id || null, caja_id: ctx.sesion?.caja_id || null,
      });
    }
    return { id, codigo: nuevo, mensaje: "Código de barras actualizado" };
  });
}

function bocasDeProducto(ctx, filas) {
  if (esAdmin(ctx)) return filas;
  const asignadas = new Set(bocasDe(ctx));
  return filas.filter(f => Number(f.activo) && asignadas.has(Number(f.boca_id)));
}

async function guardarMargenesProducto(t, ctx, id, actuales) {
  const excepciones = ctx.body.margenes_boca;
  if (excepciones === undefined) return;
  if (Array.isArray(excepciones)) {
    for (const item of excepciones) exigirBoca(ctx, U.id(item?.boca_id, "La boca"));
  }
  // guardarExcepciones elimina las omitidas. Conservar las de las bocas fuera de la ficha.
  await PB.guardarExcepciones(t, ctx, id, excepciones, bocasDeProducto(ctx, actuales));
}

async function detalleProducto(ctx) {
  const id = U.id(ctx.params.id);
  const db = ctx.db;
  const p = await N.exigir(db, ctx, "predio_producto", id, "No encontramos el producto");
  const stock = await db.all(
    `SELECT b.id AS boca_id, b.nombre AS boca, b.es_almacen, b.activo, COALESCE(fis.cantidad, 0) AS cantidad,
            ${Porciones.porcionesDisponiblesSql} AS porciones_disponibles
     FROM predio_producto p JOIN predio_boca b ON b.predio_id = p.predio_id
     LEFT JOIN predio_stock fis ON fis.predio_id = p.predio_id AND fis.boca_id = b.id AND fis.producto_id = p.id
     ${Porciones.joinStockVenta}
     WHERE p.predio_id = ? AND p.id = ? AND (b.activo = 1 OR fis.id IS NOT NULL) ORDER BY b.es_almacen DESC, b.nombre`,
    [ctx.pid, id]);
  const visibles = bocasDeProducto(ctx, stock);
  const ids = esAdmin(ctx) ? [] : visibles.map(f => f.boca_id);
  const alcance = esAdmin(ctx) ? "" : ids.length
    ? ` AND (h.boca_id IS NULL OR h.boca_id IN (${db.lista(ids.length)}))`
    : " AND h.boca_id IS NULL";
  const precios = await db.all(
    `SELECT h.fecha, h.precio_compra, h.margen, h.precio_venta, h.origen, h.referencia_id, h.usuario_nombre, h.boca_id, b.nombre AS boca
     FROM predio_precio_historial h LEFT JOIN predio_boca b ON b.predio_id = h.predio_id AND b.id = h.boca_id
     WHERE h.predio_id = ? AND h.producto_id = ?${alcance} ORDER BY h.id DESC LIMIT 100`,
    [ctx.pid, id, ...ids]);
  return { producto: { ...p, receta: p.destino === "VENTA_COMPUESTA" ? await Porciones.leer(db, ctx, id) : null, precio_venta: PB.redondearVenta(p.precio_venta) },
    stock: visibles, precios, margenes_boca: bocasDeProducto(ctx, await PB.preciosDeProducto(db, ctx, id)) };
}

function validarProducto(body, { parcial = false } = {}) {
  const datos = {};
  if (!parcial || body.nombre !== undefined) datos.nombre = U.texto(body.nombre, { max: 160, campo: "El nombre", requerido: true });
  if (!parcial || body.codigo !== undefined) datos.codigo = U.texto(body.codigo, { max: 60, campo: "El código" });
  if (!parcial || body.precio_compra !== undefined) {
    const precio = body.precio_compra ?? 0;
    datos.precio_compra = U.numero(precio, { min: 0, max: 99999999, decimales: 3, campo: "El precio de compra" });
    if (datos.precio_compra !== Number(String(precio).replace(",", "."))) throw U.error("El precio de compra admite hasta tres decimales");
  }
  if (!parcial || body.margen !== undefined) datos.margen = U.numero(body.margen ?? 0, { min: -100, max: 10000, campo: "El margen" });
  if (!parcial || body.destino !== undefined) datos.destino = U.opcion(body.destino || "VENTA_DIRECTA", DESTINOS_VALIDOS, "El destino");
  if (!parcial || body.perecedero !== undefined) datos.perecedero = U.bool(body.perecedero);
  if (!parcial || body.fecha_caducidad !== undefined) datos.fecha_caducidad = U.fecha(body.fecha_caducidad, { campo: "La fecha de caducidad" });
  if (!parcial || body.stock_minimo !== undefined) datos.stock_minimo = U.numero(body.stock_minimo ?? 0, { min: 0, max: 9999999, decimales: 3, campo: "El stock mínimo" });
  // KG = se vende por peso: stock, compras, traspasos y ventas en kilos y precios por kilo.
  if (!parcial || body.unidad !== undefined) datos.unidad = String(body.unidad || "").trim().toUpperCase() === "KG" ? "KG" : null;
  if (!parcial || body.dias_aviso_vencimiento !== undefined) {
    const valor = body.dias_aviso_vencimiento;
    if (valor != null && valor !== "" && !/^\d{1,3}$/.test(String(valor))) throw U.error("Ingresá una cantidad entera de días entre 0 y 365");
    datos.dias_aviso_vencimiento = U.entero(valor, { min: 0, max: 365, requerido: false, campo: "La anticipación del aviso" });
  }
  if (datos.perecedero === 0) {
    datos.fecha_caducidad = null;
    datos.dias_aviso_vencimiento = null;
  }
  return datos;
}

async function codigoDuplicado(t, ctx, codigo, exceptoId) {
  if (!codigo) return null;
  return t.get(
    "SELECT id, nombre FROM predio_producto WHERE predio_id = ? AND codigo = ? AND activo = 1 AND id <> ? LIMIT 1",
    [ctx.pid, codigo, exceptoId || -1]);
}

async function crearProducto(ctx) {
  const datos = validarProducto(ctx.body);
  const cantidadAlmacen = U.numero(ctx.body.cantidad_almacen ?? 0, { min: 0, max: 9999999, decimales: 3, campo: "La cantidad inicial" });
  // Boca donde queda la cantidad inicial. Sin elegir, va a la que recibe las compras.
  const bocaStockId = U.id(ctx.body.boca_stock_id, "La boca del stock inicial", false);
  if (bocaStockId) exigirBoca(ctx, bocaStockId);
  datos.precio_venta = ctx.body.precio_venta_manual !== undefined && ctx.body.precio_venta_manual !== null && ctx.body.precio_venta_manual !== ""
    ? PB.redondearVenta(U.numero(ctx.body.precio_venta_manual, { min: 0, campo: "El precio de venta" }))
    : PB.precioVenta(datos.precio_compra, datos.margen);
  return ctx.db.tx(async (t) => {
    await PB.bloquearPrecios(t, ctx);
    await bloquearCodigos(t, ctx);
    const dup = await codigoDuplicado(t, ctx, datos.codigo);
    if (dup) throw U.error(`Ese código ya lo tiene «${dup.nombre}». Revisá el código ingresado.`, 409);
    const nombreDup = await t.get("SELECT id FROM predio_producto WHERE predio_id = ? AND LOWER(nombre) = LOWER(?) AND activo = 1", [ctx.pid, datos.nombre]);
    if (nombreDup) throw U.error("Ya hay un producto activo con ese nombre", 409);
    const id = await N.insertar(t, ctx, "predio_producto", { ...datos, activo: 1, fecha_revision_precio: U.fechaHora() });
    if (ctx.body.receta) await Porciones.guardar(t, ctx, id, datos.destino, ctx.body.receta);
    await guardarMargenesProducto(t, ctx, id, await PB.preciosDeProducto(t, ctx, id));
    await PB.registrarCambioProducto(t, ctx, id, [], "ALTA_BOCA");
    await N.insertar(t, ctx, "predio_precio_historial", {
      producto_id: id, fecha: U.fechaHora(), precio_compra: datos.precio_compra, margen: datos.margen,
      precio_venta: datos.precio_venta, origen: "ALTA", usuario_nombre: N.nombreActor(ctx),
    });
    let bocaStock = null;
    if (cantidadAlmacen > 0) {
      if (bocaStockId) {
        bocaStock = await N.exigir(t, ctx, "predio_boca", bocaStockId, "No encontramos la boca del stock inicial");
        if (!Number(bocaStock.activo)) throw U.error("Elegí una boca activa para el stock inicial");
      } else {
        bocaStock = await N.bocaAlmacen(t, ctx);
        if (!bocaStock) throw U.error("Primero marcá qué boca recibe las compras, en Gestión → Bocas y cajas", 409);
        exigirBoca(ctx, bocaStock.id);
      }
      await N.moverStock(t, ctx, {
        bocaId: bocaStock.id, productoId: id, cantidad: cantidadAlmacen, tipo: "ALTA_INICIAL",
        referenciaTipo: "producto", referenciaId: id, detalle: "Cantidad inicial al crear el producto",
      });
    }
    await N.auditar(t, ctx, "Alta de producto", "producto", id, { ...datos, receta: ctx.body.receta || undefined, cantidad_almacen: cantidadAlmacen,
      boca_stock: bocaStockId && bocaStock ? bocaStock.nombre : undefined });
    return { id, mensaje: "Producto creado" };
  });
}

async function editarProducto(ctx) {
  const id = U.id(ctx.params.id);
  const datos = validarProducto(ctx.body, { parcial: true });
  if (ctx.body.activo !== undefined) datos.activo = U.bool(ctx.body.activo);
  return ctx.db.tx(async (t) => {
    await PB.bloquearPrecios(t, ctx);
    if (datos.codigo !== undefined || datos.activo === 1) await bloquearCodigos(t, ctx);
    const antes = await N.exigir(t, ctx, "predio_producto", id, "No encontramos el producto", { bloquear: true });
    const cambiaReceta = ctx.body.receta !== undefined || (datos.destino !== undefined && datos.destino !== antes.destino);
    let recetaAntes;
    if (cambiaReceta) {
      recetaAntes = await Porciones.leer(t, ctx, id);
      if (datos.destino === "ALQUILER" && await Porciones.esInsumo(t, ctx, id)) throw U.error("Este producto se usa como insumo de una porción.");
      await Porciones.guardar(t, ctx, id, datos.destino || antes.destino, ctx.body.receta);
    }
    const preciosAntes = await PB.preciosDeProducto(t, ctx, id);
    if (datos.stock_minimo !== undefined || datos.activo !== undefined) await bloquearStockProducto(t, ctx, id);
    const compra = datos.precio_compra !== undefined ? datos.precio_compra : Number(antes.precio_compra || 0);
    const margen = datos.margen !== undefined ? datos.margen : Number(antes.margen || 0);
    if (ctx.body.precio_venta_manual !== undefined && ctx.body.precio_venta_manual !== null && ctx.body.precio_venta_manual !== "") {
      datos.precio_venta = PB.redondearVenta(U.numero(ctx.body.precio_venta_manual, { min: 0, campo: "El precio de venta" }));
    } else if (datos.precio_compra !== undefined || datos.margen !== undefined) {
      datos.precio_venta = PB.precioVenta(compra, margen);
    }
    if (datos.codigo || datos.activo === 1) {
      const dup = await codigoDuplicado(t, ctx, datos.codigo === undefined ? antes.codigo : datos.codigo, id);
      if (dup) throw U.error(`Ese código ya lo tiene «${dup.nombre}»`, 409);
    }
    const revisarPrecio = ctx.body.confirmar_revision_precio === true || ["precio_compra", "margen", "precio_venta"].some((c) => datos[c] !== undefined && Number(datos[c] || 0) !== Number(antes[c] || 0));
    if (revisarPrecio) datos.fecha_revision_precio = U.fechaHora();
    await N.actualizar(t, ctx, "predio_producto", id, datos);
    await guardarMargenesProducto(t, ctx, id, preciosAntes);
    if (revisarPrecio || ctx.body.margenes_boca !== undefined)
      await PB.registrarCambioProducto(t, ctx, id, preciosAntes, ctx.body.margenes_boca !== undefined ? "MARGEN_PRODUCTO" : "EDICION_BOCA");
    const despues = await N.obtener(t, ctx, "predio_producto", id);
    const cambios = N.diferencias(antes, despues);
    // En los códigos los ceros iniciales importan, aunque el valor numérico sea el mismo.
    if (antes.codigo !== despues.codigo) cambios.codigo = { antes: antes.codigo, despues: despues.codigo };
    if (cambiaReceta) {
      const recetaDespues = await Porciones.leer(t, ctx, id);
      if (JSON.stringify(recetaAntes) !== JSON.stringify(recetaDespues)) cambios.receta = { antes: recetaAntes, despues: recetaDespues };
    }
    if (revisarPrecio) {
      await N.insertar(t, ctx, "predio_precio_historial", {
        producto_id: id, fecha: U.fechaHora(), precio_compra: despues.precio_compra, margen: despues.margen,
        precio_venta: despues.precio_venta, origen: "EDICION", usuario_nombre: N.nombreActor(ctx),
      });
      await resolverRevisionProducto(t, ctx, id);
    }
    // Ajuste manual de la cantidad en almacén (queda como movimiento "Ajuste manual").
    if (ctx.body.cantidad_almacen !== undefined && ctx.body.cantidad_almacen !== null && ctx.body.cantidad_almacen !== "") {
      const nueva = U.numero(ctx.body.cantidad_almacen, { min: 0, max: 9999999, decimales: 3, campo: "La cantidad en almacén" });
      const almacen = await N.bocaAlmacen(t, ctx);
      if (almacen) {
        exigirBoca(ctx, almacen.id);
        const actual = await N.bloquearSaldoStock(t, ctx, almacen.id, id);
        const delta = U.redondear(nueva - actual, 3);
        if (delta) {
          await N.moverStock(t, ctx, {
            bocaId: almacen.id, productoId: id, cantidad: delta, tipo: "AJUSTE", referenciaTipo: "producto", referenciaId: id,
            detalle: `Ajuste manual desde la ficha (de ${actual} a ${nueva})`,
          });
          cambios.cantidad_almacen = { antes: actual, despues: nueva };
        }
      }
    }
    if (datos.stock_minimo !== undefined || datos.activo !== undefined) await revisarStockMinimoProducto(t, ctx, id);
    if (Object.keys(cambios).length) await N.auditar(t, ctx, "Modificación de producto", "producto", id, cambios);
    return { id, mensaje: "Producto actualizado", cambios };
  });
}

// ------------------------------------------------------------------ proveedores

function validarProveedor(body) {
  const cuit = body.cuit ? String(body.cuit).replace(/\D/g, "") : "";
  if (cuit && !U.cuitValido(cuit)) throw U.error("El CUIT no es válido: revisá los 11 números");
  const email = U.texto(body.email, { max: 120, campo: "El correo" });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw U.error("El correo no es válido");
  return {
    codigo: U.texto(body.codigo, { max: 30, campo: "El código" }),
    razon_social: U.texto(body.razon_social, { max: 160, campo: "La razón social", requerido: true }),
    cuit: cuit ? U.formatoCuit(cuit) : null,
    telefono: U.texto(body.telefono, { max: 40 }),
    email,
    direccion: U.texto(body.direccion, { max: 200 }),
    contacto: U.texto(body.contacto, { max: 120 }),
    observaciones: U.textoLargo(body.observaciones, { max: 2000 }),
  };
}

async function siguienteCodigoProveedor(t, ctx) {
  const filas = await t.all("SELECT codigo FROM predio_proveedor WHERE predio_id = ?", [ctx.pid]);
  let max = 0;
  for (const f of filas) {
    const n = Number(String(f.codigo || "").replace(/\D/g, ""));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1).padStart(4, "0");
}

async function crearProveedor(ctx) {
  exigirAdmin(ctx);
  const datos = validarProveedor(ctx.body);
  return ctx.db.tx(async (t) => {
    if (!datos.codigo) datos.codigo = await siguienteCodigoProveedor(t, ctx);
    const dupCodigo = await t.get("SELECT id FROM predio_proveedor WHERE predio_id = ? AND codigo = ?", [ctx.pid, datos.codigo]);
    if (dupCodigo) throw U.error("Ya hay un proveedor con ese código", 409);
    if (datos.cuit) {
      const dup = await t.get("SELECT razon_social FROM predio_proveedor WHERE predio_id = ? AND cuit = ? AND activo = 1", [ctx.pid, datos.cuit]);
      if (dup) throw U.error(`Ese CUIT ya está cargado para «${dup.razon_social}»`, 409);
    }
    const id = await N.insertar(t, ctx, "predio_proveedor", { ...datos, activo: 1 });
    await N.auditar(t, ctx, "Alta de proveedor", "proveedor", id, datos);
    return { id, codigo: datos.codigo, mensaje: "Proveedor creado" };
  });
}

async function editarProveedor(ctx) {
  exigirAdmin(ctx);
  const id = U.id(ctx.params.id);
  return ctx.db.tx(async (t) => {
    const antes = await N.exigir(t, ctx, "predio_proveedor", id, "No encontramos el proveedor");
    let datos;
    if (Object.keys(ctx.body).length === 1 && ctx.body.activo !== undefined) datos = { activo: U.bool(ctx.body.activo) };
    else {
      datos = validarProveedor({ ...antes, ...ctx.body });
      if (ctx.body.activo !== undefined) datos.activo = U.bool(ctx.body.activo);
      if (!datos.codigo) datos.codigo = antes.codigo;
      const dupCodigo = await t.get("SELECT id FROM predio_proveedor WHERE predio_id = ? AND codigo = ? AND id <> ?", [ctx.pid, datos.codigo, id]);
      if (dupCodigo) throw U.error("Ya hay otro proveedor con ese código", 409);
    }
    await N.actualizar(t, ctx, "predio_proveedor", id, datos);
    const despues = await N.obtener(t, ctx, "predio_proveedor", id);
    const cambios = N.diferencias(antes, despues);
    if (Object.keys(cambios).length) await N.auditar(t, ctx, "Modificación de proveedor", "proveedor", id, cambios);
    return { id, mensaje: "Proveedor actualizado" };
  });
}

async function detalleProveedor(ctx) {
  exigirAdmin(ctx);
  return { proveedor: await N.exigir(ctx.db, ctx, "predio_proveedor", U.id(ctx.params.id), "No encontramos el proveedor") };
}

// ------------------------------------------------------------------ bocas y cajas

function validarBoca(body) {
  const sentido = String(body.sentido || "").toUpperCase();
  let esOrigen = U.bool(body.es_origen);
  let esDestino = U.bool(body.es_destino);
  if (sentido === "ORIGEN") { esOrigen = 1; esDestino = 0; }
  if (sentido === "DESTINO") { esOrigen = 0; esDestino = 1; }
  if (sentido === "AMBOS") { esOrigen = 1; esDestino = 1; }
  if (!esOrigen && !esDestino) throw U.error("La boca tiene que ser de origen, de destino o de las dos");
  return {
    nombre: U.texto(body.nombre, { max: 80, campo: "El nombre", requerido: true }),
    es_origen: esOrigen,
    es_destino: esDestino,
    es_almacen: U.bool(body.es_almacen),
    margen_venta: U.numero(body.margen_venta, { min: -100, max: 10000, requerido: false, campo: "El margen de la boca" }),
    descripcion: U.texto(body.descripcion, { max: 255 }),
  };
}

// Guarda las opciones de cobro de una boca existente. Si no vinieron y la boca cambia de
// nombre, conserva las que regían por su nombre anterior.
async function guardarOpcionesBoca(t, ctx, id, nombreAntes, nombreNuevo, nuevas) {
  const previas = await OpcionesBoca.leer(t, ctx, id, nombreAntes);
  const finales = nuevas ? { ...previas, ...nuevas } : (nombreNuevo !== nombreAntes ? previas : null);
  if (!finales) return null;
  const cambio = {};
  for (const campo of OpcionesBoca.CAMPOS) {
    if (!!previas[campo] !== !!finales[campo]) cambio[campo] = { antes: !!previas[campo], despues: !!finales[campo] };
  }
  if (previas.personalizadas && nombreNuevo === nombreAntes && !Object.keys(cambio).length) return null;
  await OpcionesBoca.guardar(t, ctx, id, finales);
  return Object.keys(cambio).length ? cambio : null;
}

async function guardarBoca(ctx) {
  exigirAdmin(ctx);
  const id = ctx.params.id ? U.id(ctx.params.id) : null;
  const opcionesNuevas = OpcionesBoca.validar(ctx.body.opciones);
  return ctx.db.tx(async (t) => {
    await PB.bloquearPrecios(t, ctx);
    const antes = id ? await N.exigir(t, ctx, "predio_boca", id, "No encontramos la boca", { bloquear: true }) : null;
    const datos = validarBoca({ ...antes, ...ctx.body });
    if (ctx.body.activo !== undefined) datos.activo = U.bool(ctx.body.activo);
    if (antes?.es_almacen && (!datos.es_almacen || datos.activo === 0)) throw U.error("Primero elegí otra boca que reciba las compras.", 409);
    if (datos.es_almacen && Number(datos.activo ?? antes?.activo ?? 1) === 0) throw U.error("La boca que recibe las compras tiene que estar activa.", 409);
    const dup = await t.get("SELECT id FROM predio_boca WHERE predio_id = ? AND LOWER(nombre) = LOWER(?) AND id <> ?", [ctx.pid, datos.nombre, id || -1]);
    if (dup) throw U.error("Ya hay una boca con ese nombre", 409);
    if (datos.es_almacen) {
      await t.run("UPDATE predio_boca SET es_almacen = 0 WHERE predio_id = ? AND id <> ? AND es_almacen = 1", [ctx.pid, id || -1]);
      datos.es_origen = 1;
    }
    if (id) {
      await N.actualizar(t, ctx, "predio_boca", id, datos);
      const cambios = N.diferencias(antes, await N.obtener(t, ctx, "predio_boca", id));
      if (cambios.margen_venta) await PB.registrarMargenBoca(t, ctx, id);
      const cambioOpciones = await guardarOpcionesBoca(t, ctx, id, antes.nombre, datos.nombre, opcionesNuevas);
      if (cambioOpciones) cambios.opciones = cambioOpciones;
      if (Object.keys(cambios).length) await N.auditar(t, ctx, "Modificación de boca", "boca", id, cambios);
      return { id, mensaje: "Boca actualizada" };
    }
    const orden = await t.get("SELECT COALESCE(MAX(orden), 0) + 1 AS o FROM predio_boca WHERE predio_id = ?", [ctx.pid]);
    const nuevo = await N.insertar(t, ctx, "predio_boca", { ...datos, activo: 1, orden: Number(orden.o) });
    if (datos.margen_venta != null) await PB.registrarMargenBoca(t, ctx, nuevo);
    const opcionesAlta = opcionesNuevas ? { ...OpcionesBoca.porDefecto(datos.nombre), ...opcionesNuevas } : undefined;
    if (opcionesAlta) await OpcionesBoca.guardar(t, ctx, nuevo, opcionesAlta, datos.nombre);
    await N.auditar(t, ctx, "Alta de boca", "boca", nuevo, { ...datos, opciones: opcionesAlta });
    return { id: nuevo, mensaje: "Boca creada" };
  });
}

// El ancho se guarda en milímetros. En Recepción las cajas configuradas antes
// para rollos de 58 u 80 mm pasan a A5 sin tener que editar cada caja.
function papelCaja(caja, opciones) {
  const ancho = Number(caja.ancho_ticket);
  if (opciones.recepcion) return { ...caja, ancho_ticket: ancho === 210 ? 210 : 148, impresion_automatica: 1 };
  return { ...caja, ancho_ticket: ancho === 58 ? 58 : 80 };
}

async function guardarCaja(ctx) {
  exigirAdmin(ctx);
  const id = ctx.params.id ? U.id(ctx.params.id) : null;
  const entrada = {
    boca_id: U.id(ctx.body.boca_id, "La boca"),
    nombre: U.texto(ctx.body.nombre, { max: 80, campo: "El nombre de la caja", requerido: true }),
    ancho_ticket: ctx.body.ancho_ticket,
    impresion_automatica: U.bool(ctx.body.impresion_automatica),
  };
  if (ctx.body.activo !== undefined) entrada.activo = U.bool(ctx.body.activo);
  return ctx.db.tx(async (t) => {
    const boca = await N.exigir(t, ctx, "predio_boca", entrada.boca_id, "No encontramos la boca");
    const datos = papelCaja(entrada, await OpcionesBoca.leer(t, ctx, boca.id, boca.nombre));
    const dup = await t.get("SELECT id FROM predio_caja WHERE predio_id = ? AND boca_id = ? AND LOWER(nombre) = LOWER(?) AND id <> ?",
      [ctx.pid, datos.boca_id, datos.nombre, id || -1]);
    if (dup) throw U.error("Esa boca ya tiene una caja con ese nombre", 409);
    if (id) {
      const antes = await N.exigir(t, ctx, "predio_caja", id, "No encontramos la caja", { bloquear: true });
      if ((datos.activo === 0 || Number(antes.boca_id) !== datos.boca_id) && await require("../turnos-caja").turnoAbierto(t, ctx.pid, id)) {
        throw U.error("Cerrá el turno antes de mover o deshabilitar esta caja.", 409);
      }
      await N.actualizar(t, ctx, "predio_caja", id, datos);
      const cambios = N.diferencias(antes, await N.obtener(t, ctx, "predio_caja", id));
      if (Object.keys(cambios).length) await N.auditar(t, ctx, "Modificación de caja", "caja", id, cambios);
      return { id, mensaje: "Caja actualizada" };
    }
    const nuevo = await N.insertar(t, ctx, "predio_caja", { ...datos, activo: 1 });
    await N.auditar(t, ctx, "Alta de caja", "caja", nuevo, datos);
    return { id: nuevo, mensaje: "Caja creada" };
  });
}

async function detalleCaja(ctx) {
  const caja = await N.exigir(ctx.db, ctx, "predio_caja", U.id(ctx.params.id), "No encontramos la caja");
  exigirBoca(ctx, caja.boca_id);
  return { caja: papelCaja(caja, await OpcionesBoca.leer(ctx.db, ctx, caja.boca_id)) };
}

async function detalleBoca(ctx) {
  exigirAdmin(ctx);
  const id = U.id(ctx.params.id);
  const boca = await N.exigir(ctx.db, ctx, "predio_boca", id, "No encontramos la boca");
  const cajas = await ctx.db.all("SELECT * FROM predio_caja WHERE predio_id = ? AND boca_id = ? ORDER BY nombre", [ctx.pid, id]);
  const opciones = await OpcionesBoca.leer(ctx.db, ctx, id, boca.nombre);
  return { boca, cajas: cajas.map(caja => papelCaja(caja, opciones)), opciones };
}

// ------------------------------------------------------------------ usuarios

async function detalleUsuario(ctx) {
  exigirAdmin(ctx);
  const id = U.id(ctx.params.id);
  const u = await N.exigir(ctx.db, ctx, "predio_usuario", id, "No encontramos el usuario");
  delete u.password_hash;
  u.puede_enviar_mercaderia = await puedeEnviar(ctx.db, ctx, u);
  const bocas = await ctx.db.all("SELECT boca_id FROM predio_usuario_boca WHERE predio_id = ? AND usuario_id = ?", [ctx.pid, id]);
  return { usuario: u, bocas: bocas.map((b) => Number(b.boca_id)) };
}

async function guardarUsuario(ctx) {
  exigirAdmin(ctx);
  const id = ctx.params.id ? U.id(ctx.params.id) : null;
  const b = ctx.body;
  const datos = {
    usuario: U.texto(b.usuario, { max: 60, min: 3, campo: "El usuario", requerido: true }).toLowerCase().replace(/\s+/g, ""),
    nombre: U.texto(b.nombre, { max: 120, campo: "El nombre", requerido: true }),
    rol: U.opcion(b.rol || "CAJERO", ["ADMIN", "CAJERO", "SUPERVISOR", "SEGURIDAD"], "El rol"),
  };
  if (!/^[a-z0-9._-]+$/.test(datos.usuario)) throw U.error("El usuario sólo puede tener letras, números, punto, guion o guion bajo");
  const seguridad = datos.rol === "SEGURIDAD";
  for (const permiso of ["gestionar_reservas", "puede_cerrar_caja", "puede_anular_ticket"]) {
    if (seguridad || b[permiso] !== undefined) datos[permiso] = seguridad ? 0 : U.bool(b[permiso]);
  }
  if (b.activo !== undefined) datos.activo = U.bool(b.activo);
  let bocas = !seguridad && Array.isArray(b.bocas) ? [...new Set(b.bocas.map((x) => U.id(x, "La boca")))] : [];
  if (datos.rol === "CAJERO" && !bocas.length) throw U.error("Asigná al menos una boca al usuario");
  const password = b.password ? String(b.password) : "";
  if (!ctx.hashClaveValidada && (password || !id)) clavesUsuario.validarNueva(password, datos.usuario);
  if (ctx.hashClaveValidada || password) {
    datos.password_hash = ctx.hashClaveValidada || U.hashPassword(password);
    datos.debe_cambiar_clave = 1;
  }
  return ctx.db.tx(async (t) => {
    const dup = await t.get("SELECT id FROM predio_usuario WHERE predio_id = ? AND usuario = ? AND id <> ?", [ctx.pid, datos.usuario, id || -1]);
    if (dup) throw U.error("Ese nombre de usuario ya existe", 409);
    let usuarioId = id;
    const antes = id ? await N.exigir(t, ctx, "predio_usuario", id, "No encontramos el usuario", { bloquear: true }) : null;
    // Un formulario anterior puede omitir el permiso. Nunca heredarlo de otro rol
    // ni dejarlo latente cuando se retira la última boca de Almacén.
    const envioAnterior = await puedeEnviar(t, ctx, antes);
    let envio = false;
    if (datos.rol === "CAJERO") {
      const solicitar = b.puede_enviar_mercaderia === undefined
        ? envioAnterior
        : U.bool(b.puede_enviar_mercaderia);
      if (solicitar) {
        const almacen = await t.get(`SELECT id FROM predio_boca WHERE predio_id = ? AND activo = 1 AND es_almacen = 1
          AND es_origen = 1 AND id IN (${bocas.map(() => "?").join(",")}) LIMIT 1`, [ctx.pid, ...bocas]);
        if (almacen) envio = true;
        else if (b.puede_enviar_mercaderia !== undefined) throw U.error("Marcá Almacén en Bocas que atiende para permitir envíos.");
      }
    }
    if (datos.rol === "SUPERVISOR") {
      if (antes?.rol !== "SUPERVISOR") {
        // Supervisión controla las ventas. Recepción se delega por separado.
        datos.gestionar_reservas ??= 0;
        datos.puede_anular_ticket ??= 1;
        if (b.bocas === undefined) bocas = (await t.all("SELECT id FROM predio_boca WHERE predio_id = ? AND activo = 1", [ctx.pid])).map(f => Number(f.id));
      } else if (b.bocas === undefined) {
        bocas = (await t.all("SELECT boca_id FROM predio_usuario_boca WHERE predio_id = ? AND usuario_id = ?", [ctx.pid, id])).map(f => Number(f.boca_id));
      }
    }
    if (id) {
      if (Number(antes.es_admin_general) === 1) throw U.error("Los administradores del sistema general se gestionan desde el sistema general", 409);
      if (Number(ctx.usuario.id) === id && datos.activo === 0) throw U.error("No podés deshabilitar tu propio usuario", 409);
      if (seguridad && antes.rol !== datos.rol && await turnoUsuario(t, ctx.pid, id)) {
        throw U.error("Cerrá el turno de caja del usuario antes de asignarle el rol de Seguridad.", 409);
      }
      await N.actualizar(t, ctx, "predio_usuario", id, datos);
      if (t.dialecto === "sqlite" && (datos.activo === 0 || datos.password_hash || (seguridad || antes.rol === "SEGURIDAD") && antes.rol !== datos.rol)) {
        await t.run("DELETE FROM predio_sesion WHERE usuario_id = ?", [id]);
      }
      const cambios = N.diferencias(antes, await N.obtener(t, ctx, "predio_usuario", id));
      if (envioAnterior !== envio) cambios.puede_enviar_mercaderia = { antes: Number(envioAnterior), despues: Number(envio) };
      if (datos.password_hash) cambios.password = "cambiada";
      await N.auditar(t, ctx, "Modificación de usuario", "usuario", id, cambios);
    } else {
      usuarioId = await N.insertar(t, ctx, "predio_usuario", { ...datos, activo: 1, es_admin_general: 0 });
      await N.auditar(t, ctx, "Alta de usuario", "usuario", usuarioId, { usuario: datos.usuario, nombre: datos.nombre, rol: datos.rol, bocas,
        puede_enviar_mercaderia: Number(envio) });
    }
    if (envioAnterior !== envio) await guardarEnvio(t, ctx, usuarioId, envio);
    const actuales = (await t.all("SELECT id, boca_id FROM predio_usuario_boca WHERE predio_id = ? AND usuario_id = ?", [ctx.pid, usuarioId]));
    for (const a of actuales) {
      if (!bocas.includes(Number(a.boca_id))) await t.run("DELETE FROM predio_usuario_boca WHERE predio_id = ? AND id = ?", [ctx.pid, a.id]);
    }
    for (const bocaId of bocas) {
      if (!actuales.some((a) => Number(a.boca_id) === bocaId)) {
        await N.exigir(t, ctx, "predio_boca", bocaId, "Una de las bocas no existe");
        await N.insertar(t, ctx, "predio_usuario_boca", { usuario_id: usuarioId, boca_id: bocaId });
      }
    }
    return { id: usuarioId, mensaje: id ? "Usuario actualizado" : "Usuario creado" };
  });
}

// ------------------------------------------------------------------ configuración

const CLAVES_CONFIG = ["nombre_predio", "razon_social", "cuit", "direccion", "leyenda_ticket", "texto_autorizacion", "minutos_permiso",
  "iibb", "inicio_actividades", "condicion_iva", "domicilio_legal", "telefono", "correo", "leyenda_comprobante"];

async function verConfig(ctx) {
  if (esSupervisor(ctx)) exigirAdmin(ctx);
  const config = await N.leerConfig(ctx.db, ctx);
  return { config };
}

// Claves con formato propio: conteo de stock al cerrar y etiquetas de balanza.
const VALIDAR_CONFIG = {
  reservas_horarios: v => JSON.stringify(require("../horarios-estadia").leer(v)),
  reservas_boca_id: v => v === "" || v == null ? "" : String(U.id(v, "La boca de reservas")),
  conteo_cierre_activo: (v) => U.bool(v) ? "1" : "0",
  conteo_cierre_porcentaje: (v) => String(U.entero(v, { min: 1, max: 100, campo: "El porcentaje de productos a contar" })),
  conteo_tolerancia_peso: (v) => String(U.numero(v, { min: 0, max: 50, decimales: 1, campo: "La tolerancia de los pesables" })),
  balanza_activa: (v) => U.bool(v) ? "1" : "0",
  balanza_prefijo: (v) => {
    const s = String(v ?? "").trim();
    if (!/^\d{1,2}$/.test(s)) throw U.error("El prefijo de las etiquetas de balanza es de 1 o 2 dígitos (normalmente 2)");
    return s;
  },
  balanza_digitos_codigo: (v) => String(U.entero(v, { min: 3, max: 8, campo: "Los dígitos del código del producto" })),
};
const CLAVES_CONFIG_TODAS = [...CLAVES_CONFIG, ...Object.keys(VALIDAR_CONFIG)];

async function guardarConfigApi(ctx) {
  exigirAdmin(ctx);
  return ctx.db.tx(async (t) => {
    const antes = await N.leerConfig(t, ctx);
    const cambios = {};
    for (const clave of CLAVES_CONFIG_TODAS) {
      if (ctx.body[clave] === undefined) continue;
      const valor = VALIDAR_CONFIG[clave] ? VALIDAR_CONFIG[clave](ctx.body[clave]) : String(ctx.body[clave] ?? "").slice(0, 2000);
      if (valor !== String(antes[clave] ?? "")) {
        if (clave === "reservas_boca_id" && valor) {
          await require("../reservas-config").validarBoca(t, ctx, Number(valor));
        }
        await N.guardarConfig(t, ctx, clave, valor);
        cambios[clave] = { antes: antes[clave], despues: valor };
      }
    }
    if (Object.keys(cambios).length) await N.auditar(t, ctx, "Configuración del predio", "sistema", null, cambios);
    return { mensaje: "Configuración guardada" };
  });
}

module.exports = {
  precioVenta: PB.precioVenta,
  rutas: [
    { m: "GET", p: "/opciones/:fuente", h: opciones },
    { m: "GET", p: "/productos/buscar", h: buscarProductos, vistaRemota: true },
    { m: "GET", p: "/productos/consultar-codigo", h: consultarCodigo, soloLocal: true },
    { m: "POST", p: "/productos/:id/codigo-barras", h: corregirCodigoBarras, escritura: true },
    { m: "GET", p: "/productos/:id", h: detalleProducto, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/productos", h: crearProducto, escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "PUT", p: "/productos/:id", h: editarProducto, escritura: true, roles: ROLES_GESTION_CAJA },
    { m: "GET", p: "/proveedores/:id", h: detalleProveedor, roles: ["ADMIN"] },
    { m: "POST", p: "/proveedores", h: crearProveedor, escritura: true, roles: ["ADMIN"] },
    { m: "PUT", p: "/proveedores/:id", h: editarProveedor, escritura: true, roles: ["ADMIN"] },
    { m: "GET", p: "/bocas/:id", h: detalleBoca, roles: ["ADMIN"] },
    { m: "POST", p: "/bocas", h: guardarBoca, escritura: true, roles: ["ADMIN"] },
    { m: "PUT", p: "/bocas/:id", h: guardarBoca, escritura: true, roles: ["ADMIN"] },
    { m: "GET", p: "/cajas/:id", h: detalleCaja, roles: ROLES_GESTION_CAJA },
    { m: "POST", p: "/cajas", h: guardarCaja, escritura: true, roles: ["ADMIN"] },
    { m: "PUT", p: "/cajas/:id", h: guardarCaja, escritura: true, roles: ["ADMIN"] },
    { m: "GET", p: "/usuarios/:id", h: detalleUsuario, roles: ["ADMIN"] },
    { m: "POST", p: "/usuarios", h: guardarUsuario, escritura: true, roles: ["ADMIN"] },
    { m: "PUT", p: "/usuarios/:id", h: guardarUsuario, escritura: true, roles: ["ADMIN"] },
    { m: "GET", p: "/config", h: verConfig },
    { m: "PUT", p: "/config", h: guardarConfigApi, escritura: true, roles: ["ADMIN"] },
  ],
  esAdmin,
  bocasDe,
};
