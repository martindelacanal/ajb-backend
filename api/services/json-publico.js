"use strict";

const { promisify } = require("node:util");
const zlib = require("node:zlib");
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// Sólo listados y contenidos públicos, nunca respuestas de sesión o de perfil.
// Negociar con Express mantiene el orden de preferencia y los q=0 del cliente.
async function enviarJsonPublico(res, datos) {
  res.status(200);
  res.vary?.("Accept-Encoding");
  const formato = res.req?.acceptsEncodings("br", "gzip", "identity");
  if (formato !== "br" && formato !== "gzip") return res.json(datos);

  const json = JSON.stringify(datos);
  res.type("application/json; charset=utf-8");
  if (Buffer.byteLength(json) < 2048) return res.send(json);

  // No bloquear el hilo de Node ni gastar CPU en los niveles de archivo.
  let contenido;
  try {
    contenido = formato === "br"
      ? await brotli(json, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
      : await gzip(json, { level: 4 });
  } catch {
    return res.send(json);
  }
  res.set("Content-Encoding", formato);
  return res.send(contenido);
}

module.exports = { enviarJsonPublico };
