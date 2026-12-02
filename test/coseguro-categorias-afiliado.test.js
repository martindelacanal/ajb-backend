"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CATEGORIAS, adjuntosEfectivos, categoriaPorCodigo } = require("../api/data/coseguro-categorias-afiliado");
const { GRUPOS } = require("../api/data/coseguro-catalogo-631");
const {
  validarDatosSolicitud,
  validarLimitesArchivos,
  categoriasParaCatalogo,
  resumenCategoria,
  etiquetaAdjunto,
} = require("../api/routes/coseguro").__test;

const GENERALES = { "631.200": 48, "631.400": 44, "631.500": 45 };
const TIPOS = {
  48: { id: 48, nombre: "SERVICIOS MEDICOS", requiere_pto_venta: 1, cic_codigo: "631.200", grupo_codigo: "631.200" },
  44: { id: 44, nombre: "MEDICAMENTOS AMBULATORIOS", requiere_pto_venta: 1, cic_codigo: "631.400", grupo_codigo: "631.400" },
  12: { id: 12, nombre: "HONORARIOS MEDICOS PARTICULARES/EXCEPCIONES", requiere_pto_venta: 1, cic_codigo: "631.203", grupo_codigo: "631.200" },
  7: { id: 7, nombre: "SUBSIDIO POR NACIMIENTO - ADOPCION", requiere_pto_venta: 0, cic_codigo: "511.701", grupo_codigo: "511.700" },
  39: { id: 39, nombre: "SUBSIDIOS CELIAQUIA", requiere_pto_venta: 0, cic_codigo: "631.614", grupo_codigo: "631.600" },
};

function db({ conceptos = {} } = {}) {
  return {
    consultas: [],
    async query(sql, params = []) {
      this.consultas.push(sql);
      if (/WHERE i\.codigo = \? AND t\.activo = 1/.test(sql)) return [GENERALES[params[0]] ? [{ id: GENERALES[params[0]] }] : []];
      if (/FROM coseguro_tipo_reintegro t LEFT JOIN coseguro_imputacion/.test(sql)) {
        const tipo = TIPOS[params[0]];
        return [tipo ? [{ adjuntos_config: JSON.stringify([{ key: "FACTURA", label: "Factura", requerido: 1 }]), imputacion_id: 1, modo_cobertura: "MANUAL", ...tipo }] : []];
      }
      if (/FROM coseguro_concepto/.test(sql)) return [conceptos[params[0]] || []];
      throw new Error(sql);
    },
  };
}

function solicitud(extra = {}) {
  const fecha = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
  return { fecha_comprobante: fecha, comprobante_numero: "4521", emisor_nombre: "Dra. Pérez", importe: "15000", cuil_afiliado: "20301112220", cbu: "0140999861000000123452", ...extra };
}

test("las categorías del afiliado son rubros del plan de cuentas y sus casillas son válidas", () => {
  assert.deepEqual(CATEGORIAS.map((categoria) => categoria.nombre).slice(0, 2), ["Servicios médicos", "Medicamentos / Farmacia"]);
  assert.equal(new Set(CATEGORIAS.map((categoria) => categoria.codigo)).size, CATEGORIAS.length);
  for (const categoria of CATEGORIAS) {
    assert.ok(GRUPOS.some((grupo) => grupo.codigo === categoria.codigo), categoria.codigo);
    // «Gastos en prestaciones» es una cuenta contable, no algo que elija el afiliado.
    assert.notEqual(categoria.codigo, "631.000");
    for (const adjunto of categoria.adjuntos) validarLimitesArchivos([{ fieldname: adjunto.key, size: 10 }]);
    if (!categoria.elige_prestacion) assert.ok(categoria.adjuntos.some((adjunto) => adjunto.requerido === 1), categoria.nombre);
    assert.equal(categoria.adjuntos.at(-1).key, "OTROS_COMPROBANTES");
  }
  assert.deepEqual(CATEGORIAS.filter((categoria) => categoria.elige_prestacion).map((categoria) => categoria.codigo), ["511.700"]);
  assert.equal(categoriaPorCodigo(" 631.400 ").nombre, "Medicamentos / Farmacia");
  assert.equal(categoriaPorCodigo("999.999"), null);
});

