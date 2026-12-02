"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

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
  assert.deepEqual(resumirImputacionOdontologica([]), { items: [], total: 0 });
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
  assert.equal(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 60000, vigente_desde: "2026-12-01" }), false);
  assert.deepEqual(sentencias, []);

  assert.equal(await actualizarPrestacionOdontologica(connection, { id: 2 }, actual, { importe: 75000.5, vigente_desde: "2026-12-01", nombre: "CORONA VENEER", activo: 0 }), true);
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

test("el afiliado no puede escribir notas internas ni imputar códigos ni tocar el nomenclador", async () => {
  for (const [ruta, opciones] of [
    ["/coseguro/solicitudes/31/notas-internas", { method: "POST", body: { mensaje: "hola" } }],
    ["/coseguro/solicitudes/31/odontologia", { method: "PUT", body: { items: [] } }],
    ["/coseguro/odontologia/nomenclador", {}],
    ["/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "X", importe: 1 } }],
    ["/coseguro/odontologia/nomenclador", { method: "PUT", body: { items: [{ id: 1, importe: 1 }] } }],
    ["/coseguro/odontologia/nomenclador/1", { method: "PUT", body: { importe: 1 } }],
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
    if (/FROM coseguro_odonto_prestacion p/.test(sql)) return [[{ id: 1, codigo: "040102", importe: "30000.00" }]];
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const lectura = await pedir("/coseguro/odontologia/nomenclador");
  assert.equal(lectura.status, 200);
  assert.equal(lectura.json.puede_editar, false);
  assert.equal(lectura.json.prestaciones.length, 1);
  for (const [ruta, opciones] of [
    ["/coseguro/odontologia/nomenclador", { method: "POST", body: { codigo: "099999", nombre: "X", importe: 1 } }],
    ["/coseguro/odontologia/nomenclador", { method: "PUT", body: { items: [{ id: 1, importe: 1 }] } }],
    ["/coseguro/odontologia/nomenclador/1", { method: "PUT", body: { importe: 1 } }],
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
    if (/^SELECT prestacion_id, codigo, nombre, cantidad, importe_unitario, detalle FROM coseguro_solicitud_odonto/.test(sql)) {
      return [[{ prestacion_id: 4, codigo: "040104", nombre: "CORONA COLADA", cantidad: 1, importe_unitario: "45000.00", detalle: null }]];
    }
    if (/^SELECT id, codigo, nombre, importe, activo FROM coseguro_odonto_prestacion WHERE id IN/.test(sql)) {
      // El 4 ya vale más y además fue dado de baja; el 9 es nuevo en el trámite.
      return [[{ id: 4, codigo: "040104", nombre: "CORONA COLADA", importe: "52000.00", activo: 0 }, { id: 9, codigo: "040510", nombre: "IMPLANTE", importe: "80000.00", activo: 1 }]];
    }
    if (/^\s*(INSERT|DELETE)/.test(sql)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  });
  const respuesta = await pedir("/coseguro/solicitudes/31/odontologia", {
    method: "PUT", body: { items: [{ prestacion_id: 4, cantidad: 2, detalle: "Piezas 36 y 37" }, { prestacion_id: 9 }] },
  });
  assert.equal(respuesta.status, 200, respuesta.texto);
  const altas = tocaTabla("INSERT INTO coseguro_solicitud_odonto").map(({ params }) => params);
  assert.deepEqual(altas, [
    [31, 4, "040104", "CORONA COLADA", 2, "45000.00", "Piezas 36 y 37", 2],
    [31, 9, "040510", "IMPLANTE", 1, "80000.00", null, 2],
  ]);
  const historial = tocaTabla("INSERT INTO coseguro_historial")[0].params;
  assert.equal(historial[6], "Códigos odontológicos");
  assert.equal(historial[7], "040104 ×1");
  assert.equal(historial[8], "040104 ×2 (Piezas 36 y 37), 040510 ×1");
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
    if (/^SELECT id, codigo, nombre, importe, activo FROM coseguro_odonto_prestacion WHERE id = \?/.test(sql)) return [[{ id: 1, codigo: "040102", nombre: "INCRUSTACIONES", importe: "30000.00", activo: 1 }]];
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
