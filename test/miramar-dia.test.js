"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { emitir, atender, solicitud } = require("../api/services/miramar-dia");
const { tipoPasajero, resolver } = require("../api/services/miramar-perfiles");
const { obtenerPredio } = require("../api/services/predios-central");
const U = require("../predios/lib/util");
const persona = { nombre: "Prueba", apellido: "Camping", fecha_nacimiento: "1985-05-01" };
const datos = { servicio_id: 4, recurso_id: 1, regimen_id: 3, persona, invitados: [], ingreso: "2027-01-03", salida: "2027-01-05" };
const dni = "97990005";

test("el acceso del día fuerza hoy, titular y tarifa, sin aceptar importes, check-in o privilegios del teléfono", () => {
  const construir = extra => solicitud({ ...datos, ...extra }, { necesitaAlta: true }, "particular", dni, datos.ingreso, "solicitud-dia-123");
  const r = construir({ id: 7, manual: 1, convenio_id: 3, tipo: "FEDERACION", afiliado_verificado: true,
    invitados: [{ ...persona, dni: "97990006", parentesco_id: 2, entrada: datos.ingreso, tipo_persona_id: 1 }] });
  assert.equal(r.tipo, "GENERAL");
  assert.equal(r.afiliado_verificado, false);
  assert.equal(r.convenio_id, null);
  assert.equal(r.manual, undefined);
  assert.equal(r.id, undefined);
  assert.equal(r.personas[1].entrada, undefined);
  assert.equal(r.personas[1].parentesco_id, 5);
  for (const cambio of [{ viaja: false }, { ingreso: datos.salida }, { salida: datos.ingreso }, { invitados: [{ ...persona, dni }] }]) {
    assert.throws(() => construir(cambio));
  }
});
test("tarifa por edad y vínculo sólo con afiliación, y titular responsable si viajan invitados solos", () => {
  const ajb = { codigo: "AFILIADO" }, particular = { codigo: "PARTICULAR" };
  const clasificar = (perfil, edad) => [1,2,3,4,5].map(parentesco_id => tipoPasajero({ usuario_id: parentesco_id, edad, parentesco_id }, 1, perfil));
  assert.deepEqual(clasificar(ajb, 20), [1,1,1,2,3]);
  assert.deepEqual(clasificar(particular, 20), [4,4,4,4,4]);
  assert.deepEqual(clasificar(ajb, 1), [5,5,5,5,5]);
  const estado = { afiliado: true, cuenta: {} }, b = { personas: [{ dni: "97990006" }] };
  assert.throws(() => resolver(estado, b, null, { dni }, "GENERAL", false), /invitados/);
  assert.equal(resolver(estado, { ...b, solicitud_titular: true }, null, { dni }, "GENERAL", false).codigo, "AFILIADO");
  const baja = { enTramite: true };
  const anterior = { perfil_tarifa: ajb };
  assert.throws(() => resolver(baja, {}, anterior, {}, "GENERAL", true), { status: 403 });
  assert.equal(resolver(baja, {}, anterior, {}, "GENERAL", false), ajb);
  const conTitular = { ...anterior, personas: [{ dni }], tipo: "GENERAL" };
  assert.throws(() => resolver(estado, b, conTitular, { dni }, "GENERAL", false), /invitados/);
  assert.throws(() => resolver(estado, b, conTitular, { dni }, "FEDERACION", false), /tarifa AJB/);
  const emitida = resolver(estado, { ...b, solicitud_titular: true }, conTitular, { dni }, "GENERAL", false);
  assert.equal(emitida.solicitud_titular, true);
  const asignado = { perfil_tarifa: { codigo: "CONVENIO", id: 8 } };
  assert.throws(() => resolver({}, { convenio_id: 1 }, asignado, { dni }, "GENERAL", false), /convenio/);
  assert.equal(resolver({}, {}, asignado, { dni }, "GENERAL", false), asignado.perfil_tarifa);
});

