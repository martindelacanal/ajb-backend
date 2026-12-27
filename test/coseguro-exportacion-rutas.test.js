"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const JSZip = require("jszip");
const crypto = require("node:crypto");

process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
let sesion;
let solicitudes;
let server;
const consultas = [];
const db = {
  async getConnection() { return this; },
  async beginTransaction() { consultas.push("BEGIN"); },
  async rollback() { consultas.push("ROLLBACK"); },
  async commit() { consultas.push("COMMIT"); },
  release() {},
  async query(sql, params = []) {
    if (/u\.modulo_olimpiadas[\s\S]+FROM usuario u/.test(sql)) return [[sesion]];
    consultas.push(sql);
    if (/FROM coseguro_solicitud s/.test(sql)) {
      assert.match(sql, /u\.legajo AS afiliado_legajo/);
      assert.match(sql, /s\.estado_id IN/);
      if (/s\.id IN/.test(sql)) return [solicitudes.filter((r) => params.slice(1).includes(r.id) && r.estado_id === 7)];
      return [solicitudes.map((r) => ({ ...r }))];
    }
    if (/FROM coseguro_solicitud_concepto/.test(sql)) return [[]];
    if (/FOR UPDATE/.test(sql)) return [solicitudes.filter((r) => params.slice(0, -1).includes(r.id) && r.estado_id === 7)];
    if (/SELECT nombre, nombre_afiliado/.test(sql)) return [[{ nombre: "Estado " + params[0] }]];
    if (/UPDATE coseguro_solicitud|INSERT INTO (coseguro_historial|notificacion)/.test(sql)) return [{ affectedRows: 1 }];
    throw new Error("Consulta no prevista");
  },
};

const conexion = require.resolve("../api/connection/connection");
require.cache[conexion] = { id: conexion, filename: conexion, loaded: true, exports: { promise: () => db } };
const app = express();
app.use(express.json());
app.use("/api", require("../api/routes/coseguro"));

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});
after(() => new Promise((resolve) => server.close(resolve)));
const fila = (id, legajo, concepto = "Medicamentos") => ({
  id, usuario_id: id + 30, estado_id: 7, afiliado_legajo: legajo, concepto,
  importe: "1300", importe_autorizado: "1000.01", cbu: "0140999861000000123452",
});
beforeEach(() => {
  consultas.length = 0;
  sesion = { id: 1, rol: "auditor", rol_id: 5, habilitado: "Y", area_coseguro: 1 };
  solicitudes = [fila(42, "40000"), fila(43, "17"), fila(44, "4444", "Préstamo odontológico")];
});

async function post(body, ruta = "tesoreria") {
  const token = jwt.sign({ data: JSON.stringify({ id: sesion.id, rol: sesion.rol }) }, process.env.JWT_SECRET);
  return fetch(`http://127.0.0.1:${server.address().port}/api/coseguro/exportar/${ruta}`, {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", authorization: "Bearer " + token },
  });
}

async function vistaPrevia() {
  const respuesta = await post({ filtros: {}, formato: "resumen" });
  assert.equal(respuesta.status, 200);
  assert.match(respuesta.headers.get("cache-control"), /no-store/);
  const { grupos } = await respuesta.json();
  return Object.fromEntries(grupos.map((g) => [g.grupo, g.version]));
}

test("la exportación exige rol y área, valida formato y conserva el alcance del auditor", async () => {
  const body = { filtros: {}, formato: "resumen" };
  for (const rol of ["afiliado", "departamental", "admin-central"]) {
    Object.assign(sesion, { rol, area_coseguro: 0 });
    assert.equal((await post(body)).status, 401);
  }
  assert.equal(consultas.length, 0);
  sesion.rol = "auditor";
  assert.equal((await post({ ...body, filtros: { estado_id: [4] } })).status, 400);
  assert.equal((await post({ ...body, formato: "xlsx", grupo: "otro" })).status, 400);
  assert.equal((await post({ ...body, formato: "zip" })).status, 400);
  Object.assign(sesion, { rol: "admin-central", area_coseguro: 1 });
  assert.equal((await post(body)).status, 200);
  assert.equal((await post({ ids: [42] }, "confirmar")).status, 401);
});

