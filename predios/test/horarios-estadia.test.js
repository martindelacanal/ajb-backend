"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../lib/horarios-estadia");
const base = { ...H.BASE, tolerancia_ingreso: 15, porcentaje_ingreso: 20, tolerancia_salida: 30, porcentaje_salida: 50 };
const periodo = { ...base, desde: "2027-01-03", hasta: "2027-01-04", salida: "11:00", porcentaje_salida: 25 };
const datos = { tipo: "GENERAL", config: H.leer({ base, periodos: [periodo] }), inicio: "2027-01-01", fin: "2027-01-03",
  acordado: "2027-01-03", neto: 30000, personas: [{ dni: "1", entrada: "2027-01-01" }] };

test("Miramar inicia sin recargos y rechaza intervalos superpuestos, fechas y montos inválidos", () => {
  assert.deepEqual(H.leer().base, { ingreso: "15:00", salida: "10:00", tolerancia_ingreso: 0, tolerancia_salida: 0,
    porcentaje_ingreso: 0, porcentaje_salida: 0 });
  for (const p of [{ hasta: "2027-01-02" }, { hasta: "2027-02-29" }, { ingreso: "25:40" }, { salida: "9:00" },
    { tolerancia_ingreso: -1 }, { tolerancia_salida: 2.5 }, { porcentaje_ingreso: "1,999" }, { porcentaje_salida: 101 }, { porcentaje_ingreso: " " }]) {
    assert.throws(() => H.leer({ base, periodos: [{ ...periodo, ...p }] }));
  }
  assert.throws(() => H.leer({ base, periodos: [periodo, { ...periodo, desde: periodo.hasta }] }), /superponer/);
});
test("primera llegada y última salida aplican una sola vez la regla de su día sobre una noche neta", () => {
  const entrada = hora => H.calcular({ ...datos, ahora: "2027-01-01 " + hora });
  assert.equal(entrada("14:45:00").total, 0);
  const r = entrada("14:44:00");
  assert.equal(r.total, 3000);
  assert.equal(r.requiereRevision, true);
  const anterior = { personas: datos.personas, horarios_registrados: r.registros };
  const saliendo = { ...datos.personas[0], salida: datos.fin };
  const salir = (hora, personas = [saliendo]) => H.calcular({ ...datos, anterior, personas, ahora: datos.fin + " " + hora });
  assert.equal(salir("11:30:59").total, 3000);
  assert.equal(salir("12:00:00", [saliendo, { dni: "2", entrada: datos.inicio }]).total, 3000);
  const s = salir("11:31:00");
  assert.equal(s.total, 6750);
  assert.equal(s.registros.length, 2);
  const correccion = H.calcular({ ...datos, config: H.leer(), anterior: { personas: [saliendo], horarios_registrados: s.registros },
    personas: [saliendo], neto: 26000, ahora: "2027-01-04 17:00:00" });
  assert.equal(correccion.total, 6750);
  assert.equal(correccion.requiereRevision, false);
});
test("sin recargos retroactivos, en bloques, visitas sin noche ni salidas antes de la fecha acordada", () => {
  for (const b of [{ habilitado: false }, { ahora: "2027-01-03 09:30:00" }, { anterior: { bloque_fecha_id: 3, personas: [] } }, { tipo: "PASA_EL_DIA" },
    { ahora: "2027-01-02 21:30:00", personas: [{ ...datos.personas[0], salida: "2027-01-02" }] }]) {
    assert.equal(H.calcular({ ...datos, ahora: datos.inicio + " 09:45:33", ...b }).total, 0);
  }
});
