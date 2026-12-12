const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret";

const router = require("../api/routes/coseguro");
const {
  adquirirBloqueoDuplicados,
  buscarDuplicadosComprobante,
  calcularReintegroEstimado,
  coberturaParaSolicitud,
  generarCsvSolicitudes,
  puedeEliminarSolicitud,
  decodificarFirmaBase64,
  normalizarFecha,
  normalizarImporte,
  puedeVerSubsidio,
  tieneAreaCoseguro,
  validarContenidoArchivo,
  verifyToken,
} = router.__test;

function pngMinimo() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

test("coseguro normaliza importes exactos y compatibles con DECIMAL(12,2)", () => {
  assert.equal(normalizarImporte("0"), 0);
  assert.equal(normalizarImporte("12,34"), 12.34);
  assert.equal(normalizarImporte("9999999999.99"), 9999999999.99);
  for (const invalido of ["-0.01", "1.001", "1e3", "Infinity", "9999999999.999", "10000000000.00"]) {
    assert.equal(normalizarImporte(invalido), null, invalido);
  }
});

test("coseguro calcula cobertura en centavos, redondea mitad hacia arriba y aplica tope", () => {
  assert.deepEqual(
    calcularReintegroEstimado({ modo_cobertura: "PORCENTAJE", porcentaje_cobertura: "33.33", tope_reintegro: null }, "100.00"),
    { porcentaje: 33.33, estimado: 33.33 }
  );
  assert.equal(
    calcularReintegroEstimado({ modo_cobertura: "PORCENTAJE", porcentaje_cobertura: "50", tope_reintegro: null }, "0.01").estimado,
    0.01
  );
  assert.equal(
    calcularReintegroEstimado({ modo_cobertura: "PORCENTAJE", porcentaje_cobertura: "80", tope_reintegro: "25.00" }, "100.00").estimado,
    25
  );
  assert.deepEqual(
    calcularReintegroEstimado({ modo_cobertura: "PORCENTAJE", porcentaje_cobertura: "80", tope_reintegro: "-1" }, "100.00"),
    { porcentaje: null, estimado: null }
  );
});

test("coseguro acepta sólo fechas civiles ISO estrictas", () => {
  assert.equal(normalizarFecha("2028-02-29"), "2028-02-29");
  for (const invalida of ["2027-02-29", "29/02/2028", "2028-02-29T00:00:00Z", "2028-13-01"]) {
    assert.equal(normalizarFecha(invalida), null, invalida);
  }
});

test("el CSV de liquidación conserva las columnas y el tablero agrega el desglose del gasto", () => {
  const rows = [{ id: 123, afiliado_apellido: "Ejemplo", afiliado_nombre: "Ana",
    importe: 1500, importe_otra_cobertura: "300.45", importe_neto: "1199.55", importe_autorizado: "1000.11" }];
  const liquidacion = generarCsvSolicitudes(rows).split("\r\n");
  const tablero = generarCsvSolicitudes(rows, { incluirCobertura: true }).split("\r\n");
  assert.equal(liquidacion[0].split(";").length, 29);
  assert.equal(liquidacion[1].split(";").length, 29);
  assert.deepEqual(liquidacion[1].split(";").slice(16,18), ["1500,00", "1000,11"]);
  assert.equal(tablero[0], liquidacion[0] + ";Otra cobertura;Importe neto");
  assert.equal(tablero[1], liquidacion[1] + ";300,45;1199,55");
});

test("migración de otra cobertura verifica el esquema sin reescribir datos existentes", async () => {
  const { migrar } = require("../scripts/migrar-coseguro-otra-cobertura");
  let columna;
  let cambios = 0;
  const db = {
    async query(sql) {
      if (sql.startsWith("SHOW COLUMNS")) return [columna ? [columna] : []];
      if (sql.startsWith("SET SESSION")) return [];
      assert.match(sql, /^ALTER TABLE coseguro_solicitud\s+ADD COLUMN importe_otra_cobertura DECIMAL\(12,2\) NOT NULL DEFAULT 0/);
      assert.match(sql, /ALGORITHM=INSTANT/);
      columna = { Type: "decimal(12,2)", Null: "NO", Default: "0.00" };
      cambios++;
      return [];
    },
  };
  assert.equal(await migrar(db), "pendiente");
  assert.equal(cambios, 0);
  assert.equal(await migrar(db, true), "agregada");
  assert.equal(await migrar(db, true), "verificada");
  assert.equal(cambios, 1);
  columna.Null = "YES";
  await assert.rejects(migrar(db, true), /definición distinta/);
  assert.equal(cambios, 1);
});

test("coseguro valida contenido real y rechaza SVG o MIME falso", () => {
  const png = { buffer: pngMinimo(), mimetype: "image/png", fieldname: "FACTURA" };
  assert.equal(validarContenidoArchivo(png, { permitePdf: true }).mime, "image/png");

  const falso = { buffer: pngMinimo(), mimetype: "image/svg+xml", fieldname: "FACTURA" };
  assert.match(validarContenidoArchivo(falso, { permitePdf: true }).error, /no coincide/i);

  const svg = { buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), mimetype: "image/svg+xml", fieldname: "FACTURA" };
  assert.match(validarContenidoArchivo(svg, { permitePdf: true }).error, /Formato no permitido/i);
});

