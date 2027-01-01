const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "reservas-autorizacion-test-secret";

const databaseCalls = [];
const transactionCalls = [];
let usuarioSesionActual = null;
let databaseHandler = async () => [[]];

const transactionalConnection = {
  async beginTransaction() { transactionCalls.push("begin"); },
  async commit() { transactionCalls.push("commit"); },
  async rollback() { transactionCalls.push("rollback"); },
  release() {},
  async query(sql, params = []) {
    databaseCalls.push({ method: "query", sql, params });
    if (esConsultaAutorizacion(sql)) {
      return usuarioSesionActual ? [[usuarioSesionActual]] : [[]];
    }
    if (/er.nombre = \? LIMIT 1 FOR UPDATE/.test(sql) && /FROM reserva r/.test(sql)) return [[]];
    return databaseHandler(sql, params);
  },
  async execute(sql, params = []) {
    databaseCalls.push({ method: "execute", sql, params });
    return databaseHandler(sql, params);
  },
};

const fakePool = {
  promise() {
    return {
      getConnection: async () => transactionalConnection,
      query: transactionalConnection.query.bind(transactionalConnection),
      execute: transactionalConnection.execute.bind(transactionalConnection),
    };
  },
};

const connectionPath = require.resolve("../api/connection/connection");
require.cache[connectionPath] = {
  id: connectionPath,
  filename: connectionPath,
  loaded: true,
  exports: fakePool,
};

const userRouter = require("../api/routes/user");
const descuentosRouter = require("../api/routes/descuentos");
const app = express();
app.use(express.json({ limit: "2mb" }));
app.use("/api", userRouter);
app.use("/api", descuentosRouter);

const consoleLogOriginal = console.log;
test.before(() => {
  console.log = () => {};
});
test.after(() => {
  console.log = consoleLogOriginal;
});

function setDatabaseHandler(handler) {
  databaseCalls.length = 0;
  transactionCalls.length = 0;
  databaseHandler = handler;
}

function esConsultaAutorizacion(sql) {
  return /u\.modulo_olimpiadas[\s\S]+FROM usuario u[\s\S]+INNER JOIN rol r[\s\S]+WHERE u\.id = \?/i.test(sql);
}

function filaAutorizacion(claims) {
  const rolIds = { admin: 1, departamental: 2, afiliado: 3 };
  return {
    id: Number(claims.id),
    rol_id: rolIds[claims.rol] || 99,
    rol: claims.rol,
    departamental_id: claims.departamental_id ?? null,
    habilitado: claims.habilitado ?? "Y",
    area_turismo: claims.area_turismo ?? 1,
    area_coseguro: claims.area_coseguro ?? 1,
    modulo_turismo: claims.modulo_turismo ?? 1,
    modulo_coseguro: claims.modulo_coseguro ?? 1,
    modulo_olimpiadas: claims.modulo_olimpiadas ?? 1,
  };
}

function tokenFor(overrides = {}) {
  const claims = {
    id: 100,
    rol: "admin",
    departamental_id: null,
    area_turismo: 1,
    ...overrides,
  };
  usuarioSesionActual = filaAutorizacion(claims);
  return jwt.sign({
    data: JSON.stringify(claims),
  }, process.env.JWT_SECRET);
}

async function request(path, { method = "GET", token, body } = {}) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? JSON.parse(text) : null,
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function bodyEdicion(overrides = {}) {
  return {
    nombre: "Reserva de prueba",
    fecha_inicio: "2099-01-10",
    fecha_fin: "2099-01-13",
    servicio_id: 1,
    recurso_id: 2,
    regimen_id: 1,
    personas: [{ id: 200 }],
    ...overrides,
  };
}

function bodyConvenio(overrides = {}) {
  return {
    fecha_inicio: "2099-01-10",
    fecha_fin: "2099-01-13",
    personas: [{ id: 200 }],
    firma: "firma-de-prueba",
    ...overrides,
  };
}

function responderReservaEdicion({
  estado = "Iniciada",
  usuarioId = 200,
  usuarioDepartamentalId = 8,
  modalidad = "FECHA_LIBRE",
  departamentalEditorId = 7,
  tieneAprobacionTitular = false,
  tienePoliticaAceptada = false,
  servicioOriginalId = 1,
} = {}) {
  return async (sql) => {
    if (/FROM usuario u[\s\S]+INNER JOIN rol r[\s\S]+WHERE u\.id = \?/i.test(sql)) {
      return [[{
        id: 100,
        rol_id: 3,
        rol: "afiliado",
        departamental_id: 7,
        habilitado: "Y",
        area_turismo: 1,
        area_coseguro: 1,
        modulo_turismo: 1,
        modulo_coseguro: 1,
    cbu: "2850590940090418135201",
        modulo_olimpiadas: 1,
      }]];
    }
    if (/FROM reserva r[\s\S]+FOR UPDATE/i.test(sql)) {
      return [[{
        id: 77,
        usuario_id: usuarioId,
        usuario_departamental_id: usuarioDepartamentalId,
        estado_nombre: estado,
        tiene_aprobacion_titular: tieneAprobacionTitular ? 1 : 0,
        tiene_politica_aceptada: tienePoliticaAceptada ? 1 : 0,
        servicio_original_id: servicioOriginalId,
        modalidad,
        fecha_inicio: "2099-01-10",
        fecha_fin: "2099-01-13",
      }]];
    }
    if (/SELECT departamental_id FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{ departamental_id: departamentalEditorId }]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  };
}

test("PUT /reserva/:id rechaza cualquier estado distinto de Iniciada", async () => {
  for (const estado of ["Verificada", "Aprobada", "Rechazada"]) {
    setDatabaseHandler(responderReservaEdicion({ estado, usuarioId: 100 }));

    const response = await request("/api/reserva/77", {
      method: "PUT",
      token: tokenFor({ rol: "admin" }),
      body: bodyEdicion(),
    });

    assert.equal(response.status, 409, estado);
    assert.equal(response.body.codigo, "RESERVA_NO_EDITABLE_POR_ESTADO", estado);
    assert.equal(databaseCalls.filter(({ sql }) => /UPDATE reserva/i.test(sql)).length, 0, estado);
  }
});

test("PUT /reserva/:id autoriza propietario y jurisdiccion antes de revelar el estado", async () => {
  setDatabaseHandler(responderReservaEdicion({ estado: "Verificada", usuarioId: 200 }));
  const afiliado = await request("/api/reserva/77", {
    method: "PUT",
    token: tokenFor({ id: 100, rol: "afiliado", departamental_id: 7 }),
    body: bodyEdicion(),
  });
  assert.equal(afiliado.status, 403);

  setDatabaseHandler(responderReservaEdicion({
    estado: "Iniciada",
    usuarioId: 200,
    usuarioDepartamentalId: 8,
    departamentalEditorId: 7,
  }));
  const departamental = await request("/api/reserva/77", {
    method: "PUT",
    token: tokenFor({ id: 100, rol: "departamental", departamental_id: 7 }),
    body: bodyEdicion(),
  });
  assert.equal(departamental.status, 403);
  assert.equal(databaseCalls.filter(({ sql }) => /UPDATE reserva/i.test(sql)).length, 0);
});

test("la edición no puede alterar una reserva ya aprobada por el titular, ni siendo staff", async () => {
  for (const rol of ["afiliado", "admin", "departamental"]) {
    setDatabaseHandler(responderReservaEdicion({ usuarioId: 100, usuarioDepartamentalId: 7, tieneAprobacionTitular: true }));
    const response = await request("/api/reserva/77", {
      method: "PUT", token: tokenFor({ id: 100, rol, departamental_id: 7 }),
      body: bodyEdicion({ fecha_inicio: "2099-03-10", fecha_fin: "2099-03-13" }),
    });
    assert.equal(response.status, 409, rol);
    assert.equal(response.body.codigo, "RESERVA_APROBACION_TITULAR_NO_EDITABLE");
    assert.equal(databaseCalls.some(({ sql }) => /UPDATE reserva|DELETE FROM reserva_familiar/.test(sql)), false);
  }
});

test("el editor general protege los alquileres y las reservas múltiples anteriores", async () => {
  for (const campo of ["cantidad_alquileres_predio", "varios_recursos"]) {
    setDatabaseHandler(async (sql) => {
      if (/FROM reserva r[\s\S]+FOR UPDATE/.test(sql)) return [[{
        id: 77, usuario_id: 100, estado_nombre: "Iniciada", modalidad: "FECHA_LIBRE", [campo]: 1
      }]];
      throw Error("No se debe reescribir la reserva");
    });
    const response = await request("/api/reserva/77", { method: "PUT", token: tokenFor(), body: bodyEdicion() });
    assert.equal(response.status, 409);
    assert.match(JSON.stringify(response.body), campo === "cantidad_alquileres_predio" ? /recepción del predio/ : /reservas individuales/);
    assert.deepEqual(transactionCalls, ["begin", "rollback"]);
  }
});

test("una edición autorizada vuelve a exigir CBU antes de cambiar recurso o pasajeros", async () => {
  setDatabaseHandler(async (sql) => {
    if (/FROM reserva r[\s\S]+FOR UPDATE/.test(sql)) return [[{
      id: 77, usuario_id: 100, usuario_departamental_id: 7, estado_nombre: "Iniciada", modalidad: "FECHA_LIBRE",
      fecha_inicio: "2099-01-10", fecha_fin: "2099-01-13", usuario_cbu: " ",
    }]];
    if (/SELECT s\.id, s\.tipo_servicio_id[\s\S]+FROM servicio s/.test(sql)) return [[configuracionServicioVisible()]];
    throw new Error(`No debe avanzar sin CBU: ${sql}`);
  });
  const response = await request("/api/reserva/77", {
    method: "PUT", token: tokenFor({ id: 100, rol: "afiliado" }), body: bodyEdicion(),
  });
  assert.equal(response.status, 422);
  assert.equal(response.body.codigo, "CBU_REQUERIDO");
  assert.equal(databaseCalls.some(({ sql }) => /UPDATE reserva|DELETE FROM reserva_familiar/.test(sql)), false);
});

