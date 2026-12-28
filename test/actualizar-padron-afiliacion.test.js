"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { conciliar } = require("../scripts/actualizar-padron-afiliacion");
const { preparar, leerMaestro } = require("../scripts/padron-maestro");
const { datosPadron, sedeMiAjb } = require("../api/data/padron");

const sedes = [{ id: 77, nombre: "La Plata" }, { id: 88, nombre: "Provincia" }, { id: 55, nombre: "Mercedes" }];

function registro(legajo, codigo, dtal, usuario, principal = true) {
  const origen = { legajo, dtal, cod_sit: codigo, nro_doc: 91000000 + Number(usuario), apeynom: "Ejemplo, Ana" };
  return {
    legajo: String(legajo), usuario_id: usuario, creado: 1, fila: legajo, principal: Number(principal),
    cod_sit: String(codigo), origen, rol_id: 4, habilitado: "N", legajo_actual: String(legajo),
    sede_actual: dtal === 1 ? 77 : dtal === 2 ? 88 : dtal === 3 ? 55 : null,
  };
}
const fila = r => ({ legajo: r.legajo, original: r.origen, numero: r.fila });

test("situación y afiliación son independientes. Las dos sedes de La Plata conservan su etiqueta", () => {
  assert.equal(sedeMiAjb(1), "La Plata");
  assert.equal(sedeMiAjb(2), "La Plata");
  assert.equal(sedeMiAjb(21), "Avellaneda-Lanús");
  assert.equal(sedeMiAjb(22), null);
  assert.deepEqual(datosPadron({ cod_sit: "3", afiliado: 1, dtal: "1" }),
    { situacion: "Empleado del gremio", afiliado: true, departamental_padron: "La Plata Corte" });
  assert.deepEqual(datosPadron({ cod_sit: "1", afiliado: 0, dtal: 2 }),
    { situacion: "Activo", afiliado: false, departamental_padron: "La Plata" });
  assert.equal(datosPadron({ cod_sit: "6" }).afiliado, null);
});

test("la hoja reducida mantiene nombres, documentos y códigos como datos sin inferir afiliación por situación", async () => {
  const w = new ExcelJS.Workbook();
  const hoja = w.addWorksheet("MAESTRO");
  hoja.addRow(["Legajo","APEYNOM","Domicilio","Localidad","Nro_doc","cod_sit","fec_ing","dtal"]);
  hoja.addRow([2, "Ejemplo, Ana", null, null, 91000001, 6, 23456, 2]);
  const buffer = await w.xlsx.writeBuffer();
  const { filas } = await leerMaestro(buffer, { reducido: true });
  const { cambios, usuarios } = conciliar([registro(2,6,2,1), registro(9,1,1,2)], filas, sedes);
  assert.deepEqual(cambios.map(p => p.afiliado), [1,0]);
  assert.deepEqual(usuarios, [[1, "2", 88, "2", 77]]);
  await assert.rejects(leerMaestro(buffer), /encabezados/);
});

test("un fallecimiento histórico no borra la ficha de un jubilado ni da de alta usuarios por bajas", () => {
  const p = [registro(41,4,1,1),registro(42,2,3,1,false),registro(43,4,2,2),registro(44,3,22,3)];
  const resultado = conciliar(p, [fila(p[1]),fila(p[3])], sedes);
  assert.deepEqual(resultado.cambios.map(r => r.principal), [0,1,1,1]);
  assert.deepEqual(resultado.usuarios, [[1,"41",77,"42",55]]);
  assert.equal(resultado.resumen.afiliados_sin_sede, 1);
  assert.equal(resultado.resumen.solo_bajas, 1);
  assert.equal(resultado.resumen.coexistentes, 1);
  const inicial = preparar(p.map(fila), [], sedes);
  assert.equal(inicial.bajas.length, 2);
  assert.equal(inicial.usuarios.length, 2);
  assert.equal(inicial.usuarios[0].legajo, "42");
});

test("conserva una cuenta previa y rechaza novedades de identidad o cambios sin revisión", () => {
  const a = { ...registro(5,5,2,2), creado: 0, rol_id: 1, habilitado: "Y" };
  const b = registro(3,1,1,3);
  const c = { ...registro(9,2,3,null,false), creado: 0 };
  const plan = conciliar([a,b,c], [fila(a),fila(c)], sedes);
  assert.equal(plan.usuarios.length, 0);
  assert.equal(plan.resumen.afiliados_sin_nombre, 1);
  assert.equal(plan.resumen.afiliados_con_ficha, 1);
  assert.throws(() => conciliar([a], [], sedes), /Revisá/);
  assert.throws(() => conciliar([a], [fila(b)], sedes), /desconocido/);
  assert.throws(() => conciliar([a], [fila(a),fila(a)], sedes), /duplicado/);
  for (const cambio of [{ nro_doc: 12345678 }, { apeynom: "Otro" }, { dtal: 1 }, { cod_sit: 4 }]) {
    assert.throws(() => conciliar([a], [{ ...fila(a), original: { ...a.origen, ...cambio } }], sedes), /revisión/);
  }
  assert.throws(() => conciliar([{ ...b, legajo_actual: "77" }], [fila(b)], sedes), /modificada/);
});
