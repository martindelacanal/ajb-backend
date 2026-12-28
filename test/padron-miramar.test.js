"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { gunzipSync } = require("node:zlib");
const ExcelJS = require("exceljs");
const { preparar, leerMaestro } = require("../scripts/padron-maestro");
const { importar } = require("../scripts/importar-padron-maestro");
const { obtenerPadron, buscarPadron, enviarPadron } = require("../api/services/padron-miramar");

async function libro(extra) {
  const w = new ExcelJS.Workbook();
  const hoja = w.addWorksheet("MAESTRO");
  hoja.addRow(["Legajo","APEYNOM","Domicilio","Telefono","Localidad","Nro_doc","cod_sit","fec_ing","sexo","dtal","Fec_afi"]);
  hoja.addRow([2, "Pérez, Ana", null, "0000", null, 99888777, 3, 123456, 1, 3, new Date("2001-02-03")]);
  hoja.addRow([777777700, "PEREZ ANA", null, null, null, 99888777, 1]);
  hoja.addRow([77, "DE LA VEGA SOFÍA", null, null, null, 0, 3]);
  hoja.addRow([444, 12345, null, null, null, 0, 3]);
  if (extra) hoja.addRow(extra);
  return leerMaestro(await w.xlsx.writeBuffer());
}

test("MAESTRO mantiene el legajo corto, la situación de cada fila y los datos originales sin inventar identidad", async () => {
  const { filas } = await libro();
  const { usuarios, sinNombre } = preparar(filas, [], [{ id: 49, nombre: "Mercedes" }]);
  assert.equal(usuarios.length, 2);
  assert.equal(sinNombre[0].numero, 5);
  const [a, b] = usuarios;
  assert.deepEqual(a.registros.map(x => x.legajo), ["2", "777777700"]);
  assert.deepEqual(a.registros.map(x => x.original.cod_sit), [3, 1]);
  assert.equal(a.registros[0].original.fec_afi, "2001-02-03");
  assert.equal(a.departamental_id, 49);
  assert.equal(a.telefono, "0000");
  assert.equal(b.documento, null);
  assert.equal(b.apellido, "DE LA VEGA");
  assert.equal(b.departamental_id, null);
  await assert.rejects(libro([77, "Duplicado"]), /repetido/);
  await assert.rejects(libro([99, { formula: "1+1" }]), /Fórmula/);
});

test("no cambia usuarios existentes, no reasigna DNI en conflicto y no combina homónimos sin DNI", async () => {
  const { filas } = await libro([12, "Otra persona", null, null, null, 99888777, 3]);
  const cuenta = Object.freeze({ id: 551, nombre: "Ana", apellido: "Pérez", documento: 99888777, legajo: "2" });
  const { usuarios } = preparar(filas, [cuenta], []);
  assert.equal(usuarios[0].usuario_id, 551);
  assert.equal(usuarios[0].creado, false);
  assert.equal(usuarios[2].documento, null);
  assert.equal(usuarios[2].usuario_id, null);
  assert.match(usuarios[2].revision, /dni_ocupado/);
  assert.throws(() => preparar(filas, [{ ...cuenta, legajo: "otro" }], []), /legajo distinto/);
  const sinCuenta = preparar(filas, [], []);
  assert.ok(sinCuenta.usuarios.every(u => !u.documento));
  const sinDni = preparar([filas[2], { ...filas[2], legajo: "41" }], [], []);
  assert.equal(sinDni.usuarios.length, 2);
});

test("la revisión no escribe y un fallo en los legajos revierte las altas", async () => {
  const maestro = await libro();
  const acciones = [];
  const db = {
    beginTransaction: async () => acciones.push("begin"),
    commit: async () => acciones.push("commit"),
    rollback: async () => acciones.push("rollback"),
    async query(sql, params) {
      if (sql.startsWith("SET SESSION")) return [];
      if (sql.startsWith("SHOW COLUMNS")) return [[{ Field: "dtal" }]];
      if (sql.includes("GET_LOCK")) return [[{ adquirido: 1 }]];
      if (sql.includes("RELEASE_LOCK")) { acciones.push("fin"); return []; }
      if (/^SHOW TABLES|^SELECT id,nombre/.test(sql)) return [[]];
      if (sql.includes("FROM rol")) return [[{ nombre: "invitado" }]];
      if (sql.startsWith("CREATE TABLE")) { acciones.push("tabla"); return []; }
      if (sql.startsWith("INSERT INTO usuario (")) {
        const [a,b] = params[0];
        assert.deepEqual(a.slice(11, 17), ["N",0,0,0,0,0]);
        assert.ok(a.at(-1) !== b.at(-1));
        acciones.push("alta");
        return [{ insertId: 51, affectedRows: 2 }];
      }
      if (sql.includes("SELECT id,legajo")) return [[{ id: 51, legajo: "2" }, { id: 53, legajo: "77" }]];
      if (sql.startsWith("INSERT INTO usuario_padron")) throw new Error("interrupción de prueba");
      throw new Error("Consulta inesperada");
    },
  };
  assert.equal((await importar(db, maestro)).nuevos, 2);
  assert.deepEqual(acciones, ["fin"]);
  await assert.rejects(importar(db, maestro, { aplicar: true }), /interrupción/);
  assert.deepEqual(acciones, ["fin","tabla","begin","alta","rollback","fin"]);
});

test("sólo la instalación local de Miramar recibe el mínimo de datos, comprimido y versionado", async () => {
  const f = { usuario_id: 88, legajo: "12", documento: null, nombre: "Díaz, Alba", departamental_id: 1, afiliado: null,
    situacion: null, departamental_padron: null };
  const db = { query: async () => [[{ ...f, telefono: "privado", email: "privado", origen: "privado" }]] };
  const predio = { codigo: "MIRAMAR", escritor: "LOCAL", instancia_id: "a", equipo_id: "b" };
  const req = { predio, query: {}, acceptsEncodings: () => true };
  const res = { type() { return this; }, set() { return this; }, send: b => JSON.parse(gunzipSync(b)) };
  const copia = await enviarPadron(db, req, res);
  assert.deepEqual(copia.personas, [f]);
  assert.deepEqual(await obtenerPadron(db, copia.version), { version: copia.version, total: 1, sin_cambios: true });
  f.nombre = "Díaz, Andrea";
  assert.notEqual((await obtenerPadron(db, copia.version)).version, copia.version);
  for (const mod of [{ codigo: "OTRO" }, { escritor: "CENTRAL" }, { equipo_id: null }, { instancia_id: null }]) {
    await assert.rejects(enviarPadron(db, { ...req, predio: { ...predio, ...mod } }, res), { status: 403 });
  }
  assert.deepEqual(await buscarPadron(db, {}), []);
  assert.deepEqual(await buscarPadron(db, { nombre: "a" }), []);
  assert.deepEqual(await buscarPadron(db, { numero: "12" }), [f]);
  await assert.rejects(obtenerPadron({ query: async () => [[]] }), { status: 503 });
});
