"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const filename = require.resolve("../api/connection/connection");
require.cache[filename] = { id: filename, filename, loaded: true, exports: { promise: () => ({}) } };
const { operar } = require("../api/services/recepcion");
const turismo = require("../api/routes/user").negocioRecepcion;
const predio = { id: 1, codigo: "MIRAMAR", nombre: "Camping", servicio_codigos: '["CAMPING"]' };
const actor = { id: 6, rol: "ADMIN", nombre: "Recepción" };
const persona = { dni: "99000123", nombre: "Ana", apellido: "Prueba", fecha_nacimiento: "1990-12-01", padron_id: 7 };
const reserva = { operacion: "prueba-recepcion-padron", servicio_id: 2, tipo: "PASA_EL_DIA", manual: 50,
  fecha_inicio: "2026-12-01", fecha_fin: "2026-12-01", titular_dni: persona.dni, particular: persona,
  personas: [{ ...persona, tipo_persona_id: 1 }] };

// Ejecutamos las consultas de identidad y los savepoints de Recepción, con
// las reglas reales de Turismo. Sólo se simulan los servicios y su historial.
function preparar(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.function("IF", (cond, a, b) => cond ? a : b);
  db.function("REGEXP", (expr, valor) => Number(new RegExp(expr).test(valor)));
  db.function("CONCAT_WS", (sep, a, b) => [a, b].filter(Boolean).join(sep));
  db.exec(`CREATE TABLE usuario (id INTEGER PRIMARY KEY, documento INTEGER UNIQUE, nombre TEXT, apellido TEXT, fecha_nacimiento TEXT,
    tipo_persona_id INTEGER DEFAULT 4, rol_id INTEGER DEFAULT 4, parentesco_id INTEGER DEFAULT 1, legajo TEXT,
    usuario_familiar_id INTEGER, es_familiar TEXT DEFAULT 'N', departamental_id INTEGER DEFAULT 9, habilitado TEXT DEFAULT 'N', email TEXT, telefono TEXT,
    desafiliacion_en_proceso INTEGER DEFAULT 0, bloqueo_tipo TEXT, bloqueo_modulos TEXT, bloqueo_mensaje TEXT,
    area_turismo INTEGER DEFAULT 0, area_coseguro INTEGER DEFAULT 0,
    modulo_turismo INTEGER DEFAULT 0, modulo_coseguro INTEGER DEFAULT 0, modulo_olimpiadas INTEGER DEFAULT 0, password TEXT);
    CREATE TABLE usuario_padron (usuario_id INTEGER, legajo TEXT, principal INTEGER, creado INTEGER, afiliado INTEGER, cod_sit TEXT, dtal TEXT);
    CREATE TABLE turismo_usuario_convenio(usuario_id INTEGER,convenio_id INTEGER,activo INTEGER);
    CREATE TABLE turismo_convenio_predio(id INTEGER,predio_id INTEGER,nombre TEXT,descuento_pct REAL,activo INTEGER);
    CREATE TABLE predio_config(predio_id INTEGER,clave TEXT,valor TEXT);
    CREATE TABLE recepcion_particular (usuario_id INTEGER PRIMARY KEY, predio_id INTEGER);
    INSERT INTO usuario(id,documento,nombre,apellido,legajo,password) VALUES(7,99000123,'Ana','Prueba','250','!sin-acceso:prueba');
    INSERT INTO usuario_padron VALUES(7,'250',1,1,1,'1','2'),(7,'350',0,0,1,'2','1'),(7,'450',0,1,0,'4','1');`);
  const resultados = {};
  const c = { async query(sql, params = []) {
    if (sql.includes("FROM servicio s JOIN")) return [[{ id: 2, nombre: "Camping" }]];
    if (sql.startsWith("INSERT INTO reserva (")) { resultados.titular = params.at(-2); return [{ insertId: 11 }]; }
    if (sql.startsWith("INSERT INTO reserva_familiar(")) {
      resultados.pasajero = params[1]; resultados.tarifa = params[2]; return [{ insertId: 12 }];
    }
    if (sql.includes("FROM reserva r JOIN servicio")) return [[{ id: 11, usuario_id: resultados.titular, servicio_id: 2, precio_total: 50 }]];
    if (sql.includes("FROM reserva_familiar rf")) return [[{ dni: persona.dni }]];
    if (/^INSERT INTO (historial_reserva|recepcion_reserva_evento)/.test(sql)) return [{ insertId: 13 }];
    if (/FROM (recepcion_reserva_evento|recepcion_reserva_recurso|reserva_adicional)\b/.test(sql)) return [[]];
    const stmt = db.prepare(sql.replace(/ FOR (UPDATE( OF u)?|SHARE)$/, "")
      .replace("TRIM(LEADING '0' FROM TRIM(legajo))", "LTRIM(TRIM(legajo), '0')"));
    if (/^SELECT/.test(sql)) return [stmt.all(...params.flat())];
    const cambios = stmt.run(...params);
    return [{ insertId: cambios.lastInsertRowid, affectedRows: cambios.changes }];
  } };
  const llamar = async (accion, datos, destino = predio) => {
    db.exec("BEGIN");
    try {
      const r = await operar(c, destino, actor, accion, datos);
      db.exec("COMMIT");
      return r;
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  return { db, llamar, resultados, estado: () => db.prepare("SELECT nombre,fecha_nacimiento,habilitado,departamental_id FROM usuario WHERE id=7").get(),
    alta: () => db.prepare("SELECT usuario_id FROM recepcion_particular WHERE predio_id=1").get()?.usuario_id };
}

test("DNI y ambos legajos ofrecen una ficha de particular sólo en Miramar, sin exponer contacto ni habilitar beneficios", async t => {
  const { llamar, alta } = preparar(t);
  for (const q of ["99.000.123", "250", "00350"]) {
    const r = await llamar("familia", { q });
    assert.equal(r.titular, null);
    assert.deepEqual({ ...r.particular_padron }, { id: 7, dni: 99000123, nombre: "Ana", apellido: "Prueba", fecha_nacimiento: null });
  }
  assert.equal(alta(), undefined);
  assert.deepEqual(await llamar("familia", { q: "450" }), { titular: null, personas: [] });
  assert.deepEqual(await llamar("familia", { q: "250" }, { ...predio, codigo: "PARADOR" }), { titular: null, personas: [] });
});

test("cotizar revierte los campos faltantes y confirmar conserva el usuario y la tarifa particular", async t => {
  const { db, llamar, estado, alta, resultados } = preparar(t);
  db.exec("UPDATE usuario SET nombre=''");
  const inicial = estado();
  const descuentos = turismo.aplicarDescuentosReserva;
  t.mock.method(turismo, "aplicarDescuentosReserva", (c, b) => {
    assert.equal(b.usuarioTitular.departamental_id, null);
    assert.equal(b.tarifaBase.personas[0].tipo_persona_id, 4);
    return descuentos(c, b);
  });
  const { cotizacion_esperada } = await llamar("cotizar", reserva);
  assert.deepEqual(estado(), inicial);
  assert.equal(alta(), undefined);
  await assert.rejects(llamar("cotizar", { ...reserva, manual: null }), /precio acordado/);
  await assert.rejects(llamar("guardar", reserva), /Revisá el importe/);
  await assert.rejects(llamar("guardar", { ...reserva, cotizacion_esperada, particular: { ...persona, fecha_nacimiento: "1990-12-02" } }), /cotización/);
  assert.deepEqual(estado(), inicial);
  assert.equal(alta(), undefined);
  await llamar("guardar", { ...reserva, cotizacion_esperada });
  assert.deepEqual(resultados, { titular: 7, pasajero: 7, tarifa: 4 });
  assert.deepEqual({ ...estado() }, { ...inicial, nombre: "Ana", fecha_nacimiento: persona.fecha_nacimiento });
  assert.equal(alta(), 7);
  const otra = await llamar("familia", { q: "350" });
  assert.equal(otra.titular.id, 7);
  assert.equal(otra.titular.afiliado, 0);
});

test("el padrón requiere verificación expresa sin conceder acceso y la desafiliación prevalece", async t => {
  const { db, llamar, resultados, estado } = preparar(t);
  const datos = { ...reserva, afiliado_verificado: true, perfil_esperado: "AFILIADO" };
  assert.equal((await llamar("familia", { q: persona.dni })).beneficios.acreditable, true);
  const cot = await llamar("cotizar", datos);
  assert.equal(cot.perfil_tarifa.codigo, "AFILIADO");
  db.exec("UPDATE usuario SET desafiliacion_en_proceso=1 WHERE id=7");
  await assert.rejects(llamar("guardar", { ...datos, cotizacion_esperada: cot.cotizacion_esperada }), /padrón/);
  db.exec("UPDATE usuario SET desafiliacion_en_proceso=0 WHERE id=7");
  await llamar("guardar", { ...datos, cotizacion_esperada: cot.cotizacion_esperada });
  assert.equal(resultados.tarifa, 1);
  assert.equal(estado().habilitado, "N");
});

test("convenios activos sólo en la ficha vinculada, excluyendo SUTEBA de afiliados AJB", async t => {
  const { db, llamar } = preparar(t);
  db.exec("INSERT INTO turismo_convenio_predio VALUES(1,1,'SUTEBA',15,1),(2,1,'Otro',20,1),(3,1,'Baja',10,0); INSERT INTO turismo_usuario_convenio VALUES(7,1,1),(7,3,1)");
  assert.deepEqual((await llamar("familia", { q: "250" })).beneficios.convenios, []);
  db.exec("UPDATE usuario_padron SET afiliado=0");
  const opciones = (await llamar("familia", { q: "250" })).beneficios;
  assert.equal(opciones.afiliado, false);
  assert.deepEqual(opciones.convenios.map(t => t.nombre), ["SUTEBA"]);
  await assert.rejects(llamar("cotizar", { ...reserva, convenio_id: 2 }), /tarifa/);
});

test("Recepción no puede completar otra cuenta ni sobrescribir los datos del padrón", async t => {
  const { db, llamar, estado, alta } = preparar(t);
  for (const cambio of [{ dni: "99000321" }, { padron_id: 8 }, { nombre: "Cambiado" }, { apellido: "Otro" }, { fecha_nacimiento: "" }]) {
    await assert.rejects(llamar("cotizar", { ...reserva, particular: { ...persona, ...cambio } }));
  }
  await assert.rejects(llamar("cotizar", reserva, { ...predio, codigo: "PARADOR" }), /ficha/);
  for (const cambio of ["habilitado='Y'", "password=NULL", "rol_id=2", "tipo_persona_id=1", "email='demo@example.invalid'",
    "usuario_familiar_id=8", "modulo_turismo=1", "fecha_nacimiento='1990-11-01'"]) {
    db.exec("UPDATE usuario SET " + cambio);
    await assert.rejects(llamar("cotizar", reserva), /ficha/);
    db.exec("UPDATE usuario SET habilitado='N',password='!sin-acceso:prueba',rol_id=4,tipo_persona_id=4,email=NULL,usuario_familiar_id=NULL,modulo_turismo=0,fecha_nacimiento=NULL");
  }
  db.exec("UPDATE usuario_padron SET creado=0");
  await assert.rejects(llamar("cotizar", reserva), /ficha/);
  assert.equal(estado().fecha_nacimiento, null);
  assert.equal(alta(), undefined);
});
