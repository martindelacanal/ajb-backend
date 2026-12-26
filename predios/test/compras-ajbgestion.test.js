"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../lib/api");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const { generarPar, firmar } = require("../lib/firma");
const { ejecutarOrden } = require("../lib/inventario-ajbgestion");
const { simularCompras } = require("../lib/compras-ajbgestion");

async function escenario(t) {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", sesion: {} };
  await db.tx(tx => sembrarPredio(tx, ctx, "MIRAMAR"));
  const cab = { ID_EMPRESA: 1, CODIGO: 3815, FECHA_CARGA: "2026-12-23", FACTURA_FECHA: "2026-11-17",
    PROVEEDOR: "Proveedor de prueba", FACTURA_LETRA: "A", FACTURA: "00004-00123", IMPORTE_TOTAL: 400.15 };
  const renglon = { ID_EMPRESA: 1, CODIGO: 3815, PRODUCTO: "Fideos", CANTIDAD: 2, PRECIO_UNITARIO: 105.3 };
  const datos = { cabeceras: [cab, { ...cab, CODIGO: 3816, FECHA_ANULACION: "2026-12-24", FACTURA: null,
    FACTURA_LETRA: null, REMITO: "R-22", IMPORTE_TOTAL: null }],
    renglones: [renglon, { ...renglon }, { ...renglon, PRODUCTO: "Bonificación", CANTIDAD: 1, PRECIO_UNITARIO: -20 },
      { ...renglon, FECHA_ANULACION: "2026-12-23" }, { ...renglon, CODIGO: 3816 }] };
  const claves = generarPar(), equipo = "principal";
  const simular = (d = datos) => simularCompras(db, d);
  async function importar(d = datos, revision, solo = true) {
    const contenido = JSON.stringify({ accion: "INVENTARIO_AJBGESTION_MIRAMAR", equipo, instancia: "prueba",
      predio: "MIRAMAR", datos: d, compras: true, revision: revision || (await simular(d)).revision, vence: Date.now() + 60000 });
    return db.tx(tx => ejecutarOrden(tx, { contenido, firma: firmar(contenido, claves.privada) }, {
      config: { predio_id: 1, predio_codigo: "MIRAMAR", clave_publica: claves.publica }, equipoId: equipo, instancia: "prueba",
      grupo: { habilitado: true, escritor: true, nodoId: equipo, miembros: [{ id: equipo, preferido: true }] },
      consultarQuorum: async () => ({ solo_principal: solo, regreso_automatico: false, votantes: [equipo], escritor: equipo }),
    }));
  }
  const consultar = (bocas, url = "/listados/compras_anteriores", query = {}) =>
    api.ejecutar({ ...ctx, usuario: { id: 9, rol: "SUPERVISOR", bocas }, query }, "GET", url);
  return { db, datos, simular, importar, consultar };
}

test("archivo de compras firmado y repetible, sin entradas de stock, cambios de costos ni compras operativas", async t => {
  const { db, datos, importar, consultar, simular } = await escenario(t);
  const tablas = ["compra", "compra_item", "movimiento", "stock", "producto", "proveedor", "precio_historial", "caja"];
  const foto = () => Promise.all(tablas.map(tabla => db.all("SELECT * FROM predio_" + tabla)));
  const antes = await foto();
  const { revision, resumen } = await simular();
  assert.equal(resumen.nuevos, 2);
  assert.equal(resumen.renglones, 5);
  assert.equal((await consultar([1])).total, 0);
  await assert.rejects(importar(datos, revision, false), /único servidor/);
  await assert.rejects(importar(datos, "0".repeat(64)), /simulación/);
  await importar(datos, revision);
  assert.equal((await importar(datos, revision)).aplicado, true);
  assert.deepEqual(await foto(), antes);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_auditoria WHERE entidad = 'compra_anterior'")).n, 1);
  assert.equal((await db.get(`SELECT COUNT(*) AS n FROM predio_outbox o JOIN predio_config c ON c.id = o.fila_id
    WHERE o.tabla = 'predio_config' AND c.clave LIKE 'ajbgestion.compra.%'`)).n, 2);
  const config = await require("../lib/negocio").leerConfig(db, { pid: 1 });
  assert.ok(!Object.keys(config).some(k => k.startsWith("ajbgestion.")));
  const otro = await db.get("SELECT id FROM predio_config WHERE clave NOT LIKE 'ajbgestion.%' LIMIT 1");
  await assert.rejects(consultar([1], "/compras-anteriores/" + otro.id), { status: 404 });
  assert.equal((await consultar([1])).total, 2);
  assert.equal((await consultar([2])).total, 0);
  const lista = await consultar([1], undefined, { q: "00123", f_desde: "2026-12-01", f_hasta: "2026-12-23" });
  assert.equal(lista.total, 1);
  assert.equal(lista.filas[0].factura, "A 00004-00123");
  assert.equal(lista.filas[0].total, 400.15);
  const url = "/compras-anteriores/" + lista.filas[0].id;
  await assert.rejects(consultar([2], url), { status: 403 });
  const detalle = await consultar([1], url);
  assert.equal(detalle.compra.total_items, 401.2);
  assert.equal(detalle.items.length, 4);
  assert.equal(detalle.items[2].subtotal, -20);
  assert.equal((await consultar([1], undefined, { q: "R-22", f_estado: "ANULADA" })).total, 1);
});

test("no duplica renglones si cambia su orden ni pisa comprobantes con datos distintos", async t => {
  const { datos, importar, simular, consultar } = await escenario(t);
  await importar();
  datos.renglones.reverse();
  const distintos = structuredClone(datos);
  distintos.renglones[0].CANTIDAD++;
  await assert.rejects(simular(distintos), /ya existe/);
  assert.equal((await importar()).resumen.nuevos, 0);
  assert.equal((await consultar([1])).total, 2);
  assert.equal((await simular()).aplicado, true);
  delete datos.cabeceras[0].PROVEEDOR;
  await assert.rejects(simular(), /proveedor/);
});

test("el archivo rechaza duplicados, renglones huérfanos, datos fuera de período y revierte el lote si hay un fallo", async t => {
  const { db, datos, importar, simular, consultar } = await escenario(t);
  const [cab] = datos.cabeceras;
  await assert.rejects(simular({ ...datos, cabeceras: [cab, cab] }), /duplicado/);
  await assert.rejects(simular({ ...datos, cabeceras: [cab] }), /sin cabecera/);
  await assert.rejects(simular({ ...datos, cabeceras: [{ ...cab, FECHA_CARGA: "2026-11-30" }] }), /corte/);
  await db.run("CREATE TRIGGER fallo BEFORE INSERT ON predio_config WHEN NEW.clave = 'ajbgestion.compra.1/3816' BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END");
  await assert.rejects(importar(), /fallo simulado/);
  assert.equal((await consultar([1])).total, 0);
});
