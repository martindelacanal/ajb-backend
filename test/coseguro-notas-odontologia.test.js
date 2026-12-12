"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const moment = require("moment");

process.env.JWT_SECRET = "coseguro-notas-odontologia-test-secret";

// Base simulada: registra cada consulta y delega en el manejador del caso.
const consultas = [];
let sesionActual;
let manejador = async (sql) => { throw new Error(`Consulta inesperada: ${sql}`); };

function esConsultaAutorizacion(sql) {
  return /u\.modulo_olimpiadas[\s\S]+FROM usuario u[\s\S]+INNER JOIN rol r[\s\S]+WHERE u\.id = \?/i.test(sql);
}

async function consultar(sql, params = []) {
  consultas.push({ sql, params });
  if (esConsultaAutorizacion(sql)) return [[{ ...sesionActual }]];
  return manejador(sql, params);
}

const conexion = { query: consultar, execute: consultar, async beginTransaction() {}, async commit() {}, async rollback() {}, release() {} };
const connectionPath = require.resolve("../api/connection/connection");
require.cache[connectionPath] = {
  id: connectionPath,
  filename: connectionPath,
  loaded: true,
  exports: { promise: () => ({ query: consultar, execute: consultar, getConnection: async () => conexion }) },
};

const { ARANCELES_INICIALES, VIGENCIA_INICIAL } = require("../api/data/coseguro-odontologia-aranceles");
const router = require("../api/routes/coseguro");
const {
  normalizarItemsOdontologia,
  normalizarCodigoOdontologico,
  normalizarPorcentajeReintegro,
  esVigenciaFutura,
  aplicarArancelesProgramados,
  resumirImputacionOdontologica,
  puedeImputarOdontologia,
  puedeUsarNotasInternas,
  normalizarNotaInterna,
  actualizarPrestacionOdontologica,
  esSolicitudOdontologica,
} = router.__test;

const app = express();
app.use(express.json());
app.use("/api", router);

function preparar(sesion, nuevoManejador) {
  consultas.length = 0;
  sesionActual = {
    id: 9, rol_id: 3, rol: "afiliado", departamental_id: 7, habilitado: "Y",
    area_turismo: 1, area_coseguro: 1, modulo_turismo: 1, modulo_coseguro: 1, modulo_olimpiadas: 1, ...sesion,
  };
  manejador = nuevoManejador;
}

async function pedir(ruta, { method = "GET", body } = {}) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${ruta}`, {
      method,
      headers: {
        authorization: `Bearer ${jwt.sign({ data: JSON.stringify({ id: sesionActual.id, rol: sesionActual.rol }) }, process.env.JWT_SECRET)}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const texto = await response.text();
    let json = null;
    try { json = JSON.parse(texto); } catch (_) { /* respuesta no JSON */ }
    return { status: response.status, texto, json };
  } finally { await new Promise((resolve) => server.close(resolve)); }
}

const SOLICITUD = {
  id: 31, usuario_id: 9, departamental_id: 7, estado_id: 1, tipo_reintegro_id: 45, categoria_codigo: "631.500",
  clasificacion_pendiente: 1, comprobante_numero: "123456", importe: "50000.00", eliminado: 0,
  tipo_cic_codigo: "631.500", tipo_grupo_codigo: "631.500", adjuntos_config: "[]",
};
const tocaTabla = (tabla) => consultas.filter(({ sql }) => sql.includes(tabla));

// ---------------------------------------------------------------------------
// Aranceles iniciales
// ---------------------------------------------------------------------------
test("la carga inicial del nomenclador reproduce la planilla de junio de 2024", () => {
  assert.equal(ARANCELES_INICIALES.length, 27);
  assert.equal(new Set(ARANCELES_INICIALES.map((arancel) => arancel.codigo)).size, 27);
  assert.equal(ARANCELES_INICIALES.reduce((total, arancel) => total + arancel.importe, 0), 1565000);
  assert.equal(VIGENCIA_INICIAL, "2024-06-01");
  for (const arancel of ARANCELES_INICIALES) {
    assert.equal(normalizarCodigoOdontologico(arancel.codigo), arancel.codigo);
    assert.ok(arancel.nombre.length > 0 && arancel.nombre.length <= 160);
    assert.ok(Number.isInteger(arancel.importe) && arancel.importe > 0);
  }
  const porCodigo = Object.fromEntries(ARANCELES_INICIALES.map((arancel) => [arancel.codigo, arancel]));
  assert.deepEqual([porCodigo["040102"].nombre, porCodigo["040102"].importe], ["INCRUSTACIONES", 30000]);
  assert.deepEqual([porCodigo["060300"].nombre, porCodigo["060300"].importe], ["ORTOPEDIA/ORTODONCIA", 120000]);
  assert.deepEqual([porCodigo["080400"].nombre, porCodigo["080400"].importe], ["PERIODONTITIS GRAVE AMB.ARC.", 50000]);
});

// ---------------------------------------------------------------------------
// Reglas puras
// ---------------------------------------------------------------------------
test("la imputación acepta varios códigos, cantidades de 1 a 99 y una aclaración corta", () => {
  assert.deepEqual(normalizarItemsOdontologia([{ prestacion_id: "4", cantidad: "2", detalle: " Pieza 36 " }, { prestacion_id: 4 }, { prestacion_id: 9, cantidad: 1, detalle: "" }]), [
    { prestacion_id: 4, cantidad: 2, detalle: "Pieza 36" },
    { prestacion_id: 4, cantidad: 1, detalle: null },
    { prestacion_id: 9, cantidad: 1, detalle: null },
  ]);
  assert.deepEqual(normalizarItemsOdontologia("[]"), []);
  for (const invalido of [null, "x", { prestacion_id: 1 }, [{ prestacion_id: 0 }], [{ prestacion_id: 1, cantidad: 0 }], [{ prestacion_id: 1, cantidad: 100 }],
    [{ prestacion_id: 1, cantidad: 1.5 }], [{ prestacion_id: 1, detalle: "x".repeat(161) }], Array.from({ length: 41 }, () => ({ prestacion_id: 1 }))]) {
    assert.throws(() => normalizarItemsOdontologia(invalido), { statusCode: 400 });
  }
});

