const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const express = require("express");

const {
  normalizarOrigen,
  obtenerOrigenesPermitidos,
  crearValidadorCors,
  crearCabecerasHttp,
  evitarCacheApi,
} = require("../api/security/http-config");
const {
  addUser,
  removeUser,
  getUsersByUsuario,
} = require("../api/socket/socket-user");

test("la configuracion CORS normaliza origenes y rechaza comodines", () => {
  assert.equal(normalizarOrigen("https://ejemplo.test/ruta"), "https://ejemplo.test");
  assert.equal(normalizarOrigen("*"), null);
  assert.throws(() => obtenerOrigenesPermitidos("*"), /invalido/);
  assert.deepEqual(
    [...obtenerOrigenesPermitidos("https://uno.test, http://localhost:4200")],
    ["https://uno.test", "http://localhost:4200"]
  );
});

test("el validador CORS permite solo la lista exacta y clientes sin Origin", async () => {
  const validar = crearValidadorCors(new Set(["https://permitido.test"]));
  const ejecutar = (origen) => new Promise((resolve) => validar(origen, (error, ok) => resolve({ error, ok })));

  assert.equal((await ejecutar(undefined)).ok, true);
  assert.equal((await ejecutar("https://permitido.test")).ok, true);
  assert.equal((await ejecutar("https://otro.test")).error.code, "ORIGEN_CORS_NO_PERMITIDO");
});

test("la política de caché de /api se instala antes del procesamiento de cuerpos y del límite de ingreso", () => {
  const app = readFileSync(require.resolve("../app"), "utf8");
  const cors = app.indexOf("app.use(cors(corsOptions))");
  const politica = app.indexOf("app.use('/api', evitarCacheApi)");
  assert.ok(cors !== -1 && politica > cors);
  for (const siguiente of ["bodyParser.urlencoded(", "bodyParser.json(", "app.use('/api/signin'"]) {
    assert.ok(app.indexOf(siguiente) > politica, siguiente);
  }
});

test("las respuestas privadas y los rechazos tempranos no se guardan y se conserva la caché pública", async (t) => {
  const app = express();
  app.use(crearCabecerasHttp(true));
  app.use("/api", evitarCacheApi);
  app.use(express.json({ limit: 16 }));
  app.get("/api/perfil", (_req, res) => res.json({}));
  app.post("/api/signin", (_req, res) => res.set("Retry-After", "30").sendStatus(429));
  app.get("/api/publico/ejemplo", (_req, res) => {
    res.removeHeader("Pragma");
    res.set("Cache-Control", "public, max-age=15").json([]);
  });
  app.get("/imagenes/icono", (_req, res) => res.sendStatus(200));
  app.use((error, _req, res, _next) => res.sendStatus(error.status || 500));
  const servidor = app.listen(0, "127.0.0.1");
  t.after(() => servidor.close());
  await once(servidor, "listening");
  const base = "http://127.0.0.1:" + servidor.address().port;

  for (const [estado, cuerpo] of [[200], [429, "{}"], [400, "{"], [413, JSON.stringify({ texto: "dato de prueba" })]]) {
    const respuesta = cuerpo === undefined
      ? await fetch(base + "/api/perfil")
      : await fetch(base + "/api/signin", { method: "POST", headers: { "Content-Type": "application/json" }, body: cuerpo });
    assert.equal(respuesta.status, estado);
    assert.equal(respuesta.headers.get("cache-control"), "no-store");
    assert.equal(respuesta.headers.get("pragma"), "no-cache");
    assert.equal(respuesta.headers.get("x-content-type-options"), "nosniff");
    assert.equal(respuesta.headers.get("x-frame-options"), "DENY");
    assert.equal(respuesta.headers.get("referrer-policy"), "no-referrer");
    assert.equal(respuesta.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
    assert.equal(respuesta.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
    assert.equal(respuesta.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
    if (estado === 429) assert.equal(respuesta.headers.get("retry-after"), "30");
    await respuesta.text();
  }
  const publica = await fetch(base + "/api/publico/ejemplo");
  assert.equal(publica.status, 200);
  assert.equal(publica.headers.get("cache-control"), "public, max-age=15");
  assert.equal(publica.headers.get("pragma"), null);
  await publica.text();
  const imagen = await fetch(base + "/imagenes/icono");
  assert.equal(imagen.status, 200);
  assert.equal(imagen.headers.get("cache-control"), null);
  assert.equal(imagen.headers.get("pragma"), null);
  await imagen.text();
});

test("fuera de producción las cabeceras comunes no activan HSTS", () => {
  const cabeceras = new Map();
  crearCabecerasHttp(false)({}, { setHeader: (nombre, valor) => cabeceras.set(nombre, valor) }, () => {});
  assert.equal(cabeceras.get("X-Content-Type-Options"), "nosniff");
  assert.equal(cabeceras.has("Strict-Transport-Security"), false);
});

test("los usuarios socket no pueden elegir salas arbitrarias y admiten multiples pestañas", () => {
  const uno = addUser({ id: "socket-a", usuario: "12345678", rol: "cliente" });
  const dos = addUser({ id: "socket-b", usuario: "12345678", rol: "cliente" });
  const invalido = addUser({ id: "socket-c", usuario: "12345678", rol: "superadmin" });

  assert.equal(uno.user.room, "cliente");
  assert.equal(dos.user.room, "cliente");
  assert.equal(getUsersByUsuario("12345678").length, 2);
  assert.equal(invalido.error, "Rol invalido");

  removeUser("socket-a");
  removeUser("socket-b");
});