test("editar no traslada una reserva con política aceptada a otro servicio", async () => {
  for (const rol of ["afiliado", "admin", "departamental"]) {
    setDatabaseHandler(responderReservaEdicion({ usuarioId: 100, usuarioDepartamentalId: 7, tienePoliticaAceptada: true, servicioOriginalId: 1 }));
    const response = await request("/api/reserva/77", {
      method: "PUT", token: tokenFor({ id: 100, rol, departamental_id: 7 }), body: bodyEdicion({ servicio_id: 2 }),
    });
    assert.equal(response.status, 409, rol);
    assert.equal(response.body.codigo, "RESERVA_SERVICIO_POLITICA_ACEPTADA");
    assert.equal(databaseCalls.some(({ sql }) => /UPDATE reserva|DELETE FROM reserva_familiar/.test(sql)), false);
  }
});

function responderLecturaFueraDeJurisdiccion(modalidad) {
  return async (sql) => {
    if (/FROM reserva r/i.test(sql)) {
      return [[{
        id: 77,
        usuario_id: 200,
        usuario_departamental_id: 8,
        modalidad,
      }]];
    }
    if (/SELECT id, departamental_id FROM usuario WHERE id IN/i.test(sql)) {
      return [[
        { id: 100, departamental_id: 7 },
        { id: 200, departamental_id: 8 },
      ]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  };
}

test("edicion y resumen niegan a departamental ajena en todas las modalidades", async () => {
  const token = tokenFor({ id: 100, rol: "departamental", departamental_id: 7 });
  for (const endpoint of ["edicion", "resumen"]) {
    for (const modalidad of ["FECHA_LIBRE", "BLOQUE", "SORTEO", "CONVENIO"]) {
      setDatabaseHandler(responderLecturaFueraDeJurisdiccion(modalidad));
      const response = await request(`/api/reserva/77/${endpoint}`, { token });
      assert.equal(response.status, 403, `${endpoint} ${modalidad}`);
      assert.equal(
        databaseCalls.some(({ sql }) => /FROM reserva_familiar/i.test(sql)),
        false,
        `${endpoint} ${modalidad}`
      );
    }
  }
});

function responderConvenio({ estado = "Solicitud convenio", propuesta = null } = {}) {
  return async (sql) => {
    if (/FROM reserva r[\s\S]+r\.modalidad = \?/i.test(sql)) {
      return [[{
        id: 88,
        usuario_id: 200,
        usuario_departamental_id: 7,
        modalidad: "CONVENIO",
        estado_nombre: estado,
        convenio_hotel_id: 3,
      }]];
    }
    if (/FROM reserva_convenio_propuesta[\s\S]+FOR UPDATE/i.test(sql)) {
      return [propuesta ? [propuesta] : []];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  };
}

const bodyPropuesta = {
  mensaje: "Cotizacion de prueba",
  costos: [{ reserva_familiar_id: 1, precio: 1000 }],
};

test("una propuesta solo puede nacer desde Solicitud convenio", async () => {
  for (const estado of ["Propuesta convenio", "Convenio aceptado", "Convenio rechazado", "Rechazada"]) {
    setDatabaseHandler(responderConvenio({ estado }));
    const response = await request("/api/reserva/88/convenio/propuesta", {
      method: "PUT",
      token: tokenFor({ rol: "departamental", departamental_id: 7 }),
      body: bodyPropuesta,
    });
    assert.equal(response.status, 409, estado);
    assert.equal(response.body.codigo, "CONVENIO_NO_COTIZABLE", estado);
    assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva_convenio_propuesta/i.test(sql)), false);
  }
});

test("una solicitud no permite reemplazar una cotizacion ya registrada", async () => {
  setDatabaseHandler(responderConvenio({
    propuesta: { id: 9, respuesta: "RECHAZADA", fecha_propuesta: "2099-01-01" },
  }));
  const response = await request("/api/reserva/88/convenio/propuesta", {
    method: "PUT",
    token: tokenFor({ rol: "departamental", departamental_id: 7 }),
    body: bodyPropuesta,
  });

  assert.equal(response.status, 409);
  assert.equal(response.body.codigo, "CONVENIO_PROPUESTA_EXISTENTE");
  assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva_convenio_propuesta/i.test(sql)), false);
});

test("las altas administrativas regulares y de convenio exigen usuario_id", async () => {
  setDatabaseHandler(async (sql) => {
    throw new Error(`No debio consultar la base: ${sql}`);
  });

  for (const rol of ["admin", "departamental"]) {
    for (const alta of [
      { endpoint: "/api/reserva", body: bodyEdicion() },
      { endpoint: "/api/convenios-hoteleros/3/reservas", body: bodyConvenio() },
    ]) {
      const response = await request(alta.endpoint, {
        method: "POST",
        token: tokenFor({ rol, departamental_id: rol === "departamental" ? 7 : null }),
        body: alta.body,
      });
      assert.equal(response.status, 400, `${rol} ${alta.endpoint}`);
      assert.equal(response.body.codigo, "TITULAR_REQUERIDO", `${rol} ${alta.endpoint}`);
    }
  }
});

test("las altas administrativas rechazan titulares no afiliados o deshabilitados", async () => {
  for (const titular of [
    { id: 200, habilitado: "Y", rol: "departamental", departamental_id: 7 },
    { id: 200, habilitado: "N", rol: "afiliado", departamental_id: 7 },
  ]) {
    setDatabaseHandler(async (sql) => {
      if (/SELECT u\.id, u\.nombre/i.test(sql)) return [[titular]];
      throw new Error(`Consulta inesperada: ${sql}`);
    });
    const response = await request("/api/reserva", {
      method: "POST",
      token: tokenFor({ rol: "admin" }),
      body: bodyEdicion({ usuario_id: 200 }),
    });
    assert.equal(response.status, 422, titular);
    assert.equal(response.body.codigo, "TITULAR_NO_AFILIADO", titular);
  }
});

test("una departamental no puede cargar para un afiliado de otra jurisdiccion", async () => {
  setDatabaseHandler(async (sql) => {
    if (/SELECT u\.id, u\.nombre/i.test(sql)) {
      return [[{
        id: 200,
        habilitado: "Y",
        rol: "afiliado",
        departamental_id: 8,
        modulo_turismo: 1,
      }]];
    }
    if (/SELECT departamental_id FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{ departamental_id: 7 }]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const response = await request("/api/reserva", {
    method: "POST",
    token: tokenFor({ rol: "departamental", departamental_id: 7 }),
    body: bodyEdicion({ usuario_id: 200 }),
  });

  assert.equal(response.status, 403);
  assert.equal(response.body.codigo, "TITULAR_OTRA_DEPARTAMENTAL");
  assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva/i.test(sql)), false);
});

function responderTitularParaAlta(overrides = {}) {
  const titular = {
    id: 200,
    nombre: "Ana",
    apellido: "Afiliada",
    usuario_familiar_id: null,
    departamental_id: 7,
    habilitado: "Y",
    rol: "afiliado",
    modulo_turismo: 1,
    modulo_coseguro: 1,
    cbu: "2850590940090418135201",
    ...overrides,
  };
  return async (sql) => {
    if (/SELECT u\.id, u\.nombre[\s\S]+FOR UPDATE/i.test(sql)) return [[titular]];
    throw new Error(`No debio avanzar despues de validar el titular: ${sql}`);
  };
}

const altasTurismo = [
  {
    nombre: "regular",
    endpoint: "/api/reserva",
    body: (overrides) => bodyEdicion({ usuario_id: 200, ...overrides }),
  },
  {
    nombre: "convenio",
    endpoint: "/api/convenios-hoteleros/3/reservas",
    body: (overrides) => bodyConvenio({ usuario_id: 200, ...overrides }),
  },
];

test("ningún alta ni hold inicia hospedaje sin CBU y no se exponen datos bancarios", async () => {
  for (const endpoint of ["/api/reserva", "/api/convenios-hoteleros/3/reservas", "/api/turismo/reserva-holds"] ) {
    setDatabaseHandler(responderTitularParaAlta({ cbu: "   " }));
    const response = await request(endpoint, {
      method: "POST", token: tokenFor({ rol: "admin" }),
      body: { ...bodyEdicion({ usuario_id: 200 }), ...bodyConvenio({ usuario_id: 200 }) },
    });
    assert.equal(response.status, 422, endpoint);
    assert.equal(response.body.codigo, "CBU_REQUERIDO", endpoint);
    assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva|INSERT INTO turismo_reserva_hold/.test(sql)), false);
  }
  // El staff también sabe si la persona entró alguna vez a Mi AJB (para «Se la envío…»).
  const titularValido = responderTitularParaAlta({ cbu: "2850590940090418135201" });
  for (const ingreso of [0, 1]) {
    setDatabaseHandler(async (sql, params) => {
      if (/primer_ingreso IS NOT NULL OR ultimo_ingreso IS NOT NULL/.test(sql)) {
        assert.deepEqual(params, [200]);
        return [[{ ingreso }]];
      }
      return titularValido(sql, params);
    });
    const elegibilidad = await request("/api/turismo/reserva-elegibilidad?usuario_id=200", { token: tokenFor({ rol: "admin" }) });
    assert.equal(elegibilidad.status, 200);
    assert.equal(elegibilidad.body.cbu_completo, true);
    assert.equal(elegibilidad.body.puede_reservar, true);
    assert.equal(elegibilidad.body.ingreso_mi_ajb, ingreso === 1);
    assert.equal(JSON.stringify(elegibilidad.body).includes("2850590940090418135201"), false);
  }
});