test("el total suma cantidad por arancel imputado, en centavos exactos", () => {
  const resumen = resumirImputacionOdontologica([
    { codigo: "040104", cantidad: 2, importe_unitario: "45000.00" },
    { codigo: "040108", cantidad: 1, importe_unitario: "20000.10" },
    { codigo: "040109", cantidad: 3, importe_unitario: "0.10" },
  ]);
  assert.deepEqual(resumen.items.map((item) => item.subtotal), [90000, 20000.1, 0.3]);
  assert.equal(resumen.total, 110000.4);
  // Sin porcentaje en algún código no hay reintegro calculado: lo decide quien aprueba.
  assert.equal(resumen.reintegro, null);
  assert.deepEqual(resumen.sin_porcentaje, ["040104", "040108", "040109"]);
  assert.deepEqual(resumirImputacionOdontologica([]), {
    items: [], total: 0, reintegro: null, reintegro_sin_tope: null, tope_aplicado: false, porcentaje: null, sin_porcentaje: [],
  });
});

test("el código del nomenclador admite números, letras, puntos y guiones", () => {
  assert.equal(normalizarCodigoOdontologico(" 040102 "), "040102");
  assert.equal(normalizarCodigoOdontologico("atm-01"), "ATM-01");
  for (const invalido of ["", "1", "con espacio", "x".repeat(21), "-01", null, undefined]) assert.equal(normalizarCodigoOdontologico(invalido), null, String(invalido));
});

test("imputan códigos quienes gestionan el trámite, mientras no se haya exportado", () => {
  const abierta = { usuario_id: 9, departamental_id: 7, estado_id: 4 };
  assert.equal(puedeImputarOdontologia({ rol: "admin-central" }, abierta), true);
  assert.equal(puedeImputarOdontologia({ rol: "admin" }, abierta), true);
  assert.equal(puedeImputarOdontologia({ rol: "departamental", departamental_id: 7 }, abierta), true);
  assert.equal(puedeImputarOdontologia({ rol: "departamental", departamental_id: 8 }, abierta), false);
  assert.equal(puedeImputarOdontologia({ rol: "admin-central", area_coseguro: 0 }, abierta), false);
  assert.equal(puedeImputarOdontologia({ rol: "afiliado", id: 9 }, abierta), false);
  assert.equal(puedeImputarOdontologia({ rol: "auditor" }, { ...abierta, estado_id: 7 }), false);
  for (const estado of [5, 6, 8, 9, 10, 11]) assert.equal(puedeImputarOdontologia({ rol: "admin" }, { ...abierta, estado_id: estado }), false, String(estado));
  assert.equal(esSolicitudOdontologica({ categoria_codigo: null }, "631.500"), true);
  assert.equal(esSolicitudOdontologica({ categoria_codigo: "631.500" }, "631.200"), true);
  assert.equal(esSolicitudOdontologica({ categoria_codigo: "631.200" }, "631.200"), false);
});

test("las notas internas son del personal: el afiliado nunca las usa ni las ve", () => {
  const propia = { usuario_id: 9, departamental_id: 7, estado_id: 2 };
  assert.equal(puedeUsarNotasInternas({ rol: "afiliado", id: 9 }, propia), false);
  assert.equal(puedeUsarNotasInternas({ rol: "departamental", departamental_id: 7 }, propia), true);
  assert.equal(puedeUsarNotasInternas({ rol: "departamental", departamental_id: 8 }, propia), false);
  assert.equal(puedeUsarNotasInternas({ rol: "admin-central" }, propia), true);
  assert.equal(puedeUsarNotasInternas({ rol: "admin-central", area_coseguro: 0 }, propia), false);
  assert.equal(puedeUsarNotasInternas({ rol: "admin" }, propia), true);
  assert.equal(normalizarNotaInterna("  falta el odontograma  "), "falta el odontograma");
  assert.equal(normalizarNotaInterna("   "), null);
  assert.throws(() => normalizarNotaInterna("x".repeat(2001)), { statusCode: 400 });
});

test("actualizar un arancel deja constancia del valor anterior y de la vigencia", async () => {
  const sentencias = [];
  const connection = { async query(sql, params) { sentencias.push({ sql, params }); return [{}]; } };
  const actual = { id: 3, codigo: "040105", nombre: "CORONA VENEER", importe: "60000.00", activo: 1 };
  const sinCambios = { actualizado: false, programado: false };
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 60000, vigente_desde: "2026-12-01" }), sinCambios);
  assert.deepEqual(sentencias, []);

  assert.deepEqual(
    await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 75000.5, vigente_desde: "2026-12-01", nombre: "CORONA VENEER", activo: 0 }),
    { actualizado: true, programado: false }
  );
  const historial = sentencias.filter(({ sql }) => /coseguro_odonto_prestacion_historial/.test(sql)).map(({ params }) => params);
  assert.deepEqual(historial, [[3, 2, "importe", "60000.00", "75000.5", "2026-12-01"], [3, 2, "activo", "1", "0", null]]);
  const update = sentencias.find(({ sql }) => /^UPDATE coseguro_odonto_prestacion SET/.test(sql));
  assert.match(update.sql, /importe = \?, vigente_desde = \?, activo = \? WHERE id = \?/);
  // El código es fijo: nunca forma parte de la actualización.
  assert.doesNotMatch(update.sql, /codigo/);
  assert.deepEqual(update.params, [75000.5, "2026-12-01", 0, 3]);
});

