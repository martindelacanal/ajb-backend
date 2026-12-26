"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const express = require("express");
const { enviarJsonPublico } = require("../api/services/json-publico");

test("JSON público negocia la compresión sin cambiar contenido, tipo ni caché", async (t) => {
  const app = express();
  const contenido = { titulo: "Información pública", texto: "óptica ".repeat(800) };
  app.get("/publico", (req, res, next) => {
    res.vary("Origin").set("Cache-Control", "public, max-age=15");
    enviarJsonPublico(res, req.query.corto ? [] : contenido).catch(next);
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/publico";
  for (const [acepta, formato] of [["br", "br"], ["br;q=0, gzip", "gzip"], ["identity", null]]) {
    const res = await fetch(url, { headers: { "Accept-Encoding": acepta } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-encoding"), formato);
    assert.match(res.headers.get("content-type"), /^application\/json; charset=utf-8/);
    assert.match(res.headers.get("vary"), /Origin, Accept-Encoding/);
    assert.equal(res.headers.get("cache-control"), "public, max-age=15");
    if (formato) assert.ok(Number(res.headers.get("content-length")) < 1024);
    assert.deepEqual(await res.json(), contenido);
  }
  const breve = await fetch(url + "?corto=1", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(breve.headers.get("content-encoding"), null);
  assert.deepEqual(await breve.json(), []);
});
