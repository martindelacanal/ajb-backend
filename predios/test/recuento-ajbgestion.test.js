"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { importarInventario, ejecutarOrden } = require("../lib/inventario-ajbgestion");
const { simularCompras, importarCompras } = require("../lib/compras-ajbgestion");
const { generarPar, firmar } = require("../lib/firma");
const { ACCION, simular, aplicar } = require("../lib/recuento-ajbgestion");
const N = require("../lib/negocio");
const api = require("../lib/api");

async function escenario(t, pedidoFanta = 7292) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T19:00:00-03:00") });
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "SISTEMA", usuario: { rol: "ADMIN" } };
  await db.tx(tx => sembrarPredio(tx, ctx, "MIRAMAR"));
  const productos = [[2806, "COCA COLA X 500ML."], [2808, "COCA COLA ZERO X 500ML."], [3043, "FANTA X500ML."]]
    .map(([id_anterior, nombre]) => ({ id_anterior, nombre, codigo: "00" + id_anterior, unidad: "UN", destino: "VENTA_DIRECTA" }));
  const datos = {
    origen: "AJBGestion", predio: "MIRAMAR", desde: "2026-12-01", hasta: "2026-12-23 21:45:38", productos,
    movimientos: productos.flatMap(({ id_anterior: ref }, i) => {
      const m = { fecha: "2026-12-21", estado: "CONFIRMADO", producto_id: ref, unidad: "UN" };
      return [
        { ...m, id: "C-3803-" + i, tipo: "INGRESO", destino: "Almacén", cantidad: i === 2 ? 72 : 120 },
        { ...m, id: `S-${i === 2 ? pedidoFanta : 7291}-${ref}`, tipo: "TRASPASO", origen: "Almacén", destino: "Proveeduría", cantidad: 24 },
        { ...m, id: "S-7287-" + ref, tipo: "SALIDA", origen: "Almacén", cantidad: i === 2 ? 48 : 96 },
      ];
    }),
  };
  const plan = await importarInventario(ctx, datos);
  await importarInventario(ctx, datos, plan.revision);
  const compra = {
    cabeceras: [{ ID_EMPRESA: 1, CODIGO: 3803, FECHA_CARGA: "2026-12-21", PROVEEDOR: "COCA COLA", FACTURA: "1" }],
    renglones: productos.map((p, i) => ({ ID_EMPRESA: 1, CODIGO: 3803, PRODUCTO: p.nombre,
      CANTIDAD: i === 2 ? 72 : 120, PRECIO_UNITARIO: 10 })),
  };
  await importarCompras(ctx, compra, (await simularCompras(db, compra)).revision);
  const [comun, zero, fanta] = await Promise.all(productos.map(async p =>
    (await db.get("SELECT id FROM predio_producto WHERE codigo=?", [p.codigo])).id));
  const mover = (productoId, bocaId, cantidad, tipo) => db.tx(tx => N.moverStock(tx, ctx, { bocaId, productoId, cantidad, tipo }));
  await mover(comun, 1, 12, "COMPRA");
  await mover(comun, 1, -12, "TRASPASO_SALIDA");
  await mover(comun, 4, 12, "TRASPASO_ENTRADA");
  t.mock.timers.setTime(Date.parse("2026-12-30T11:10:00-03:00"));
  const supervisor = { ...ctx, origen: "LOCAL", usuario: { id: 9, rol: "SUPERVISOR", bocas: [1] } };
  const disponible = async (producto_id, boca_id = 1) =>
    (await api.ejecutar({ ...supervisor, query: { producto_id, boca_id } }, "GET", "/stock/disponible")).cantidad;
  const enviar = (cantidad, ids = [comun, zero]) => api.ejecutar({ ...supervisor, body: { boca_origen_id: 1, boca_destino_id: 5,
    lineas: ids.map(producto_id => ({ producto_id, cantidad })) } }, "POST", "/envios");
  const foto = () => Promise.all(["stock", "movimiento", "auditoria", "outbox", "secuencia", "solicitud", "producto",
    "compra", "compra_item", "config", "precio_historial"].map(tabla => db.all("SELECT * FROM predio_" + tabla)));
  const llaves = generarPar(), equipo = "principal";
  const firmada = (revision, cambios) => {
    const contenido = JSON.stringify({ accion: "INVENTARIO_AJBGESTION_MIRAMAR", equipo, instancia: "test",
      predio: "MIRAMAR", vence: Date.now() + 60000, revision, datos, recuento: 7287, ...cambios });
    return db.tx(tx => ejecutarOrden(tx, { contenido, firma: firmar(contenido, llaves.privada) }, {
      config: { predio_id: 1, predio_codigo: "MIRAMAR", clave_publica: llaves.publica }, equipoId: equipo, instancia: "test",
      grupo: { habilitado: true, escritor: true, nodoId: equipo, miembros: [{ id: equipo, preferido: true }] },
      consultarQuorum: async () => ({ solo_principal: true, regreso_automatico: false, escritor: equipo, votantes: [equipo] }),
    }));
  };
  return { db, datos, ctx, mover, comun, zero, fanta, foto, disponible, enviar, firmada };
}

