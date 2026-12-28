"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { crearPadronLocal } = require("../lib/padron-local");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const api = require("../lib/api");

const persona = { usuario_id: 3, legajo: "2", nombre: "Pérez, Eva", documento: "30333444", departamental_id: 4, afiliado: false };
const otroLegajo = { ...persona, legajo: "45", afiliado: true };
const sinDni = { ...persona, usuario_id: 12, legajo: "114", nombre: "Lago, Ana", documento: null, afiliado: null };
const personas = [persona, otroLegajo, sinDni];

function paquete(filas) {
  const version = crypto.createHash("sha256").update(JSON.stringify(filas)).digest("hex");
  return { personas: filas, total: filas.length, version };
}

function entorno(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "padron-miramar-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return { base, padron: crearPadronLocal(base, 1) };
}

test("la copia íntegra sigue disponible sin conexión, incluso si se corta o falla una descarga posterior", async t => {
  const { base, padron } = entorno(t);
  assert.equal(padron.estado(), null);
  assert.deepEqual(padron.buscar(null, { numero: "2" }), []);
  const inicial = paquete(personas);
  await padron.instalar(inicial, () => true);
  assert.equal(padron.estado().total, 3);
  const actualizado = paquete([{ ...persona, nombre: "Pérez, E." }]);
  const enCurso = padron.instalar(actualizado, () => false);
  assert.equal(padron.buscar(null, { numero: "2" })[0].nombre, persona.nombre);
  await assert.rejects(enCurso, /autorizado/);
  await assert.rejects(padron.instalar({ ...actualizado, total: 4 }, () => true), /incompleto/);
  await assert.rejects(padron.instalar({ ...actualizado, version: inicial.version }, () => true), /incompleto/);
  await assert.rejects(padron.instalar(paquete([]), () => true), /incompleto/);
  await assert.rejects(padron.instalar(paquete([persona, persona]), () => true), /UNIQUE/);
  const reinicio = crearPadronLocal(base, 1);
  assert.equal(reinicio.estado().version, inicial.version);
  assert.equal(reinicio.buscar(null, { numero: "30333444" }).length, 2);
  assert.equal(reinicio.buscar(null, { nombre: "Perez" }).length, 2);
  assert.equal(reinicio.buscar(null, { numero: "114" })[0].documento, null);
  assert.deepEqual(crearPadronLocal(base, 2).buscar(null, { numero: "114" }), []);
  await reinicio.instalar(actualizado, () => true);
  assert.equal(reinicio.buscar(null, { numero: "2" })[0].nombre, "Pérez, E.");
  assert.equal(reinicio.buscar(null, { numero: "114" }).length, 0);
  assert.equal(fs.readdirSync(path.join(base, "datos")).length, 1);
});

test("Gestión encuentra legajos sin crear cuentas, duplicar fichas ni asignar cupo al sincronizar", async t => {
  const { padron } = entorno(t);
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const admin = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", origen: "LOCAL", usuario: { id: 1, rol: "ADMIN", nombre: "Admin" },
    sesion: {}, servicios: { padron: padron.buscar } };
  await db.tx(tx => sembrarPredio(tx, admin, "MIRAMAR"));
  const listar = (q, query = {}, ctx = admin) => api.ejecutar({ ...ctx, query: { q, ...query } }, "GET", "/listados/afiliados");
  const buscar = (q, ctx = admin) => api.ejecutar({ ...ctx, query: { q, identificacion: 1 } }, "GET", "/afiliados/buscar");
  const crear = (body, ctx = admin) => api.ejecutar({ ...ctx, body }, "POST", "/afiliados");
  const pendientes = () => db.get("SELECT COUNT(*) AS n FROM predio_outbox");
  const antes = await pendientes();
  await padron.instalar(paquete(personas), () => true);
  for (const q of ["2", "045", "114", "30.333.444", "perez"]) {
    const datos = await listar(q);
    assert.equal(datos.total, 0);
    assert.ok(datos.padron.length);
  }
  assert.equal((await listar("2", { f_origen: "MANUAL" })).padron, undefined);
  assert.equal((await listar("114", {}, { ...admin, codigoPredio: "OTRO" })).padron, undefined);
  assert.doesNotMatch((await listar("114", { formato: "csv" })).csv, /Lago/);
  assert.equal((await buscar("perez")).padron, undefined, "en caja sólo identificadores exactos");
  assert.equal((await buscar("30.333.444")).padron.length, 2);
  const cajero = { ...admin, usuario: { rol: "CAJERO" } };
  assert.equal((await buscar("2", cajero)).padron, undefined, "sin puesto");
  await assert.rejects(listar("2", {}, cajero), { status: 403 });
  await assert.rejects(crear({ padron_id: 3, legajo: "2" }, cajero), { status: 403 });
  assert.deepEqual(await pendientes(), antes);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_afiliado")).n, 0);
  await assert.rejects(crear({ padron_id: 3, legajo: "114" }), { status: 409 });
  const { id } = await crear({ padron_id: 3, legajo: "2", dni: "99999999", nombre: "Otro nombre" });
  const ficha = await db.get("SELECT * FROM predio_afiliado WHERE id=?", [id]);
  assert.equal(ficha.usuario_general_id, 3);
  assert.equal(ficha.nombre, persona.nombre);
  assert.equal(ficha.dni, persona.documento);
  assert.equal(ficha.limite, 0);
  assert.equal(ficha.habilitado_descuento, 0);
  assert.equal((await buscar("2")).padron, undefined);
  const alias = await buscar("45");
  assert.equal(alias.resultados[0].id, id);
  assert.equal(alias.padron, undefined);
  assert.equal((await listar("45")).padron[0].ficha_id, id);
  const paraRecepcion = await api.ejecutar({ ...admin, query: { q: "45", identificacion: 1, recepcion: 1 } }, "GET", "/afiliados/buscar");
  assert.equal(paraRecepcion.padron[0].legajo, "45");
  await assert.rejects(crear({ padron_id: 3, legajo: "45", limite: 500, habilitado_descuento: true }), { status: 409 });
  const alta = await crear({ padron_id: 12, legajo: "114", limite: 900, habilitado_descuento: true, observaciones: "Controlado" });
  assert.equal((await buscar("114")).resultados[0].disponible, 900);
  const original = await db.get("SELECT * FROM predio_afiliado WHERE id=?", [alta.id]);
  await padron.instalar(paquete([{ ...sinDni, nombre: "Otro nombre" }]), () => true);
  assert.deepEqual(await db.get("SELECT * FROM predio_afiliado WHERE id=?", [alta.id]), original);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM predio_usuario")).n, 0);
  await crear({ nombre: "Otro titular", legajo: "0008", limite: 45 });
  await padron.instalar(paquete([{ ...sinDni, usuario_id: 91, legajo: "8" }]), () => true);
  await assert.rejects(crear({ padron_id: 91, legajo: "8", limite: 90 }), { status: 409 });
  const dudoso = await buscar("8");
  assert.equal(dudoso.resultados[0].disponible, 45);
  assert.equal(dudoso.padron[0].padron_id, 91);
  assert.equal(dudoso.padron[0].disponible, undefined);
});