// Integración optativa sobre la copia de desarrollo con la temporada 2026/27.
// Nunca usa el bloque de producción y revierte los usuarios y reservas de prueba.
test("MySQL local · los tres pases crean reservas con sus tarifas, reintento y QR al llegar", {
  skip: !process.env.MIRAMAR_TEST_MYSQL_ENV
}, async t => {
  const { parsearBloquesEnv, crearOpcionesConexion } = require("../scripts/migrar-webauthn-v1");
  const config = parsearBloquesEnv(require("node:fs").readFileSync(process.env.MIRAMAR_TEST_MYSQL_ENV, "utf8")).develop;
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST));
  const c = await require("mysql2/promise").createConnection(crearOpcionesConexion(config));
  const filename = require.resolve("../api/connection/connection");
  require.cache[filename] = { id: filename, filename, loaded: true, exports: { promise: () => c } };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-03T12:00:00-03:00") });
  const { operar } = require("../api/services/recepcion");
  await c.beginTransaction();
  t.after(async () => { await c.rollback(); await c.end(); });
  const predio = await obtenerPredio(c, "MIRAMAR");
  const [[actor]] = await c.query("SELECT id,nombre,rol FROM predio_usuario WHERE predio_id=? AND rol='ADMIN' AND activo=1 AND debe_cambiar_clave=0 LIMIT 1",[predio.id]);
  assert.ok(actor);
  const [[{ id: convenio }]] = await c.query("SELECT id FROM turismo_convenio_predio WHERE predio_id=? AND nombre='SUTEBA'",[predio.id]);
  await c.query("UPDATE turismo_convenio_predio SET descuento_pct=10 WHERE id=?", [convenio]);
  const { BASE } = require("../predios/lib/horarios-estadia");
  const horarios = JSON.stringify({ base: { ...BASE, porcentaje_ingreso: 20, porcentaje_salida: 50 }, periodos: [] });
  const [[{ id }]] = await c.query("SELECT MAX(id)+1 AS id FROM predio_config WHERE predio_id=?", [predio.id]);
  await c.query("INSERT INTO predio_config(predio_id,id,clave,valor) VALUES(?,?,'reservas_horarios',?) ON DUPLICATE KEY UPDATE valor=?", [predio.id,id,horarios,horarios]);
  // El acceso local sigue disponible aunque el servicio web pida 48 horas.
  await c.query("UPDATE servicio SET anticipacion_minima_dias=2 WHERE id=? AND codigo='MIRAMAR_CAMPING'", [datos.servicio_id]);
  const T = require("../api/routes/user").negocioRecepcion;
  await assert.rejects(T.calcularTarifaBaseReserva(c, { recursoId: datos.recurso_id, regimenId: datos.regimen_id,
    personas: [{ ...persona, tipo_persona_id: 4 }], fechaInicio: datos.ingreso, fechaFin: datos.salida }), { codigo: "ANTICIPACION_MINIMA" });
  const [[admin]] = await c.query(`SELECT u.id FROM usuario u JOIN rol r ON r.id=u.rol_id WHERE u.habilitado='Y'
    AND r.nombre='admin' AND COALESCE(u.requiere_cambio_clave,0)=0 AND COALESCE(u.bloqueo_tipo,'') <> 'total' LIMIT 1`);
  const gestion = require("../api/services/usuarios-acceso").crearServicioAccesoUsuarios({
    db: { getConnection: async () => ({ query: c.query.bind(c), release() {}, async beginTransaction() {}, async commit() {}, async rollback() {} }) }
  });
  const cambiarMarca = (usuarioId, en_proceso) => gestion.desafiliacion({
    actorId: admin.id, usuarioId, body: { en_proceso, anterior: !en_proceso }
  });
  const precios = {};
  for (const [i, perfil] of ["particular","convenio","afiliado"].entries()) {
    const d = String(Number(dni) + i);
    if (i > 0) {
      const afiliado = perfil === "afiliado";
      const [nuevo] = await c.query(`INSERT INTO usuario(rol_id,tipo_persona_id,parentesco_id,documento,nombre,apellido,fecha_nacimiento,habilitado,modulo_turismo)
        VALUES(?,?,1,?,'Prueba','Camping','1985-05-01',?,?)`, [afiliado ? 2 : 4, afiliado ? 1 : 4, d, afiliado ? "Y" : "N", Number(afiliado)]);
      if (!afiliado) {
        const titular = { actorId: admin.id, usuarioId: nuevo.insertId };
        await gestion.guardarConvenios({ ...titular, body: { ids: [convenio], anterior: [] } });
        const { convenios } = await gestion.convenios(titular);
        assert.deepEqual(convenios.filter(t => Number(t.asociado)).map(t => t.id), [convenio]);
      }
    }
    const expira = await emitir(c, predio, actor, { dni: d, perfil, verificado: true });
    const acceso = await emitir(c, predio, actor, { dni: d, perfil, verificado: true });
    await assert.rejects(atender(c, "ingresar", { ...expira, dni: d }), { status: 403 });
    const b = { ...acceso, dni: d, reserva: { ...datos, convenio_id: convenio, manual: 1 } };
    await assert.rejects(atender(c, "ingresar", { ...b, dni: "97990030" }), { status: 403 });
    const op = await atender(c, "ingresar", b);
    assert.equal(op.convenios.length, perfil === "convenio" ? 1 : 0);
    const q = await atender(c, "cotizar", b);
    precios[perfil] = q.total;
    await assert.rejects(atender(c, "reservar", { ...b, revision: "x" }), /importe/);
    b.revision = q.revision;
    const confirmada = await atender(c, "reservar", b);
    assert.deepEqual(await atender(c, "reservar", b), confirmada);
    await assert.rejects(atender(c, "reservar", { ...b, reserva: { ...datos, salida: "2027-01-06" } }), /ya se usó/);
    const r = (await operar(c, predio, actor, "detalle", confirmada)).reserva;
    assert.equal(r.perfil_tarifa.codigo, perfil.toUpperCase());
    const llegada = { ...r, operacion: "llegada-prueba-miramar-" + i, personas: r.personas.map(p => ({ ...p, entrada: U.hoy() })) };
    if (perfil === "afiliado") {
      const familiar = "97990020";
      const [alta] = await c.query(`INSERT INTO usuario(rol_id,tipo_persona_id,parentesco_id,documento,nombre,apellido,fecha_nacimiento,
        habilitado,usuario_familiar_id,es_familiar) VALUES(4,2,2,?,'Familiar','Camping','1987-01-01','N',?,'S')`, [familiar,r.usuario_id]);
      const opciones = { usuarioFamiliarPrincipalId: r.usuario_id, fechaIngreso: "2027-01-08", crearSiNoExiste: false };
      const cotizarGrupo = async (p) => {
        const autorizados = await T.crearOBuscarUsuariosReserva(c, [p], opciones);
        return (await T.calcularTarifaBaseReserva(c, { personas: autorizados, recursoId: datos.recurso_id,
          regimenId: datos.regimen_id, fechaInicio: opciones.fechaIngreso, fechaFin: "2027-01-10" })).personas[0];
      };
      const verificada = await cotizarGrupo({ dni: familiar, parentesco_id: 4 });
      assert.equal(verificada.tipo_persona_id, 1);
      const declarada = await cotizarGrupo({ ...persona, dni: "97990021", parentesco_id: 2, tipo_persona_id: 2,
        vinculoDirectoVerificado: true });
      assert.equal(declarada.tipo_persona_id, 2);
      const [[ficha]] = await c.query("SELECT rol_id, tipo_persona_id FROM usuario WHERE id=?", [alta.insertId]);
      assert.equal(ficha.rol_id, 4);
      assert.equal(ficha.tipo_persona_id, 2);
      await cambiarMarca(r.usuario_id, true);
      await assert.rejects(operar(c, predio, actor, "cotizar", llegada), /ya no puede ingresar como afiliado/);
      await assert.rejects(emitir(c, predio, actor, { dni: d, perfil, verificado: true }), /no corresponde/);
      await cambiarMarca(r.usuario_id, false);
    }
    const cot = await operar(c, predio, actor, "cotizar", llegada);
    assert.equal(cot.total, U.redondear(q.total * 1.1));
    assert.equal(cot.horarios_registrados[0].importe, U.redondear(q.total / 10));
    await operar(c, predio, actor, "guardar", { ...llegada, cotizacion_esperada: cot.cotizacion_esperada });
    const [[qr]] = await c.query("SELECT COUNT(*) n FROM recepcion_reserva_qr WHERE reserva_id=?", [r.id]);
    assert.equal(Number(qr.n), 1);
    const activa = (await operar(c, predio, actor, "detalle", confirmada)).reserva;
    assert.equal(activa.horarios_registrados.length, 1);
    if (perfil === "afiliado") await cambiarMarca(r.usuario_id, true);
    t.mock.timers.setTime(Date.parse("2027-01-05T12:30:00-03:00"));
    const salida = { ...activa, operacion: "salida-prueba-miramar-" + i, personas: activa.personas.map(p => ({ ...p, salida: U.hoy() })) };
    const rev = await operar(c, predio, actor, "cotizar", salida);
    assert.equal(rev.horarios_registrados.length, 2);
    assert.equal(rev.horarios_registrados[1].importe, U.redondear(q.total / 4));
    assert.equal(rev.total, U.redondear(q.total * 1.35));
    const plan = { presentes: [], personas: [{ dni: d, alojamiento: rev.total, consumos: 0 }], alojamiento: rev.total,
      consumos: 0, total: rev.total, accion: "COBRAR", medio: "TRANSFERENCIA", vehiculos_salen: [] };
    const final = { ...salida, cotizacion_esperada: rev.cotizacion_esperada, _salida_plan: plan };
    const liquidada = await operar(c, predio, actor, "guardar", final);
    assert.equal(Number(liquidada.precio_total), rev.total);
    assert.equal((await operar(c, predio, actor, "guardar", final)).evento_id, liquidada.evento_id);
    const [[despues]] = await c.query("SELECT COUNT(*) n FROM recepcion_reserva_qr WHERE reserva_id=?", [r.id]);
    assert.equal(Number(despues.n), 1);
    t.mock.timers.setTime(Date.parse("2027-01-03T12:00:00-03:00"));
  }
  assert.equal(precios.convenio, U.redondear(precios.particular * 0.9));
  assert.ok(precios.afiliado < precios.particular);
});