// ---------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------
test("el detalle del afiliado no trae notas internas ni auditoría odontológica", async () => {
  preparar({}, async (sql) => {
    if (/FROM coseguro_solicitud s[\s\S]+WHERE s\.id = \? AND s\.eliminado = 0/.test(sql)) return [[{ ...SOLICITUD }]];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31");
  assert.equal(respuesta.status, 200);
  assert.equal("notas_internas" in respuesta.json, false);
  assert.equal("odontologia" in respuesta.json, false);
  assert.doesNotMatch(respuesta.texto, /nota_interna|notas_internas/);
  assert.deepEqual(tocaTabla("coseguro_nota_interna"), []);
  assert.deepEqual(tocaTabla("coseguro_solicitud_odonto"), []);
  // Sí recibe la categoría y sus casillas.
  assert.equal(respuesta.json.categoria_nombre, "Odontología");
  assert.equal(respuesta.json.tipo_es_general, true);
  assert.deepEqual(respuesta.json.adjuntos_config.map((adjunto) => adjunto.key), ["FACTURA", "INFORME", "ESTUDIOS", "OTROS_COMPROBANTES"]);
});

test("el detalle del personal trae las notas internas y los códigos imputados", async () => {
  preparar({ id: 2, rol: "admin-central", rol_id: 5 }, async (sql) => {
    if (/FROM coseguro_solicitud s[\s\S]+WHERE s\.id = \? AND s\.eliminado = 0/.test(sql)) return [[{ ...SOLICITUD, estado_id: 4 }]];
    if (/FROM coseguro_nota_interna n/.test(sql)) return [[{ id: 1, mensaje: "Falta el odontograma", usuario_rol: "admin-central" }]];
    if (/FROM coseguro_solicitud_odonto so/.test(sql)) return [[{ id: 1, prestacion_id: 4, codigo: "040104", nombre: "CORONA COLADA", cantidad: 2, importe_unitario: "45000.00" }]];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31");
  assert.equal(respuesta.status, 200);
  assert.deepEqual(respuesta.json.notas_internas.map((nota) => nota.mensaje), ["Falta el odontograma"]);
  assert.equal(respuesta.json.odontologia.aplica, true);
  assert.equal(respuesta.json.odontologia.puede_imputar, true);
  assert.equal(respuesta.json.odontologia.total, 90000);
});

test("el importe neto limita la sugerencia odontológica y el afiliado no recibe el borrador de Servicios Sociales", async () => {
  for (const rol of ["afiliado", "admin-central"]) {
    preparar({ rol }, async (sql) => {
      if (/FROM coseguro_solicitud s[\s\S]+WHERE s\.id = \? AND s\.eliminado = 0/.test(sql)) {
        return [[{ ...SOLICITUD, estado_id: 4, importe_otra_cobertura: "11000.50", importe_autorizado: "12000.00" }]];
      }
      if (/FROM coseguro_solicitud_odonto so/.test(sql)) {
        return [[{ codigo: "040104", cantidad: 2, importe_unitario: "45000.00", porcentaje_reintegro: 50 }]];
      }
      return [[]];
    });
    const respuesta = await pedir("/coseguro/solicitudes/31");
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.json.importe_neto, 38999.50);
    if (rol === "afiliado") {
      assert.equal(respuesta.json.importe_autorizado, null);
    } else {
      assert.equal(respuesta.json.importe_autorizado, "12000.00");
      assert.equal(respuesta.json.odontologia.reintegro, 38999.50);
      assert.equal(respuesta.json.odontologia.reintegro_sin_tope, 45000);
    }
  }
});

test("el afiliado no puede escribir notas internas ni imputar códigos ni tocar el nomenclador", async () => {
  for (const [ruta, opciones] of [
    ["/coseguro/solicitudes/31/notas-internas", { method: "POST", body: { mensaje: "hola" } }],
    ["/coseguro/solicitudes/31/odontologia", { method: "PUT", body: { items: [] } }],
    ["/coseguro/odontologia/nomenclador", {}],
    ["/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "X", importe: 1 } }],
    ["/coseguro/odontologia/nomenclador", { method: "PUT", body: { items: [{ id: 1, importe: 1 }] } }],
    ["/coseguro/odontologia/nomenclador/1", { method: "PUT", body: { importe: 1 } }],
    ["/coseguro/odontologia/nomenclador/porcentaje", { method: "PUT", body: { ids: [1], porcentaje_reintegro: 50 } }],
    ["/coseguro/odontologia/nomenclador/1/programado", { method: "DELETE" }],
    ["/coseguro/odontologia/nomenclador/1/historial", {}],
  ]) {
    preparar({}, async (sql) => { throw new Error(`Consulta inesperada: ${sql}`); });
    const respuesta = await pedir(ruta, opciones);
    assert.equal(respuesta.status, 401, ruta);
    assert.deepEqual(consultas.filter(({ sql }) => !esConsultaAutorizacion(sql)), [], ruta);
  }
});

test("la departamental consulta el nomenclador pero no lo modifica", async () => {
  preparar({ id: 4, rol: "departamental", rol_id: 2 }, async (sql) => {
    if (/FROM coseguro_odonto_prestacion p/.test(sql)) return [[{ id: 1, codigo: "040102", importe: "30000.00", porcentaje_reintegro: "50.00" }, { id: 2, codigo: "040104", importe: "45000.00", porcentaje_reintegro: null }]];
    if (/^SELECT DISTINCT prestacion_id FROM coseguro_odonto_arancel_programado/.test(sql)) return [[]];
    if (/FROM coseguro_odonto_arancel_programado g/.test(sql)) return [[{ id: 7, prestacion_id: 2, importe: "52000.00", vigente_desde: "2099-01-01", usuario_nombre: "Ana", usuario_apellido: "Paz" }]];
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const lectura = await pedir("/coseguro/odontologia/nomenclador");
  assert.equal(lectura.status, 200);
  assert.equal(lectura.json.puede_editar, false);
  assert.equal(lectura.json.prestaciones.length, 2);
  // Cada código viaja con su porcentaje y, si lo tiene, con el cambio de arancel programado.
  assert.equal(lectura.json.prestaciones[0].porcentaje_reintegro, "50.00");
  assert.equal(lectura.json.prestaciones[0].programado, null);
  assert.deepEqual(
    [lectura.json.prestaciones[1].programado.importe, lectura.json.prestaciones[1].programado.vigente_desde, lectura.json.prestaciones[1].programado.usuario_apellido],
    ["52000.00", "2099-01-01", "Paz"]
  );
  assert.match(lectura.json.hoy, /^\d{4}-\d{2}-\d{2}$/);
  for (const [ruta, opciones] of [
    ["/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "X", importe: 1 } }],
    ["/coseguro/odontologia/nomenclador", { method: "PUT", body: { items: [{ id: 1, importe: 1 }] } }],
    ["/coseguro/odontologia/nomenclador/1", { method: "PUT", body: { importe: 1 } }],
    ["/coseguro/odontologia/nomenclador/porcentaje", { method: "PUT", body: { ids: [1], porcentaje_reintegro: 50 } }],
    ["/coseguro/odontologia/nomenclador/1/programado", { method: "DELETE" }],
  ]) assert.equal((await pedir(ruta, opciones)).status, 401, ruta);
});

test("la nota interna se guarda en su tabla y no en el hilo que ve el afiliado", async () => {
  preparar({ id: 4, rol: "departamental", rol_id: 2 }, async (sql) => {
    if (/^SELECT \* FROM coseguro_solicitud WHERE id = \?/.test(sql)) return [[{ ...SOLICITUD }]];
    if (/^INSERT INTO coseguro_nota_interna/.test(sql)) return [{ insertId: 1 }];
    if (/FROM coseguro_nota_interna n/.test(sql)) return [[{ id: 1, mensaje: "No coincide el presupuesto" }]];
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const respuesta = await pedir("/coseguro/solicitudes/31/notas-internas", { method: "POST", body: { mensaje: " No coincide el presupuesto " } });
  assert.equal(respuesta.status, 201);
  assert.deepEqual(tocaTabla("INSERT INTO coseguro_nota_interna")[0].params, [31, 4, "departamental", "No coincide el presupuesto", 1]);
  assert.deepEqual(tocaTabla("coseguro_observacion"), []);
  assert.deepEqual(tocaTabla("notificacion"), []);

  // Otra departamental no puede dejar notas en un trámite ajeno.
  preparar({ id: 5, rol: "departamental", rol_id: 2, departamental_id: 8 }, async (sql) => {
    if (/^SELECT \* FROM coseguro_solicitud WHERE id = \?/.test(sql)) return [[{ ...SOLICITUD }]];
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  assert.equal((await pedir("/coseguro/solicitudes/31/notas-internas", { method: "POST", body: { mensaje: "x" } })).status, 401);
  assert.equal((await pedir("/coseguro/solicitudes/31/notas-internas", { method: "POST", body: { mensaje: " " } })).status, 400);
});

test("al rechazar, el motivo va al afiliado y la nota interna queda aparte", async () => {
  preparar({ id: 4, rol: "departamental", rol_id: 2 }, async (sql) => {
    if (/^SELECT \* FROM coseguro_solicitud WHERE id = \?/.test(sql)) return [[{ ...SOLICITUD }]];
    if (/^UPDATE coseguro_solicitud SET/.test(sql)) return [{ affectedRows: 1 }];
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31/estado", {
    method: "PUT",
    body: { estado_id: 5, observacion: "La prestación no tiene cobertura.", observacion_interna: "Presupuesto adulterado: avisar a auditoría." },
  });
  assert.equal(respuesta.status, 200, respuesta.texto);
  assert.deepEqual(tocaTabla("INSERT INTO coseguro_observacion")[0].params, [31, 4, "departamental", "La prestación no tiene cobertura.", 5]);
  assert.deepEqual(tocaTabla("INSERT INTO coseguro_nota_interna")[0].params, [31, 4, "departamental", "Presupuesto adulterado: avisar a auditoría.", 5]);
  // Nada de lo interno llega al historial del cambio, al hilo ni a las notificaciones.
  const restantes = consultas.filter(({ sql }) => !/coseguro_nota_interna/.test(sql));
  assert.doesNotMatch(JSON.stringify(restantes), /adulterado/);

  // Sin motivo para el afiliado no se rechaza, aunque haya nota interna.
  const sinMotivo = await pedir("/coseguro/solicitudes/31/estado", { method: "PUT", body: { estado_id: 5, observacion_interna: "sólo interna" } });
  assert.equal(sinMotivo.status, 400);
  assert.match(sinMotivo.texto, /observación para el afiliado/);
});

test("el afiliado que cancela no puede colar una nota interna", async () => {
  preparar({}, async (sql) => {
    if (/^SELECT \* FROM coseguro_solicitud WHERE id = \?/.test(sql)) return [[{ ...SOLICITUD }]];
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31/estado", { method: "PUT", body: { estado_id: 6, observacion_interna: "no debería guardarse" } });
  assert.equal(respuesta.status, 200, respuesta.texto);
  assert.deepEqual(tocaTabla("coseguro_nota_interna"), []);
});

test("imputar códigos guarda la foto del arancel y conserva la de los ya imputados", async () => {
  preparar({ id: 2, rol: "admin-central", rol_id: 5 }, async (sql) => {
    if (/^SELECT \* FROM coseguro_solicitud WHERE id = \?/.test(sql)) return [[{ ...SOLICITUD, estado_id: 4 }]];
    if (/FROM coseguro_tipo_reintegro t LEFT JOIN coseguro_imputacion i/.test(sql)) return [[{ grupo_codigo: "631.500", cic_codigo: "631.500" }]];
    if (/^SELECT prestacion_id, codigo, nombre, cantidad, importe_unitario, porcentaje_reintegro, detalle FROM coseguro_solicitud_odonto/.test(sql)) {
      return [[{ prestacion_id: 4, codigo: "040104", nombre: "CORONA COLADA", cantidad: 1, importe_unitario: "45000.00", porcentaje_reintegro: "40.00", detalle: null }]];
    }
    if (/^SELECT id, codigo, nombre, importe, porcentaje_reintegro, activo FROM coseguro_odonto_prestacion WHERE id IN/.test(sql)) {
      // El 4 ya vale más, cambió de porcentaje y además fue dado de baja; el 9 es nuevo en el trámite.
      return [[{ id: 4, codigo: "040104", nombre: "CORONA COLADA", importe: "52000.00", porcentaje_reintegro: "60.00", activo: 0 },
        { id: 9, codigo: "040510", nombre: "IMPLANTE", importe: "80000.00", porcentaje_reintegro: "50.00", activo: 1 }]];
    }
    if (/^\s*(INSERT|DELETE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31/odontologia", {
    method: "PUT", body: { items: [{ prestacion_id: 4, cantidad: 2, detalle: "Piezas 36 y 37" }, { prestacion_id: 9 }] },
  });
  assert.equal(respuesta.status, 200, respuesta.texto);
  const altas = tocaTabla("INSERT INTO coseguro_solicitud_odonto").map(({ params }) => params);
  // El código ya imputado conserva su arancel y su porcentaje; el nuevo toma los de hoy.
  assert.deepEqual(altas, [
    [31, 4, "040104", "CORONA COLADA", 2, "45000.00", "40.00", "Piezas 36 y 37", 2],
    [31, 9, "040510", "IMPLANTE", 1, "80000.00", "50.00", null, 2],
  ]);
  const historial = tocaTabla("INSERT INTO coseguro_historial")[0].params;
  assert.equal(historial[6], "Códigos odontológicos");
  assert.equal(historial[7], "040104 ×1 al 40 %");
  assert.equal(historial[8], "040104 ×2 (Piezas 36 y 37) al 40 %, 040510 ×1 al 50 %");
  // Antes de imputar se revisa si hay aranceles programados que ya tienen que regir.
  assert.equal(tocaTabla("SELECT DISTINCT prestacion_id FROM coseguro_odonto_arancel_programado").length, 1);
});

test("no se imputan códigos dados de baja, inexistentes ni en trámites de otro rubro o ya exportados", async () => {
  const base = (solicitud, prestaciones, grupo = "631.500") => async (sql) => {
    if (/^SELECT \* FROM coseguro_solicitud WHERE id = \?/.test(sql)) return [[solicitud]];
    if (/FROM coseguro_tipo_reintegro t LEFT JOIN coseguro_imputacion i/.test(sql)) return [[{ grupo_codigo: grupo, cic_codigo: grupo }]];
    if (/FROM coseguro_odonto_prestacion WHERE id IN/.test(sql)) return [prestaciones];
    if (/^\s*(INSERT|DELETE)/.test(sql)) throw new Error("No debe escribir");
    return [[]];
  };
  const sesion = { id: 2, rol: "admin-central", rol_id: 5 };
  const pedido = { method: "PUT", body: { items: [{ prestacion_id: 9 }] } };

  preparar(sesion, base({ ...SOLICITUD, estado_id: 4 }, [{ id: 9, codigo: "040510", nombre: "IMPLANTE", importe: "80000.00", activo: 0 }]));
  const baja = await pedir("/coseguro/solicitudes/31/odontologia", pedido);
  assert.equal(baja.status, 400);
  assert.match(baja.texto, /dado de baja/);

  preparar(sesion, base({ ...SOLICITUD, estado_id: 4 }, []));
  assert.equal((await pedir("/coseguro/solicitudes/31/odontologia", pedido)).status, 400);

  preparar(sesion, base({ ...SOLICITUD, estado_id: 4, categoria_codigo: "631.200" }, [], "631.200"));
  const otroRubro = await pedir("/coseguro/solicitudes/31/odontologia", pedido);
  assert.equal(otroRubro.status, 409);
  assert.match(otroRubro.texto, /odontología/);

  preparar(sesion, base({ ...SOLICITUD, estado_id: 8 }, []));
  assert.equal((await pedir("/coseguro/solicitudes/31/odontologia", pedido)).status, 409);
});

test("el código de una prestación no se puede cambiar y no se repite al darlo de alta", async () => {
  const sesion = { id: 2, rol: "admin-central", rol_id: 5 };
  preparar(sesion, async (sql) => {
    if (/^SELECT id, codigo, nombre, importe, porcentaje_reintegro, activo FROM coseguro_odonto_prestacion WHERE id = \?/.test(sql)) return [[{ id: 1, codigo: "040102", nombre: "INCRUSTACIONES", importe: "30000.00", porcentaje_reintegro: null, activo: 1 }]];
    if (/^\s*(INSERT|UPDATE)/.test(sql)) throw new Error("No debe escribir");
    return [[]];
  });
  const cambio = await pedir("/coseguro/odontologia/nomenclador/1", { method: "PUT", body: { codigo: "040199", importe: 35000 } });
  assert.equal(cambio.status, 400);
  assert.match(cambio.texto, /no se modifica/);

  preparar(sesion, async (sql) => {
    if (/^SELECT id FROM coseguro_odonto_prestacion WHERE codigo = \?/.test(sql)) return [[{ id: 1 }]];
    if (/^\s*INSERT/.test(sql)) throw new Error("No debe escribir");
    return [[]];
  });
  const repetido = await pedir("/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "040102", nombre: "Otra", importe: 100 } });
  assert.equal(repetido.status, 409);

  for (const body of [{ codigo: "x", nombre: "Válido", importe: 1 }, { codigo: "099999", nombre: "", importe: 1 }, { codigo: "099999", nombre: "Válido", importe: -1 },
    { codigo: "099999", nombre: "Válido", importe: 1, vigente_desde: "31/02/2026" }]) {
    preparar(sesion, async (sql) => { throw new Error(`Consulta inesperada: ${sql}`); });
    assert.equal((await pedir("/coseguro/odontologia/nomenclador", { method: "POST", body })).status, 400, JSON.stringify(body));
  }
});

test("la actualización en lote cambia sólo los importes distintos y con una misma vigencia", async () => {
  preparar({ id: 2, rol: "admin", rol_id: 1 }, async (sql) => {
    if (/FROM coseguro_odonto_prestacion\s+WHERE id IN/.test(sql)) {
      return [[{ id: 1, codigo: "040102", nombre: "INCRUSTACIONES", importe: "30000.00", activo: 1 }, { id: 2, codigo: "040104", nombre: "CORONA COLADA", importe: "45000.00", activo: 1 }]];
    }
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/odontologia/nomenclador", {
    method: "PUT", body: { vigente_desde: "2026-12-01", items: [{ id: 1, importe: "36000" }, { id: 2, importe: 45000 }] },
  });
  assert.equal(respuesta.status, 200, respuesta.texto);
  assert.equal(respuesta.json.actualizados, 1);
  assert.deepEqual(tocaTabla("UPDATE coseguro_odonto_prestacion SET").map(({ params }) => params), [[36000, "2026-12-01", 1]]);
  assert.deepEqual(tocaTabla("coseguro_odonto_prestacion_historial").map(({ params }) => params), [[1, 2, "importe", "30000.00", "36000", "2026-12-01"]]);

  for (const body of [{ items: [] }, { items: [{ id: 1, importe: -5 }] }, { items: [{ id: 1, importe: 1 }, { id: 1, importe: 2 }] }, { items: [{ id: "x", importe: 1 }] }]) {
    assert.equal((await pedir("/coseguro/odontologia/nomenclador", { method: "PUT", body })).status, 400, JSON.stringify(body));
  }
});

// ---------------------------------------------------------------------------
// Reintegro como porcentaje del arancel
// ---------------------------------------------------------------------------
test("el reintegro es el porcentaje del arancel de cada código y no supera lo que se pagó", () => {
  const items = [
    { codigo: "040104", cantidad: 2, importe_unitario: "45000.00", porcentaje_reintegro: "50.00" },
    { codigo: "040108", cantidad: 1, importe_unitario: "20000.10", porcentaje_reintegro: 50 },
  ];
  const resumen = resumirImputacionOdontologica(items, { importeComprobante: "200000.00" });
  assert.deepEqual(resumen.items.map((item) => item.reintegro), [45000, 10000.05]);
  assert.equal(resumen.total, 110000.1);
  assert.equal(resumen.reintegro, 55000.05);
  assert.equal(resumen.porcentaje, 50);
  assert.equal(resumen.tope_aplicado, false);
  assert.deepEqual(resumen.sin_porcentaje, []);

  // El comprobante es por menos que el reintegro calculado: se devuelve hasta lo que se pagó.
  const topado = resumirImputacionOdontologica(items, { importeComprobante: "40000.00" });
  assert.deepEqual([topado.reintegro, topado.reintegro_sin_tope, topado.tope_aplicado], [40000, 55000.05, true]);
  // Justo en el límite no hay tope.
  assert.equal(resumirImputacionOdontologica(items, { importeComprobante: "55000.05" }).tope_aplicado, false);
  const cubierto = resumirImputacionOdontologica(items, { importeComprobante: 0 });
  assert.equal(cubierto.reintegro, 0);
  assert.equal(cubierto.tope_aplicado, true);

  // Cada código conserva su porcentaje: con porcentajes distintos no hay «porcentaje del trámite».
  const mixto = resumirImputacionOdontologica([
    { codigo: "040104", cantidad: 1, importe_unitario: "45000.00", porcentaje_reintegro: "100.00" },
    { codigo: "060300", cantidad: 1, importe_unitario: "120000.00", porcentaje_reintegro: "30.00" },
  ]);
  assert.deepEqual([mixto.reintegro, mixto.porcentaje], [81000, null]);

  // Si a un código le falta el porcentaje, no se propone importe para el trámite.
  const incompleto = resumirImputacionOdontologica([
    { codigo: "040104", cantidad: 1, importe_unitario: "45000.00", porcentaje_reintegro: "50.00" },
    { codigo: "040510", cantidad: 1, importe_unitario: "80000.00", porcentaje_reintegro: null },
  ], { importeComprobante: 500000 });
  assert.deepEqual([incompleto.reintegro, incompleto.reintegro_sin_tope, incompleto.porcentaje], [null, null, null]);
  assert.deepEqual(incompleto.sin_porcentaje, ["040510"]);
  assert.deepEqual(incompleto.items.map((item) => item.reintegro), [22500, null]);

  // Redondeo al centavo y 0 % (definido: no se reintegra nada).
  assert.equal(resumirImputacionOdontologica([{ codigo: "X1", cantidad: 1, importe_unitario: "100.01", porcentaje_reintegro: "33.33" }]).reintegro, 33.33);
  assert.equal(resumirImputacionOdontologica([{ codigo: "X1", cantidad: 3, importe_unitario: "0.05", porcentaje_reintegro: "50" }]).reintegro, 0.08);
  assert.equal(resumirImputacionOdontologica([{ codigo: "X1", cantidad: 1, importe_unitario: "45000.00", porcentaje_reintegro: "0.00" }]).reintegro, 0);
});

test("el porcentaje de reintegro va de 0 a 100 con dos decimales, o queda sin definir", () => {
  assert.equal(normalizarPorcentajeReintegro("50"), 50);
  assert.equal(normalizarPorcentajeReintegro(100), 100);
  assert.equal(normalizarPorcentajeReintegro("12.5"), 12.5);
  assert.equal(normalizarPorcentajeReintegro(0), 0);
  for (const vacio of [null, undefined, "", "   "]) assert.equal(normalizarPorcentajeReintegro(vacio), null);
  for (const invalido of [-1, "100.01", 101, "abc", "12.345", "50%"]) {
    assert.throws(() => normalizarPorcentajeReintegro(invalido), { statusCode: 400 }, String(invalido));
  }
});

test("cambiar el porcentaje de un código deja constancia y no toca su arancel", async () => {
  const sentencias = [];
  const connection = { async query(sql, params) { sentencias.push({ sql, params }); return [{}]; } };
  const actual = { id: 3, codigo: "040105", nombre: "CORONA VENEER", importe: "60000.00", porcentaje_reintegro: null, activo: 1 };
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { porcentaje_reintegro: 50 }), { actualizado: true, programado: false });
  assert.deepEqual(sentencias.filter(({ sql }) => /_historial/.test(sql)).map(({ params }) => params), [[3, 2, "porcentaje", null, "50", null]]);
  const update = sentencias.find(({ sql }) => /^UPDATE coseguro_odonto_prestacion SET/.test(sql));
  assert.equal(update.sql, "UPDATE coseguro_odonto_prestacion SET porcentaje_reintegro = ? WHERE id = ?");
  assert.deepEqual(update.params, [50, 3]);

  // El mismo porcentaje (50 contra "50.00") no es un cambio; quitarlo, sí.
  sentencias.length = 0;
  const conPorcentaje = { ...actual, porcentaje_reintegro: "50.00" };
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, conPorcentaje, { porcentaje_reintegro: 50 }), { actualizado: false, programado: false });
  assert.deepEqual(sentencias, []);
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, conPorcentaje, { porcentaje_reintegro: null }), { actualizado: true, programado: false });
  assert.deepEqual(sentencias.filter(({ sql }) => /_historial/.test(sql)).map(({ params }) => params), [[3, 2, "porcentaje", "50.00", null, null]]);
});

// ---------------------------------------------------------------------------
// Aranceles programados («Vigente desde» con fecha futura)
// ---------------------------------------------------------------------------
const hoyCivil = () => moment().utcOffset(-180);
const FUTURA = hoyCivil().add(30, "days").format("YYYY-MM-DD");
const AYER = hoyCivil().subtract(1, "day").format("YYYY-MM-DD");

test("sólo una fecha posterior a hoy programa el cambio", () => {
  assert.equal(esVigenciaFutura(hoyCivil().add(1, "day").format("YYYY-MM-DD")), true);
  assert.equal(esVigenciaFutura(hoyCivil().format("YYYY-MM-DD")), false);
  assert.equal(esVigenciaFutura(AYER), false);
  assert.equal(esVigenciaFutura(null), false);
});

test("un arancel con fecha futura queda programado y no toca el de hoy", async () => {
  const sentencias = [];
  let pendientes = [];
  const connection = {
    async query(sql, params) {
      sentencias.push({ sql, params });
      if (/^SELECT id, importe, vigente_desde FROM coseguro_odonto_arancel_programado/.test(sql)) return [pendientes];
      return [{}];
    },
  };
  const actual = { id: 3, codigo: "040105", nombre: "CORONA VENEER", importe: "60000.00", porcentaje_reintegro: "50.00", activo: 1 };
  const tocan = (texto) => sentencias.filter(({ sql }) => sql.includes(texto));

  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 72000, vigente_desde: FUTURA }), { actualizado: false, programado: true });
  assert.deepEqual(tocan("UPDATE coseguro_odonto_prestacion SET"), []);
  assert.deepEqual(tocan("INSERT INTO coseguro_odonto_arancel_programado").map(({ params }) => params), [[3, 72000, FUTURA, 2]]);
  assert.deepEqual(tocan("_historial").map(({ params }) => params), [[3, 2, "programado", "60000.00", "72000", FUTURA]]);
  // No había otro pendiente: no cancela nada.
  assert.deepEqual(tocan("UPDATE coseguro_odonto_arancel_programado"), []);

  // Con un cambio pendiente distinto, el nuevo lo reemplaza: un solo programado por código.
  sentencias.length = 0;
  pendientes = [{ id: 8, importe: "70000.00", vigente_desde: FUTURA }];
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 72000, vigente_desde: FUTURA }), { actualizado: false, programado: true });
  assert.deepEqual(tocan("UPDATE coseguro_odonto_arancel_programado").map(({ params }) => params), [["CANCELADO", 2, 3, "PENDIENTE"]]);
  assert.equal(tocan("INSERT INTO coseguro_odonto_arancel_programado").length, 1);

  // Programar otra vez lo mismo no duplica ni ensucia el historial.
  sentencias.length = 0;
  pendientes = [{ id: 9, importe: "72000.00", vigente_desde: FUTURA }];
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 72000, vigente_desde: FUTURA }), { actualizado: false, programado: false });
  assert.deepEqual(sentencias.filter(({ sql }) => /^\s*(INSERT|UPDATE)/.test(sql)), []);

  // Con fecha de hoy o anterior rige ya, como siempre, y el programado no se toca.
  sentencias.length = 0;
  assert.deepEqual(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 66000, vigente_desde: AYER }), { actualizado: true, programado: false });
  assert.deepEqual(tocan("UPDATE coseguro_odonto_prestacion SET").map(({ params }) => params), [[66000, AYER, 3]]);
  assert.deepEqual(tocan("coseguro_odonto_arancel_programado"), []);
});