test("el afiliado elige la categoría y la solicitud nace con la cuenta general, sin clasificar", async () => {
  const validacion = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "631.200" }), {});
  assert.deepEqual(validacion.errores, []);
  assert.equal(validacion.datos.tipo_reintegro_id, 48);
  assert.equal(validacion.datos.categoria_codigo, "631.200");
  assert.equal(validacion.datos.clasificacion_pendiente, 1);
  assert.deepEqual(validacion.concepto_ids, []);
  // Un bono no tiene punto de venta ni CUIT: no se le exigen al afiliado.
  assert.equal(validacion.datos.comprobante_pto_venta, null);
  assert.equal(validacion.datos.emisor_cuit, null);
  assert.deepEqual(validacion.adjuntos.map((adjunto) => [adjunto.key, adjunto.requerido]), [["COMPROBANTE", 1], ["PRESCRIPCION", 0], ["OTROS_COMPROBANTES", 0]]);
});

test("aunque el afiliado mande una prestación técnica, la carga por categoría usa la cuenta general", async () => {
  const validacion = await validarDatosSolicitud(db({ conceptos: { 12: [{ id: 5, nombre: "X" }] } }), { rol: "afiliado" },
    solicitud({ categoria_codigo: "631.200", tipo_reintegro_id: 12, concepto_ids: [5] }), {});
  assert.deepEqual(validacion.errores, []);
  assert.equal(validacion.datos.tipo_reintegro_id, 48);
  assert.deepEqual(validacion.concepto_ids, []);
});

test("al corregir un trámite ya clasificado, el afiliado conserva la prestación y los conceptos del personal", async () => {
  const fake = db({ conceptos: { 12: [{ id: 5, nombre: "Consulta" }, { id: 6, nombre: "Práctica" }] } });
  const opciones = { categoriaActual: "631.200", tipoActualId: 12, clasificacionActual: 0, conceptosActuales: [5] };
  const validacion = await validarDatosSolicitud(fake, { rol: "afiliado" },
    solicitud({ categoria_codigo: "631.200", tipo_reintegro_id: 12, comprobante_pto_venta: "00001", comprobante_numero: "00004521", emisor_cuit: "20301112220" }), opciones);
  assert.deepEqual(validacion.errores, []);
  assert.equal(validacion.datos.tipo_reintegro_id, 12);
  assert.deepEqual(validacion.concepto_ids, [5]);
  assert.equal(validacion.datos.clasificacion_pendiente, 0);
  // La prestación ya es técnica: vuelven a regir sus datos obligatorios.
  const incompleta = await validarDatosSolicitud(fake, { rol: "afiliado" }, solicitud({ categoria_codigo: "631.200", tipo_reintegro_id: 12 }), opciones);
  assert.ok(incompleta.errores.some((error) => /punto de venta/.test(error)));

  // Si cambia de categoría, vuelve a la cuenta general de la nueva y queda sin clasificar.
  const cambiada = await validarDatosSolicitud(fake, { rol: "afiliado" }, solicitud({ categoria_codigo: "631.400", tipo_reintegro_id: 12 }), opciones);
  assert.deepEqual(cambiada.errores, []);
  assert.equal(cambiada.datos.tipo_reintegro_id, 44);
  assert.equal(cambiada.datos.categoria_codigo, "631.400");
  assert.equal(cambiada.datos.clasificacion_pendiente, 1);
  assert.deepEqual(cambiada.adjuntos.filter((adjunto) => adjunto.requerido === 1).map((adjunto) => adjunto.key), ["TICKET_FISCAL", "RECETA"]);
});

test("un trámite con categoría la conserva aunque el afiliado no la reenvíe: no puede elegir la prestación", async () => {
  const fake = db({ conceptos: { 12: [{ id: 5, nombre: "Consulta" }] } });
  // Clasificado por el personal como 12; el afiliado omite la categoría y pide otra prestación.
  const opciones = { categoriaActual: "631.400", tipoActualId: 44, clasificacionActual: 0, conceptosActuales: [] };
  const intento = await validarDatosSolicitud(fake, { rol: "afiliado" },
    solicitud({ tipo_reintegro_id: 12, concepto_ids: [5], comprobante_pto_venta: "00001", comprobante_numero: "00004521", emisor_cuit: "20301112220" }), opciones);
  assert.deepEqual(intento.errores, []);
  // Vuelve a la cuenta general de su categoría y queda otra vez para clasificar.
  assert.equal(intento.datos.tipo_reintegro_id, 44);
  assert.equal(intento.datos.categoria_codigo, "631.400");
  assert.equal(intento.datos.clasificacion_pendiente, 1);
  assert.deepEqual(intento.concepto_ids, []);

  // Sin tocar la prestación, corrige sus datos y todo queda como estaba.
  const sinCambios = await validarDatosSolicitud(fake, { rol: "afiliado" }, solicitud({ tipo_reintegro_id: 44 }), opciones);
  assert.deepEqual(sinCambios.errores, []);
  assert.equal(sinCambios.datos.tipo_reintegro_id, 44);
  assert.equal(sinCambios.datos.clasificacion_pendiente, 0);

  // En Subsidios tampoco puede salirse de la categoría.
  const subsidio = { categoriaActual: "511.700", tipoActualId: 7, clasificacionActual: 0, conceptosActuales: [] };
  const fuera = await validarDatosSolicitud(fake, { rol: "afiliado" },
    solicitud({ tipo_reintegro_id: 12, concepto_ids: [5], comprobante_pto_venta: "00001", comprobante_numero: "00004521", emisor_cuit: "20301112220" }), subsidio);
  assert.ok(fuera.errores.some((error) => /no corresponde a la categoría/.test(error)));
});

