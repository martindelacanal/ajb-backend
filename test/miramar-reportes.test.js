"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { periodo, ejecutar, prepararInforme } = require("../api/services/miramar-reportes");
const { leer, guardar, validar } = require("../api/services/miramar-gestion");

const semanal = { hora: 8, correo: false, notificacion: true, frecuencia: "SEMANAL" };
const suteba = { id: 9, nombre: "SUTEBA", activo: true, descuento_pct: 0 };

test("períodos completos en hora argentina, incluidos febrero bisiesto y el cambio de año", () => {
  const calcular = (frecuencia, hoy) => periodo({ frecuencia, hora: 8 }, hoy);
  assert.equal(calcular("DIARIA", "2027-01-01 07:59:59"), null);
  assert.deepEqual(calcular("DIARIA", "2027-01-01 08:00:00"), { desde: "2026-12-31", hasta: "2026-12-31", dias: 1 });
  assert.deepEqual(calcular("SEMANAL", "2027-01-04 12:00:00"), { desde: "2026-12-28", hasta: "2027-01-03", dias: 7 });
  assert.equal(calcular("SEMANAL", "2027-01-05 12:00:00"), null);
  assert.deepEqual(calcular("MENSUAL", "2028-03-01 23:00:00"), { desde: "2028-02-01", hasta: "2028-02-29", dias: 29 });
  assert.equal(calcular("MENSUAL", "2028-03-02 23:00:00"), null);
});

test("no se eliminan convenios, se evitan duplicados y se valida configuración de envío", () => {
  const validarCambios = (convenios, reporte = semanal) => validar({ reporte, convenios }, [suteba]);
  const otro = { nombre: " Suteba ", activo: true, descuento_pct: 10 };
  for (const c of [[], [otro], [suteba, otro], [suteba, { ...otro, nombre: "SÚTEBA" }],
    [suteba, { ...otro, nombre: "Federación" }], [{ ...suteba, id: 2 }], [{ ...suteba, descuento_pct: 110 }]]) {
    assert.throws(() => validarCambios(c));
  }
  for (const r of [{ hora: 24 }, { hora: 2.5 }, { frecuencia: "OTRA" }, { correo: "1" }]) {
    assert.throws(() => validarCambios([suteba], { ...semanal, ...r }));
  }
  const c = validarCambios([{ ...suteba, activo: false }, { ...otro, nombre: "Docentes", descuento_pct: "8,5" }]);
  assert.equal(c.convenios[1].descuento_pct, 8.5);
  assert.equal(c.convenios[0].activo, false);
});

test("resumen separa vendido y consumo de insumos, avisa réplica atrasada y exporta CSV seguro", () => {
  const informe = prepararInforme([{ producto: 'Gaseosa "Cola"', categoria: "  =1+1", unidad: "u", vendido: 6, importe: 7500,
    consumo: 6, stock: 3, estimado: 6, necesario: 6, compra: 3 },
  { producto: "Harina", categoria: "+1", unidad: "kg", vendido: 0, importe: 0, consumo: 2.25, stock: 4, estimado: 0, necesario: 2.25, compra: 0 }],
    { n: 3, total: "7500.00" }, { desde: "2027-01-01", hasta: "2027-01-07", dias: 7 }, true);
  assert.match(informe.parrafos.join(" "), /provisoria/);
  assert.match(informe.parrafos.join(" "), /3 ventas/);
  const csv = informe.archivo.content.toString("utf8");
  assert.match(csv, /"Gaseosa ""Cola""";"'  =1\+1";"u";6;7500;3;6;6;6;3/);
  assert.match(csv, /"Harina";"'\+1";"kg";0;0;4;2,25;0;2,25;0/);
});

test("cada ejecución respeta la hora, los canales y los correos válidos", async () => {
  const envios = [];
  const p = { id: 1, codigo: "MIRAMAR", ...semanal, correo: true };
  const pool = {
    query: async sql => {
      if (sql.includes("FROM predio p")) return [[p]];
      if (sql.includes("FROM usuario u")) {
        assert.match(sql, /r.nombre='admin'/);
        return [[{ id: 10, email: "prueba@example.org" }, { id: 11, email: "sin correo" }]];
      }
      assert.match(sql, /^INSERT IGNORE/);
      return [{ affectedRows: 1 }];
    },
    async getConnection() {
      return { release() {}, async beginTransaction() {}, async commit() {}, async rollback() {},
        async query(sql) { assert.match(sql, /^UPDATE turismo_reporte_envio/); } };
    },
  };
  let informes = 0;
  const simular = ahora => ejecutar(pool, { ahora,
    resumir: async (_, predio, rango) => { informes++; return prepararInforme([], { n: 0, total: 0 }, rango, false); },
    notificar: async (_, n) => { envios.push(n.usuarioId); },
    enviar: async m => { envios.push(m.para); return { enviado: true }; },
  });
  assert.equal(await simular("2027-01-04 07:59:59"), 0);
  assert.equal(await simular("2027-01-04 08:00:00"), 3);
  p.correo = p.notificacion = false;
  assert.equal(await simular("2027-01-04 08:05:00"), 0);
  assert.equal(informes, 1);
  assert.deepEqual(envios, [10, "prueba@example.org", 11]);
});

test("MySQL local · ajustes, proyección y reclamo único por canal y período, sin mensajes externos", {
  skip: !process.env.MIRAMAR_TEST_MYSQL_ENV
}, async t => {
  const { parsearBloquesEnv, crearOpcionesConexion } = require("../scripts/migrar-webauthn-v1");
  const config = parsearBloquesEnv(require("node:fs").readFileSync(process.env.MIRAMAR_TEST_MYSQL_ENV, "utf8")).develop;
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST));
  const c = await require("mysql2/promise").createConnection(crearOpcionesConexion(config));
  await c.beginTransaction();
  t.after(async () => { await c.rollback(); await c.end(); });
  // Una sola transacción de prueba abarca las lecturas, el guardado y el envío.
  const pool = {
    query: c.query.bind(c),
    getConnection: async () => ({
      query: c.query.bind(c), release() {}, async beginTransaction() {}, async commit() {}, async rollback() {},
    }),
  };
  const [[p]] = await c.query("SELECT id,codigo FROM predio WHERE codigo='MIRAMAR'");
  const [[a]] = await c.query("SELECT u.id FROM usuario u JOIN rol r ON u.rol_id=r.id WHERE r.nombre='admin' AND u.habilitado='Y' LIMIT 1");
  const anterior = await leer(c, p);
  const reporte = { ...semanal, correo: true };
  const cambio = await guardar(pool, p, a, { ...anterior, reporte, convenios: [...anterior.convenios,
    { nombre: "Temporal de prueba", activo: true, descuento_pct: 7.5 }] });
  assert.equal(cambio.convenios.at(-1).descuento_pct, 7.5);
  await assert.rejects(guardar(pool, p, a, anterior), {status: 409});
  let correos = 0, avisos = 0;
  const enviar = async m => {
    assert.match(m.adjuntos[0].content.toString("utf8"), /Stock actual/);
    correos++;
    return { enviado: true };
  };
  const notificar = async (_, n) => { assert.equal(n.tipo, "PREDIO_REPORTE"); avisos++; };
  const run = () => ejecutar(pool, { ahora: "2026-12-28 08:05:00", enviar, notificar });
  const n = await run();
  assert.ok(avisos > 0);
  assert.equal(n, avisos + correos);
  assert.equal(await run(), 0);
  assert.equal(n, avisos + correos);
});