test("los aranceles programados empiezan a regir cuando llega su fecha", async () => {
  const sentencias = [];
  const estado = { conexiones: 0, commits: 0, liberadas: 0 };
  let vencidos = [{ prestacion_id: 3 }];
  const consultar = async (sql, params) => {
    sentencias.push({ sql, params });
    if (/^SELECT DISTINCT prestacion_id FROM coseguro_odonto_arancel_programado/.test(sql)) return [vencidos];
    if (/^SELECT id, importe FROM coseguro_odonto_prestacion WHERE id IN/.test(sql)) return [[{ id: 3, importe: "60000.00" }]];
    if (/^SELECT id, prestacion_id, importe, vigente_desde, usuario_id FROM coseguro_odonto_arancel_programado/.test(sql)) {
      return [[{ id: 8, prestacion_id: 3, importe: "72000.00", vigente_desde: AYER, usuario_id: 2 }]];
    }
    return [{ affectedRows: 1 }];
  };
  const db = {
    query: consultar,
    getConnection: async () => {
      estado.conexiones += 1;
      return { query: consultar, async beginTransaction() {}, async commit() { estado.commits += 1; }, async rollback() {}, release() { estado.liberadas += 1; } };
    },
  };
  assert.equal(await aplicarArancelesProgramados(db), 1);
  const tocan = (texto) => sentencias.filter(({ sql }) => sql.includes(texto)).map(({ params }) => params);
  assert.deepEqual(tocan("UPDATE coseguro_odonto_prestacion SET importe = ?, vigente_desde = ?"), [["72000.00", AYER, 3]]);
  // Queda en el historial a nombre de quien lo programó, con la fecha desde la que rige.
  assert.deepEqual(tocan("_historial"), [[3, 2, "importe_programado", "60000.00", "72000.00", AYER]]);
  assert.deepEqual(tocan("UPDATE coseguro_odonto_arancel_programado SET estado"), [["APLICADO", 8, "PENDIENTE"]]);
  assert.deepEqual(estado, { conexiones: 1, commits: 1, liberadas: 1 });
  // Bloquea el código antes que su programación: el mismo orden que al programar.
  const bloqueos = sentencias.filter(({ sql }) => /FOR UPDATE/.test(sql)).map(({ sql }) => (/FROM (\w+)/.exec(sql) || [])[1]);
  assert.deepEqual(bloqueos, ["coseguro_odonto_prestacion", "coseguro_odonto_arancel_programado"]);

  // Sin nada vencido es una sola consulta: no abre conexión ni transacción.
  sentencias.length = 0;
  vencidos = [];
  assert.equal(await aplicarArancelesProgramados(db), 0);
  assert.equal(sentencias.length, 1);
  assert.equal(estado.conexiones, 1);
});