test("el personal clasifica: conserva la categoría y las casillas del afiliado y cierra la clasificación", async () => {
  const opciones = { categoriaActual: "631.200", tipoActualId: 48, clasificacionActual: 1, conceptosActuales: [] };
  const sinClasificar = await validarDatosSolicitud(db(), { rol: "departamental" }, solicitud({ tipo_reintegro_id: 48 }), opciones);
  assert.deepEqual(sinClasificar.errores, []);
  assert.equal(sinClasificar.datos.clasificacion_pendiente, 0);
  assert.equal(sinClasificar.datos.categoria_codigo, "631.200");

  const clasificada = await validarDatosSolicitud(db(), { rol: "departamental" },
    solicitud({ tipo_reintegro_id: 12, comprobante_pto_venta: "00001", comprobante_numero: "00004521", emisor_cuit: "20301112220", categoria_codigo: "631.400" }), opciones);
  assert.deepEqual(clasificada.errores, []);
  assert.equal(clasificada.datos.tipo_reintegro_id, 12);
  // El personal no cambia la categoría que eligió el afiliado…
  assert.equal(clasificada.datos.categoria_codigo, "631.200");
  // …y reclasificar no cambia las casillas: los archivos del afiliado siguen valiendo.
  assert.deepEqual(clasificada.adjuntos.map((adjunto) => adjunto.key), ["COMPROBANTE", "PRESCRIPCION", "OTROS_COMPROBANTES"]);

  const tecnicaIncompleta = await validarDatosSolicitud(db(), { rol: "departamental" }, solicitud({ tipo_reintegro_id: 12 }), opciones);
  assert.ok(tecnicaIncompleta.errores.some((error) => /punto de venta/.test(error)));
});

test("en Subsidios el afiliado elige el trámite, que debe pertenecer a la categoría", async () => {
  const sinTramite = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "511.700" }), {});
  assert.ok(sinTramite.errores.some((error) => /Elegí qué trámite/.test(error)));
  const nacimiento = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "511.700", tipo_reintegro_id: 7 }), {});
  assert.deepEqual(nacimiento.errores, []);
  assert.equal(nacimiento.datos.clasificacion_pendiente, 0);
  assert.equal(nacimiento.datos.categoria_codigo, "511.700");
  assert.deepEqual(nacimiento.adjuntos.map((adjunto) => adjunto.key), ["FACTURA", "OTROS_COMPROBANTES"]);
  // Celiaquía es contablemente 631.6xx, pero se muestra dentro de Subsidios.
  const celiaquia = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "511.700", tipo_reintegro_id: 39 }), {});
  assert.deepEqual(celiaquia.errores, []);
  const ajeno = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "511.700", tipo_reintegro_id: 12 }), {});
  assert.ok(ajeno.errores.some((error) => /no corresponde a la categoría/.test(error)));
});

test("una categoría inexistente se rechaza y una sin cuenta general se carga como antes", async () => {
  const invalida = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "999.000", tipo_reintegro_id: 48 }), {});
  assert.ok(invalida.errores.includes("Elegí una categoría válida"));
  // 631.300 no tiene cuenta general en esta base: el afiliado elige la prestación del rubro.
  const sinGeneral = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ categoria_codigo: "631.300" }), {});
  assert.ok(sinGeneral.errores.some((error) => /Elegí qué trámite/.test(error)));
});

test("las cargas sin categoría conservan las reglas anteriores", async () => {
  const validacion = await validarDatosSolicitud(db(), { rol: "afiliado" }, solicitud({ tipo_reintegro_id: 48 }), {});
  assert.ok(validacion.errores.some((error) => /punto de venta/.test(error)));
  assert.equal(validacion.datos.categoria_codigo, null);
  assert.equal(validacion.datos.clasificacion_pendiente, 0);
  assert.deepEqual(validacion.adjuntos.map((adjunto) => adjunto.key), ["FACTURA", "OTROS_COMPROBANTES"]);
});