test("el ZIP contiene un Excel por grupo o un CSV y dos PDF, y descargar no escribe en la base", async () => {
  const versiones = await vistaPrevia();
  for (const formato of ["xlsx", "entrega"]) {
    const respuesta = await post({ filtros: {}, formato, grupo: "todos", versiones });
    assert.equal(respuesta.status, 200);
    assert.match(respuesta.headers.get("content-type"), /application\/zip/);
    const zip = await JSZip.loadAsync(await respuesta.arrayBuffer(), { checkCRC32: true });
    const archivos = Object.keys(zip.files);
    assert.equal(archivos.length, 3);
    for (const grupo of ["afiliados", "empleados", "odontologia"]) {
      const archivo = archivos.find((nombre) => nombre.startsWith("reintegros_" + grupo + "_"));
      const ext = formato === "xlsx" ? ".xlsx" : grupo === "afiliados" ? ".csv" : ".pdf";
      assert.ok(archivo.endsWith(ext));
      const datos = await zip.file(archivo).async("nodebuffer");
      if (ext === ".csv") assert.match(datos.toString(), /^42;40000;[^\r\n]*;1000\.01;[^\r\n]*\r\n$/);
      if (ext === ".pdf") assert.equal(datos.subarray(0, 5).toString(), "%PDF-");
      if (ext === ".xlsx") assert.equal(datos.subarray(0, 2).toString(), "PK");
    }
  }
  const suelto = await post({ filtros: {}, formato: "entrega", grupo: "odontologia", versiones });
  assert.match(suelto.headers.get("content-type"), /application\/pdf/);
  assert.ok(consultas.every((sql) => /^\s*SELECT/.test(sql)));
});

test("detecta una corrección entre vista previa, descarga y confirmación y revierte el lote completo", async () => {
  const versiones = await vistaPrevia();
  solicitudes[0].importe_autorizado = "999.99";
  const body = { filtros: {}, formato: "xlsx", versiones };
  assert.equal((await post({ ...body, grupo: "afiliados" })).status, 409);
  assert.equal((await post({ ...body, grupo: "empleados" })).status, 200);
  assert.equal((await post({ ids: [42, 43], versiones }, "confirmar")).status, 409);
  assert.equal(consultas.at(-1), "ROLLBACK");
  assert.ok(!consultas.some((sql) => /UPDATE coseguro_solicitud|INSERT INTO/.test(sql)));
  solicitudes[0].estado_id = 8;
  assert.equal((await post({ ids: [42, 43], versiones }, "confirmar")).status, 409);
  assert.equal(consultas.at(-1), "ROLLBACK");
});

test("confirma 931 aprobaciones sin truncar en 500, con historial y avisos sólo del grupo descargado", async () => {
  solicitudes = Array.from({ length: 931 }, (_, i) => fila(100 + i, String(90000 + i)));
  const ids = solicitudes.map((r) => r.id);
  solicitudes.push(fila(1234, "12"));
  const { afiliados } = await vistaPrevia();
  const respuesta = await post({ ids, versiones: { afiliados } }, "confirmar");
  assert.equal(respuesta.status, 200);
  assert.deepEqual((await respuesta.json()).ids, ids);
  assert.equal(consultas.filter((sql) => /INSERT INTO coseguro_historial/.test(sql)).length, 931);
  assert.equal(consultas.filter((sql) => /INSERT INTO notificacion/.test(sql)).length, 931);
  assert.equal(consultas.filter((sql) => /SELECT nombre, nombre_afiliado/.test(sql)).length, 2);
  assert.equal(consultas.at(-1), "COMMIT");
});