test("guardar aranceles con una fecha futura los programa en lote", async () => {
  preparar({ id: 2, rol: "admin-central", rol_id: 5 }, async (sql) => {
    if (/FROM coseguro_odonto_prestacion\s+WHERE id IN/.test(sql)) {
      return [[{ id: 1, codigo: "040102", nombre: "INCRUSTACIONES", importe: "30000.00", porcentaje_reintegro: null, activo: 1 },
        { id: 2, codigo: "040104", nombre: "CORONA COLADA", importe: "45000.00", porcentaje_reintegro: null, activo: 1 }]];
    }
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/odontologia/nomenclador", {
    method: "PUT", body: { vigente_desde: FUTURA, items: [{ id: 1, importe: 36000 }, { id: 2, importe: 45000 }] },
  });
  assert.equal(respuesta.status, 200, respuesta.texto);
  assert.deepEqual([respuesta.json.actualizados, respuesta.json.programados, respuesta.json.vigente_desde], [0, 1, FUTURA]);
  assert.equal(respuesta.json.message, "Se programó 1 arancel");
  assert.deepEqual(tocaTabla("UPDATE coseguro_odonto_prestacion SET"), []);
  assert.deepEqual(tocaTabla("INSERT INTO coseguro_odonto_arancel_programado").map(({ params }) => params), [[1, 36000, FUTURA, 2]]);
});

