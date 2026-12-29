"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { importarInventario, ejecutarOrden } = require("../lib/inventario-ajbgestion");
const { generarPar, firmar } = require("../lib/firma");
const { simularCompras } = require("../lib/compras-ajbgestion");
const { IMPORTADOR } = require("../lib/importacion");
const { ACCION, simular, importar } = require("../lib/complemento-ajbgestion");
const N = require("../lib/negocio");

async function escenario(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-29T12:00:00-03:00") });
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "SISTEMA", usuario: { rol: "ADMIN" } };
  await db.tx(tx => sembrarPredio(tx, ctx, "MIRAMAR"));
  const productos = ["Jarra", "Balde", "Plato", "Taza", "Pala"].map((nombre, i) => ({
    nombre, codigo: "000" + (i + 1), id_anterior: i + 1, precio_venta: 200, margen: 30, destino: "VENTA_DIRECTA",
  }));
  const entrega = (pedido, producto_id, cantidad, destino, mes = "12") => ({ pedido, producto_id, cantidad, destino,
    despacho: "2026-" + mes + "-15", recibo: "2026-" + mes + "-16" });
  const entregas = [entrega(101, 1, 4, "Comedor"), entrega(102, 1, 2, "Galpón", "11"),
    entrega(103, 2, 6, "Proveeduría"), entrega(104, 3, 10, "Eventos", "11"), entrega(105, 5, 1, "Eventos")];
  const inventario = {
    origen: "AJBGestion", predio: "MIRAMAR", desde: "2026-12-01", hasta: "2026-12-23 21:00:00",
    productos: productos.slice(0, 2).map(p => ({ ...p, unidad: "UN", precio_compra: 88 })),
    movimientos: [
      { id: "S-101-1-R", tipo: "RECIBO_SIN_COMPRA", estado: "CONFIRMADO", pedido: 101, producto_id: 1, origen: "Almacén",
        destino: "Comedor", cantidad: 4, unidad: "UN", fecha_despacho: "2026-12-15", fecha: "2026-12-16" },
      { id: "C-3901-1", tipo: "INGRESO", estado: "CONFIRMADO", producto_id: 2,
        destino: "Almacén", cantidad: 8, unidad: "UN", fecha: "2026-12-01" },
      { id: "S-103-2", tipo: "TRASPASO", estado: "CONFIRMADO", producto_id: 2, origen: "Almacén",
        destino: "Proveeduría", cantidad: 6, unidad: "UN", fecha: "2026-12-16" },
    ],
  };
  const corte = await importarInventario(ctx, inventario);
  await importarInventario(ctx, inventario, corte.revision);
  const id = await N.insertar(db, ctx, "predio_producto", { nombre: "Taza", codigo: "0004", precio_compra: 60,
    precio_venta: 120, activo: 1, destino: "VENTA_DIRECTA", creado_por: IMPORTADOR });
  await db.run("UPDATE predio_producto SET fecha_modificacion='2026-11-05 00:00:00' WHERE id=?", [id]);
  for (const p of productos) {
    const actual = await db.get("SELECT id,nombre,codigo FROM predio_producto WHERE codigo=?", [p.codigo]);
    if (actual) p.actual = actual;
  }
  const jarra = productos[0].actual.id;
  const mover = (bocaId, cantidad, tipo) => db.tx(tx => N.moverStock(tx, ctx, { bocaId, productoId: jarra, cantidad, tipo }));
  await mover(1, 2, "AJUSTE");
  const manual = await db.get("SELECT id,cantidad,tipo FROM predio_movimiento WHERE tipo='AJUSTE'");
  await mover(1, -2, "TRASPASO_SALIDA");
  await mover(2, 2, "TRASPASO_ENTRADA");
  await mover(2, -1, "VENTA");

  const cabeceras = productos.map((p, i) => ({ ID_EMPRESA: 1, CODIGO: 3701 + i, PROVEEDOR: "Prueba",
    FACTURA: "0001-0000000" + (i + 1), FACTURA_FECHA: "2026-11-04", FECHA_CARGA: "2026-11-10",
    IMPORTE_TOTAL: i ? 1000 : 1009.99 }));
  const renglones = productos.map((p, i) => ({ ID_EMPRESA: 1, CODIGO: 3701 + i, PRODUCTO: p.nombre,
    CANTIDAD: 10, PRECIO_UNITARIO: 100 }));
  renglones.push({ ...renglones[0], PRODUCTO: "FLETE", CANTIDAD: 1, PRECIO_UNITARIO: 10 },
    { ...renglones[0], PRODUCTO: "AJUSTE POR REDONDEO", CANTIDAD: 1, PRECIO_UNITARIO: -0.01 });
  const datos = { inventario, productos, entregas, cabeceras, renglones, manuales: [{ ...manual, producto_id: 1 }] };
  const foto = () => Promise.all(["config", "stock", "movimiento", "producto", "precio_historial", "auditoria",
    "compra", "compra_item", "solicitud", "outbox", "secuencia"].map(tabla => db.all("SELECT * FROM predio_" + tabla)));
  return { db, ctx, datos, foto, mover };
}