// «Una sola reserva Iniciada a la vez»: la elegibilidad del afiliado la consulta antes
// de abrir el formulario. Responde las consultas de ese chequeo (sin reservas o con una).
function responderChequeoIniciada(sql, params, { iniciada = null } = {}) {
  if (/SELECT id FROM usuario WHERE id = \? FOR UPDATE/.test(sql)) return [[{ id: params[0] }]];
  if (/SELECT id, nombre FROM estado_reserva WHERE nombre IN/.test(sql)) return [[{ id: 1, nombre: "Iniciada" }, { id: 4, nombre: "Rechazada" }]];
  if (/SELECT id FROM estado_reserva WHERE nombre = \? LIMIT 1/.test(sql)) return [[{ id: 15 }]];
  // Antes que la de firmas: el inicio del plazo tiene una subconsulta a reserva_firma_afiliado.
  if (/AS vencida\s+FROM reserva r/.test(sql)) return [iniciada ? [{ ...iniciada, vencida: 0 }] : []];
  if (/SELECT f\.reserva_id, f\.estado_destino/.test(sql)) return [[]];
  if (/SELECT \? AS estado,/.test(sql)) return [[{ estado: "Iniciada", servicio: "Miramar Cabañas", recurso: "Cabaña 2" }]];
  return undefined;
}

test("elegibilidad familiar usa su titular y descarta un usuario_id manipulado", async () => {
  setDatabaseHandler(async (sql, params) => {
    if (/SELECT u.id, u.nombre/.test(sql)) return [[params[0] === 100
      ? { id: 100, rol: "invitado", habilitado: "Y", es_familiar: "S", parentesco_id: 3, usuario_familiar_id: 200 }
      : { id: 200, rol: "afiliado", habilitado: "Y", modulo_turismo: 1, cbu: "123", usuario_familiar_id: null }]];
    const chequeo = responderChequeoIniciada(sql, params);
    if (chequeo) return chequeo;
    throw new Error(`Consulta no prevista: ${sql}`);
  });
  const response = await request("/api/turismo/reserva-elegibilidad?usuario_id=999", {
    token: tokenFor({ id: 100, rol: "afiliado" }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.requiere_aprobacion_titular, true);
  assert.equal(response.body.titular_usuario_id, 200);
  assert.equal("ingreso_mi_ajb" in response.body, false);
  assert.equal(response.body.reserva_iniciada, null);
  assert.equal(databaseCalls.some(({ params }) => params.includes(999)), false);
});

test("elegibilidad del afiliado avisa antes de empezar que ya tiene una reserva Iniciada", async () => {
  const iniciada = { id: 61, usuario_id: 200, estado_reserva_id: 1, modalidad: "FECHA_LIBRE", fecha_inicio: "2026-12-10", fecha_fin: "2026-12-14" };
  setDatabaseHandler(async (sql, params) => {
    if (/SELECT u.id, u.nombre/.test(sql)) return [[{ id: 200, rol: "afiliado", habilitado: "Y", modulo_turismo: 1, cbu: "2850590940090418135201", usuario_familiar_id: null }]];
    const chequeo = responderChequeoIniciada(sql, params, { iniciada });
    if (chequeo) return chequeo;
    throw new Error(`Consulta no prevista: ${sql}`);
  });
  const response = await request("/api/turismo/reserva-elegibilidad", { token: tokenFor({ id: 200, rol: "afiliado" }) });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.reserva_iniciada, {
    id: 61, estado: "Iniciada", servicio: "Miramar Cabañas", recurso: "Cabaña 2",
    fecha_inicio: "2026-12-10", fecha_fin: "2026-12-14", espera_firma: false,
  });
});

test("la aprobación del titular exige autenticación, titular asociado y excluye al staff", async () => {
  setDatabaseHandler(async (sql) => {
    if (/SELECT solicitante_usuario_id/.test(sql)) return [[]];
    throw new Error(`No debe acceder a la reserva ajena: ${sql}`);
  });
  const sinSesion = await request("/api/reserva/77/aprobacion-titular", { method: "PUT", body: { accion: "APROBAR" } });
  assert.equal(sinSesion.status, 401);
  for (const rol of ["admin", "departamental", "afiliado"]) {
    const response = await request("/api/reserva/77/aprobacion-titular", {
      method: "PUT", token: tokenFor({ id: 999, rol }), body: { accion: "APROBAR" },
    });
    assert.equal(response.status, 403, rol);
  }
  assert.equal(databaseCalls.some(({ sql }) => /UPDATE reserva/.test(sql)), false);
});

test("staff no puede crear turismo regular ni convenio para un titular con Turismo apagado", async () => {
  for (const alta of altasTurismo) {
    setDatabaseHandler(responderTitularParaAlta({ modulo_turismo: 0 }));
    const response = await request(alta.endpoint, {
      method: "POST",
      token: tokenFor({ rol: "admin" }),
      body: alta.body({}),
    });

    assert.equal(response.status, 403, alta.nombre);
    assert.equal(response.body.codigo, "MODULO_TURISMO_DESHABILITADO", alta.nombre);
    assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva/i.test(sql)), false, alta.nombre);
    assert.equal(databaseCalls.some(({ sql }) => /FROM convenio_hotel/i.test(sql)), false, alta.nombre);
  }
});

test("un convenio no admite reservas si su servicio no es visible para la departamental del titular", async () => {
  setDatabaseHandler(async (sql) => {
    if (/SELECT u\.id, u\.nombre[\s\S]+FOR UPDATE/i.test(sql)) {
      return [[{
        id: 100,
        nombre: "Ana",
        apellido: "Afiliada",
        usuario_familiar_id: null,
        departamental_id: 7,
        habilitado: "Y",
        modulo_turismo: 1,
        modulo_coseguro: 1,
    cbu: "2850590940090418135201",
        rol: "afiliado",
      }]];
    }
    if (/SELECT id, nombre, servicio_id FROM convenio_hotel/i.test(sql)) {
      return [[{ id: 3, nombre: "Hotel oculto", servicio_id: 44 }]];
    }
    if (/SELECT s\.id, s\.tipo_servicio_id[\s\S]+FROM servicio s/i.test(sql)) return [[]];
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  const response = await request("/api/convenios-hoteleros/3/reservas", {
    method: "POST",
    token: tokenFor({ id: 100, rol: "afiliado", departamental_id: 7 }),
    body: bodyConvenio(),
  });

  assert.equal(response.status, 404);
  assert.equal(response.body, "Convenio hotelero no disponible");
  assert.equal(transactionCalls.includes("rollback"), true);
  assert.equal(transactionCalls.includes("commit"), false);
  assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva/i.test(sql)), false);
});

function configuracionServicioVisible(overrides = {}) {
  return {
    id: 1,
    tipo_servicio_id: 1,
    propietario_departamental_id: 7,
    modelo_tarifa: "TEMPORADAS",
    unidad_cobro: "POR_PERSONA_NOCHE",
    permite_acompanantes: 1,
    max_personas_reserva: 6,
    recurso_cupo_maximo: null,
    tipo_codigo: "ALOJAMIENTO_RECURSO",
    ...overrides,
  };
}

test("SOLO_TITULAR y la capacidad se validan antes de insertar reservas regulares o de convenio", async () => {
  const escenarios = [
    {
      nombre: "precio unico con otra persona",
      endpoint: "/api/reserva",
      body: bodyEdicion({ usuario_id: 200, personas: [{ id: 201 }] }),
      configuracion: configuracionServicioVisible({
        modelo_tarifa: "PRECIO_UNICO",
        unidad_cobro: "POR_ESTADIA",
        permite_acompanantes: 0,
        max_personas_reserva: 1,
      }),
    },
    {
      nombre: "capacidad general excedida",
      endpoint: "/api/reserva",
      body: bodyEdicion({
        usuario_id: 200,
        personas: [{ id: 200 }, { id: 201 }, { id: 202 }],
      }),
      configuracion: configuracionServicioVisible({ max_personas_reserva: 2 }),
    },
    {
      nombre: "convenio precio unico con grupo",
      endpoint: "/api/convenios-hoteleros/3/reservas",
      body: bodyConvenio({
        usuario_id: 200,
        personas: [{ id: 200 }, { id: 201 }],
      }),
      configuracion: configuracionServicioVisible({
        id: 44,
        modelo_tarifa: "PRECIO_UNICO",
        unidad_cobro: "POR_ESTADIA",
        permite_acompanantes: 0,
        max_personas_reserva: 1,
        tipo_codigo: "CONVENIO_HOTELERO",
      }),
    },
  ];

  for (const escenario of escenarios) {
    setDatabaseHandler(async (sql) => {
      if (/SELECT u\.id, u\.nombre[\s\S]+FOR UPDATE/i.test(sql)) {
        return [[{
          id: 200,
          nombre: "Ana",
          apellido: "Afiliada",
          documento: "12345678",
          usuario_familiar_id: null,
          departamental_id: 7,
          habilitado: "Y",
          modulo_turismo: 1,
          modulo_coseguro: 1,
    cbu: "2850590940090418135201",
          rol: "afiliado",
        }]];
      }
      if (/SELECT id, nombre, servicio_id FROM convenio_hotel/i.test(sql)) {
        return [[{ id: 3, nombre: "Hotel", servicio_id: 44 }]];
      }
      if (/SELECT s\.id, s\.tipo_servicio_id[\s\S]+FROM servicio s/i.test(sql)) {
        return [[escenario.configuracion]];
      }
      throw new Error(`Consulta inesperada en ${escenario.nombre}: ${sql}`);
    });

    const response = await request(escenario.endpoint, {
      method: "POST",
      token: tokenFor({ rol: "admin" }),
      body: escenario.body,
    });

    assert.equal(response.status, 422, escenario.nombre);
    assert.equal(response.body.codigo, "CAPACIDAD_SERVICIO_EXCEDIDA", escenario.nombre);
    assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva/i.test(sql)), false, escenario.nombre);
    assert.equal(transactionCalls.includes("rollback"), true, escenario.nombre);
  }
});

