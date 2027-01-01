"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { crearServicioAccesoUsuarios } = require("../api/services/usuarios-acceso");
const { exigirAfiliacionVigente, obtenerGrupoReserva } = require("../api/services/reservas-familiares");

function escenario(rol = "departamental", destino = {}, enPadron = false) {
  const actor = { id: 1, rol, departamental_id: 7, habilitado: "Y" };
  const persona = { id: 2, rol: "afiliado", departamental_id: 7, habilitado: "Y", ...destino };
  const escrituras = [];
  const c = { async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query(sql, params) {
      if (sql.includes("FROM usuario u")) return [[actor, persona]];
      if (sql.includes("FROM usuario_padron")) return [enPadron ? [persona] : []];
      if (sql.includes("FROM turismo_convenio_predio")) return [[{ id: 8, nombre: "SUTEBA", asociado: 0 }]];
      if (/^UPDATE usuario SET desafiliacion/.test(sql)) persona.desafiliacion_en_proceso = params[0];
      escrituras.push([sql, params]);
      return [{}];
    } };
  return { servicio: crearServicioAccesoUsuarios({ db: { getConnection: async () => c } }), persona, escrituras };
}
const marcar = { actorId: 1, usuarioId: 2, body: { en_proceso: true, anterior: false } };
test("desafiliación revocable, auditada y sin modificar sesión, padrón ni rol", async () => {
  for (const rol of ["admin", "admin-central", "departamental"]) {
    const { servicio, persona, escrituras } = escenario(rol);
    await servicio.desafiliacion(marcar);
    assert.throws(() => exigirAfiliacionVigente(persona), { statusCode: 403, codigo: "DESAFILIACION_EN_PROCESO" });
    await assert.rejects(servicio.desafiliacion(marcar), { statusCode: 409 });
    await servicio.desafiliacion({ ...marcar, body: { anterior: true, en_proceso: false } });
    exigirAfiliacionVigente(persona);
    assert.equal(escrituras.length, 4);
    assert.equal(escrituras.filter(([sql]) => sql.includes("historial_usuario")).length, 2);
    assert.equal(persona.habilitado, "Y");
  }
});

test("padrón propio permite marcar sin ampliar los permisos de bloqueo, otra jurisdicción no", async () => {
  const { servicio } = escenario("departamental", { rol: "invitado" }, true);
  await servicio.desafiliacion(marcar);
  await assert.rejects(servicio.desbloquear(marcar), { statusCode: 403 });
  for (const ctx of [escenario("departamental", { departamental_id: 9 }), escenario("auditor"),
    escenario("departamental", { rol: "invitado" }), escenario("admin", { usuario_familiar_id: 12 })]) {
    await assert.rejects(ctx.servicio.desafiliacion(marcar));
    assert.deepEqual(ctx.escrituras, []);
  }
  await assert.rejects(escenario("admin").servicio.desafiliacion({ ...marcar, usuarioId: 1 }), { statusCode: 403 });
});

test("el beneficio del grupo se comprueba en el titular persistido", async () => {
  const grupo = await obtenerGrupoReserva({ query: async sql => {
    assert.match(sql, /desafiliacion_en_proceso/);
    return [[{ id: 7, habilitado: "Y", rol: "afiliado", modulo_turismo: 1, desafiliacion_en_proceso: 1 }]];
  } }, { id: 8, usuario_familiar_id: 7, parentesco_id: 3 });
  assert.throws(() => exigirAfiliacionVigente(grupo.titular), { statusCode: 403 });
});

test("convenios sólo para particulares, por administración y con asociaciones vigentes", async () => {
  const peticion = { actorId: 1, usuarioId: 2, body: { anterior: [], ids: [8] } };
  const { servicio, escrituras } = escenario("admin", { rol: "invitado" });
  await servicio.guardarConvenios(peticion);
  assert.deepEqual(escrituras[0][1], [2, 8, 1, 1, 1, 1]);
  await assert.rejects(servicio.guardarConvenios({ ...peticion, body: { anterior: [], ids: [3] } }), {statusCode: 400});
  for (const ctx of [escenario("departamental", { rol: "invitado" }), escenario("admin"), escenario("admin", { rol: "invitado" }, true)]) {
    await assert.rejects(ctx.servicio.guardarConvenios(peticion));
  }
});
