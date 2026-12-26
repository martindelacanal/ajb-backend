"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const vm = require("node:vm");
const mysql = require("mysql2");
const { condicionModuloNotificacion } = require("../api/services/notificaciones-modulos");

// El módulo crea el pool al importarse. Cada caso tiene su propio entorno,
// una CA ficticia y el cliente mysql2 instalado. No se abre ninguna conexión.
const fuente = new vm.Script(fs.readFileSync(require.resolve("../api/connection/connection"), "utf8"));
const ca = Buffer.from("CA de prueba");

function iniciar(t, env = {}) {
  const module = {};
  const errores = [];
  const avisos = [];
  fuente.runInNewContext({
    module,
    process: { env: { NODE_ENV: "production", DB_HOST: "mysql.example.test", ...env } },
    require(nombre) {
      if (nombre === "mysql2") return { createPool(opciones) {
        const pool = mysql.createPool(opciones);
        pool.getConnection = () => assert.fail("La prueba no debe abrir conexiones");
        t.after(() => pool.promise().end());
        return pool;
      } };
      assert.equal(nombre, "fs");
      return { readFileSync(ruta) {
        if (ruta !== "prueba.ca") throw new Error("CA no disponible");
        return ca;
      } };
    },
    console: {
      log() {},
      info: (...args) => avisos.push(args),
      error: (...args) => errores.push(args),
    },
  });
  const pool = module.exports;
  return { pool, config: pool.config.connectionConfig, errores, avisos };
}

test("el pool rechaza producción remota sin TLS y las configuraciones TLS incompletas", (t) => {
  assert.throws(() => iniciar(t), /TLS .*obligatorio/);
  assert.throws(() => iniciar(t, { DB_SSL_MODE: "disabled" }), /TLS .*obligatorio/);
  assert.throws(() => iniciar(t, { DB_SSL_MODE: "opcional" }), /DB_SSL_MODE/);
  for (const DB_SSL_MODE of ["verify-ca", "verify-full"]) {
    assert.throws(() => iniciar(t, { DB_SSL_MODE }), /DB_SSL_CA_PATH/);
    assert.throws(() => iniciar(t, { DB_SSL_MODE, DB_SSL_CA_PATH: "otra.ca" }), /CA no disponible/);
  }
});

test("verify-full pide a mysql2 validar también la identidad del servidor", (t) => {
  for (const [modo, identidad] of [[" VERIFY-FULL ", true], ["verify-ca", false]]) {
    const { config } = iniciar(t, { DB_SSL_MODE: modo, DB_SSL_CA_PATH: " prueba.ca " });
    assert.deepEqual(config.ssl.ca, ca);
    assert.equal(config.ssl.rejectUnauthorized, true);
    assert.equal(config.ssl.verifyIdentity, identidad);
  }
});

test("el pool local mantiene límites, sentencias únicas y la interpretación de importes y fechas civiles", (t) => {
  for (const [limite, esperado] of [["1", 1], ["100", 100], ["0", 20], ["101", 20], ["2.5", 20], [undefined, 20]]) {
    const { pool, config } = iniciar(t, { DB_HOST: "localhost", DB_CONNECTION_LIMIT: limite });
    assert.ok(!config.ssl);
    assert.equal(pool.config.connectionLimit, esperado);
    assert.equal(pool.config.maxIdle, esperado);
    assert.equal(config.enableKeepAlive, true);
    assert.equal(config.multipleStatements, false);
    assert.equal(config.decimalNumbers, true);
    assert.equal(config.timezone, "-03:00");
    assert.deepEqual([...config.dateStrings], ["DATE"]);
  }
});

test("cada conexión fija la hora local, se descarta si falla y sólo registra códigos de error", (t) => {
  const { pool, errores, avisos } = iniciar(t, { DB_HOST: "localhost" });
  for (const falla of [false, true]) {
    const conexion = new EventEmitter();
    const consultas = [];
    const error = Object.assign(new Error("detalle de prueba"), { code: "ER_UNKNOWN_TIME_ZONE", sql: "consulta de prueba" });
    const destruir = t.mock.fn();
    conexion.destroy = destruir;
    conexion.query = (sql, callback) => {
      consultas.push(sql);
      callback(falla ? error : null);
    };
    pool.emit("connection", conexion);
    assert.deepEqual(consultas, ["SET SESSION time_zone = '-03:00'"]);
    assert.equal(destruir.mock.callCount(), falla ? 1 : 0);
    if (falla) continue;
    conexion.emit("error", { code: "PROTOCOL_CONNECTION_LOST" });
    conexion.emit("error", { code: "ER_CLIENT_INTERACTION_TIMEOUT" });
    conexion.emit("error", error);
    conexion.emit("close", error);
    conexion.emit("error", { code: "texto libre", message: "detalle de prueba" });
  }
  assert.equal(avisos.length, 2);
  assert.deepEqual(errores.map((args) => args.at(-1)),
    ["ER_UNKNOWN_TIME_ZONE", "ER_UNKNOWN_TIME_ZONE", "SIN_CODIGO", "ER_UNKNOWN_TIME_ZONE"]);
  assert.doesNotMatch(JSON.stringify([errores, avisos]), /detalle de prueba|consulta de prueba|texto libre/);
});

test("mysql2 conserva los parámetros del filtro de avisos, listas de identificadores y paginación", (t) => {
  const { pool } = iniciar(t, { DB_HOST: "localhost" });
  const filtro = condicionModuloNotificacion("turismo");
  const sql = pool.format(
    `SELECT n.id FROM notificacion n WHERE n.usuario_id = ? AND ${filtro.sql} LIMIT ? OFFSET ?`,
    [8, ...filtro.params, 12, 24]
  );
  assert.doesNotMatch(sql, /\?/);
  assert.match(sql, /n\.usuario_id = 8 AND .*n\.tipo IN \('SORTEO_ADJUDICADO'\)/);
  assert.match(sql, /n\.tipo NOT LIKE 'RESERVA_SALUD%'\) LIMIT 12 OFFSET 24$/);
  assert.equal(pool.format("SELECT id FROM reserva WHERE id IN (?)", [[5, 7]]),
    "SELECT id FROM reserva WHERE id IN (5, 7)");
  assert.equal(pool.format("SELECT ? AS fecha", [new Date("2026-01-02T01:00:00Z")]),
    "SELECT '2026-01-01 22:00:00.000' AS fecha");
});
