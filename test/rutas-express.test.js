"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const express = require("express");
const { parametrosNumericos } = require("../api/security/parametros-ruta");

// Cargar todos los routers reales sin conexiones a MySQL ni credenciales.
const conexion = require.resolve("../api/connection/connection");
const consultas = [];
const db = { async query(sql) { consultas.push(sql); return [[]]; } };
require.cache[conexion] = {
  id: conexion, filename: conexion, loaded: true, exports: { promise: () => db },
};
const app = require("../app");

async function iniciar(t, servidor) {
  const http = servidor.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => {
    http.close(resolve);
    http.closeAllConnections();
  }));
  await once(http, "listening");
  return (ruta, opciones) => fetch(`http://127.0.0.1:${http.address().port}${ruta}`, {
    redirect: "manual", signal: AbortSignal.timeout(8000), ...opciones,
  });
}

test("los parámetros numéricos conservan los nombres y dejan pasar rutas literales", async t => {
  const servidor = express();
  const router = express.Router();
  parametrosNumericos(router, "id", "archivoId");
  router.get("/:id/:archivoId", (req, res) => res.json(req.params));
  router.get("/:id/orden", (_req, res) => res.sendStatus(204));
  servidor.use(router);
  const pedir = await iniciar(t, servidor);
  assert.deepEqual(await (await pedir("/001/42")).json(), { id: "001", archivoId: "42" });
  assert.equal((await pedir("/42/orden")).status, 204);
  for (const ruta of ["/-1/2", "/2/1.5", "/1e3/2", "/2/texto"]) {
    assert.equal((await pedir(ruta)).status, 404, ruta);
  }
});

test("la API registra las rutas opcionales y numéricas sin omitir la autenticación", async t => {
  const pedir = await iniciar(t, app);
  consultas.length = 0;
  for (const ruta of ["turismo/reserva-holds", "acompaniantes", "tabla/historial-usuario",
    "tabla/historial-departamental", "tabla/historial-reserva", "configuracion/usuario"]) {
    for (const sufijo of ["", "/23"]) {
      const r = await pedir("/api/" + ruta + sufijo);
      assert.equal(r.status, 401, ruta + sufijo);
      assert.equal(r.headers.get("cache-control"), "no-store");
    }
  }
  for (const ruta of ["admin/noticias/23", "olimpiadas/7/bonos/reglas", "kits/inscripciones/31"]) {
    assert.equal((await pedir("/api/" + ruta)).status, 401, ruta);
  }
  for (const ruta of ["admin/noticias/abc", "noticias/publicas/1a", "olimpiadas/abc/bonos/reglas",
    "kits/inscripciones/1.2"]) {
    assert.equal((await pedir("/api/" + ruta)).status, 404, ruta);
  }
  assert.deepEqual(consultas, []);
});

test("el predio redirige al índice, protege la API y sirve recursos anidados", async t => {
  const pedir = await iniciar(t, app);
  const base = "/api/predios-app/MIRAMAR";
  const redireccion = await pedir(base);
  assert.equal(redireccion.status, 302);
  assert.equal(redireccion.headers.get("location"), base + "/");
  assert.equal((await pedir(base + "/api/sesion")).status, 401);
  assert.equal((await pedir(base + "/api/logout", { method: "POST" })).status, 401);
  const js = await pedir(base + "/js/pantallas/grupo-local.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  assert.equal((await pedir(base + "/js/inexistente.js")).status, 404);
});

test("la API conserva JSON, filtros anidados, CORS y respuestas de error", async t => {
  const pedir = await iniciar(t, app);
  assert.deepEqual(app.get("query parser fn")("filtro[id]=42").filtro, { id: "42" });
  const salud = await pedir("/api/healthz");
  assert.equal(salud.status, 200);
  assert.deepEqual(await salud.json(), { status: "ok" });
  assert.equal(salud.headers.has("x-powered-by"), false);
  const malformado = await pedir("/api/signin", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
  });
  assert.equal(malformado.status, 400);
  assert.match(malformado.headers.get("content-type"), /application\/json/);
  const noPermitido = await pedir("/api/healthz", { headers: { Origin: "https://otro.example.test" } });
  assert.equal(noPermitido.status, 403);
});
