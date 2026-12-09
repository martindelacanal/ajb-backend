const test = require("node:test");
const assert = require("node:assert/strict");

const { filtrosEstadisticas, consultarSolicitudesParaExportar } = require("../api/routes/coseguro").__test;

// Tablero de coseguro: los mismos filtros que la bandeja de Solicitudes, más varias
// imputaciones (C.I.C.) y varios afiliados.

test("tablero: imputaciones elegidas, incluida «sin imputar», con la misma cuenta que agrupa la tabla", () => {
  const { where, params } = filtrosEstadisticas({ rol: "admin" }, { cic_codigos: "631602,631.609,sin-imputar" });
  assert.match(where, /COALESCE\(s\.cic_codigo, \(SELECT ic\.codigo FROM coseguro_imputacion ic WHERE ic\.id = s\.imputacion_id\)\) IN \(\?,\?\)/);
  assert.match(where, / OR COALESCE\(s\.cic_codigo, .*\) IS NULL\)/);
  assert.deepEqual(params, ["631.602", "631.609"]);

  const solo = filtrosEstadisticas({ rol: "admin" }, { cic_codigos: ["sin-imputar"] });
  assert.match(solo.where, /\(COALESCE\(s\.cic_codigo, .*\) IS NULL\)/);
  assert.deepEqual(solo.params, []);
});

test("tablero: varios afiliados, estados, fecha de solicitud y duplicados", () => {
  const { where, params, usuarioFiltroIds } = filtrosEstadisticas(
    { rol: "admin-central" },
    {
      usuario_ids: "9,12,9",
      estado_id: "7,8",
      fecha_solicitud_desde: "2026-11-01",
      fecha_solicitud_hasta: "2026-11-30",
      con_duplicados: "1",
    }
  );
  assert.deepEqual(usuarioFiltroIds, [9, 12]);
  assert.match(where, /s\.usuario_id IN \(\?,\?\)/);
  assert.match(where, /s\.estado_id IN \(\?,\?\)/);
  assert.match(where, /DATE\(s\.fecha_creacion\) >= \? AND DATE\(s\.fecha_creacion\) <= \?/);
  assert.match(where, /s2\.comprobante_numero = s\.comprobante_numero[\s\S]*\) > 0$/);
  assert.deepEqual(params, [9, 12, 7, 8, "2026-11-01", "2026-11-30"]);
});

test("tablero: el usuario_id de siempre sigue andando y sin filtros no hay afiliados", () => {
  assert.deepEqual(filtrosEstadisticas({ rol: "admin" }, { usuario_id: "5" }).usuarioFiltroIds, [5]);
  assert.equal(filtrosEstadisticas({ rol: "admin" }, {}).usuarioFiltroIds, null);
  assert.equal(filtrosEstadisticas({ rol: "admin" }, { usuario_ids: "", cic_codigos: "", estado_id: "" }).where, "s.eliminado = 0");
});

test("tablero: falla cerrado ante imputaciones, estados, afiliados o fechas de solicitud inválidos", () => {
  for (const query of [
    { cic_codigos: "631.602,abc" },
    { cic_codigos: "1e3" },
    { estado_id: "7,99" },
    { usuario_ids: "9,Infinity" },
    { fecha_solicitud_desde: "31/12/2026" },
    { fecha_solicitud_desde: "2026-12-02", fecha_solicitud_hasta: "2026-12-01" },
    { con_duplicados: "talvez" },
  ]) {
    assert.throws(
      () => filtrosEstadisticas({ rol: "admin" }, query),
      (error) => error.statusCode === 400,
      JSON.stringify(query)
    );
  }
});

test("tablero: la departamental sigue viendo sólo lo suyo aunque elija imputaciones", () => {
  const { where, params } = filtrosEstadisticas(
    { rol: "departamental", departamental_id: 4 },
    { departamental_ids: "7,9", cic_codigos: "631.602" }
  );
  assert.match(where, /s\.departamental_id = \?/);
  assert.ok(!/departamental_id IN/.test(where));
  assert.deepEqual(params, [4, "631.602"]);
});

test("la planilla respeta las imputaciones y los afiliados elegidos", async () => {
  const consultas = [];
  const db = {
    query: async (sql, params) => {
      consultas.push({ sql, params });
      return [[]];
    },
  };
  await consultarSolicitudesParaExportar(db, { rol: "admin" }, {
    estado_id: [7, 8],
    cic_codigos: ["631.602", "sin-imputar"],
    usuario_ids: "9,12",
  });
  const principal = consultas.find(({ sql }) => /FROM coseguro_solicitud s/.test(sql));
  assert.ok(principal, "consulta de exportación");
  assert.match(principal.sql, /s\.usuario_id IN \(\?,\?\)/);
  assert.match(principal.sql, /COALESCE\(s\.cic_codigo, .*\) IN \(\?\) OR COALESCE\(s\.cic_codigo, .*\) IS NULL/);
  assert.ok(principal.params.includes("631.602"));
  assert.ok(principal.params.includes(9) && principal.params.includes(12));
});