test("complementa las entregas sin duplicar recepciones, altas manuales ni descontar de nuevo los envíos cubiertos", async t => {
  const { db, ctx, datos, foto } = await escenario(t);
  const antes = await foto();
  const { resumen, revision } = await simular(db, datos);
  assert.deepEqual(await foto(), antes);
  assert.equal(resumen.total, 5009.99);
  assert.equal(resumen.unidades, 50);
  assert.equal(resumen.ya_recibidas, 4);
  assert.equal(resumen.manuales, 2);
  assert.equal(resumen.eventos, 11);
  assert.equal(resumen.cubiertas_por_otras_compras, 6);
  assert.equal(resumen.incorporadas, 33);
  assert.equal(resumen.altas, 2);
  assert.equal(resumen.actualizaciones, 1);
  await importar(ctx, datos, revision);
  const saldo = async (codigo, boca) => (await db.get(`SELECT cantidad FROM predio_stock s
    JOIN predio_producto p ON p.id=s.producto_id WHERE p.codigo=? AND s.boca_id=?`, [codigo, boca]))?.cantidad;
  assert.equal(await saldo("0001", 1), 2);
  assert.equal(await saldo("0001", 2), 5); // 4 de diciembre + 2 de la carga manual - 1 vendida
  assert.equal(await saldo("0001", 12), 2);
  assert.equal(await saldo("0002", 1), 12);
  assert.equal(await saldo("0002", 5), 6);
  assert.equal(await saldo("0003", 4), undefined);
  assert.equal((await db.get("SELECT precio_compra FROM predio_producto WHERE codigo='0001'")).precio_compra, 88);
  assert.equal((await db.get("SELECT precio_compra FROM predio_producto WHERE codigo='0004'")).precio_compra, 100);
  const despues = await foto();
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_config WHERE clave LIKE 'ajbgestion.compra.%'")).n, 5);
  for (const tabla of ["compra", "compra_item", "solicitud"]) assert.equal((await db.get("SELECT COUNT(*) n FROM predio_" + tabla)).n, 0);
  assert.equal((await importar(ctx, datos, revision)).repetido, true);
  assert.equal((await simular(db, datos)).aplicado, true);
  assert.deepEqual(await foto(), despues);
});

test("rechaza una ficha distinta, un pedido repetido, un cambio de saldo o un alta manual no conciliada", async t => {
  const { db, datos, ctx, mover } = await escenario(t);
  const { revision } = await simular(db, datos);
  const copia = structuredClone(datos);
  copia.productos[0].actual.codigo = "distinto";
  await assert.rejects(simular(db, copia), /ficha cotejada/);
  await assert.rejects(simular(db, { ...datos, manuales: [] }), /manuales/);
  await assert.rejects(simular(db, { ...datos, entregas: [...datos.entregas, datos.entregas[0]] }), /entrega/);
  await assert.rejects(simular(db, { ...datos, cabeceras: datos.cabeceras.slice(1) }), /sin cabecera/);
  await assert.rejects(importar({ ...ctx, modo: "central" }, datos, revision), /notebook/);
  await mover(1, 3, "COMPRA");
  await assert.rejects(importar(ctx, datos, revision), /simulación/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_auditoria WHERE accion=?", [ACCION])).n, 0);
});

test("una falla al final revierte también los comprobantes, el catálogo y la cola de sincronización", async t => {
  const { db, ctx, datos, foto } = await escenario(t);
  const { revision } = await simular(db, datos);
  const antes = await foto();
  await db.run("CREATE TRIGGER falla BEFORE INSERT ON predio_auditoria WHEN NEW.entidad='stock' BEGIN SELECT RAISE(ABORT, 'prueba'); END");
  await assert.rejects(importar(ctx, datos, revision), /prueba/);
  assert.deepEqual(await foto(), antes);
});

test("una orden firmada de otro lote no abre el corte general ni permite mezclar operaciones", async t => {
  const { db, datos } = await escenario(t);
  await assert.rejects(simularCompras(db, datos), /corte de diciembre/);
  const llaves = generarPar(), equipo = "principal";
  const enviar = opciones => {
    const contenido = JSON.stringify({ accion: "INVENTARIO_AJBGESTION_MIRAMAR", predio: "MIRAMAR", equipo,
      instancia: "test", vence: Date.now() + 60000, revision: "a".repeat(64), noviembre: true, datos, ...opciones });
    return db.tx(tx => ejecutarOrden(tx, { contenido, firma: firmar(contenido, llaves.privada) }, {
      config: { predio_id: 1, predio_codigo: "MIRAMAR", clave_publica: llaves.publica }, equipoId: equipo, instancia: "test",
      grupo: { habilitado: true, escritor: true, nodoId: equipo, miembros: [{ id: equipo, preferido: true }] },
      consultarQuorum: async () => ({ solo_principal: true, regreso_automatico: false, escritor: equipo, votantes: [equipo] }),
    }));
  };
  await assert.rejects(enviar({ compras: true }), /viajar solo/);
  await assert.rejects(enviar({ despachar: [1] }), /viajar solo/);
  await assert.rejects(enviar({}), /archivo no coincide/);
});