test("coseguro restringe firmas base64 por formato real", () => {
  const firma = `data:image/png;base64,${pngMinimo().toString("base64")}`;
  assert.equal(decodificarFirmaBase64(firma).mime, "image/png");
  assert.equal(decodificarFirmaBase64("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), null);
  assert.equal(decodificarFirmaBase64("data:image/png;base64,PHN2Zz48L3N2Zz4="), null);
});

test("coseguro exige adquirir el bloqueo asesor antes de decidir duplicados", async () => {
  const llamadas = [];
  const connection = {
    async query(sql, params) {
      llamadas.push({ sql, params });
      return [[{ adquirido: 1 }]];
    },
  };
  assert.equal(await adquirirBloqueoDuplicados(connection), true);
  assert.match(llamadas[0].sql, /GET_LOCK/);

  const ocupada = { async query() { return [[{ adquirido: 0 }]]; } };
  await assert.rejects(() => adquirirBloqueoDuplicados(ocupada), (error) => error.statusCode === 409);
});

test("coseguro busca duplicados con la misma identidad canónica que los claims", async () => {
  let consulta;
  const db = {
    async query(sql, params) {
      consulta = { sql, params };
      return [[]];
    },
  };

  await buscarDuplicadosComprobante(db, {
    emisor_cuit: "20-12345678-6",
    comprobante_pto_venta: "00001",
    comprobante_numero: "00000123",
    usuario_id: 42,
    excluirId: 9,
  });

  assert.match(consulta.sql, /TRIM\(LEADING '0' FROM s\.comprobante_numero\)/);
  assert.match(consulta.sql, /REGEXP_REPLACE/);
  assert.match(consulta.sql, /LPAD/);
  assert.deepEqual(consulta.params, [5, 6, 11, "123", "20123456786", 42, "00001", 9]);
});

test("coseguro aplica el modulo al afiliado y conserva el area del staff", () => {
  assert.equal(tieneAreaCoseguro({ rol: "afiliado", modulo_coseguro: 0 }), false);
  assert.equal(tieneAreaCoseguro({ rol: "afiliado", modulo_coseguro: 1 }), true);
  assert.equal(tieneAreaCoseguro({ rol: "departamental", area_coseguro: 0 }), false);
  assert.equal(tieneAreaCoseguro({ rol: "departamental", area_coseguro: 1 }), true);
  assert.equal(tieneAreaCoseguro({ rol: "admin" }), true);
});

test("un afiliado sin Coseguro no puede leer ni siquiera su subsidio propio", () => {
  const subsidio = { usuario_id: 17, afiliado_departamental_id: 8 };

  assert.equal(puedeVerSubsidio({ rol: "afiliado", id: 17, modulo_coseguro: 0 }, subsidio), false);
  assert.equal(puedeVerSubsidio({ rol: "afiliado", id: 17, modulo_coseguro: 1 }, subsidio), true);
  assert.equal(
    puedeVerSubsidio({ rol: "departamental", departamental_id: 8, area_coseguro: 1 }, subsidio),
    true
  );
  assert.equal(
    puedeVerSubsidio({ rol: "departamental", departamental_id: 8, area_coseguro: 0 }, subsidio),
    false
  );
});

test("coseguro requiere esquema Bearer estricto", () => {
  const respuesta = () => ({
    codigo: null,
    cuerpo: null,
    status(codigo) { this.codigo = codigo; return this; },
    json(cuerpo) { this.cuerpo = cuerpo; return this; },
  });

  for (const authorization of [undefined, "token", "bearer token", "Bearer  token", "Bearer token extra"]) {
    const res = respuesta();
    verifyToken({ headers: { authorization } }, res, () => assert.fail("no debe continuar"));
    assert.equal(res.codigo, 401, authorization);
  }
});

test("departamental elimina aprobado propio sólo antes de cualquier aprobación de Servicios Sociales", () => {
  const actor = { rol: "departamental", departamental_id: 7, area_coseguro: 1 };
  assert.equal(puedeEliminarSolicitud(actor, { estado_id: 4, departamental_id: 7 }), true);
  assert.equal(puedeEliminarSolicitud(actor, { estado_id: 4, departamental_id: 8 }), false);
  for (const estado_id of [7, 8, 9, 10, 11]) assert.equal(puedeEliminarSolicitud(actor, { estado_id, departamental_id: 7 }), false);
  assert.equal(puedeEliminarSolicitud(actor, { estado_id: 2, departamental_id: 7, fecha_aprobacion_central: "2026-10-01" }), false);
  assert.equal(puedeEliminarSolicitud({ rol: "admin" }, { estado_id: 4, aprobado_central_usuario_id: 100 }), false);
});

test("editar conserva incluso la estimación legado sin inferir configuración actual", () => {
  const tipo = { id: 1, modo_cobertura: "PORCENTAJE", porcentaje_cobertura: 90, tope_reintegro: 300 };
  const solicitud = { tipo_reintegro_id: 1, importe: 100, porcentaje_cobertura_aplicado: 50, importe_estimado: 20 };
  assert.deepEqual(coberturaParaSolicitud(tipo, solicitud, 100), { porcentaje: 50, estimado: 20, modo: "PORCENTAJE", tope: null, fecha: null, origen: "LEGADO" });
  const manual = { ...solicitud, porcentaje_cobertura_aplicado: null, importe_estimado: null, modo_cobertura_aplicado: "MANUAL" };
  assert.equal(coberturaParaSolicitud(tipo, manual, 200).estimado, null);
  const cambioTipo = coberturaParaSolicitud({ ...tipo, id: 2 }, solicitud, 100);
  assert.equal(cambioTipo.porcentaje, 90);
  assert.equal(cambioTipo.estimado, 90);
  assert.equal(cambioTipo.origen, "CONFIGURACION");
  assert.ok(cambioTipo.fecha);
});