test("corrige sólo las dos diferencias verificadas, permite enviar 96 y no las repone al reintentar", async t => {
  const { db, datos, ctx, comun, zero, fanta, foto, disponible, enviar, firmada } = await escenario(t);
  await assert.rejects(enviar(1), /Stock insuficiente/);
  const antes = await foto();
  const plan = await simular(db, datos);
  assert.deepEqual(await foto(), antes);
  assert.deepEqual(plan.resumen.map(p => [p.producto_id, p.compra, p.enviado, p.previo, p.cantidad]),
    [[comun, 120, 24, 0, 96], [zero, 120, 24, 0, 96]]);
  const orden = cambios => firmada(plan.revision, cambios);
  for (const cambio of [{ recuento: 7291 }, { despachar: [7291] }, { noviembre: true }, { compras: true }]) {
    await assert.rejects(orden(cambio), /viajar solo/);
  }
  await assert.rejects(orden({ revision: "0".repeat(64) }), /simulación/);
  assert.deepEqual(await foto(), antes);
  assert.equal((await orden()).repetido, false);
  for (const id of [comun, zero]) {
    assert.equal(await disponible(id), 96);
    assert.equal(await disponible(id, 5), 24);
  }
  assert.equal(await disponible(comun, 4), 12);
  assert.equal(await disponible(fanta), 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento WHERE tipo='ALTA' AND motivo='RECUENTO'")).n, 2);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_auditoria WHERE accion=?", [ACCION])).n, 1);
  assert.deepEqual((await foto()).slice(5), antes.slice(5));
  await assert.rejects(enviar(97), /Stock insuficiente/);
  assert.equal((await enviar(96)).ids.length, 2);
  const despues = await foto();
  assert.equal((await aplicar(ctx, datos, plan.revision)).repetido, true);
  assert.equal((await orden()).repetido, true);
  assert.deepEqual(await foto(), despues);
  assert.equal(await disponible(comun), 0);
  assert.equal(await disponible(zero), 0);
});

test("el envío 7292 acredita 48 Fanta una sola vez y conserva el recibo y los despachos de las Coca", async t => {
  const { db, datos, comun, zero, fanta, foto, disponible, enviar, firmada } = await escenario(t);
  const coca = await simular(db, datos);
  await firmada(coca.revision); // formato de la orden original
  await enviar(12);
  const anterior = await db.get("SELECT * FROM predio_auditoria WHERE accion=?", [ACCION]);
  const antes = await foto();
  const plan = await simular(db, datos, 7292);
  const lote = { recuento: { eventos: 7287, proveeduria: 7292 } };
  assert.deepEqual(plan.resumen.map(p => [p.producto_id, p.compra, p.enviado, p.previo, p.cantidad]), [[fanta, 72, 24, 0, 48]]);
  assert.notEqual(plan.revision, coca.revision);
  await assert.rejects(firmada(coca.revision, lote), /simulación/);
  await assert.rejects(firmada(plan.revision), /simulación/);
  await assert.rejects(firmada(plan.revision, { ...lote, compras: true }), /viajar solo/);
  await assert.rejects(enviar(1, [fanta]), /Stock insuficiente/);
  assert.deepEqual(await foto(), antes);
  assert.equal((await firmada(plan.revision, lote)).repetido, false);
  assert.equal(await disponible(fanta), 48);
  assert.equal(await disponible(fanta, 5), 24);
  assert.equal(await disponible(fanta, 4), 0);
  assert.equal(await disponible(comun), 84);
  assert.equal(await disponible(zero), 84);
  assert.deepEqual(await db.get("SELECT * FROM predio_auditoria WHERE accion=?", [ACCION]), anterior);
  assert.deepEqual((await foto()).slice(5), antes.slice(5));
  const altas = await db.all("SELECT cantidad,detalle FROM predio_movimiento WHERE tipo='ALTA' AND motivo='RECUENTO' AND producto_id=?", [fanta]);
  assert.equal(altas.length, 1);
  assert.equal(altas[0].cantidad, 48);
  assert.match(altas[0].detalle, /3803.*7292.*7287/);
  await assert.rejects(enviar(49, [fanta]), /Stock insuficiente/);
  await enviar(48, [fanta]);
  const despues = await foto();
  assert.equal((await firmada(plan.revision, lote)).repetido, true);
  assert.equal((await firmada(coca.revision, { recuento: { eventos: 7287, proveeduria: 7291 } })).repetido, true);
  assert.equal(await disponible(fanta), 0);
  assert.deepEqual(await foto(), despues);
});

