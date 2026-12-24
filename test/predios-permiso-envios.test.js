"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crearSqlite, asegurarEsquema } = require("../predios/lib/db-sqlite");
const { ddlTabla } = require("../predios/lib/esquema");
const { aplicarMigracion, verificarEsquema } = require("../scripts/migrar-predios-permiso-envios");

const anterior = dialecto => ddlTabla("predio_usuario", dialecto)
  .split("\n").filter(linea => !linea.includes("puede_enviar_mercaderia")).join("\n");
const alta = "INSERT INTO predio_usuario (predio_id,id,usuario,nombre,rol) VALUES (1,1,'deposito','Depósito','CAJERO')";
const consultar = "SELECT rol, puede_enviar_mercaderia FROM predio_usuario WHERE predio_id=1 AND id=1";

test("SQLite incorpora el permiso apagado y conserva una habilitación al reiniciar", async t => {
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  db.exec(anterior("sqlite"));
  db.exec(alta);
  asegurarEsquema(db);
  assert.deepEqual({ ...await db.get(consultar) }, { rol: "CAJERO", puede_enviar_mercaderia: 0 });
  db.exec("UPDATE predio_usuario SET puede_enviar_mercaderia=1");
  asegurarEsquema(db);
  assert.deepEqual({ ...await db.get(consultar) }, { rol: "CAJERO", puede_enviar_mercaderia: 1 });
});

test("MySQL migra una vez y replica altas y revocaciones sin perder el permiso si lo omite un cliente anterior",
  { skip: !process.env.PREDIOS_TEST_MYSQL_ENV }, async t => {
    const fs = require("node:fs");
    const { parsearBloquesEnv, crearOpcionesConexion } = require("../scripts/migrar-webauthn-v1");
    const config = parsearBloquesEnv(fs.readFileSync(process.env.PREDIOS_TEST_MYSQL_ENV, "utf8")).develop;
    assert.ok(["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST));
    const c = await require("mysql2/promise").createConnection(crearOpcionesConexion(config));
    t.after(() => c.end());
    await c.query("CREATE TEMPORARY TABLE predio (id INT PRIMARY KEY)");
    await c.query("INSERT INTO predio VALUES (1)");
    await c.query(anterior("mysql").replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMPORARY TABLE"));
    await c.query(alta);
    await assert.rejects(verificarEsquema(c), /Falta predio_usuario/);
    await aplicarMigracion(c);
    const leer = async () => (await c.query(consultar))[0][0];
    assert.deepEqual(await leer(), { rol: "CAJERO", puede_enviar_mercaderia: 0 });

    // information_schema no enumera las tablas temporales de la conexión.
    const db = { query: async (sql, valores) => {
      if (sql.includes("information_schema.columns")) {
        const [columnas] = await c.query("SHOW COLUMNS FROM predio_usuario");
        return [columnas.map(col => ({ c: col.Field }))];
      }
      return c.query(sql, valores);
    } };
    const { aplicarCambios } = require("../api/services/predios-central");
    const enviar = campos => aplicarCambios(db, { id: 1 }, [{ tabla: "predio_usuario", id: 1, op: "U",
      datos: { usuario: "deposito", nombre: "Depósito", rol: "CAJERO", ...campos } }]);
    await enviar({ puede_enviar_mercaderia: 1 });
    await aplicarMigracion(c);
    await enviar({ nombre: "Almacén" });
    assert.deepEqual(await leer(), { rol: "CAJERO", puede_enviar_mercaderia: 1 });
    await enviar({ puede_enviar_mercaderia: 0 });
    assert.deepEqual(await leer(), { rol: "CAJERO", puede_enviar_mercaderia: 0 });
  });