test("un código nuevo no puede empezar a regir en el futuro, y guarda su porcentaje", async () => {
  const sesion = { id: 2, rol: "admin-central", rol_id: 5 };
  preparar(sesion, async (sql) => { throw new Error(`Consulta inesperada: ${sql}`); });
  const futuro = await pedir("/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "Nueva", importe: 1000, vigente_desde: FUTURA } });
  assert.equal(futuro.status, 400);
  assert.match(futuro.texto, /rige desde que se carga/);
  const porcentajeInvalido = await pedir("/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "Nueva", importe: 1000, porcentaje_reintegro: 150 } });
  assert.equal(porcentajeInvalido.status, 400);

  preparar(sesion, async (sql) => {
    if (/^SELECT id FROM coseguro_odonto_prestacion WHERE codigo = \?/.test(sql)) return [[]];
    if (/^SELECT COALESCE\(MAX\(orden\)/.test(sql)) return [[{ siguiente: 280 }]];
    if (/^\s*INSERT/.test(sql)) return [{ insertId: 28 }];
    return [[]];
  });
  const alta = await pedir("/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "Nueva", importe: 1000, vigente_desde: AYER, porcentaje_reintegro: "40" } });
  assert.equal(alta.status, 201, alta.texto);
  assert.deepEqual(tocaTabla("INSERT INTO coseguro_odonto_prestacion (").map(({ params }) => params), [["099999", "Nueva", 1000, 40, AYER, 280]]);
  assert.deepEqual(tocaTabla("_historial").map(({ params }) => params.slice(2)), [["alta", null, "1000", AYER], ["porcentaje", null, "40", null]]);
});

test("el porcentaje de reintegro se fija para varios códigos a la vez", async () => {
  const sesion = { id: 2, rol: "admin", rol_id: 1 };
  preparar(sesion, async (sql) => {
    if (/FROM coseguro_odonto_prestacion\s+WHERE id IN/.test(sql)) {
      return [[{ id: 1, codigo: "040102", nombre: "INCRUSTACIONES", importe: "30000.00", porcentaje_reintegro: "50.00", activo: 1 },
        { id: 2, codigo: "040104", nombre: "CORONA COLADA", importe: "45000.00", porcentaje_reintegro: null, activo: 1 }]];
    }
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/odontologia/nomenclador/porcentaje", { method: "PUT", body: { ids: [1, 2], porcentaje_reintegro: "50" } });
  assert.equal(respuesta.status, 200, respuesta.texto);
  // El que ya estaba en 50 no cambia; el otro sí, con su constancia.
  assert.deepEqual([respuesta.json.actualizados, respuesta.json.porcentaje_reintegro], [1, 50]);
  assert.deepEqual(tocaTabla("UPDATE coseguro_odonto_prestacion SET").map(({ params }) => params), [[50, 2]]);
  assert.deepEqual(tocaTabla("_historial").map(({ params }) => params), [[2, 2, "porcentaje", null, "50", null]]);
  // El porcentaje no tiene fecha: no pasa por los aranceles programados.
  assert.deepEqual(tocaTabla("coseguro_odonto_arancel_programado"), []);

  for (const body of [{ ids: [], porcentaje_reintegro: 50 }, { ids: [1], porcentaje_reintegro: 101 }, { ids: [1] }, { ids: [1, 1], porcentaje_reintegro: 50 },
    { ids: ["x"], porcentaje_reintegro: 50 }, { porcentaje_reintegro: 50 }]) {
    preparar(sesion, async (sql) => { throw new Error(`Consulta inesperada: ${sql}`); });
    assert.equal((await pedir("/coseguro/odontologia/nomenclador/porcentaje", { method: "PUT", body })).status, 400, JSON.stringify(body));
  }

  // «porcentaje» no se confunde con el id de un código.
  preparar(sesion, async (sql) => {
    if (/FROM coseguro_odonto_prestacion\s+WHERE id IN/.test(sql)) return [[]];
    return [[]];
  });
  assert.equal((await pedir("/coseguro/odontologia/nomenclador/porcentaje", { method: "PUT", body: { ids: [99], porcentaje_reintegro: null } })).status, 404);
});

test("un cambio programado se puede cancelar mientras no haya empezado a regir", async () => {
  const sesion = { id: 2, rol: "admin-central", rol_id: 5 };
  const base = (pendientes) => async (sql) => {
    if (/^SELECT id, codigo, nombre, importe, porcentaje_reintegro, activo FROM coseguro_odonto_prestacion WHERE id = \?/.test(sql)) {
      return [[{ id: 1, codigo: "040102", nombre: "INCRUSTACIONES", importe: "30000.00", porcentaje_reintegro: null, activo: 1 }]];
    }
    if (/^SELECT id, importe, vigente_desde FROM coseguro_odonto_arancel_programado/.test(sql)) return [pendientes];
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  };
  preparar(sesion, base([{ id: 8, importe: "36000.00", vigente_desde: FUTURA }]));
  const respuesta = await pedir("/coseguro/odontologia/nomenclador/1/programado", { method: "DELETE" });
  assert.equal(respuesta.status, 200, respuesta.texto);
  assert.deepEqual(tocaTabla("UPDATE coseguro_odonto_arancel_programado").map(({ params }) => params), [["CANCELADO", 2, 1, "PENDIENTE"]]);
  assert.deepEqual(tocaTabla("_historial").map(({ params }) => params), [[1, 2, "programado_cancelado", "36000.00", null, FUTURA]]);
  // El arancel de hoy no se toca.
  assert.deepEqual(tocaTabla("UPDATE coseguro_odonto_prestacion SET"), []);

  preparar(sesion, base([]));
  const sinPendiente = await pedir("/coseguro/odontologia/nomenclador/1/programado", { method: "DELETE" });
  assert.equal(sinPendiente.status, 409);
  assert.match(sinPendiente.texto, /no tiene un cambio programado/);
  assert.deepEqual(tocaTabla("_historial"), []);
});

test("el detalle del personal propone el reintegro calculado con los códigos del trámite", async () => {
  preparar({ id: 2, rol: "admin-central", rol_id: 5 }, async (sql) => {
    if (/FROM coseguro_solicitud s[\s\S]+WHERE s\.id = \? AND s\.eliminado = 0/.test(sql)) return [[{ ...SOLICITUD, estado_id: 4 }]];
    if (/FROM coseguro_solicitud_odonto so/.test(sql)) {
      return [[{ id: 1, prestacion_id: 4, codigo: "040104", nombre: "CORONA COLADA", cantidad: 2, importe_unitario: "45000.00", porcentaje_reintegro: "60.00" }]];
    }
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31");
  assert.equal(respuesta.status, 200);
  // 60 % de $ 90.000 son $ 54.000, pero el comprobante es por $ 50.000.
  const { total, reintegro, reintegro_sin_tope: sinTope, tope_aplicado: tope, porcentaje } = respuesta.json.odontologia;
  assert.deepEqual([total, reintegro, sinTope, tope, porcentaje], [90000, 50000, 54000, true, 60]);
  // El cálculo no pisa los campos de cobertura del tipo de reintegro ni el importe autorizado.
  assert.deepEqual(consultas.filter(({ sql }) => /^\s*UPDATE coseguro_solicitud\b/.test(sql)), []);
});
