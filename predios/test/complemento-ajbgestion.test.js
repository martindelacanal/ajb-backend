"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { importarInventario, ejecutarOrden } = require("../lib/inventario-ajbgestion");
const { generarPar, firmar } = require("../lib/firma");
const { simularCompras, importarCompras } = require("../lib/compras-ajbgestion");
const { IMPORTADOR } = require("../lib/importacion");
const { ACCION, BOLETAS, verificarLote, simular, importar } = require("../lib/complemento-ajbgestion");
const N = require("../lib/negocio");

async function escenario(t, segundo = false) {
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
  if (segundo) {
    inventario.movimientos[1].id = "C-3767-1";
    inventario.movimientos.push({ id: "S-7217-2", tipo: "SALIDA", estado: "CONFIRMADO", producto_id: 2,
      origen: "Almacén", cantidad: 2, unidad: "UN", fecha: "2026-12-16" });
  }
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

async function segundoLote(t) {
  const ejemplo = await escenario(t, true);
  const { db, ctx, datos } = ejemplo;
  const ids = [3706, 3717, 3720, 3757, 3761];
  const dias = [12, 14, 16, 27, 28];
  for (const [i, h] of datos.cabeceras.entries()) {
    for (const d of datos.renglones) if (d.CODIGO === h.CODIGO) d.CODIGO = ids[i];
    h.CODIGO = ids[i];
    h.FECHA_CARGA = "2026-11-" + dias[i];
    if (i) h.PROVEEDOR = "Otro";
    if (i >= 2) Object.assign(h, { FACTURA: null, FACTURA_FECHA: null, REMITO: "00010" + i, REMITO_FECHA: h.FECHA_CARGA });
  }
  datos.cabeceras[0].FACTURA_FECHA = "2026-07-10";
  datos.diciembre = {
    cabeceras: [{ ...datos.cabeceras[4], CODIGO: 3767, REMITO: "00007008", FECHA_CARGA: "2026-12-01", IMPORTE_TOTAL: 800 }],
    renglones: [{ ...datos.renglones[1], CODIGO: 3767, CANTIDAD: 8 }],
  };
  const archivo = await simularCompras(db, datos.diciembre);
  await importarCompras(ctx, datos.diciembre, archivo.revision);
  await N.auditar(db, ctx, ACCION, "stock", null, {
    archivo: "2a1b593cad090e652c5660f4c451893f1f0a7e46b794b1ad53480d36c5c7d2a8",
  });
  datos.entregas.push({ ...datos.entregas[2], pedido: 7217, destino: "Eventos", cantidad: 4 });
  datos.ventas = [10, 20].map((cantidad, i) => ({ id: "v" + i, producto_id: 1, boca: "Galpón", fecha: "2026-11-19", cantidad }));
  // Dos precios, una sola ficha. Una presentación anterior sin operaciones pasa a kilos.
  datos.renglones[4].CANTIDAD = 7;
  datos.renglones.push({ ...datos.renglones[4], CANTIDAD: 3, PRECIO_UNITARIO: 120 });
  datos.cabeceras[4].IMPORTE_TOTAL += 60;
  datos.productos[4].costo_repetido = 120;
  datos.productos[3].actual.destino = "VENTA_DIRECTA";
  Object.assign(datos.productos[3], { nombre: "Insumo por kg", unidad: "KG", destino: "USO_INTERNO", precio_venta: 0 });
  datos.renglones[3].PRODUCTO = datos.productos[3].nombre;
  return ejemplo;
}

test("segundo lote: remitos, salida parcial de diciembre, ventas limitadas al recibo y cantidades por presentación", async t => {
  const { db, ctx, datos, foto } = await segundoLote(t);
  const antes = await foto();
  const plan = await simular(db, datos);
  assert.deepEqual(await foto(), antes);
  assert.equal(plan.accion, BOLETAS);
  assert.ok(BOLETAS.length <= 60);
  assert.equal(plan.resumen.cubiertas_por_otras_compras, 8);
  assert.equal(plan.resumen.eventos, 13);
  assert.equal(plan.resumen.ventas, 2);
  assert.equal(plan.resumen.incorporadas, 19);
  assert.equal(plan.resumen.kilos_incorporados, 10);
  assert.equal(plan.facturas[0].fecha_factura, "2026-07-10");
  assert.equal(plan.facturas[4].items, 2);
  assert.equal(plan.saldos.filter(s => s.ref === 5).length, 1);
  assert.equal(plan.saldos.find(s => s.ref === 5).cantidad, 9);
  assert.equal(plan.saldos.find(s => s.ref === 2).cantidad, 8);
  assert.ok(!plan.saldos.some(s => s.boca === 12));
  await importar(ctx, datos, plan.revision);
  const ficha = await db.get("SELECT nombre,unidad,destino,precio_venta FROM predio_producto WHERE codigo='0004'");
  assert.deepEqual({ ...ficha }, { nombre: "Insumo por kg", unidad: "KG", destino: "USO_INTERNO", precio_venta: 0 });
  assert.equal((await db.get("SELECT precio_compra FROM predio_producto WHERE codigo='0005'")).precio_compra, 120);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_config WHERE clave LIKE 'ajbgestion.compra.%'")).n, 6);
  const final = await foto();
  assert.equal((await importar(ctx, datos, plan.revision)).repetido, true);
  assert.deepEqual(await foto(), final);
});

test("el segundo lote exige el primero, el remito exacto y fichas sin uso para cambiar la presentación", async t => {
  const { db, ctx, datos } = await segundoLote(t);
  assert.throws(() => verificarLote(datos), /archivo no coincide/);
  await assert.rejects(simularCompras(db, datos), /corte de diciembre/);
  const otraFecha = structuredClone(datos);
  otraFecha.cabeceras[0].FECHA_CARGA = "2026-11-10";
  await assert.rejects(simular(db, otraFecha), /ajena al complemento/);
  const otroRemito = structuredClone(datos);
  otroRemito.diciembre.renglones[0].CANTIDAD++;
  await assert.rejects(simular(db, otroRemito), /otros datos/);
  const repetido = structuredClone(datos);
  delete repetido.productos[4].costo_repetido;
  await assert.rejects(simular(db, repetido), /repetido sin conciliar/);
  await db.tx(tx => N.moverStock(tx, ctx, { bocaId: 1, productoId: datos.productos[3].actual.id, cantidad: 1, tipo: "COMPRA" }));
  await assert.rejects(simular(db, datos), /presentación/);
  await db.run("DELETE FROM predio_config WHERE clave='ajbgestion.compra.1/3767'");
  await assert.rejects(simular(db, datos), /Falta el remito/);
  await db.run("DELETE FROM predio_auditoria WHERE accion=?", [ACCION]);
  await assert.rejects(simular(db, datos), /primer complemento/);
});

test("detecta remitos ya cargados para el segundo proveedor aunque cambie el relleno con ceros", async t => {
  const { db, ctx, datos, foto } = await segundoLote(t);
  const proveedor = await N.insertar(db, ctx, "predio_proveedor", { razon_social: "OTRO", activo: 1 });
  await N.insertar(db, ctx, "predio_compra", { proveedor_id: proveedor, boca_id: 1, estado: "TEMPORAL", remito: "102" });
  const antes = await foto();
  await assert.rejects(simular(db, datos), /ya figura/);
  assert.deepEqual(await foto(), antes);
});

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
