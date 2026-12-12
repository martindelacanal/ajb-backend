"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const api = require("../lib/api");

test("el listado y los dos CSV de planillas manuales separan las partes de un pago y respetan el alcance de ventas", async t => {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL",
    usuario: { id: 1, rol: "ADMIN", nombre: "Admin", bocas: [] }, sesion: {} };
  await db.tx(tx => sembrarPredio(tx, admin, admin.codigoPredio));
  const caja = nombre => db.get(`SELECT c.id AS caja_id, b.id AS boca_id FROM predio_caja c
    JOIN predio_boca b ON b.predio_id = c.predio_id AND b.id = c.boca_id WHERE b.nombre = ? LIMIT 1`, [nombre]);
  const recepcion = await caja("Recepción");
  const otra = await caja("Comedor");
  const insertar = datos => N.insertar(db, admin, "predio_venta", {
    ...recepcion, fecha: "2026-12-12 11:20:00", estado: "CONFIRMADA", turno_id: 1,
    afiliado_nombre: "Ana Pérez", afiliado_dni: "30111222", forma_pago: "DESCUENTO",
    total: 1500, importe_haberes: 1500, ...datos,
  });
  await insertar({});
  await insertar({ turno_id: 2, afiliado_nombre: "Luz Prado", afiliado_dni: null, afiliado_legajo: "M-333",
    forma_pago: "MIXTO", importe_haberes: 700.5 });
  await insertar({ estado: "ANULADA" });
  await insertar({ afiliado_id: 25 });
  await insertar({ forma_pago: "EFECTIVO", importe_haberes: null });
  await insertar({ ...otra, turno_id: 3 });

  const filtro = { f_afiliado: "planilla_manual" };
  const ventas = (ctx, extra = {}) => api.ejecutar({ ...ctx, query: { ...filtro, ...extra } }, "GET", "/listados/ventas");
  const meta = ctx => api.ejecutar({ ...ctx }, "GET", "/listados/ventas/meta");
  const opciones = m => m.filtros.find(f => f.clave === "afiliado").opciones.map(o => o.valor);
  const m = await meta(admin);
  assert.ok(opciones(m).includes(filtro.f_afiliado));
  assert.ok(m.totales.includes("importe_haberes"));
  for (const clave of ["importe_haberes", "afiliado_legajo", "afiliado_dni"]) {
    const columna = m.columnas.find(c => c.clave === clave);
    assert.equal(columna.oculta, true);
    assert.deepEqual(columna.visibleConFiltro, { clave: "afiliado", valor: filtro.f_afiliado });
  }
  const lista = await ventas(admin, { orden: "importe_haberes", dir: "desc" });
  assert.deepEqual(lista.filas.map(v => v.importe_haberes), [1500, 700.5, 0]);
  assert.equal(lista.totales.importe_haberes, 2200.5);
  assert.equal((await ventas(admin, { q: "M-333" })).total, 1);
  assert.equal((await ventas(admin, { f_estado: "CONFIRMADA" })).total, 2);
  const completo = (await ventas(admin, { formato: "csv" })).csv;
  assert.match(completo, /Cliente;Legajo;DNI;.*Planilla manual de Recepción/);
  assert.match(completo, /Ana Pérez;;30111222;.*Confirmada;1500,00/);
  assert.match(completo, /Luz Prado;M-333;;.*Pago combinado;.*1500,00;Confirmada;700,50/);
  assert.match(completo, /Anulada;0,00/);
  const resumen = (await ventas(admin, { formato: "csv", modo: "resumen", grupo: "forma_pago" })).csv;
  assert.match(resumen, /Pago combinado;.*;700,50/);
  assert.match(resumen, /TOTAL;.*;2200,50/);
  assert.doesNotMatch((await ventas(admin, { formato: "csv", f_afiliado: "" })).csv, /Planilla manual de Recepción/);

  const turno = { ...admin, sesion: { ...recepcion, turno_id: 1 } };
  assert.equal((await ventas(turno, { ambito: "turno" })).totales.importe_haberes, 1500);
  assert.doesNotMatch((await ventas(turno, { ambito: "turno", formato: "csv" })).csv, /Luz Prado/);
  assert.equal((await ventas(admin, { f_caja: otra.caja_id })).total, 0);
  const cajero = { ...turno, usuario: { rol: "CAJERO", bocas: [recepcion.boca_id] } };
  const supervisor = { ...admin, usuario: { rol: "SUPERVISOR", bocas: [recepcion.boca_id] } };
  const parador = { ...admin, codigoPredio: "PARADOR" };
  for (const ctx of [cajero, supervisor, parador]) {
    const campos = await meta(ctx);
    assert.ok(!opciones(campos).includes(filtro.f_afiliado));
    assert.ok(!campos.columnas.some(c => c.clave === "importe_haberes" || c.visibleConFiltro));
    for (const consulta of [{}, { formato: "csv" }, { formato: "csv", modo: "resumen" }]) {
      await assert.rejects(ventas(ctx, consulta), { status: 403 });
    }
  }
});
