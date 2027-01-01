"use strict";

// La identidad vigente es la de Mi AJB. El maestro histórico sólo aporta
// legajos alternativos y su situación. Nunca se distribuyen datos de contacto,
// credenciales, direcciones ni los datos de la planilla original.
const { createHash } = require("node:crypto");
const { promisify } = require("node:util");
const gzip = promisify(require("node:zlib").gzip);
const U = require("../../predios/lib/util");
const { datosPadron } = require("../data/padron");

const legajoActual = "IF(p.principal = 0, p.legajo, TRIM(u.legajo))";
const nombreActual = "TRIM(CONCAT_WS(', ', NULLIF(TRIM(u.apellido), ''), NULLIF(TRIM(u.nombre), '')))";
const consulta = (candidatos = "") => `SELECT u.id AS usuario_id, ${legajoActual} AS legajo,
    ${nombreActual} AS nombre, u.documento, u.departamental_id, p.cod_sit, p.dtal,
    IF(u.desafiliacion_en_proceso=1, 0, IF(u.rol_id = 2 AND u.habilitado = 'Y' AND u.usuario_familiar_id IS NULL, 1, p.afiliado)) AS afiliado
  FROM usuario u
  ${candidatos}
  LEFT JOIN usuario_padron p ON p.usuario_id = u.id
  WHERE (p.usuario_id IS NOT NULL OR (u.rol_id = 2 AND u.habilitado = 'Y' AND u.usuario_familiar_id IS NULL))
    AND (p.cod_sit IS NULL OR p.cod_sit <> '4')
    AND (p.principal IS NULL OR p.principal = 1 OR u.legajo IS NULL OR p.legajo <> TRIM(u.legajo))
    AND ${legajoActual} REGEXP '^[0-9]{1,9}$'
    AND ${nombreActual} <> ''`;

function ficha(f) {
  return {
    usuario_id: Number(f.usuario_id), legajo: String(f.legajo), nombre: f.nombre,
    documento: f.documento > 0 ? String(f.documento) : null,
    departamental_id: Number(f.departamental_id) || null,
    ...datosPadron(f),
  };
}

async function buscarPadron(db, { usuario_id, legajo, numero, nombre } = {}) {
  let condicion, params;
  let candidatos = "";
  if (Number.isSafeInteger(usuario_id) && usuario_id > 0 && /^\d{1,9}$/.test(legajo)) {
    condicion = `u.id = ? AND ${legajoActual} = ?`;
    params = [usuario_id, String(legajo)];
  } else if (/^\d{1,12}$/.test(numero)) {
    // Acotar por usuario antes del JOIN evita recorrer todos los legajos de
    // la réplica en cada identificación. Volver a filtrar el alias exacto.
    candidatos = `JOIN (
      SELECT id FROM usuario WHERE documento = ? OR TRIM(LEADING '0' FROM TRIM(legajo)) = ?
      UNION SELECT usuario_id FROM usuario_padron WHERE legajo = ? AND principal = 0
    ) elegidos ON elegidos.id = u.id`;
    condicion = `(u.documento = ? OR CAST(${legajoActual} AS UNSIGNED) = ?)`;
    const n = Number(numero);
    params = [n, String(n), String(n), n, n];
  } else if (typeof nombre === "string" && nombre.trim().length >= 3 && nombre.length <= 80) {
    condicion = `INSTR(${nombreActual}, ?) > 0`;
    params = [nombre.trim()];
  } else return [];
  const [filas] = await db.query(`${consulta(candidatos)} AND ${condicion} ORDER BY nombre, legajo LIMIT 10`, params);
  return filas.map(ficha);
}

async function obtenerPadron(db, versionAnterior) {
  const [filas] = await db.query(`${consulta()} ORDER BY u.id, legajo`);
  if (!filas.length) throw U.error("No hay datos de padrón para sincronizar.", 503);
  const personas = filas.map(ficha);
  const version = createHash("sha256").update(JSON.stringify(personas)).digest("hex");
  const total = personas.length;
  return version === versionAnterior ? { version, total, sin_cambios: true } : { version, total, personas };
}

async function enviarPadron(db, req, res) {
  // El middleware de predios-sync ya validó instalación, instancia y equipo.
  const p = req.predio;
  if (p.codigo !== "MIRAMAR" || p.escritor !== "LOCAL" || !p.instancia_id || !p.equipo_id) {
    throw U.error("La instalación no tiene acceso al padrón.", 403);
  }
  const datos = await obtenerPadron(db, req.query.version);
  if (datos.sin_cambios || !req.acceptsEncodings("gzip")) return res.json(datos);
  const contenido = await gzip(JSON.stringify(datos));
  return res.type("json").set("Content-Encoding", "gzip").send(contenido);
}

module.exports = { buscarPadron, obtenerPadron, enviarPadron };