function responderCotizacionTarifa({ configuracion = null } = {}) {
  return async (sql) => {
    if (/SELECT u\.id, u\.habilitado, r\.nombre AS rol/i.test(sql)) {
      return [[{ id: 100, habilitado: "Y", rol: "afiliado" }]];
    }
    if (/SELECT id, usuario_familiar_id, departamental_id FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{ id: 100, usuario_familiar_id: null, departamental_id: 7 }]];
    }
    if (/SELECT id, documento, nombre, apellido, fecha_nacimiento, tipo_persona_id,[\s\S]+FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{
        id: 100,
        documento: "12345678",
        nombre: "Ana",
        apellido: "Afiliada",
        fecha_nacimiento: "1985-06-15",
        tipo_persona_id: 1,
        parentesco_id: 1,
        telefono: null,
        email: null,
      }]];
    }
    if (/SELECT id, documento, departamental_id FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{ id: 100, documento: "12345678", departamental_id: 7 }]];
    }
    if (/SELECT s\.id, s\.tipo_servicio_id[\s\S]+FROM servicio s/i.test(sql)) {
      return [configuracion ? [configuracion] : []];
    }
    if (/SELECT id FROM recurso\s+WHERE id = \? AND servicio_id = \?/i.test(sql)) {
      return [[{ id: 2 }]];
    }
    if (/SELECT r\.id, r\.servicio_id, s\.modelo_tarifa[\s\S]+FROM recurso r/i.test(sql)) {
      return [[{
        id: 2,
        servicio_id: 1,
        modelo_tarifa: configuracion.modelo_tarifa,
        unidad_cobro: configuracion.unidad_cobro,
        propietario_departamental_id: 7,
        permite_acompanantes: configuracion.permite_acompanantes,
        anticipacion_minima_dias: 0,
      }]];
    }
    if (/FROM turismo_tarifa_regla tr[\s\S]+LEFT JOIN tarifa t/i.test(sql)) {
      return [[{
        id: 90,
        servicio_id: 1,
        recurso_id: 2,
        audiencia_departamental: "PROPIA",
        fecha_inicio: "2099-01-01",
        fecha_fin: "2099-12-31",
        precio: 1000,
        porcentaje_descuento: 0,
        tarifa_id: 91,
      }]];
    }
    throw new Error(`Consulta inesperada en cotizacion: ${sql}`);
  };
}

test("tarifa/fechas corta el beneficio por desafiliación del titular aunque consulte su grupo", async () => {
  for (const familiar of [false, true]) {
    setDatabaseHandler(async sql => {
      if (/SELECT u\.id, u\.habilitado, r\.nombre AS rol/i.test(sql)) {
        assert.match(sql, /desafiliacion_en_proceso/);
        return [[{ id: 100, habilitado: "Y", rol: "afiliado", usuario_familiar_id: familiar ? 200 : null,
          parentesco_id: familiar ? 2 : 1, es_familiar: familiar ? "S" : "N", desafiliacion_en_proceso: familiar ? 0 : 1 }]];
      }
      if (/FROM usuario u INNER JOIN rol r/i.test(sql)) {
        return [[{ id: 200, habilitado: "Y", rol: "afiliado", modulo_turismo: 1, desafiliacion_en_proceso: 1 }]];
      }
      throw new Error("La consulta debe finalizar antes de calcular precios");
    });
    const r = await request("/api/reserva/tarifa/fechas", {
      method: "POST", token: tokenFor({ id: 100, rol: "afiliado", departamental_id: 7 }),
      body: { fecha_inicio: "2099-01-10", fecha_fin: "2099-01-13", servicio_id: 1, recurso_id: 2,
        personas: [{ id: 100, dni: "12345678" }] },
    });
    assert.equal(r.status, 403);
  }
});

test("tarifa/fechas aplica visibilidad del titular y exige regimen solo en TEMPORADAS", async () => {
  const body = {
    fecha_inicio: "2099-01-10",
    fecha_fin: "2099-01-13",
    servicio_id: 1,
    recurso_id: 2,
    personas: [{ id: 100, dni: "12345678" }],
  };

  setDatabaseHandler(responderCotizacionTarifa());
  const oculta = await request("/api/reserva/tarifa/fechas", {
    method: "POST",
    token: tokenFor({ id: 100, rol: "afiliado", departamental_id: 7 }),
    body,
  });
  assert.equal(oculta.status, 404);
  assert.equal(databaseCalls.some(({ sql }) => /FROM turismo_tarifa_regla tr[\s\S]+LEFT JOIN tarifa t/i.test(sql)), false);

  setDatabaseHandler(responderCotizacionTarifa({
    configuracion: configuracionServicioVisible({
      modelo_tarifa: "PRECIO_UNICO",
      unidad_cobro: "POR_ESTADIA",
      permite_acompanantes: 0,
      max_personas_reserva: 1,
    }),
  }));
  const precioUnico = await request("/api/reserva/tarifa/fechas", {
    method: "POST",
    token: tokenFor({ id: 100, rol: "afiliado", departamental_id: 7 }),
    body,
  });
  assert.equal(precioUnico.status, 200);
  assert.equal(databaseCalls.some(({ sql }) => /FROM turismo_tarifa_regla tr[\s\S]+LEFT JOIN tarifa t/i.test(sql)), true);

  setDatabaseHandler(responderCotizacionTarifa({
    configuracion: configuracionServicioVisible(),
  }));
  const temporadas = await request("/api/reserva/tarifa/fechas", {
    method: "POST",
    token: tokenFor({ id: 100, rol: "afiliado", departamental_id: 7 }),
    body,
  });
  assert.equal(temporadas.status, 400);
  assert.equal(databaseCalls.some(({ sql }) => /FROM turismo_tarifa_regla tr[\s\S]+LEFT JOIN tarifa t/i.test(sql)), false);
});

test("por_salud exige Coseguro activo en el titular para turismo regular y convenio", async () => {
  const salud = {
    por_salud: true,
    salud_motivo: "Tratamiento medico",
  };
  for (const alta of altasTurismo) {
    setDatabaseHandler(responderTitularParaAlta({ modulo_coseguro: 0 }));
    const response = await request(alta.endpoint, {
      method: "POST",
      token: tokenFor({ rol: "admin", modulo_coseguro: 1 }),
      body: alta.body(salud),
    });

    assert.equal(response.status, 403, alta.nombre);
    assert.equal(response.body.codigo, "MODULO_COSEGURO_DESHABILITADO", alta.nombre);
    assert.equal(databaseCalls.some(({ sql }) => /INSERT INTO reserva/i.test(sql)), false, alta.nombre);
  }
});

test("departamental solo Turismo no puede crear por_salud regular ni convenio", async () => {
  setDatabaseHandler(async (sql) => {
    throw new Error(`No debió consultar datos ni subir archivos: ${sql}`);
  });

  const salud = {
    por_salud: true,
    salud_motivo: "Tratamiento medico",
    usuario_id: 200,
  };
  for (const alta of altasTurismo) {
    const response = await request(alta.endpoint, {
      method: "POST",
      token: tokenFor({
        id: 100,
        rol: "departamental",
        departamental_id: 7,
        area_turismo: 1,
        area_coseguro: 0,
      }),
      body: alta.body(salud),
    });

    assert.equal(response.status, 403, alta.nombre);
    assert.equal(response.body.codigo, "AREA_COSEGURO_REQUERIDA", alta.nombre);
    assert.equal(
      databaseCalls.some(({ sql }) => /INSERT INTO reserva|FROM convenio_hotel|SELECT u\.id, u\.nombre/i.test(sql)),
      false,
      alta.nombre
    );
  }
});

test("el afiliado directo tambien usa sus flags canonicos bloqueados para por_salud", async () => {
  setDatabaseHandler(responderTitularParaAlta({ id: 100, modulo_coseguro: 0 }));
  const response = await request("/api/reserva", {
    method: "POST",
    token: tokenFor({ id: 100, rol: "afiliado", modulo_turismo: 1, modulo_coseguro: 1 }),
    body: bodyEdicion({
      por_salud: true,
      salud_motivo: "Tratamiento medico",
    }),
  });

  assert.equal(response.status, 403);
  assert.equal(response.body.codigo, "MODULO_COSEGURO_DESHABILITADO");
  assert.ok(databaseCalls.some(({ sql }) => /SELECT u\.id, u\.nombre[\s\S]+FOR UPDATE/i.test(sql)));
});

test("recursos y adicionales no exponen datos si Turismo esta deshabilitado", async () => {
  setDatabaseHandler(async (sql) => {
    throw new Error(`No debio consultar datos de Turismo: ${sql}`);
  });

  for (const endpoint of ["/api/recursos", "/api/adicionales"]) {
    const response = await request(endpoint, {
      token: tokenFor({
        id: 100,
        rol: "afiliado",
        modulo_turismo: 0,
      }),
    });

    assert.equal(response.status, 401, endpoint);
    assert.equal(response.body, "No autorizado", endpoint);
    assert.equal(
      databaseCalls.some(({ sql }) => /FROM (?:recurso|adicional)/i.test(sql)),
      false,
      endpoint
    );
  }
});