test("el catálogo publica las categorías con su cuenta general y sus casillas", () => {
  const tipos = [
    { id: 48, cic_codigo: "631.200", grupo_codigo: "631.200" },
    { id: 12, cic_codigo: "631.203", grupo_codigo: "631.200" },
    { id: 31, cic_codigo: "631.301", grupo_codigo: "631.300" },
    { id: 7, cic_codigo: "511.701", grupo_codigo: "511.700" },
  ];
  const categorias = categoriasParaCatalogo(tipos);
  assert.deepEqual(categorias.map((categoria) => categoria.codigo), ["631.200", "631.300", "511.700"]);
  assert.equal(categorias[0].tipo_reintegro_id, 48);
  assert.equal(categorias[0].elige_prestacion, false);
  assert.equal(categorias[0].adjuntos_config[0].key, "COMPROBANTE");
  // Sin cuenta general activa, o en Subsidios, se elige la prestación dentro de la categoría.
  for (const categoria of categorias.slice(1)) {
    assert.equal(categoria.tipo_reintegro_id, null);
    assert.equal(categoria.elige_prestacion, true);
    assert.deepEqual(categoria.adjuntos_config, []);
  }
});

test("el resumen distingue un trámite sin clasificar de uno ya clasificado", () => {
  assert.deepEqual(resumenCategoria({ categoria_codigo: "631.200", clasificacion_pendiente: 1, tipo_cic_codigo: "631.200", tipo_grupo_codigo: "631.200" }),
    { grupo_codigo: "631.200", categoria_nombre: "Servicios médicos", categoria_elegida: "Servicios médicos", tipo_es_general: true, elige_prestacion: false, clasificacion_pendiente: 1 });
  // Reclasificado a otro rubro: el afiliado ve la categoría de la prestación actual.
  assert.deepEqual(resumenCategoria({ categoria_codigo: "631.400", clasificacion_pendiente: 0, tipo_cic_codigo: "631.502", tipo_grupo_codigo: "631.500" }),
    { grupo_codigo: "631.500", categoria_nombre: "Odontología", categoria_elegida: "Medicamentos / Farmacia", tipo_es_general: false, elige_prestacion: false, clasificacion_pendiente: 0 });
  // Trámite anterior a las categorías.
  assert.deepEqual(resumenCategoria({ categoria_codigo: null, clasificacion_pendiente: 0, tipo_cic_codigo: "631.202", tipo_grupo_codigo: "631.200" }),
    { grupo_codigo: "631.200", categoria_nombre: "Servicios médicos", categoria_elegida: null, tipo_es_general: false, elige_prestacion: false, clasificacion_pendiente: 0 });
  // Subsidios: el afiliado eligió el trámite
  assert.deepEqual(resumenCategoria({ categoria_codigo: "511.700", clasificacion_pendiente: 0, tipo_cic_codigo: "511.701", tipo_grupo_codigo: "511.700" }),
    { grupo_codigo: "511.700", categoria_nombre: "Subsidios", categoria_elegida: "Subsidios", tipo_es_general: false, elige_prestacion: true, clasificacion_pendiente: 0 });
});

test("las casillas efectivas y sus etiquetas salen de la categoría cuando la hay", () => {
  const delTipo = [{ key: "BONO_FRENTE", label: "Foto del bono (frente)", requerido: 1 }];
  assert.deepEqual(adjuntosEfectivos(null, delTipo).map((adjunto) => adjunto.key), ["BONO_FRENTE", "OTROS_COMPROBANTES"]);
  assert.deepEqual(adjuntosEfectivos("511.700", delTipo).map((adjunto) => adjunto.key), ["BONO_FRENTE", "OTROS_COMPROBANTES"]);
  assert.deepEqual(adjuntosEfectivos("631.500", delTipo).map((adjunto) => adjunto.key), ["FACTURA", "INFORME", "ESTUDIOS", "OTROS_COMPROBANTES"]);
  assert.equal(etiquetaAdjunto("INFORME", delTipo), "Informe, presupuesto o ficha odontológica");
  assert.equal(etiquetaAdjunto("BONO_FRENTE", delTipo), "Foto del bono (frente)");
  assert.equal(etiquetaAdjunto("OTROS_COMPROBANTES", []), "Otros comprobantes");
  assert.equal(etiquetaAdjunto("DESCONOCIDO", []), "DESCONOCIDO");
});