test("no confunde las 24 Fanta con otro pedido ni acepta un lote no verificado", async t => {
  const { db, datos, firmada } = await escenario(t, 7291);
  await assert.rejects(simular(db, datos, 7292), /No cierra/);
  await assert.rejects(firmada("0".repeat(64), { recuento: { eventos: 7287, proveeduria: 7293 } }), /recuento verificado/);
  await assert.rejects(firmada("0".repeat(64), { recuento: { eventos: 7288, proveeduria: 7292 } }), /viajar solo/);
  await assert.rejects(firmada("0".repeat(64), { recuento: { eventos: 7287 } }), /viajar solo/);
});

test("rechaza un corte distinto, cambios en el comprobante o la ficha y conteos abiertos", async t => {
  const { db, ctx, datos, zero } = await escenario(t);
  const { revision } = await simular(db, datos);
  await assert.rejects(aplicar({ ...ctx, modo: "central" }, datos, revision), /notebook/);
  await assert.rejects(simular(db, { ...datos, movimientos: datos.movimientos.slice(1) }), /otro archivo/);
  await db.run("INSERT INTO predio_conteo(predio_id,id,boca_id,fecha_inicio,estado) VALUES(1,1,1,'2026-12-30','PENDIENTE')");
  await assert.rejects(aplicar(ctx, datos, revision), /conteo abierto/);
  await db.run("UPDATE predio_conteo SET estado='ANULADO'");
  await db.run("UPDATE predio_producto SET unidad='KG' WHERE id=?", [zero]);
  await assert.rejects(simular(db, datos), /ficha/);
  await db.run("UPDATE predio_producto SET unidad=NULL WHERE id=?", [zero]);
  await db.run("UPDATE predio_config SET valor=replace(valor, 'COCA COLA ZERO', 'OTRO') WHERE clave='ajbgestion.compra.1/3803'");
  await assert.rejects(simular(db, datos), /No cierra/);
});

test("un alta posterior al recuento invalida el ajuste aunque el saldo vuelva a cero", async t => {
  const { db, ctx, datos, mover, zero, foto } = await escenario(t);
  const { revision } = await simular(db, datos);
  await mover(zero, 1, 96, "ALTA");
  await mover(zero, 1, -96, "TRASPASO_SALIDA");
  const antes = await foto();
  await assert.rejects(aplicar(ctx, datos, revision), /movimientos/);
  assert.deepEqual(await foto(), antes);
});

test("si falla el recibo se revierten ambas altas, la auditoría y la cola de sincronización", async t => {
  const { db, ctx, datos, foto } = await escenario(t);
  const { revision } = await simular(db, datos);
  await db.run("CREATE TRIGGER falla BEFORE INSERT ON predio_auditoria WHEN NEW.entidad='stock' BEGIN SELECT RAISE(ABORT,'prueba'); END");
  const antes = await foto();
  await assert.rejects(aplicar(ctx, datos, revision), /prueba/);
  assert.deepEqual(await foto(), antes);
});