test("recursos y adicionales siguen accesibles con Turismo habilitado", async () => {
  setDatabaseHandler(async (sql) => {
    if (/FROM recurso/i.test(sql)) return [[{ id: 1, nombre: "Departamento" }]];
    if (/FROM adicional/i.test(sql)) return [[{ id: 2, nombre: "Desayuno" }]];
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  for (const endpoint of ["/api/recursos", "/api/adicionales"]) {
    const response = await request(endpoint, {
      token: tokenFor({
        id: 100,
        rol: "afiliado",
        modulo_turismo: 1,
      }),
    });

    assert.equal(response.status, 200, endpoint);
    assert.equal(Array.isArray(response.body), true, endpoint);
  }
});

test("el alta departamental revierte Iniciada y Verificada si falla el segundo hito de historial", async () => {
  let insercionesHistorial = 0;
  setDatabaseHandler(async (sql) => {
    if (/SELECT p\.\* FROM politica_cancelacion p/.test(sql)) return [[{
      id: 1, version: 1, titulo: "Cancelación", reglas_json: [{ dias_desde: 0, dias_hasta: null, porcentaje_reintegro: 100 }],
    }]];
    if (/INSERT INTO reserva_politica_cancelacion/.test(sql)) return [{ affectedRows: 1 }];
    if (/SELECT u\.id, u\.nombre[\s\S]+FOR UPDATE/i.test(sql)) {
      return [[{
        id: 200,
        nombre: "Ana",
        apellido: "Afiliada",
        usuario_familiar_id: null,
        departamental_id: 7,
        habilitado: "Y",
        modulo_turismo: 1,
        modulo_coseguro: 1,
    cbu: "2850590940090418135201",
        rol: "afiliado",
      }]];
    }
    if (/SELECT departamental_id FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{ departamental_id: 7 }]];
    }
    if (/SELECT s\.id, s\.tipo_servicio_id[\s\S]+FROM servicio s/i.test(sql)) {
      return [[{
        id: 1,
        tipo_servicio_id: 1,
        propietario_departamental_id: null,
        modelo_tarifa: "TEMPORADAS",
        unidad_cobro: "POR_PERSONA_NOCHE",
        permite_acompanantes: 1,
        max_personas_reserva: 6,
        tipo_codigo: "ALOJAMIENTO_RECURSO",
      }]];
    }
    if (/SELECT s\.id AS servicio_id, s\.modelo_tarifa[\s\S]+FROM servicio s/i.test(sql)) {
      return [[{
        servicio_id: 1,
        modelo_tarifa: "TEMPORADAS",
        permite_acompanantes: 1,
        max_personas_reserva: 6,
        anticipacion_minima_dias: 0,
        tipo_codigo: "ALOJAMIENTO_RECURSO",
        recurso_id: 2,
        cupo_maximo: null,
        es_recurso_principal: 0,
      }]];
    }
    if (/SELECT r\.id, r\.servicio_id, s\.modelo_tarifa[\s\S]+FROM recurso r/i.test(sql)) {
      return [[{
        id: 2,
        servicio_id: 1,
        modelo_tarifa: "TEMPORADAS",
        unidad_cobro: "POR_PERSONA_NOCHE",
        propietario_departamental_id: null,
        permite_acompanantes: 1,
        anticipacion_minima_dias: 0,
      }]];
    }
    if (/^\s*UPDATE bloque_fecha/i.test(sql)) return [{ affectedRows: 0 }];
    if (/FROM bloque_fecha_recurso bfr[\s\S]+bf\.estado = 'ACTIVO'/i.test(sql)) return [[]];
    if (/SELECT id FROM recurso WHERE id = \? AND servicio_id = \? FOR UPDATE/i.test(sql)) {
      return [[{ id: 2 }]];
    }
    if (/FROM turismo_reserva_hold/i.test(sql)) return [[]];
    if (/SELECT r\.id[\s\S]+FROM reserva r[\s\S]+FOR UPDATE/i.test(sql)) return [[]];
    if (/SELECT id, usuario_familiar_id, departamental_id FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{ id: 200, usuario_familiar_id: null, departamental_id: 7 }]];
    }
    if (/SELECT id, documento, nombre, apellido, fecha_nacimiento, tipo_persona_id,[\s\S]+FROM usuario WHERE id = \?/i.test(sql)) {
      return [[{
        id: 200,
        documento: "12345678",
        nombre: "Ana",
        apellido: "Afiliada",
        fecha_nacimiento: "1985-06-15",
        tipo_persona_id: 1,
        parentesco_id: null,
        telefono: null,
        email: null,
      }]];
    }
    if (/FROM turismo_tarifa_regla tr[\s\S]+LEFT JOIN tarifa t/i.test(sql)) return [[]];
    if (/FROM tarifa[\s\S]+WHERE recurso_id = \?/i.test(sql)) {
      return [[{
        id: 31,
        precio: 1000,
        fecha_inicio: "2090-01-01",
        fecha_fin: "2099-12-31",
        usa_porcentaje: 0,
        porcentaje_descuento: 0,
      }]];
    }
    if (/INSERT INTO reserva \(/i.test(sql)) return [{ insertId: 501 }];
    if (/INSERT INTO historial_reserva/i.test(sql)) {
      insercionesHistorial += 1;
      if (insercionesHistorial === 2) throw new Error("historial no disponible");
      return [{ insertId: 601 }];
    }
    if (/SELECT id FROM estado_reserva WHERE nombre = \?/i.test(sql)) return [[{ id: 2 }]];
    if (/UPDATE reserva SET estado_reserva_id = \?/i.test(sql)) return [{ affectedRows: 1 }];
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  // La carga del staff dice quién firma; la firma va a S3 (simulado).
  const { S3Client } = require("@aws-sdk/client-s3");
  const enviarOriginal = S3Client.prototype.send;
  const comandosS3 = [];
  S3Client.prototype.send = async (comando) => {
    comandosS3.push([comando.constructor.name, comando.input?.Key]);
    return {};
  };
  let response;
  try {
    response = await request("/api/reserva", {
      method: "POST",
      token: tokenFor({ id: 100, rol: "departamental", departamental_id: 7 }),
      body: bodyEdicion({
        usuario_id: 200,
        politica_cancelacion_aceptada: true, politica_cancelacion_id: 1, politica_cancelacion_version: 1,
        politica_cancelacion_canal: "PRESENCIAL", firma_por: "AFILIADO",
        firma: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64")}`,
        personas: [{ id: 200, dni: "12345678" }],
      }),
    });
  } finally {
    S3Client.prototype.send = enviarOriginal;
  }

  // La firma se subió dentro de la transacción revertida: no quedó en ninguna reserva y se borra.
  assert.deepEqual(comandosS3.map(([comando]) => comando), ["PutObjectCommand", "DeleteObjectCommand"]);
  assert.match(comandosS3[0][1], /^firma_\d+_[a-z0-9]+\.png$/);
  assert.equal(comandosS3[1][1], comandosS3[0][1]);
  assert.equal(response.status, 500);
  assert.equal(response.body, "Error al procesar la reserva");
  assert.equal(insercionesHistorial, 2);
  assert.equal(transactionCalls.includes("rollback"), true);
  assert.equal(transactionCalls.includes("commit"), false);
  assert.equal(
    databaseCalls.some(({ sql }) => /UPDATE reserva SET estado_reserva_id = \?/i.test(sql)),
    true
  );
});

function responderResumenConSaludOculta(propietarioId, tieneAprobacionTitular = false, cancelacion = null) {
  return async (sql) => {
    if (/r\.numero_parcela[\s\S]+FROM reserva r[\s\S]+WHERE r\.id = \?/i.test(sql)) {
      return [[{
        id: 77,
        usuario_id: propietarioId,
        tiene_aprobacion_titular: tieneAprobacionTitular ? 1 : 0,
        es_por_salud: cancelacion ? 0 : 1,
        modalidad: "FECHA_LIBRE",
        estado: cancelacion ? "Cancelada" : "Iniciada",
        firma_archivo: null,
        convenio_hotel_id: null,
        fecha_creacion: "2099-01-01 10:00:00",
        fecha_inicio: "2099-01-10",
        fecha_fin: "2099-01-13",
      }]];
    }
    if (/SELECT id, departamental_id FROM usuario WHERE id IN/i.test(sql)) {
      return [[
        { id: 100, departamental_id: 7 },
        ...(propietarioId === 100 ? [] : [{ id: propietarioId, departamental_id: 7 }]),
      ]];
    }
    if (/FROM reserva_familiar rf/i.test(sql)) return [[]];
    if (/FROM reserva_adicional\s+WHERE reserva_id/i.test(sql)) return [[]];
    if (/FROM reserva_observacion o/i.test(sql)) return [[]];
    if (/FROM reserva_cancelacion_politica/i.test(sql)) return [cancelacion ? [cancelacion] : []];
    // Cupones / tipos de viaje aplicados a la reserva (módulo Descuentos)
    if (/FROM reserva_descuento rd/i.test(sql)) return [[]];
    // Condiciones de cancelación: la cargó la persona afiliada, sin
    // aceptación registrada ni solicitud de firma ni constancia en papel; la
    // política es la histórica del servicio.
    if (/SELECT r\.creado_por_usuario_id/i.test(sql)) return [[{ creado_por_usuario_id: null }]];
    if (/FROM reserva_politica_cancelacion rpc/i.test(sql)) return [[]];
    if (/FROM reserva_firma_afiliado f/i.test(sql)) return [[]];
    if (/FROM reserva_politica_cancelacion_historica/i.test(sql)) return [[]];
    if (/FROM politica_cancelacion p/i.test(sql)) {
      return [[{ id: 1, version: 1, titulo: "Inicial", servicio_id: 1, creada_por: 1, motivo: "interno",
        reglas_json: [{ dias_desde: 0, dias_hasta: null, porcentaje_reintegro: 50 }] }]];
    }
    if (/FROM reserva_constancia_archivo a/i.test(sql)) return [[]];
    if (/\b(?:FROM|JOIN)\s+reserva_salud(?:_archivo)?\b/i.test(sql)) {
      throw new Error(`No debió consultar datos médicos: ${sql}`);
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  };
}

test("el resumen oculta la acción de edición cuando el titular ya aprobó el contenido", async () => {
  setDatabaseHandler(responderResumenConSaludOculta(100, true));
  const response = await request("/api/reserva/77/resumen", {
    token: tokenFor({ id: 100, rol: "afiliado", modulo_coseguro: 0 }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.puede_editar, false);
  assert.equal(response.body.puede_cancelar, true);
  // La persona afiliada dueña ve las condiciones, sin el botón del staff.
  assert.equal(response.body.es_propietario, true);
  assert.equal(response.body.puede_cancelar_a_pedido, false);
  assert.equal(response.body.condiciones_cancelacion.origen, "HISTORICA_RESERVA_ANTERIOR");
  assert.equal(response.body.condiciones_cancelacion.politica.motivo, undefined);
});

test("detalle de reserva cancelada muestra cálculo histórico al dueño y al personal autorizado", async () => {
  const cancelacion = { cancelada_en: "2020-01-01 12:00:00", fecha_calculo_civil: "2020-01-01", fecha_checkin_civil: "2020-01-08",
    dias_previos: 7, porcentaje_reintegro: "50.00", monto_base: "1000.01", monto_reintegro: "500.01", tipo_base: "TOTAL_RESERVA",
    snapshot_json: { politica: { id: 1, version: 1, titulo: "Inicial", reglas: [{ dias_desde: 0, dias_hasta: null, porcentaje_reintegro: 50 }], motivo: "interno", creada_por: 1 }, origen_politica: "ACEPTADA" } };
  for (const claims of [{ id: 100, rol: "afiliado", modulo_coseguro: 0 }, { id: 100, rol: "admin", area_coseguro: 0 },
    { id: 100, rol: "departamental", departamental_id: 7, area_turismo: 1, area_coseguro: 0 }]) {
    setDatabaseHandler(responderResumenConSaludOculta(100, false, cancelacion));
    const response = await request("/api/reserva/77/resumen", { token: tokenFor(claims) });
    assert.equal(response.status, 200, claims.rol);
    assert.equal(response.body.cancelacion.fecha_calculo, "2020-01-01");
    assert.equal(response.body.cancelacion.dias_previos, 7);
    assert.equal(response.body.cancelacion.monto_reintegro, 500.01);
    assert.equal(response.body.cancelacion.politica.creada_por, undefined);
    assert.equal(response.body.puede_cancelar, false);
    assert.ok(!databaseCalls.some(({ sql }) => /FROM politica_cancelacion p/.test(sql)));
    // Las condiciones de una reserva cancelada salen de la política que se aplicó al cancelar.
    assert.equal(response.body.condiciones_cancelacion.politica.version, 1);
    assert.equal(response.body.condiciones_cancelacion.tramos.some((tramo) => tramo.es_hoy), false);
    assert.equal(response.body.puede_cancelar_a_pedido, false, claims.rol);
  }
});

test("el resumen oculta salud a afiliado sin Coseguro y departamental solo Turismo", async () => {
  const casos = [
    {
      nombre: "afiliado sin Coseguro",
      propietarioId: 100,
      claims: {
        id: 100,
        rol: "afiliado",
        modulo_turismo: 1,
        modulo_coseguro: 0,
      },
    },
    {
      nombre: "departamental solo Turismo",
      propietarioId: 200,
      claims: {
        id: 100,
        rol: "departamental",
        departamental_id: 7,
        area_turismo: 1,
        area_coseguro: 0,
      },
    },
  ];

  for (const caso of casos) {
    setDatabaseHandler(responderResumenConSaludOculta(caso.propietarioId));
    const response = await request("/api/reserva/77/resumen", {
      token: tokenFor(caso.claims),
    });

    assert.equal(response.status, 200, caso.nombre);
    assert.equal(response.body.es_por_salud, false, caso.nombre);
    assert.equal(response.body.salud, null, caso.nombre);
    assert.equal(
      databaseCalls.some(({ sql }) => /\b(?:FROM|JOIN)\s+reserva_salud(?:_archivo)?\b/i.test(sql)),
      false,
      caso.nombre
    );
  }
});

test("Mis gestiones no proyecta ni une datos de salud con Coseguro apagado", async () => {
  setDatabaseHandler(async (sql) => {
    if (/WITH gestiones AS \(/i.test(sql)) {
      assert.doesNotMatch(sql, /r\.es_por_salud|rs\.estado|JOIN reserva_salud/i);
      assert.match(sql, /0 AS es_por_salud/);
      assert.match(sql, /NULL AS salud_estado/);
      return [[{
        total_turismo: 1,
        id: 77,
        tipo: "turismo",
        codigo: "T-77",
        estado_id: 1,
        estado: "Iniciada",
        es_por_salud: 0,
        salud_estado: null,
        fecha_creacion: "2099-01-01 10:00:00",
      }]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  const response = await request("/api/mis-gestiones", {
    token: tokenFor({
      id: 100,
      rol: "afiliado",
      modulo_turismo: 1,
      modulo_coseguro: 0,
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.results[0].es_por_salud, 0);
  assert.equal(response.body.results[0].salud_estado, null);
});

test("Mis gestiones obtiene página y contadores en una sola consulta, incluso fuera de rango", async () => {
  const totales = { total_turismo: "5", total_coseguro: "3", total_traslado: "0", total_beneficio: "4", total_kit: "2" };
  const fila = { id: 8, tipo: "coseguro", codigo: "C-8", importe: "1200.00" };
  const token = tokenFor({ id: 100, rol: "afiliado" });
  for (const conFiltro of [true, false]) {
    setDatabaseHandler(async (sql, params) => {
      assert.equal((sql.match(/\?/g) || []).length, params.length);
      assert.equal((sql.match(/FROM coseguro_solicitud cs/g) || []).length, 1);
      assert.equal((sql.match(/FROM filtradas g/g) || []).length, 2);
      assert.match(sql, /FROM conteos c LEFT JOIN pagina g ON TRUE/);
      assert.match(sql, /g\.fecha_creacion >= \? AND g\.fecha_creacion < DATE_ADD\(\?, INTERVAL 1 DAY\)/);
      assert.doesNotMatch(sql, /DATE\(g\.fecha_creacion\)/);
      for (const columna of Object.keys(totales)) assert.ok(sql.includes("AS " + columna));
      if (conFiltro) {
        assert.match(sql, /pagina AS \(\s*SELECT g\.\* FROM filtradas g WHERE g\.tipo = \?/);
        assert.deepEqual(params.slice(-5), ["2026-11-14", "2026-11-30", "kit", 10, 40]);
        return [[{ ...totales, id: null, tipo: null }]];
      }
      assert.doesNotMatch(sql, /WHERE g\.tipo = \?/);
      return [[{ ...totales, ...fila }]];
    });
    const url = "/api/mis-gestiones?fecha_desde=2026-11-14&fecha_hasta=2026-11-30" + (conFiltro ? "&tipo=kit&page=5" : "");
    const { status, body } = await request(url, { token });
    assert.equal(status, 200);
    assert.equal(databaseCalls.filter(({ sql }) => !esConsultaAutorizacion(sql)).length, 1);
    assert.deepEqual(body.conteos, { turismo: 5, coseguro: 3, traslado: 0, beneficio: 4, kit: 2 });
    assert.equal(body.totalItems, conFiltro ? 2 : 14);
    assert.deepEqual(body.results, conFiltro ? [] : [fila]);
  }
});

test("Mis gestiones descarta rangos civiles inválidos antes de consultar", async () => {
  const token = tokenFor({ id: 100, rol: "afiliado" });
  setDatabaseHandler(async () => assert.fail("no debe consultar gestiones"));
  for (const filtro of ["fecha_desde=2026-02-29", "fecha_desde=2026-11-30&fecha_hasta=2026-11-14"]) {
    assert.equal((await request("/api/mis-gestiones?" + filtro, { token })).status, 400);
  }
});

test("Mis gestiones ordena la columna ID por prefijo y número del código", async () => {
  const ordenes = [];
  setDatabaseHandler(async (sql) => {
    if (/WITH gestiones AS \(/i.test(sql)) {
      ordenes.push([...sql.matchAll(/ORDER BY [^\n]+/g)].at(-1)[0].trim());
      return [[]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  const token = tokenFor({ id: 100, rol: "afiliado" });
  for (const orderType of ["asc", "desc"]) {
    const response = await request(`/api/mis-gestiones?orderBy=codigo&orderType=${orderType}`, { token });
    assert.equal(response.status, 200);
  }

  assert.deepEqual(ordenes, [
    "ORDER BY SUBSTRING_INDEX(g.codigo, '-', 1) ASC, g.id ASC, g.fecha_creacion DESC, g.tipo ASC, g.id DESC",
    "ORDER BY SUBSTRING_INDEX(g.codigo, '-', 1) DESC, g.id DESC, g.fecha_creacion DESC, g.tipo ASC, g.id DESC",
  ]);
});

test("Catálogos de gestiones usan el historial propio completo y agrupan Exportado como Pendiente de acreditación", async () => {
  setDatabaseHandler(async (sql, params) => {
    assert.doesNotMatch(sql, /LIMIT|OFFSET|fecha_creacion\s*[<>]/i);
    if (/FROM estado_reserva er/i.test(sql)) {
      assert.match(sql, /EXISTS[\s\S]+r.usuario_id = \?[\s\S]+r.estado_reserva_id = er.id/);
      assert.deepEqual(params, [100]);
      return [[{ id: 1, nombre: "Iniciada" }]];
    }
    if (/FROM coseguro_estado e/i.test(sql)) {
      assert.match(sql, /cs.usuario_id = \? AND cs.eliminado = 0/);
      assert.match(sql, /CASE WHEN cs.estado_id = \? THEN \? ELSE cs.estado_id END = e.id/);
      assert.deepEqual(params, [8, 100, 8, 9]);
      return [[{ id: 9, nombre: "Pendiente de acreditación" }]];
    }
    if (/FROM beneficio_inscripcion_estado be/i.test(sql)) {
      assert.match(sql, /bi.usuario_id = \? AND bi.eliminado = 0 AND bi.estado_id = be.id/);
      assert.deepEqual(params, [100]);
      return [[{ id: 2, nombre: "Aprobada" }]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const response = await request("/api/mis-gestiones/catalogos?page=2&search=ausente&fecha_desde=2099-01-01", {
    token: tokenFor({ id: 100, rol: "afiliado" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.estados_turismo.map(e => e.id), [1]);
  assert.deepEqual(response.body.estados_coseguro.map(e => e.id), [9]);
  assert.deepEqual(response.body.estados_beneficios.map(e => e.id), [2]);
});

test("Catálogos no consultan módulos deshabilitados ni admiten roles de staff", async () => {
  setDatabaseHandler(async (sql) => {
    assert.match(sql, /FROM beneficio_inscripcion_estado be/);
    return [[]];
  });
  const response = await request("/api/mis-gestiones/catalogos", {
    token: tokenFor({ id: 100, rol: "afiliado", modulo_turismo: 0, modulo_coseguro: 0 }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.estados_turismo, []);
  assert.deepEqual(response.body.estados_coseguro, []);
  const cantidad = databaseCalls.filter(c => !esConsultaAutorizacion(c.sql)).length;
  const staff = await request("/api/mis-gestiones/catalogos", { token: tokenFor({ rol: "admin" }) });
  assert.equal(staff.status, 401);
  assert.equal(databaseCalls.filter(c => !esConsultaAutorizacion(c.sql)).length, cantidad);
});

test("Mis gestiones devuelve icono y proveedor de Coseguro y permite buscarlo", async () => {
  setDatabaseHandler(async (sql, params) => {
    assert.match(sql, /cs.emisor_nombre AS proveedor/);
    assert.match(sql, /t.icono AS tipo_icono/);
    assert.match(sql, /g.proveedor LIKE \?/);
    assert.equal(params.filter(p => p === "%Farmacia de prueba%").length, 14);
    if (/WITH gestiones AS \(/i.test(sql)) {
      return [[{ id: 5, tipo: "coseguro", codigo: "C-5", proveedor: "Farmacia de prueba", tipo_icono: "medication", total_coseguro: 1 }]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const response = await request("/api/mis-gestiones?tipo=coseguro&search=Farmacia%20de%20prueba", {
    token: tokenFor({ id: 100, rol: "afiliado" }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.totalItems, 1);
  assert.equal(response.body.results[0].proveedor, "Farmacia de prueba");
  assert.equal(response.body.results[0].tipo_icono, "medication");
});

test("Mis gestiones informa el precio neto guardado de Turismo, incluido sorteo y convenio cotizados", async () => {
  const gestiones = [
    { id: 41, tipo: "turismo", codigo: "T-41", modalidad: "FECHA_LIBRE", importe: "125500.50", estado: "Iniciada" },
    { id: 42, tipo: "turismo", codigo: "T-42", modalidad: "SORTEO", importe: "99000.00", estado: "Solicitud sorteo" },
    { id: 43, tipo: "turismo", codigo: "T-43", modalidad: "CONVENIO", importe: "150000.00", estado: "Propuesta convenio" },
  ];
  setDatabaseHandler(async (sql, params) => {
    const turismoSql = sql.split("UNION ALL")[0];
    assert.match(turismoSql, /r\.precio_total AS importe/);
    // El total almacenado ya incluye extras y descuentos: la bandeja no
    // recalcula el precio con tarifas actuales ni lo confunde con un saldo.
    assert.doesNotMatch(turismoSql, /monto_adicionales|monto_descuentos|recibo/);
    assert.deepEqual(params.slice(0, 2), [100, 1]);
    if (/WITH gestiones AS \(/i.test(sql)) return [gestiones.map((fila) => ({ ...fila, total_turismo: gestiones.length }))];
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  const response = await request("/api/mis-gestiones?tipo=turismo", {
    token: tokenFor({ id: 100, rol: "afiliado" }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.totalItems, gestiones.length);
  assert.deepEqual(response.body.results.map(({ codigo, importe }) => ({ codigo, importe })),
    gestiones.map(({ codigo, importe }) => ({ codigo, importe })));
});

test("Mis gestiones conserva el cero bonificado por salud y NULL cuando Turismo aún no tiene cotización", async () => {
  const gestiones = [
    { id: 51, tipo: "turismo", codigo: "T-51", modalidad: "FECHA_LIBRE", importe: "0.00", estado: "Confirmada" },
    { id: 52, tipo: "turismo", codigo: "T-52", modalidad: "CONVENIO", importe: null, estado: "Solicitud convenio" },
    { id: 53, tipo: "turismo", codigo: "T-53", modalidad: "SORTEO", importe: null, estado: "Solicitud sorteo" },
  ];
  setDatabaseHandler(async (sql) => {
    assert.match(sql, /r\.precio_total AS importe/);
    assert.doesNotMatch(sql, /COALESCE\(r\.precio_total/);
    // El precio bonificado persiste en reserva. No exige leer datos de
    // salud ni tener Coseguro habilitado para mostrar el importe propio.
    assert.doesNotMatch(sql, /LEFT JOIN reserva_salud/);
    if (/WITH gestiones AS \(/i.test(sql)) return [gestiones.map((fila) => ({ ...fila, total_turismo: gestiones.length }))];
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  const response = await request("/api/mis-gestiones?tipo=turismo", {
    token: tokenFor({ id: 100, rol: "afiliado", modulo_coseguro: 0 }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.results.map(gestion => gestion.importe), ["0.00", null, null]);
});

test("El contexto de descuentos solo muestra el estado médico del servicio a quien puede usarlo", async () => {
  async function consultarContexto(claims, { titularCoseguro, estadoServicio = "HABILITADO", query = "" }) {
    setDatabaseHandler(async (sql) => {
      if (/FROM servicio s INNER JOIN tipo_servicio ts/i.test(sql)) {
        return [[{
          id: 5,
          nombre: "Hotel de prueba",
          descuento_salud_estado: estadoServicio,
          activo: 1,
          estado_aprobacion: "APROBADO",
          tipo_codigo: "HOTEL",
        }]];
      }
      if (/FROM usuario u INNER JOIN rol r ON r\.id = u\.rol_id\s+WHERE u\.id = \? LIMIT 1/i.test(sql)) {
        return [[{
          id: 100,
          nombre: "Ana",
          apellido: "Pérez",
          departamental_id: 7,
          modulo_coseguro: titularCoseguro,
          modulo_turismo: 1,
          rol: "afiliado",
        }]];
      }
      if (/r\.tipo = 'TIPO_VIAJE'/i.test(sql)) return [[]];
      throw new Error(`Consulta inesperada: ${sql}`);
    });
    const response = await request(`/api/descuentos/contexto?servicio_id=5${query}`, { token: tokenFor(claims) });
    assert.equal(response.status, 200);
    return response.body;
  }

  const sinCoseguro = await consultarContexto(
    { id: 100, rol: "afiliado", departamental_id: 7, modulo_coseguro: 0 },
    { titularCoseguro: 0 }
  );
  assert.equal(sinCoseguro.salud_habilitado, false);
  assert.equal(sinCoseguro.salud_estado_servicio, null);

  const pendiente = await consultarContexto(
    { id: 100, rol: "afiliado", departamental_id: 7, modulo_coseguro: 1 },
    { titularCoseguro: 1, estadoServicio: "PENDIENTE" }
  );
  assert.equal(pendiente.salud_habilitado, false);
  assert.equal(pendiente.salud_estado_servicio, null);

  const conCoseguro = await consultarContexto(
    { id: 100, rol: "afiliado", departamental_id: 7, modulo_coseguro: 1 },
    { titularCoseguro: 1 }
  );
  assert.equal(conCoseguro.salud_habilitado, true);
  assert.equal(conCoseguro.salud_estado_servicio, "HABILITADO");

  const admin = await consultarContexto(
    { id: 1, rol: "admin" },
    { titularCoseguro: 0, estadoServicio: "PENDIENTE", query: "&usuario_id=100" }
  );
  assert.equal(admin.salud_habilitado, false);
  assert.equal(admin.salud_estado_servicio, "PENDIENTE");
});

test("notificaciones excluye Traslados para departamental pero no para admin", async () => {
  async function consultarComo(claims) {
    setDatabaseHandler(async (sql) => {
      if (/SELECT\s+n\.id,[\s\S]+FROM notificacion n/i.test(sql)) {
        return [[{
          id: 1,
          tipo: "RESERVA_VERIFICADA",
          titulo: "Reserva",
          mensaje: "Actualizada",
          leida: 0,
          payload: "{}",
        }]];
      }
      throw new Error(`Consulta inesperada: ${sql}`);
    });

    const response = await request("/api/notificaciones", { token: tokenFor(claims) });
    assert.equal(response.status, 200);
    assert.equal(response.body.total, 1);
    assert.equal(response.body.no_leidas, 1);
    assert.equal(response.body.no_leidas_filtradas, 1);
    assert.equal(response.body.hay_mas, false);
    return databaseCalls.filter(({ sql }) => /FROM notificacion n/i.test(sql));
  }

  const consultasDepartamental = await consultarComo({
    rol: "departamental",
    departamental_id: 7,
    area_turismo: 1,
  });
  assert.equal(consultasDepartamental.length, 1);
  for (const consulta of consultasDepartamental) {
    assert.match(consulta.sql, /NOT \(n\.tipo LIKE \?\)/i);
    assert.ok(consulta.params.includes("TRASLADO%"));
  }

  const consultasAdmin = await consultarComo({ rol: "admin" });
  assert.equal(consultasAdmin.length, 1);
  for (const consulta of consultasAdmin) {
    assert.doesNotMatch(consulta.sql, /NOT \(n\.tipo LIKE \?\)/i);
    assert.equal(consulta.params.includes("TRASLADO%"), false);
  }
});

test("notificaciones cuenta una sola vez cuando la primera página está llena y sin filtros", async () => {
  setDatabaseHandler(async (sql, params) => {
    if (/SELECT\s+n\.id,/.test(sql)) {
      assert.match(sql, /sar\.notificacion_id = n\.id AND sar\.usuario_id = n\.usuario_id\s+ORDER BY sar\.id DESC LIMIT 1/);
      assert.deepEqual(params, [100, "TRASLADO%", 1, 0]);
      return [[{ id: 123, leida: 1, payload: "{}" }]];
    }
    assert.equal((sql.match(/FROM notificacion n/g) || []).length, 1);
    assert.match(sql, /COUNT\(\*\) AS total,\s+COUNT\(CASE WHEN n\.leida = 0 THEN 1 END\) AS no_leidas_filtradas/);
    assert.deepEqual(params, [100, "TRASLADO%"]);
    return [[{ total: "11", no_leidas_filtradas: "4" }]];
  });
  const { status, body } = await request("/api/notificaciones?limit=1", { token: tokenFor({ rol: "afiliado" }) });
  assert.equal(status, 200);
  assert.equal(databaseCalls.filter(({ sql }) => /FROM notificacion n/.test(sql)).length, 2);
  assert.equal(body.total, 11);
  assert.equal(body.paginas, 11);
  assert.equal(body.hay_mas, true);
  assert.equal(body.no_leidas, 4);
  assert.equal(body.no_leidas_filtradas, 4);
});

test("el contador de búsqueda de notificaciones ignora la pestaña de lectura y mantiene la visibilidad", async () => {
  for (const leida of [0, 1]) {
    setDatabaseHandler(async (sql, params) => {
      assert.equal((sql.match(/\?/g) || []).length, params.length);
      const visibles = [100, "TRASLADO%", "OLIMPIADA%"];
      const filtros = ["FAMILIAR%", "%prueba%", "%prueba%", "2026-11-02 00:00:00"];
      if (/SELECT\s+n\.id,/.test(sql)) {
        assert.deepEqual(params, [...visibles, ...filtros, leida, 10, 10]);
        return [[]];
      }
      assert.equal((sql.match(/FROM notificacion n/g) || []).length, 2);
      assert.equal((sql.match(/n\.usuario_id = \?/g) || []).length, 2);
      assert.deepEqual(params, [...visibles, ...visibles, ...filtros]);
      assert.match(sql, /AND n\.leida = 0\) AS no_leidas/);
      if (leida) {
        assert.match(sql, /COUNT\(CASE WHEN n\.leida = 1 THEN 1 END\) AS total/);
        assert.doesNotMatch(sql, /AND n\.leida = 0\s*$/);
      } else {
        assert.match(sql, /AND n\.leida = 0\s*$/);
      }
      return [[{ total: leida ? 6 : 2, no_leidas: 7, no_leidas_filtradas: 2 }]];
    });
    const { status, body } = await request("/api/notificaciones?modulo=familiares&buscar=prueba&desde=2026-11-02&page=2&limit=10&leida=" + leida, {
      token: tokenFor({ rol: "afiliado", modulo_olimpiadas: 0 }),
    });
    assert.equal(status, 200);
    assert.equal(body.total, leida ? 6 : 2);
    assert.equal(body.no_leidas, 7);
    assert.equal(body.no_leidas_filtradas, 2);
    assert.equal(body.hay_mas, false);
    assert.equal(databaseCalls.filter(({ sql }) => /FROM notificacion n/.test(sql)).length, 2);
  }
});

test("departamental solo Turismo busca titulares habilitados de su jurisdiccion", async () => {
  setDatabaseHandler(async (sql, params) => {
    if (/FROM usuario u[\s\S]+u\.modulo_turismo = 1/i.test(sql)) {
      assert.match(sql, /r\.nombre = 'afiliado'/i);
      assert.match(sql, /u\.habilitado = 'Y'/i);
      assert.match(sql, /u\.usuario_familiar_id IS NULL/i);
      assert.match(sql, /u\.departamental_id = \?/i);
      assert.equal(params[0], 7);
      return [[{
        id: 200,
        nombre: "Ana",
        apellido: "Afiliada",
        documento: 12345678,
        departamental_id: 7,
        departamental_nombre: "Departamental 7",
        modulo_coseguro: "0",
      }]];
    }
    throw new Error(`Consulta inesperada: ${sql}`);
  });

  const response = await request("/api/turismo/afiliados-buscar?q=Ana", {
    token: tokenFor({
      id: 100,
      rol: "departamental",
      departamental_id: 7,
      area_turismo: 1,
      area_coseguro: 0,
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, [{
    id: 200,
    nombre: "Ana",
    apellido: "Afiliada",
    documento: 12345678,
    departamental_id: 7,
    departamental_nombre: "Departamental 7",
    modulo_coseguro: 0,
  }]);
});

test("el titular ve a los pasajeros de cada solicitud de su familia", async () => {
  setDatabaseHandler(async (sql, params) => {
    if (/FROM reserva_aprobacion_titular a INNER JOIN reserva r/.test(sql)) {
      assert.equal(params[0], 200);
      return [[{ id: 7, estado: "Pendiente_Aprobacion_Titular", solicitante_nombre: "Juan", solicitante_apellido: "Gómez",
        servicio: "Hotel Solís", recurso: "Habitación doble", fecha_inicio: "2099-01-10", fecha_fin: "2099-01-17",
        precio_total: 480000, modalidad: "FECHA_LIBRE" }]];
    }
    if (/FROM reserva_familiar rf/.test(sql)) {
      assert.deepEqual(params, [[7]]);
      return [[{ reserva_id: 7, nombre: "Juan", apellido: "Gómez", edad: 40 }, { reserva_id: 7, nombre: "Sofía", apellido: "Gómez", edad: 9 }]];
    }
    throw new Error(`Consulta no prevista: ${sql}`);
  });
  const response = await request("/api/reservas/aprobaciones-titular", { token: tokenFor({ id: 200, rol: "afiliado" }) });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.reservas[0].personas, [
    { nombre: "Juan", apellido: "Gómez", edad: 40 }, { nombre: "Sofía", apellido: "Gómez", edad: 9 },
  ]);
  assert.equal(response.body.reservas[0].puede_aprobar_titular, true);
});

test("cerrar el sorteo no deja pendiente la aprobación del titular de una inscripción que esperaba", async () => {
  setDatabaseHandler(async (sql, params) => {
    if (/SELECT id, estado FROM sorteo/.test(sql)) return [[{ id: 5, estado: "ACTIVO" }]];
    if (/SELECT id, estado_reserva_id\s+FROM reserva/.test(sql)) return [[{ id: 30, estado_reserva_id: 14 }, { id: 31, estado_reserva_id: 9 }]];
    if (/SELECT id FROM estado_reserva WHERE nombre = \?/.test(sql)) return [[{ id: 12 }]];
    if (/FROM reserva_aprobacion_titular a INNER JOIN reserva r/.test(sql)) {
      assert.deepEqual(params, [[30, 31]]);
      return [[{ reserva_id: 30, usuario_id: 20 }]];
    }
    if (/^\s*(UPDATE|INSERT)/i.test(sql)) return [{ affectedRows: 1, insertId: 1 }];
    return [[]];
  });
  const response = await request("/api/admin/sorteos/5/cerrar", { method: "PUT", token: tokenFor({ rol: "admin" }) });
  assert.equal(response.status, 200);
  const cierre = databaseCalls.find(({ sql }) => /UPDATE reserva_aprobacion_titular SET decision = 'CANCELADA'/.test(sql));
  assert.deepEqual(cierre.params, [[30]]);
  assert.ok(databaseCalls.some(({ sql, params }) => /INSERT INTO notificacion/.test(sql) && params.includes("Reserva T-30: No adjudicada")));
  assert.ok(databaseCalls.some(({ sql }) => /UPDATE sorteo SET estado = 'CERRADO'/.test(sql)));
});

test("cancelar el sorteo tampoco deja pendiente la aprobación del titular", async () => {
  setDatabaseHandler(async (sql, params) => {
    if (/SELECT id, estado FROM sorteo/.test(sql)) return [[{ id: 5, estado: "ACTIVO" }]];
    if (/SELECT r\.id, r\.estado_reserva_id\s+FROM reserva r/.test(sql)) return [[{ id: 30, estado_reserva_id: 14 }]];
    if (/SELECT id FROM estado_reserva WHERE nombre IN/.test(sql)) return [[{ id: 13 }]];
    if (/FROM reserva_aprobacion_titular a INNER JOIN reserva r/.test(sql)) {
      assert.deepEqual(params, [[30]]);
      return [[{ reserva_id: 30, usuario_id: 20 }]];
    }
    if (/^\s*(UPDATE|INSERT)/i.test(sql)) return [{ affectedRows: 1, insertId: 1 }];
    return [[]];
  });
  const response = await request("/api/admin/sorteos/5", { method: "DELETE", token: tokenFor({ rol: "admin" }) });
  assert.equal(response.status, 200);
  const cierre = databaseCalls.find(({ sql }) => /UPDATE reserva_aprobacion_titular SET decision = 'CANCELADA'/.test(sql));
  assert.deepEqual(cierre.params, [[30]]);
  assert.ok(databaseCalls.some(({ sql, params }) => /INSERT INTO notificacion/.test(sql) && params.includes("Reserva T-30: Cancelada")));
});


test("alta y edición general rechazan varios recursos antes de abrir una transacción", async () => {
  for (const [method, path] of [["POST", "/api/reserva"], ["PUT", "/api/reserva/77"]]) {
    setDatabaseHandler(async () => { throw new Error("No debería consultar la reserva"); });
    const r = await request(path, { method, token: tokenFor(), body: bodyEdicion({ recursos_ids: [2, 3] }) });
    assert.equal(r.status, 400);
    assert.equal(r.body.codigo, "RECURSO_UNICO_POR_RESERVA");
    assert.match(r.body.message, /otra reserva/);
    assert.deepEqual(transactionCalls, []);
  }
});
