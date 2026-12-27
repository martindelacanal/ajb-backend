/**
 * MÓDULO COSEGURO MÉDICO (reintegros a afiliados)
 *
 * Flujo de estados:
 *  1 Solicitud iniciada  -> el afiliado (o la departamental) carga el formulario
 *  2 Revisar solicitud   -> la departamental pide correcciones (el afiliado puede editar)
 *  3 Solicitud revisada  -> el afiliado reenvió la solicitud corregida
 *  4 Aprobado por departamental (a partir de acá el afiliado no edita más)
 *  5 Rechazado por departamental
 *  6 Solicitud cancelada (por el afiliado)
 *  7 Aprobado por servicios sociales (a partir de acá la departamental no edita más)
 *  8 Exportado para liquidar (interno; el afiliado lo ve como "Pendiente de acreditación")
 *  9 Pendiente de acreditación
 * 10 Liquidado (pago acreditado; fecha_pago desde el CSV del auditor)
 */
const { GRUPOS, normalizarCicCodigo, conGrupoVisual } = require("../data/coseguro-catalogo-631");
const { LIMITES_ARCHIVOS, ADJUNTO_OTROS, completarAdjuntos } = require("../data/coseguro-limites-archivos");
const {
  CATEGORIAS: CATEGORIAS_AFILIADO,
  GRUPO_ODONTOLOGIA,
  adjuntosEfectivos,
  categoriaPorCodigo,
} = require("../data/coseguro-categorias-afiliado");
const express = require("express");
const { exigirAltaParaUsuario } = require("../security/restricciones-cuenta");
const { notificarParticipantesChat } = require("../services/chat-notificaciones");
const { crearNotificacion } = require("../services/notificaciones");
const { generarConstanciaReintegro } = require("../services/coseguro-constancia");
const { prepararTesoreria, MAX_SOLICITUDES_TESORERIA, GRUPOS: GRUPOS_TESORERIA } = require("../services/coseguro-tesoreria");
const { ESTADOS_CON_AUTORIZACION, importeNeto, sqlImportesCoseguro } = require("../services/coseguro-importes");
const { SQL_IMPORTE_AUTORIZADO, SQL_IMPORTE_NETO, SQL_IMPORTE_REINTEGRO } = sqlImportesCoseguro();
const router = express.Router();
const mysqlConnection = require("../connection/connection");
const { registrarErrorRuta } = require("../services/errores");
const jwt = require("jsonwebtoken");
const { verificarTokenConAutorizacionActual } = require("../security/autorizacion-sesion");
const multer = require("../security/multipart");
const crypto = require("crypto");
const moment = require("moment");
const archiver = require("archiver");
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const arca = require("../services/arca");
const { calcularPhashes, sonMismaImagen, parsearPhash } = require("../services/imagen-hash");
const {
  centavosANumero,
  decimalACentavos,
  decimalAPuntosBase,
  normalizarFechaCivil,
  validarCbu,
} = require("../services/valores-dominio");
const {
  archivarVersionReservaAntesDeReemplazo,
  cerrarGuardiaArchivoReserva,
  limpiarTokenGuardiaArchivoReserva,
} = require("../services/reserva-version-archivo");
const { DNI_MENSAJE, esDniValido } = require("../security/dni");
const {
  actualizarDatosUsuario,
  contextoDesdeRequest,
} = require("../services/usuarios-datos");
const { obtenerCambiosPendientesPorPersona, solicitarCambioFamiliar } = require("../services/familiares-cambios");
const { leerCodigoBuscado } = require("../services/busqueda-codigos");

// ---------------------------------------------------------------------------
// S3
// ---------------------------------------------------------------------------
const bucketName = process.env.BUCKET_NAME;
const s3 = new S3Client({
  credentials: {
    accessKeyId: process.env.ACCESS_KEY,
    secretAccessKey: process.env.SECRET_ACCESS_KEY,
  },
  region: process.env.BUCKET_REGION,
});
const S3_SIGNED_URL_EXPIRES_SECONDS = Number.parseInt(process.env.S3_SIGNED_URL_EXPIRES_SECONDS || "3600", 10);
const MAX_ARCHIVO_COSEGURO_BYTES = LIMITES_ARCHIVOS.peso_archivo_bytes;
const MAX_TOTAL_COSEGURO_BYTES = LIMITES_ARCHIVOS.peso_total_bytes;
const MAX_FIRMA_BYTES = 2 * 1024 * 1024;

const MIME_IMAGEN_PERMITIDO = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);

function detectarMimeArchivo(buffer, { permitePdf = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp") {
    const marcas = buffer.toString("ascii", 8, Math.min(buffer.length, 40));
    if (/(heic|heix|hevc|hevx|mif1|msf1)/.test(marcas)) return "image/heic";
  }
  if (permitePdf && buffer.length >= 5 && buffer.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

function validarContenidoArchivo(file, { permitePdf = false } = {}) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0 || file.buffer.length > MAX_ARCHIVO_COSEGURO_BYTES) {
    return { error: "El archivo está vacío o supera el máximo de 5 MB" };
  }
  const mimeDetectado = detectarMimeArchivo(file.buffer, { permitePdf });
  const mimeDeclarado = file.mimetype === "image/jpg" ? "image/jpeg" : file.mimetype;
  if (!mimeDetectado || (!MIME_IMAGEN_PERMITIDO.has(mimeDetectado) && mimeDetectado !== "application/pdf")) {
    return { error: "Formato no permitido: usá JPEG, PNG, WebP, HEIC o PDF" };
  }
  if (mimeDetectado !== mimeDeclarado) return { error: "El contenido del archivo no coincide con el tipo declarado" };
  file.mimetype = mimeDetectado;
  return { mime: mimeDetectado };
}

function decodificarFirmaBase64(firmaBase64) {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp|heic));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(firmaBase64 || ""));
  if (!match || match[2].length % 4 !== 0 || match[2].length > Math.ceil(MAX_FIRMA_BYTES / 3) * 4) return null;
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > MAX_FIRMA_BYTES || buffer.toString("base64") !== match[2]) return null;
  const mimeDeclarado = match[1] === "image/jpg" ? "image/jpeg" : match[1];
  const mimeDetectado = detectarMimeArchivo(buffer);
  if (!mimeDetectado || mimeDetectado !== mimeDeclarado || !MIME_IMAGEN_PERMITIDO.has(mimeDetectado)) return null;
  return { buffer, mime: mimeDetectado };
}

async function uploadBufferToS3({ key, buffer, contentType }) {
  await s3.send(new PutObjectCommand({ Bucket: bucketName, Key: key, Body: buffer, ContentType: contentType }));
}

async function limpiarArchivosSubidos(keys) {
  await Promise.allSettled(keys.map((Key) => s3.send(new DeleteObjectCommand({ Bucket: bucketName, Key }))));
}

async function getObjectBufferFromS3(key) {
  try {
    const respuesta = await s3.send(new GetObjectCommand({ Bucket: bucketName, Key: key }));
    const chunks = [];
    for await (const chunk of respuesta.Body) chunks.push(chunk);
    return { buffer: Buffer.concat(chunks), contentType: respuesta.ContentType || "application/octet-stream" };
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NoSuchKey") return null;
    throw error;
  }
}

async function getSignedFileUrlFromS3(key) {
  if (!key) return null;
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucketName, Key: key }), {
    expiresIn: Number.isFinite(S3_SIGNED_URL_EXPIRES_SECONDS) ? S3_SIGNED_URL_EXPIRES_SECONDS : 3600,
  });
}

async function subirArchivoCoseguro(file, prefijo) {
  const validacion = validarContenidoArchivo(file, { permitePdf: true });
  if (validacion.error) throw crearErrorHttp(validacion.error, 400);
  const extension = extensionSegura(file.originalname, file.mimetype);
  const key = `coseguro/${prefijo}_${Date.now()}_${crypto.randomBytes(6).toString("hex")}.${extension}`;
  await uploadBufferToS3({ key, buffer: file.buffer, contentType: file.mimetype });
  return key;
}

async function subirFirmaBase64(firmaBase64) {
  const firma = decodificarFirmaBase64(firmaBase64);
  if (!firma) throw crearErrorHttp("La firma debe ser una imagen JPEG, PNG, WebP o HEIC válida de hasta 2 MB", 400);
  const extension = extensionSegura(null, firma.mime);
  const key = `coseguro/firma_${Date.now()}_${crypto.randomBytes(6).toString("hex")}.${extension}`;
  await uploadBufferToS3({ key, buffer: firma.buffer, contentType: firma.mime });
  return key;
}

const EXTENSION_POR_MIME = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

function extensionSegura(nombre, mime) {
  const extension = EXTENSION_POR_MIME[mime === "image/jpg" ? "image/jpeg" : mime];
  if (!extension) throw crearErrorHttp("Formato de archivo no permitido", 400);
  return extension;
}

// ---------------------------------------------------------------------------
// Multer (memoria). Los campos de archivos llegan con fieldname = clave del slot
// (RECETA, TICKET_FISCAL, TROQUEL, BONO_FRENTE, ...) para que cada casilla sea específica.
// ---------------------------------------------------------------------------
const SLOTS_VALIDOS = [
  "RECETA", "TICKET_FISCAL", "TROQUEL", "DETALLE_COMPRA", "PRESCRIPCION", "FACTURA",
  "BONO_FRENTE", "BONO_DORSO", "PARTIDA_NACIMIENTO", "DNI_RECIEN_NACIDO", "COMPROBANTE",
  "DOCUMENTACION", "EXTRA", "INFORME", "ESTUDIOS", ADJUNTO_OTROS.key,
];

// Cortar el lote mientras se recibe evita almacenar hasta 100 MB antes de validarlo.
function almacenamientoCoseguro() {
  return {
    _handleFile(req, file, callback) {
      let chunks = [];
      let size = 0;
      let terminado = false;
      const finalizar = (error, resultado) => {
        if (terminado) return;
        terminado = true;
        if (error) chunks = [];
        callback(error, resultado);
      };
      file.stream.on("data", (chunk) => {
        if (terminado) return;
        req.coseguroBytesRecibidos = (req.coseguroBytesRecibidos || 0) + chunk.length;
        if (req.coseguroBytesRecibidos > MAX_TOTAL_COSEGURO_BYTES) {
          finalizar(crearErrorHttp("Los archivos superan el máximo total de 50 MB", 400));
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      file.stream.on("error", (error) => finalizar(error));
      file.stream.on("end", () => {
        if (terminado) return;
        const buffer = Buffer.concat(chunks);
        chunks = [];
        finalizar(null, { buffer, size });
      });
    },
    _removeFile(req, file, callback) {
      delete file.buffer;
      callback(null);
    },
  };
}

const uploadCoseguro = multer({
  storage: almacenamientoCoseguro(),
  limits: { files: LIMITES_ARCHIVOS.total, fileSize: MAX_ARCHIVO_COSEGURO_BYTES, fieldSize: Math.ceil(MAX_FIRMA_BYTES / 3) * 4 + 256 },
  fileFilter: (req, file, cb) => {
    const slot = String(file.fieldname || "").toUpperCase();
    if (/^\/coseguro\/solicitudes(?:\/\d+)?$/.test(req.path) && !SLOTS_VALIDOS.includes(slot)) {
      return cb(new Error("Tipo de comprobante no permitido"));
    }
    req.coseguroCantidadPorSlot ||= new Map();
    const cantidad = (req.coseguroCantidadPorSlot.get(slot) || 0) + 1;
    if (cantidad > LIMITES_ARCHIVOS.por_tipo) return cb(new Error("Podés subir hasta 5 archivos por tipo de comprobante"));
    req.coseguroCantidadPorSlot.set(slot, cantidad);
    const mime = file.mimetype === "image/jpg" ? "image/jpeg" : file.mimetype;
    const esImagen = MIME_IMAGEN_PERMITIDO.has(mime);
    const esPdf = file.mimetype === "application/pdf";
    if (!esImagen && !esPdf) return cb(new Error("Solo se permiten JPEG, PNG, WebP, HEIC o PDF"));
    return cb(null, true);
  },
});

// Multer arma los errores de límite en inglés ("File too large", "Too many files",
// "Field value too long"…) y el front los muestra tal cual: se traducen por código.
// Los errores propios del fileFilter ya vienen en español y se respetan.
function mensajeErrorMulter(error, porDefecto, mensajes = {}) {
  if (!(error instanceof multer.MulterError)) return error?.message || porDefecto;
  if (error.code === "LIMIT_FILE_SIZE" && mensajes.tamanio) return mensajes.tamanio;
  if ((error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") && mensajes.cantidad) return mensajes.cantidad;
  if (error.code === "LIMIT_FIELD_VALUE" && mensajes.campo) return mensajes.campo;
  return porDefecto;
}

function manejarUploadCoseguro(req, res, next) {
  uploadCoseguro.any()(req, res, (error) => {
    if (error) {
      return res.status(400).json(mensajeErrorMulter(error, "No se pudieron procesar los archivos", {
        tamanio: `Cada archivo puede pesar hasta ${MAX_ARCHIVO_COSEGURO_BYTES / 1024 / 1024} MB`,
        cantidad: "La solicitud puede tener hasta 20 archivos",
        campo: `La firma puede pesar hasta ${MAX_FIRMA_BYTES / 1024 / 1024} MB`,
      }));
    }
    const totalBytes = (req.files || []).reduce((total, file) => total + (file.buffer?.length || 0), 0);
    if (totalBytes > MAX_TOTAL_COSEGURO_BYTES) return res.status(400).json("Los archivos superan el máximo total de 50 MB");
    for (const file of req.files || []) {
      const validacion = validarContenidoArchivo(file, { permitePdf: true });
      if (validacion.error) return res.status(400).json(validacion.error);
    }
    return next();
  });
}

// Upload específico para el CSV de liquidación del banco
const uploadCsv = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const mimesValidos = ["text/csv", "application/vnd.ms-excel", "text/plain", "application/csv", "application/octet-stream"];
    const esCsv = mimesValidos.includes(file.mimetype) || /\.(csv|txt)$/i.test(file.originalname || "");
    if (!esCsv) return cb(new Error("Subí un archivo CSV (separado por punto y coma)"));
    return cb(null, true);
  },
});

function manejarUploadCsv(req, res, next) {
  uploadCsv.any()(req, res, (error) => {
    if (error) {
      return res.status(400).json(mensajeErrorMulter(error, "No se pudo procesar el archivo CSV", {
        tamanio: "El archivo CSV puede pesar hasta 5 MB",
        cantidad: "Subí un solo archivo CSV",
      }));
    }
    return next();
  });
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
function verifyToken(req, res, next) {
  return verificarTokenConAutorizacionActual({
    req,
    res,
    next,
    jwt,
    jwtSecret: process.env.JWT_SECRET,
    db: mysqlConnection.promise(),
    mensajeAuthorization: "Tu sesión no es válida. Volvé a iniciar sesión.",
  });
}

function getCabecera(req) {
  return JSON.parse(req.data.data);
}

const ROLES_STAFF = ["admin", "departamental", "admin-central", "auditor"];
const ROLES_GESTION = ["admin", "departamental", "admin-central"];

// Áreas por usuario: los roles departamental y admin-central pueden estar limitados a
// Turismo y/o Coseguro (usuario.area_turismo / usuario.area_coseguro, asignadas por el
// admin). Acá solo importa el área Coseguro: un empleado "departamental con turismo"
// no puede gestionar reintegros ni subsidios de Servicios Sociales. Los tokens emitidos
// antes de la migración no traen los flags y se tratan como habilitados (default 1).
const ROLES_CON_AREA = ["departamental", "admin-central"];

function tieneAreaCoseguro(cabecera) {
  if (cabecera.rol === "afiliado") {
    const valorModulo = cabecera.modulo_coseguro;
    return valorModulo === undefined || valorModulo === null || Number(valorModulo) === 1;
  }
  if (!ROLES_CON_AREA.includes(cabecera.rol)) return true;
  return cabecera.area_coseguro === undefined || cabecera.area_coseguro === null || Number(cabecera.area_coseguro) === 1;
}

// ---------------------------------------------------------------------------
// Estados y permisos
// ---------------------------------------------------------------------------
const ESTADO = {
  INICIADA: 1,
  REVISAR: 2,
  REVISADA: 3,
  APROBADA_DEPTO: 4,
  RECHAZADA_DEPTO: 5,
  CANCELADA: 6,
  APROBADA_CENTRAL: 7,
  EXPORTADO: 8,
  PENDIENTE_ACREDITACION: 9,
  LIQUIDADO: 10,
  RECHAZADA_CENTRAL: 11,
};

// Estados en los que cada rol puede editar los datos de la solicitud
const ESTADOS_EDICION_POR_ROL = {
  afiliado: [ESTADO.INICIADA, ESTADO.REVISAR],
  departamental: [ESTADO.INICIADA, ESTADO.REVISAR, ESTADO.REVISADA, ESTADO.APROBADA_DEPTO],
  "admin-central": [ESTADO.APROBADA_DEPTO, ESTADO.APROBADA_CENTRAL],
  admin: [ESTADO.INICIADA, ESTADO.REVISAR, ESTADO.REVISADA, ESTADO.APROBADA_DEPTO, ESTADO.APROBADA_CENTRAL],
};

// Estados en los que cada rol puede eliminar la solicitud (antes de aprobación central)
const ESTADOS_ELIMINACION_POR_ROL = {
  departamental: [ESTADO.INICIADA, ESTADO.REVISAR, ESTADO.REVISADA, ESTADO.APROBADA_DEPTO, ESTADO.RECHAZADA_DEPTO, ESTADO.CANCELADA],
  admin: [ESTADO.INICIADA, ESTADO.REVISAR, ESTADO.REVISADA, ESTADO.APROBADA_DEPTO, ESTADO.RECHAZADA_DEPTO, ESTADO.CANCELADA],
};

function transicionesDisponibles(cabecera, estadoId, esPropia) {
  if (!tieneAreaCoseguro(cabecera)) return [];
  const rol = cabecera.rol;
  switch (rol) {
    case "afiliado":
      return esPropia && [ESTADO.INICIADA, ESTADO.REVISAR, ESTADO.REVISADA].includes(estadoId) ? [ESTADO.CANCELADA] : [];
    case "departamental":
      return ({
        [ESTADO.INICIADA]: [ESTADO.APROBADA_DEPTO, ESTADO.REVISAR, ESTADO.RECHAZADA_DEPTO],
        [ESTADO.REVISAR]: [ESTADO.APROBADA_DEPTO, ESTADO.RECHAZADA_DEPTO],
        [ESTADO.REVISADA]: [ESTADO.APROBADA_DEPTO, ESTADO.REVISAR, ESTADO.RECHAZADA_DEPTO],
        [ESTADO.APROBADA_DEPTO]: [ESTADO.REVISAR, ESTADO.RECHAZADA_DEPTO],
      })[estadoId] || [];
    case "admin-central":
      return ({
        [ESTADO.APROBADA_DEPTO]: [ESTADO.APROBADA_CENTRAL, ESTADO.REVISAR, ESTADO.RECHAZADA_CENTRAL],
        [ESTADO.APROBADA_CENTRAL]: [ESTADO.PENDIENTE_ACREDITACION],
        [ESTADO.EXPORTADO]: [ESTADO.PENDIENTE_ACREDITACION],
      })[estadoId] || [];
    case "auditor":
      return ({
        [ESTADO.APROBADA_CENTRAL]: [ESTADO.PENDIENTE_ACREDITACION],
        [ESTADO.EXPORTADO]: [ESTADO.PENDIENTE_ACREDITACION],
      })[estadoId] || [];
    case "admin":
      return ({
        [ESTADO.INICIADA]: [ESTADO.APROBADA_DEPTO, ESTADO.REVISAR, ESTADO.RECHAZADA_DEPTO],
        [ESTADO.REVISAR]: [ESTADO.APROBADA_DEPTO, ESTADO.RECHAZADA_DEPTO],
        [ESTADO.REVISADA]: [ESTADO.APROBADA_DEPTO, ESTADO.REVISAR, ESTADO.RECHAZADA_DEPTO],
        [ESTADO.APROBADA_DEPTO]: [ESTADO.APROBADA_CENTRAL, ESTADO.REVISAR, ESTADO.RECHAZADA_CENTRAL],
        [ESTADO.APROBADA_CENTRAL]: [ESTADO.PENDIENTE_ACREDITACION],
        [ESTADO.EXPORTADO]: [ESTADO.PENDIENTE_ACREDITACION, ESTADO.LIQUIDADO],
        [ESTADO.PENDIENTE_ACREDITACION]: [ESTADO.LIQUIDADO],
      })[estadoId] || [];
    default:
      return [];
  }
}

function puedeVerSolicitud(cabecera, solicitud) {
  if (!tieneAreaCoseguro(cabecera)) return false;
  switch (cabecera.rol) {
    case "admin":
    case "admin-central":
      return true;
    case "auditor":
      return [ESTADO.APROBADA_CENTRAL, ESTADO.EXPORTADO, ESTADO.PENDIENTE_ACREDITACION, ESTADO.LIQUIDADO].includes(solicitud.estado_id);
    case "departamental":
      return idsPositivosIguales(solicitud.departamental_id, cabecera.departamental_id);
    case "afiliado":
      return idsPositivosIguales(solicitud.usuario_id, cabecera.id);
    default:
      return false;
  }
}

function puedeEditarSolicitud(cabecera, solicitud) {
  if (!tieneAreaCoseguro(cabecera)) return false;
  const estados = ESTADOS_EDICION_POR_ROL[cabecera.rol] || [];
  if (!estados.includes(solicitud.estado_id)) return false;
  if (cabecera.rol === "afiliado") return idsPositivosIguales(solicitud.usuario_id, cabecera.id);
  if (cabecera.rol === "departamental") return idsPositivosIguales(solicitud.departamental_id, cabecera.departamental_id);
  return true;
}

function puedeEliminarSolicitud(cabecera, solicitud) {
  if (!tieneAreaCoseguro(cabecera)) return false;
  if (solicitud.fecha_aprobacion_central || solicitud.aprobado_central_usuario_id) return false;
  const estados = ESTADOS_ELIMINACION_POR_ROL[cabecera.rol] || [];
  if (!estados.includes(solicitud.estado_id)) return false;
  if (cabecera.rol === "departamental") return idsPositivosIguales(solicitud.departamental_id, cabecera.departamental_id);
  return cabecera.rol === "admin";
}

// ---------------------------------------------------------------------------
// Validaciones locales (sin servicios externos)
// ---------------------------------------------------------------------------
function validarCuit(cuit) {
  const limpio = String(cuit || "").replace(/\D/g, "");
  if (limpio.length !== 11) return false;
  const mult = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let suma = 0;
  for (let i = 0; i < 10; i++) suma += Number(limpio[i]) * mult[i];
  let verificador = 11 - (suma % 11);
  if (verificador === 11) verificador = 0;
  if (verificador === 10) verificador = 9; // regla especial ARCA
  return verificador === Number(limpio[10]);
}

function normalizarTexto(valor) {
  if (valor === undefined || valor === null) return null;
  const texto = String(valor).trim();
  return texto === "" ? null : texto;
}

function normalizarDigitos(valor, maxLargo) {
  const texto = String(valor || "").replace(/\D/g, "");
  if (texto === "") return null;
  return maxLargo ? texto.slice(0, maxLargo) : texto;
}

const MAX_DECIMAL_12_2_CENTAVOS = 999_999_999_999;
const BLOQUEO_DUPLICADOS_COSEGURO = "ajb:coseguro:duplicados:v1";
const SEGUNDOS_ESPERA_BLOQUEO_DUPLICADOS = 10;

function normalizarIdPositivo(valor) {
  if (typeof valor === "number") {
    return Number.isSafeInteger(valor) && valor > 0 ? valor : null;
  }
  if (typeof valor !== "string") return null;
  const texto = valor.trim();
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

function normalizarEnteroSeguro(valor, { minimo = 0, maximo = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(minimo) || !Number.isSafeInteger(maximo) || minimo > maximo) return null;
  if (typeof valor === "number") {
    return Number.isSafeInteger(valor) && valor >= minimo && valor <= maximo ? valor : null;
  }
  if (typeof valor !== "string") return null;
  const texto = valor.trim();
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return Number.isSafeInteger(numero) && numero >= minimo && numero <= maximo ? numero : null;
}

function valorOpcionalInformado(valor) {
  return valor !== undefined && valor !== null && !(typeof valor === "string" && valor.trim() === "");
}

function normalizarIdOpcional(valor, nombre) {
  if (!valorOpcionalInformado(valor)) return null;
  const id = normalizarIdPositivo(valor);
  if (id === null) throw crearErrorHttp(`${nombre} inválido`, 400);
  return id;
}

function normalizarListaIdsPositivos(valor, { maximoItems = 500 } = {}) {
  if (typeof valor === "number") valor = [valor];
  if (typeof valor === "string" && valor.trim().startsWith("[")) {
    try { valor = JSON.parse(valor); } catch (_) { return null; }
  }
  const items = Array.isArray(valor)
    ? valor
    : typeof valor === "string"
      ? valor.split(",")
      : null;
  if (!items || items.length === 0 || items.length > maximoItems) return null;
  const ids = items.map((item) => normalizarIdPositivo(item));
  if (ids.some((id) => id === null)) return null;
  return [...new Set(ids)];
}

function normalizarDepartamentalesFiltro(filtros) {
  const valor = filtros.departamental_ids ?? filtros.departamental_id;
  if (!valorOpcionalInformado(valor) || (Array.isArray(valor) && valor.length === 0)) return null;
  const ids = normalizarListaIdsPositivos(valor);
  if (!ids) throw crearErrorHttp("Departamental inválida", 400);
  return ids;
}

function normalizarCicFiltro(valor) {
  if (!valorOpcionalInformado(valor)) return null;
  const codigo = normalizarCicCodigo(valor);
  if (!codigo) throw crearErrorHttp("C.I.C. inválido: ingresá un código numérico entero o con un punto", 400);
  return codigo;
}

async function guardarConceptosSolicitud(connection, solicitudId, ids) {
  await connection.query("DELETE FROM coseguro_solicitud_concepto WHERE solicitud_id = ?", [solicitudId]);
  for (const id of ids) {
    await connection.query("INSERT INTO coseguro_solicitud_concepto (solicitud_id, concepto_id) VALUES (?, ?)", [solicitudId, id]);
  }
}

async function completarConceptosSolicitudes(db, solicitudes) {
  if (!solicitudes.length) return solicitudes;
  const [filas] = await db.query(
    `SELECT sc.solicitud_id, c.id, c.nombre FROM coseguro_solicitud_concepto sc
     INNER JOIN coseguro_concepto c ON c.id = sc.concepto_id
     WHERE sc.solicitud_id IN (${solicitudes.map(() => "?").join(",")}) ORDER BY c.nombre, c.id`,
    solicitudes.map((solicitud) => solicitud.id)
  );
  // La descarga puede incluir toda la bandeja. Agrupar una sola vez evita
  // recorrer todos los conceptos por cada solicitud del informe.
  const porSolicitud = new Map();
  for (const { solicitud_id, id, nombre } of filas) {
    if (!porSolicitud.has(solicitud_id)) porSolicitud.set(solicitud_id, []);
    porSolicitud.get(solicitud_id).push({ id, nombre });
  }
  for (const solicitud of solicitudes) {
    const conceptos = porSolicitud.get(solicitud.id) || [];
    solicitud.conceptos = conceptos;
    solicitud.concepto_ids = conceptos.map(({id}) => id);
    solicitud.concepto = conceptos.map(({nombre}) => nombre).join(", ") || solicitud.concepto || null;
  }
  return solicitudes;
}

function idsPositivosIguales(izquierda, derecha) {
  const idIzquierda = normalizarIdPositivo(izquierda);
  const idDerecha = normalizarIdPositivo(derecha);
  return idIzquierda !== null && idDerecha !== null && idIzquierda === idDerecha;
}

function normalizarBooleanoOpcional(valor, nombre) {
  if (!valorOpcionalInformado(valor)) return false;
  if (valor === true || valor === 1 || valor === "1" || valor === "true") return true;
  if (valor === false || valor === 0 || valor === "0" || valor === "false") return false;
  throw crearErrorHttp(`${nombre} inválido`, 400);
}

function normalizarFechaFiltro(valor, nombre) {
  if (!valorOpcionalInformado(valor)) return null;
  const fecha = normalizarFecha(valor);
  if (!fecha) throw crearErrorHttp(`${nombre} inválida`, 400);
  return fecha;
}

function normalizarImporteFiltro(valor, nombre) {
  if (!valorOpcionalInformado(valor)) return null;
  const importe = normalizarImporte(valor);
  if (importe === null) throw crearErrorHttp(`${nombre} inválido`, 400);
  return importe;
}

function validarRangoFiltros(desde, hasta, nombre) {
  if (desde !== null && hasta !== null && desde > hasta) {
    throw crearErrorHttp(`El rango de ${nombre} es inválido`, 400);
  }
}

function normalizarEstadosFiltro(valor) {
  if (!valorOpcionalInformado(valor) || (Array.isArray(valor) && valor.length === 0)) return null;
  const validos = new Set(Object.values(ESTADO));
  const ids = normalizarListaIdsPositivos(valor, { maximoItems: validos.size });
  if (!ids || ids.some((id) => !validos.has(id))) throw crearErrorHttp("Filtro de estados inválido", 400);
  return ids;
}

// Uno o varios afiliados: `usuario_ids` (lista) o el `usuario_id` de siempre
function normalizarUsuariosFiltro(filtros) {
  const valor = valorOpcionalInformado(filtros.usuario_ids) ? filtros.usuario_ids : filtros.usuario_id;
  if (!valorOpcionalInformado(valor) || (Array.isArray(valor) && valor.length === 0)) return null;
  const ids = normalizarListaIdsPositivos(valor, { maximoItems: 100 });
  if (!ids) throw crearErrorHttp("Usuario inválido", 400);
  return ids;
}

// Imputaciones elegidas en los filtros (C.I.C., «Totales por imputación» del tablero).
// `sin-imputar` pide las solicitudes que todavía no tienen cuenta contable.
const IMPUTACION_SIN_IMPUTAR = "sin-imputar";
// La misma cuenta con la que el tablero agrupa: el C.I.C. de la solicitud o el de su imputación
const SQL_CIC_SOLICITUD = "COALESCE(s.cic_codigo, (SELECT ic.codigo FROM coseguro_imputacion ic WHERE ic.id = s.imputacion_id))";

function normalizarImputacionesFiltro(valor) {
  if (!valorOpcionalInformado(valor) || (Array.isArray(valor) && valor.length === 0)) return null;
  const items = Array.isArray(valor) ? valor : String(valor).split(",");
  if (items.length > 200) throw crearErrorHttp("Elegí menos imputaciones", 400);
  const codigos = new Set();
  let sinImputar = false;
  for (const item of items) {
    const texto = String(item ?? "").trim();
    if (texto === IMPUTACION_SIN_IMPUTAR) {
      sinImputar = true;
      continue;
    }
    const codigo = normalizarCicCodigo(texto);
    if (!codigo) throw crearErrorHttp("Imputación inválida: ingresá un C.I.C. numérico entero o con un punto", 400);
    codigos.add(codigo);
  }
  return { codigos: [...codigos], sinImputar };
}

function condicionImputaciones(filtro) {
  const partes = [];
  const params = [];
  if (filtro.codigos.length) {
    partes.push(`${SQL_CIC_SOLICITUD} IN (${filtro.codigos.map(() => "?").join(",")})`);
    params.push(...filtro.codigos);
  }
  if (filtro.sinImputar) partes.push(`${SQL_CIC_SOLICITUD} IS NULL`);
  return { sql: `(${partes.join(" OR ")})`, params };
}

// Posibles duplicados (mismo comprobante o mismo archivo en otra solicitud activa): la misma
// marca en el listado, la exportación y el tablero. Semántica de buscarDuplicadosComprobante:
// mismo número y (mismo afiliado o mismo emisor, tolerando cargas sin CUIT).
const SQL_POSIBLES_DUPLICADOS = `(
      SELECT COUNT(DISTINCT s2.id) FROM coseguro_solicitud s2
      WHERE s2.id <> s.id AND s2.eliminado = 0 AND s2.estado_id NOT IN (${ESTADO.RECHAZADA_DEPTO}, ${ESTADO.CANCELADA}, ${ESTADO.RECHAZADA_CENTRAL})
        AND s2.comprobante_numero = s.comprobante_numero
        AND (s2.usuario_id = s.usuario_id OR s2.emisor_cuit = s.emisor_cuit OR s2.emisor_cuit IS NULL OR s.emisor_cuit IS NULL)
        AND (s2.comprobante_pto_venta = s.comprobante_pto_venta OR s2.comprobante_pto_venta IS NULL OR s.comprobante_pto_venta IS NULL)
    ) + (
      SELECT COUNT(DISTINCT a2.solicitud_id) FROM coseguro_archivo a1
      INNER JOIN coseguro_archivo a2 ON (a2.sha256 = a1.sha256 OR (a1.phash IS NOT NULL AND a2.phash = a1.phash)) AND a2.solicitud_id <> a1.solicitud_id
      INNER JOIN coseguro_solicitud s3 ON s3.id = a2.solicitud_id AND s3.eliminado = 0 AND s3.estado_id NOT IN (${ESTADO.RECHAZADA_DEPTO}, ${ESTADO.CANCELADA}, ${ESTADO.RECHAZADA_CENTRAL})
      WHERE a1.solicitud_id = s.id
    )`;

function importeACentavos(valor, { permiteCero = true } = {}) {
  if (typeof valor !== "number" && typeof valor !== "string") return null;
  const centavos = decimalACentavos(valor, { permiteCero, permiteNegativo: false });
  if (centavos === null || centavos > MAX_DECIMAL_12_2_CENTAVOS) return null;
  return centavos;
}

function normalizarImporte(valor, opciones = {}) {
  const centavos = importeACentavos(valor, opciones);
  return centavos === null ? null : centavosANumero(centavos);
}

const ERROR_OTRA_COBERTURA = "El importe de otra cobertura debe estar entre 0 y el total del comprobante, con hasta dos decimales";

function normalizarOtraCobertura(valor, importe) {
  const total = importeACentavos(importe);
  const centavos = valorOpcionalInformado(valor) ? importeACentavos(valor) : 0;
  return total === null || centavos === null || centavos > total ? null : centavosANumero(centavos);
}

function mismoValorSolicitud(campo, anterior, nuevo) {
  if (campo.startsWith("importe")) return importeACentavos(anterior) === importeACentavos(nuevo);
  return String(anterior ?? "") === String(nuevo ?? "");
}

function crearErrorHttp(mensaje, statusCode = 400) {
  const error = new Error(mensaje);
  error.statusCode = statusCode;
  return error;
}

async function adquirirBloqueoDuplicados(connection) {
  const [rows] = await connection.query(
    "SELECT GET_LOCK(?, ?) AS adquirido",
    [BLOQUEO_DUPLICADOS_COSEGURO, SEGUNDOS_ESPERA_BLOQUEO_DUPLICADOS]
  );
  if (Number(rows?.[0]?.adquirido) !== 1) {
    throw crearErrorHttp("No se pudo validar el comprobante por concurrencia. Intentá nuevamente.", 409);
  }
  return true;
}

async function liberarBloqueoDuplicados(connection) {
  if (!connection) return;
  try {
    await connection.query("SELECT RELEASE_LOCK(?) AS liberado", [BLOQUEO_DUPLICADOS_COSEGURO]);
  } catch (error) {
    console.error("No se pudo liberar el bloqueo de duplicados de coseguro:", error.message);
  }
}

// Cobertura automática: cada tipo de reintegro puede definir un porcentaje de cobertura
// (con tope opcional en pesos). Devuelve la foto {porcentaje, estimado} que se guarda en
// la solicitud para que cambios posteriores de configuración no alteren trámites en curso.
// En tipos con modo MANUAL no hay estimación: el importe lo define Servicios Sociales.
function calcularReintegroEstimado(tipo, importe) {
  const sinEstimacion = { porcentaje: null, estimado: null };
  if (!tipo || tipo.modo_cobertura !== "PORCENTAJE" || importe === null || importe === undefined) return sinEstimacion;
  const importeCentavos = importeACentavos(importe);
  const porcentajePuntosBase = decimalAPuntosBase(tipo.porcentaje_cobertura);
  if (importeCentavos === null || porcentajePuntosBase === null || porcentajePuntosBase <= 0) return sinEstimacion;

  let estimadoCentavos = Number(
    (BigInt(importeCentavos) * BigInt(porcentajePuntosBase) + 5000n) / 10000n
  );
  const tieneTope = tipo.tope_reintegro !== null && tipo.tope_reintegro !== undefined && tipo.tope_reintegro !== "";
  const topeCentavos = tieneTope ? importeACentavos(tipo.tope_reintegro, { permiteCero: false }) : null;
  if (tieneTope && topeCentavos === null) return sinEstimacion;
  if (topeCentavos !== null) estimadoCentavos = Math.min(estimadoCentavos, topeCentavos);
  if (estimadoCentavos > MAX_DECIMAL_12_2_CENTAVOS) return sinEstimacion;

  return {
    porcentaje: porcentajePuntosBase / 100,
    estimado: centavosANumero(estimadoCentavos),
  };
}

function coberturaParaSolicitud(tipo, solicitud, importe, otraCobertura = 0) {
  const neto = importeNeto({ importe, importe_otra_cobertura: otraCobertura });
  if (!solicitud || !idsPositivosIguales(tipo.id, solicitud.tipo_reintegro_id)) {
    return { ...calcularReintegroEstimado(tipo, neto), modo: tipo.modo_cobertura, tope: tipo.tope_reintegro ?? null, fecha: moment().utcOffset(-180).format("YYYY-MM-DD HH:mm:ss"), origen: "CONFIGURACION" };
  }
  const modo = solicitud.modo_cobertura_aplicado || (solicitud.porcentaje_cobertura_aplicado != null ? "PORCENTAJE" : "MANUAL");
  const tope = solicitud.tope_reintegro_aplicado ?? null;
  // Una corrección ajena al importe no debe modificar la estimación histórica.
  const mismosImportes = neto === importeNeto(solicitud);
  const calculo = mismosImportes
    ? { porcentaje: solicitud.porcentaje_cobertura_aplicado ?? null, estimado: solicitud.importe_estimado ?? null }
    : calcularReintegroEstimado({ modo_cobertura: modo, porcentaje_cobertura: solicitud.porcentaje_cobertura_aplicado, tope_reintegro: tope }, neto);
  return { ...calculo, modo, tope, fecha: solicitud.cobertura_fecha_aplicada || null, origen: solicitud.cobertura_origen_aplicado || "LEGADO" };
}

async function obtenerTitularReasignacion(db, cabecera, solicitud, body, { bloquear = false } = {}) {
  const usuarioId = body.usuario_id === undefined ? Number(solicitud.usuario_id) : normalizarIdPositivo(body.usuario_id);
  if (!usuarioId) throw crearErrorHttp("Afiliado inválido", 400);
  if (idsPositivosIguales(usuarioId, solicitud.usuario_id)) return { id: usuarioId, departamental_id: solicitud.departamental_id };
  if (!ROLES_GESTION.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
    throw crearErrorHttp("No tenés permisos para reasignar la solicitud", 403);
  }
  const [usuarios] = await db.query(
    `SELECT u.id, u.departamental_id, u.habilitado, u.usuario_familiar_id, u.nombre, u.apellido, u.cuil, u.cbu, r.nombre AS rol
     FROM usuario u INNER JOIN rol r ON r.id = u.rol_id WHERE u.id = ?${bloquear ? " FOR UPDATE" : ""}`, [usuarioId]
  );
  const titular = usuarios[0];
  if (!titular) throw crearErrorHttp("Afiliado no encontrado", 404);
  if (titular.rol !== "afiliado" || titular.habilitado !== "Y" || titular.usuario_familiar_id != null) {
    throw crearErrorHttp("El titular debe ser un afiliado principal habilitado", 422);
  }
  if (cabecera.rol === "departamental" && !idsPositivosIguales(titular.departamental_id, cabecera.departamental_id)) {
    throw crearErrorHttp("El afiliado pertenece a otra departamental", 403);
  }
  for (const [campo, etiqueta] of [["cuil_afiliado", "CUIL"], ["cbu", "CBU"]]) {
    const datoNuevo = normalizarDigitos(body[campo], campo === "cbu" ? 22 : 11);
    const datoAnterior = normalizarDigitos(solicitud[campo], campo === "cbu" ? 22 : 11);
    const datoTitular = normalizarDigitos(titular[campo === "cuil_afiliado" ? "cuil" : "cbu"], campo === "cbu" ? 22 : 11);
    if (datoNuevo && datoNuevo === datoAnterior && datoNuevo !== datoTitular) {
      throw crearErrorHttp(`Revisá el ${etiqueta} del nuevo afiliado: no se pueden trasladar los datos del titular anterior`, 400);
    }
  }
  return titular;
}

function validarAprobacionDepartamental(cabecera, solicitud) {
  if (!["departamental", "admin"].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
    throw crearErrorHttp("No tenés permisos para aprobar por departamental", 403);
  }
  if (!transicionesDisponibles(cabecera, solicitud.estado_id, false).includes(ESTADO.APROBADA_DEPTO) || !puedeVerSolicitud(cabecera, solicitud)) {
    throw crearErrorHttp("La solicitud no puede aprobarse por departamental en su estado actual", 409);
  }
}

async function validarSolicitudParaAprobacionDepartamental(db, cabecera, solicitud) {
  const [conceptos] = await db.query("SELECT concepto_id FROM coseguro_solicitud_concepto WHERE solicitud_id = ? ORDER BY concepto_id", [solicitud.id]);
  const validacion = await validarDatosSolicitud(db, cabecera, {
    ...solicitud, concepto_ids: conceptos.map((c) => c.concepto_id),
    fecha_comprobante: solicitud.fecha_comprobante instanceof Date ? moment(solicitud.fecha_comprobante).format("YYYY-MM-DD") : solicitud.fecha_comprobante,
  }, { usuarioId: solicitud.usuario_id, fechaOriginal: solicitud.fecha_comprobante, categoriaActual: solicitud.categoria_codigo });
  const [archivos] = await db.query("SELECT id, tipo_adjunto, sha256, archivo, tamanio FROM coseguro_archivo WHERE solicitud_id = ? FOR UPDATE", [solicitud.id]);
  if (!archivos.length) validacion.errores.push("La solicitud debe conservar al menos un comprobante adjunto");
  for (const adjunto of validacion.tipo ? validacion.adjuntos : []) {
    if (Number(adjunto.requerido) === 1 && !archivos.some((archivo) => archivo.tipo_adjunto === adjunto.key)) validacion.errores.push(`Falta adjuntar: ${adjunto.label}`);
  }
  if (validacion.errores.length) throw crearErrorHttp(validacion.errores.join(" | "), 400);
}

async function notificarAprobacionDepartamental(connection, solicitud, estadoAnterior = ESTADO.INICIADA) {
  await notificarCambioEstadoAfiliado(connection, solicitud, estadoAnterior, ESTADO.APROBADA_DEPTO, null);
  await notificarUsuariosPorRol(connection, "admin-central", "COSEGURO_PARA_CONTROL",
    `Solicitud C-${solicitud.id} aprobada por departamental`,
    `La solicitud de reintegro C-${solicitud.id} quedó lista para el control de Servicios Sociales.`,
    { solicitud_id: solicitud.id, estado_id: ESTADO.APROBADA_DEPTO });
}

function normalizarFecha(valor) {
  return normalizarFechaCivil(valor);
}

// Formatos de fecha/hora aceptados en el CSV de liquidación del banco
const FORMATOS_FECHA_CSV = [
  "DD/MM/YYYY HH:mm:ss", "DD/MM/YYYY HH:mm", "DD/MM/YYYY H:mm", "DD/MM/YYYY",
  "D/M/YYYY HH:mm:ss", "D/M/YYYY HH:mm", "D/M/YYYY H:mm", "D/M/YYYY",
  "DD/MM/YY HH:mm:ss", "DD/MM/YY HH:mm", "DD/MM/YY",
  "DD-MM-YYYY HH:mm:ss", "DD-MM-YYYY HH:mm", "DD-MM-YYYY",
  "YYYY-MM-DD HH:mm:ss", "YYYY-MM-DDTHH:mm:ss", "YYYY-MM-DD HH:mm", "YYYY-MM-DD",
  "YYYY/MM/DD HH:mm:ss", "YYYY/MM/DD",
  "DD.MM.YYYY HH:mm:ss", "DD.MM.YYYY HH:mm", "DD.MM.YYYY",
];

function parsearFechaFlexible(valor) {
  const texto = String(valor || "").trim().replace(/\s+/g, " ").replace(/hs\.?$/i, "").trim();
  if (!texto) return null;
  // Número serial de Excel (días desde 1900-01-01)
  if (/^\d+([.,]\d+)?$/.test(texto)) {
    const serial = Number(texto.replace(",", "."));
    if (serial > 25569 && serial < 80000) {
      const ms = Math.round((serial - 25569) * 86400 * 1000);
      const fecha = moment.utc(ms);
      if (fecha.isValid()) return fecha.format("YYYY-MM-DD HH:mm:ss");
    }
    return null;
  }
  const parseado = moment(texto, FORMATOS_FECHA_CSV, true);
  if (parseado.isValid()) return parseado.format("YYYY-MM-DD HH:mm:ss");
  const iso = moment(texto, moment.ISO_8601, true);
  if (iso.isValid()) return iso.format("YYYY-MM-DD HH:mm:ss");
  return null;
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function parseJsonSeguro(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === "object") return valor;
  try {
    return JSON.parse(valor);
  } catch (e) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Historial y notificaciones
// ---------------------------------------------------------------------------
async function registrarHistorial(connection, datos) {
  await connection.query(
    `INSERT INTO coseguro_historial
       (solicitud_id, usuario_id, usuario_rol, tipo_operacion, estado_anterior_id, estado_nuevo_id,
        campo_modificado, valor_anterior, valor_nuevo, observacion)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      datos.solicitud_id,
      datos.usuario_id || null,
      datos.usuario_rol || null,
      datos.tipo_operacion,
      datos.estado_anterior_id || null,
      datos.estado_nuevo_id || null,
      datos.campo_modificado || null,
      datos.valor_anterior !== undefined && datos.valor_anterior !== null ? String(datos.valor_anterior) : null,
      datos.valor_nuevo !== undefined && datos.valor_nuevo !== null ? String(datos.valor_nuevo) : null,
      datos.observacion || null,
    ]
  );
}

async function insertarNotificacion(connection, usuarioId, tipo, titulo, mensaje, payload) {
  return crearNotificacion(connection, { usuarioId, tipo, titulo, mensaje, payload });
}

async function registrarReasignacion(connection, cabecera, solicitud, usuarioNuevoId) {
  const originalId = solicitud.usuario_original_id || solicitud.usuario_id;
  await registrarHistorial(connection, { solicitud_id: solicitud.id, usuario_id: cabecera.id, usuario_rol: cabecera.rol,
    tipo_operacion: "UPDATE", campo_modificado: "Afiliado titular", valor_anterior: solicitud.usuario_id, valor_nuevo: usuarioNuevoId,
    observacion: `Solicitud reasignada. Afiliado original: #${originalId}` });
  const destinatarios = new Set([Number(originalId), Number(solicitud.usuario_id), Number(usuarioNuevoId)]);
  for (const usuarioId of destinatarios) {
    await insertarNotificacion(connection, usuarioId, "COSEGURO_REASIGNADA", `Solicitud de reintegro C-${solicitud.id} reasignada`,
      usuarioId === Number(usuarioNuevoId)
        ? `La solicitud de reintegro C-${solicitud.id} fue asignada a tu grupo familiar.`
        : `La solicitud de reintegro C-${solicitud.id} fue reasignada a otro afiliado para corregir quién recibió la prestación.`,
      { solicitud_id: solicitud.id, estado_id: solicitud.estado_id, usuario_anterior_id: solicitud.usuario_id, usuario_nuevo_id: usuarioNuevoId, usuario_original_id: originalId,
        reasignacion: usuarioId === Number(usuarioNuevoId) ? "entrante" : "saliente" });
  }
}

async function notificarUsuariosDepartamental(connection, departamentalId, tipo, titulo, mensaje, payload) {
  if (!departamentalId) return;
  const [usuarios] = await connection.query(
    `SELECT u.id FROM usuario u INNER JOIN rol r ON r.id = u.rol_id
     WHERE r.nombre = 'departamental' AND u.departamental_id = ? AND u.habilitado = 'Y'`,
    [departamentalId]
  );
  for (const u of usuarios) await insertarNotificacion(connection, u.id, tipo, titulo, mensaje, payload);
}

async function notificarUsuariosPorRol(connection, rolNombre, tipo, titulo, mensaje, payload) {
  const [usuarios] = await connection.query(
    `SELECT u.id FROM usuario u INNER JOIN rol r ON r.id = u.rol_id
     WHERE r.nombre = ? AND u.habilitado = 'Y'`,
    [rolNombre]
  );
  for (const u of usuarios) await insertarNotificacion(connection, u.id, tipo, titulo, mensaje, payload);
}

// Nombre del estado que ve el afiliado (el estado 8 se muestra como "Pendiente de acreditación")
async function nombreEstadoAfiliado(connection, estadoId, nombres) {
  if (nombres?.has(estadoId)) return nombres.get(estadoId);
  const [rows] = await connection.query("SELECT nombre, nombre_afiliado FROM coseguro_estado WHERE id = ?", [estadoId]);
  const nombre = rows[0]?.nombre_afiliado || rows[0]?.nombre || null;
  nombres?.set(estadoId, nombre);
  return nombre;
}

async function notificarCambioEstadoAfiliado(connection, solicitud, estadoAnteriorId, estadoNuevoId, observacion, nombres) {
  const nombreNuevo = await nombreEstadoAfiliado(connection, estadoNuevoId, nombres);
  const nombreAnterior = estadoAnteriorId ? await nombreEstadoAfiliado(connection, estadoAnteriorId, nombres) : null;
  if (!nombreNuevo || nombreNuevo === nombreAnterior) return; // p.ej. 8 -> 9: el afiliado ve lo mismo
  const titulo = `Tu solicitud de reintegro C-${solicitud.id} cambió de estado`;
  let mensaje = `Nueva situación: ${nombreNuevo}.`;
  if (estadoNuevoId === ESTADO.APROBADA_CENTRAL) mensaje += " Ya podés imprimir la constancia de reintegro desde el detalle de tu trámite y presentarla ante la Corte.";
  if (observacion) mensaje += ` Observación: ${observacion}`;
  await insertarNotificacion(connection, solicitud.usuario_id, "COSEGURO_ESTADO", titulo, mensaje, {
    solicitud_id: solicitud.id,
    estado_id: estadoNuevoId,
    estado_nombre: nombreNuevo,
    observacion: observacion || null,
  });
}

// ---------------------------------------------------------------------------
// Extracción automática del comprobante con Google Gemini (opcional)
// ---------------------------------------------------------------------------
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
// Reintento ante 429/5xx o fallo de red de Gemini (espera = base x nro de intento)
const GEMINI_INTENTOS = 2;
const GEMINI_ESPERA_REINTENTO_MS = 1500;
const GEMINI_TIMEOUT_MS = 60000;

const ESQUEMA_EXTRACCION = {
  type: "OBJECT",
  properties: {
    tipo_documento: { type: "STRING", description: "FACTURA, TICKET_FISCAL, RECIBO, BONO, RECETA, PRESCRIPCION, TROQUEL, OTRO" },
    fecha: { type: "STRING", description: "Fecha de emisión del comprobante en formato YYYY-MM-DD" },
    punto_venta: { type: "STRING", description: "Punto de venta de la factura (4 o 5 dígitos), solo números" },
    numero_comprobante: { type: "STRING", description: "Número del comprobante (8 dígitos) o código del bono, solo números" },
    cuit_emisor: { type: "STRING", description: "CUIT del emisor, 11 dígitos sin guiones" },
    nombre_emisor: { type: "STRING", description: "Razón social o nombre del profesional emisor" },
    importe_total: { type: "NUMBER", description: "Importe total del comprobante en pesos" },
    cae: { type: "STRING", description: "Número de CAE/CAI de AFIP si figura (14 dígitos)" },
    tipo_comprobante_arca: {
      type: "NUMBER",
      description:
        "Código ARCA del tipo de comprobante si es identificable: 1=Factura A, 6=Factura B, 11=Factura C, 51=Factura M, 19=Factura E, 4=Recibo A, 9=Recibo B, 15=Recibo C, 81=Tique Factura A, 82=Tique Factura B, 111=Tique Factura C, 83=Tique",
    },
    cantidad_sesiones: { type: "NUMBER", description: "Cantidad de sesiones si se menciona (ej: psicología 4 sesiones)" },
    descripcion: { type: "STRING", description: "Descripción breve de la prestación o los productos" },
    es_legible: { type: "BOOLEAN", description: "false si el documento es ilegible o no es un comprobante" },
    confianza: { type: "NUMBER", description: "Confianza global de la extracción entre 0 y 1" },
  },
  required: ["es_legible", "confianza"],
};

const PROMPT_EXTRACCION = `Sos un asistente experto en comprobantes médicos argentinos (facturas AFIP/ARCA, tickets fiscales,
recibos, bonos de consulta, recetas y prescripciones médicas manuscritas, troqueles de medicamentos).
Analizá los documentos adjuntos (pueden ser PDF con texto, PDF escaneados o fotos de papeles manuscritos)
y extraé los datos solicitados. Reglas:
- El número de comprobante de una factura argentina tiene el formato PPPPP-NNNNNNNN (punto de venta - número). Devolvé ambos por separado, solo dígitos.
- El CUIT tiene 11 dígitos; devolvelo sin guiones. No lo inventes: si no se ve, dejalo vacío.
- La fecha va en formato YYYY-MM-DD. Interpretá formatos argentinos (DD/MM/YYYY).
- El importe es el TOTAL final del comprobante (número decimal, sin símbolo $, punto decimal).
- Si hay varios documentos, priorizá el comprobante fiscal (factura/ticket) para número, CUIT e importe.
- Si el comprobante indica su tipo y letra (ej: "FACTURA C", "TIQUE FACTURA B"), devolvé el código ARCA en tipo_comprobante_arca.
- El CAE/CAI tiene exactamente 14 dígitos; devolvelo solo con números.
- Si es una receta o prescripción manuscrita, extraé el nombre del médico como nombre_emisor si es legible.
- Si algo no se puede leer con seguridad, dejá el campo vacío en lugar de adivinar y bajá la confianza.`;

async function extraerDatosComprobanteIA(files) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { disponible: false, motivo: "GEMINI_API_KEY no configurada" };

  const partes = [{ text: PROMPT_EXTRACCION }];
  for (const file of files.slice(0, 3)) {
    partes.push({ inline_data: { mime_type: file.mimetype, data: file.buffer.toString("base64") } });
  }

  const cuerpo = JSON.stringify({
    contents: [{ parts: partes }],
    generationConfig: {
      temperature: 0,
      response_mime_type: "application/json",
      response_schema: ESQUEMA_EXTRACCION,
    },
  });

  // Gemini devuelve 503 ("overloaded") o 429 de forma transitoria: se reintenta
  // una vez antes de darlo por no disponible. Un fallo de red tampoco debe
  // tumbar la carga del comprobante: el afiliado completa los datos a mano.
  let respuesta = null;
  for (let intento = 1; intento <= GEMINI_INTENTOS; intento++) {
    try {
      respuesta = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: cuerpo,
          signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        }
      );
    } catch (error) {
      console.warn(`Gemini sin respuesta (intento ${intento}/${GEMINI_INTENTOS}):`, error?.name, error?.message);
      respuesta = null;
    }

    const reintentable = !respuesta || respuesta.status === 429 || respuesta.status >= 500;
    if (!reintentable || intento === GEMINI_INTENTOS) break;
    await new Promise((resolver) => setTimeout(resolver, GEMINI_ESPERA_REINTENTO_MS * intento));
  }

  if (!respuesta) {
    return { disponible: false, motivo: "El servicio de extracción no respondió" };
  }

  if (!respuesta.ok) {
    const detalle = await respuesta.text().catch(() => "");
    const nivel = respuesta.status === 429 || respuesta.status >= 500 ? "warn" : "error";
    console[nivel]("Error Gemini:", respuesta.status, detalle.slice(0, 300).replace(/\s+/g, " "));
    return { disponible: false, motivo: `Error del servicio de extracción (${respuesta.status})` };
  }

  const data = await respuesta.json();
  const texto = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  const datos = parseJsonSeguro(texto);
  if (!datos) return { disponible: false, motivo: "No se pudo interpretar la respuesta del servicio" };

  // Normalización defensiva
  if (datos.cuit_emisor) datos.cuit_emisor = normalizarDigitos(datos.cuit_emisor, 11);
  if (datos.punto_venta) datos.punto_venta = normalizarDigitos(datos.punto_venta, 5);
  if (datos.numero_comprobante) datos.numero_comprobante = normalizarDigitos(datos.numero_comprobante, 20);
  if (datos.fecha) datos.fecha = normalizarFecha(datos.fecha);
  if (datos.importe_total !== undefined) datos.importe_total = normalizarImporte(datos.importe_total);
  return { disponible: true, datos };
}

// ---------------------------------------------------------------------------
// Chequeo de duplicados
// ---------------------------------------------------------------------------
// Un comprobante se considera repetido cuando tiene el mismo número Y además
// pertenece al mismo emisor (mismo CUIT, tolerando cargas viejas sin CUIT) o al
// mismo afiliado (que repite su propio bono/comprobante). Así se evita el falso
// positivo entre bonos de talonarios distintos de afiliados distintos.
async function buscarDuplicadosComprobante(db, { emisor_cuit, comprobante_pto_venta, comprobante_numero, usuario_id, excluirId }) {
  if (!comprobante_numero) return [];
  if (!emisor_cuit && !usuario_id) return [];
  // Debe usar exactamente la misma identidad canónica que
  // coseguro_comprobante_claim: de lo contrario una variante con ceros a la
  // izquierda puede superar el chequeo de la API y fallar recién en el trigger.
  const numeroCanonico = String(comprobante_numero).replace(/^0+/, "") || "0";
  const condiciones = [
    "s.eliminado = 0",
    "s.estado_id NOT IN (?, ?, ?)",
    "COALESCE(NULLIF(TRIM(LEADING '0' FROM s.comprobante_numero), ''), '0') = ?",
  ];
  const params = [ESTADO.RECHAZADA_DEPTO, ESTADO.CANCELADA, ESTADO.RECHAZADA_CENTRAL, numeroCanonico];

  const alcance = [];
  if (emisor_cuit) {
    alcance.push(
      "NULLIF(REGEXP_REPLACE(COALESCE(s.emisor_cuit, ''), '[^0-9]', ''), '') = ? OR s.emisor_cuit IS NULL"
    );
    params.push(normalizarDigitos(emisor_cuit, 11));
  }
  if (usuario_id) {
    alcance.push("s.usuario_id = ?");
    params.push(usuario_id);
  }
  condiciones.push(`(${alcance.join(" OR ")})`);

  // Si ambos tienen punto de venta y difieren, son comprobantes distintos
  if (comprobante_pto_venta) {
    const puntoCanonico = (String(comprobante_pto_venta).replace(/^0+/, "") || "0")
      .padStart(5, "0");
    condiciones.push(
      "(LPAD(COALESCE(NULLIF(TRIM(LEADING '0' FROM s.comprobante_pto_venta), ''), '0'), 5, '0') = ? OR s.comprobante_pto_venta IS NULL)"
    );
    params.push(puntoCanonico);
  }
  if (excluirId) {
    condiciones.push("s.id <> ?");
    params.push(excluirId);
  }
  const [rows] = await db.query(
    `SELECT s.id, s.usuario_id, s.estado_id, s.fecha_creacion, s.importe,
            CONCAT(u.apellido, ', ', u.nombre) AS afiliado, e.nombre AS estado,
            COALESCE(e.nombre_afiliado, e.nombre) AS estado_afiliado
     FROM coseguro_solicitud s
     INNER JOIN usuario u ON u.id = s.usuario_id
     INNER JOIN coseguro_estado e ON e.id = s.estado_id
     WHERE ${condiciones.join(" AND ")}
     LIMIT 5`,
    params
  );
  return rows;
}

// Busca en TODO el histórico de archivos del sistema:
//  - por SHA-256 (archivo idéntico byte a byte, incluye PDFs)
//  - por hash perceptual (misma imagen aunque esté ROTADA, ESPEJADA, recomprimida o redimensionada)
async function buscarDuplicadosArchivo(db, hashes, excluirSolicitudId, phashSets = []) {
  const resultados = new Map();

  if (hashes && hashes.length > 0) {
    const params = [hashes, ESTADO.RECHAZADA_DEPTO, ESTADO.CANCELADA, ESTADO.RECHAZADA_CENTRAL];
    let extra = "";
    if (excluirSolicitudId) {
      extra = " AND s.id <> ?";
      params.push(excluirSolicitudId);
    }
    const [rows] = await db.query(
      `SELECT a.id AS archivo_id, a.sha256, a.tipo_adjunto, s.id AS solicitud_id, s.usuario_id, e.nombre AS estado,
              COALESCE(e.nombre_afiliado, e.nombre) AS estado_afiliado, CONCAT(u.apellido, ', ', u.nombre) AS afiliado
       FROM coseguro_archivo a
       INNER JOIN coseguro_solicitud s ON s.id = a.solicitud_id
       INNER JOIN usuario u ON u.id = s.usuario_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       WHERE a.sha256 IN (?) AND s.eliminado = 0 AND s.estado_id NOT IN (?, ?, ?)${extra}
       LIMIT 10`,
      params
    );
    rows.forEach((row) => resultados.set(row.archivo_id, { ...row, coincidencia: "archivo" }));
  }

  // Comparación perceptual contra todo el histórico activo (la distancia de Hamming se
  // resuelve en memoria: son solo los hashes, no los archivos)
  const setsValidos = (phashSets || []).filter((set) => Array.isArray(set) && set.length > 0);
  if (setsValidos.length > 0) {
    const params = [ESTADO.RECHAZADA_DEPTO, ESTADO.CANCELADA, ESTADO.RECHAZADA_CENTRAL];
    let extra = "";
    if (excluirSolicitudId) {
      extra = " AND s.id <> ?";
      params.push(excluirSolicitudId);
    }
    const [rows] = await db.query(
      `SELECT a.id AS archivo_id, a.sha256, a.phash, a.tipo_adjunto, s.id AS solicitud_id, s.usuario_id, e.nombre AS estado,
              COALESCE(e.nombre_afiliado, e.nombre) AS estado_afiliado, CONCAT(u.apellido, ', ', u.nombre) AS afiliado
       FROM coseguro_archivo a
       INNER JOIN coseguro_solicitud s ON s.id = a.solicitud_id
       INNER JOIN usuario u ON u.id = s.usuario_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       WHERE a.phash IS NOT NULL AND s.eliminado = 0 AND s.estado_id NOT IN (?, ?, ?)${extra}`,
      params
    );
    for (const row of rows) {
      if (resultados.has(row.archivo_id)) continue;
      const hashesExistentes = parsearPhash(row.phash);
      if (!hashesExistentes) continue;
      if (setsValidos.some((set) => sonMismaImagen(set, hashesExistentes))) {
        const { phash, ...resto } = row;
        resultados.set(row.archivo_id, { ...resto, coincidencia: "imagen" });
      }
    }
  }

  return Array.from(resultados.values()).slice(0, 10);
}

// Lo que ve el AFILIADO de un posible duplicado: que existe y, sólo si la otra
// solicitud es suya, su código C- y su estado. Nunca el nombre, el importe ni el
// código de la solicitud de otra persona. El staff sigue recibiendo las filas enteras.
// Las propias van primero: el formulario muestra la primera.
function duplicadosVisiblesAfiliado(cabecera, filas, campoId) {
  const propias = filas
    .filter((fila) => idsPositivosIguales(fila.usuario_id, cabecera.id))
    .map((fila) => ({ [campoId]: fila[campoId], estado: fila.estado_afiliado || fila.estado, propia: true }));
  const hayAjenas = filas.some((fila) => !idsPositivosIguales(fila.usuario_id, cabecera.id));
  return hayAjenas ? [...propias, { [campoId]: null, estado: null, propia: false }] : propias;
}

// Mensaje del 409 por comprobante o archivo repetido cuando quien carga es el afiliado.
function mensajeDuplicadoAfiliado(cabecera, filas, tipo, detalle = "") {
  const esComprobante = tipo === "comprobante";
  const [primero] = duplicadosVisiblesAfiliado(cabecera, filas, esComprobante ? "id" : "solicitud_id");
  if (primero?.propia) {
    return esComprobante
      ? `Ya presentaste ese número de comprobante en tu solicitud C-${primero.id} (${primero.estado}). No se puede cargar dos veces el mismo comprobante.`
      : `Uno de los archivos adjuntos ya lo presentaste en tu solicitud C-${primero.solicitud_id}${detalle}. No se puede subir el mismo comprobante dos veces.`;
  }
  return esComprobante
    ? "Ese número de comprobante ya fue presentado en otra solicitud de reintegro. No se puede cargar dos veces el mismo comprobante: si creés que es un error, comunicate con tu departamental."
    : `Uno de los archivos adjuntos ya fue presentado en otra solicitud de reintegro${detalle}. No se puede subir el mismo comprobante dos veces: si creés que es un error, comunicate con tu departamental.`;
}

// Calcula sha256 + hash perceptual de los archivos subidos y detecta si el usuario
// puso la MISMA imagen (aun rotada/espejada) en dos casillas del mismo formulario
async function prepararHashesArchivos(files) {
  const lista = files || [];
  for (const file of lista) {
    file.sha256Calculado = sha256(file.buffer);
    file.phashes = await calcularPhashes(file.buffer, file.mimetype);
  }
  for (let i = 0; i < lista.length; i++) {
    for (let j = i + 1; j < lista.length; j++) {
      if (lista[i].sha256Calculado === lista[j].sha256Calculado) return { repetidoInterno: true };
      if (lista[i].phashes && lista[j].phashes && sonMismaImagen(lista[i].phashes, lista[j].phashes)) {
        return { repetidoInterno: true };
      }
    }
  }
  return { repetidoInterno: false };
}

// ---------------------------------------------------------------------------
// Constatación automática en ARCA
// ---------------------------------------------------------------------------
// Un comprobante es "constatable" cuando la extracción automática leyó un CAE de
// 14 dígitos y el tipo de comprobante, y la solicitud tiene CUIT + punto de venta
// + número. Los bonos, recetas y prescripciones no tienen CAE: se saltean solos.
function datosConstatablesArca(solicitud, extraccion) {
  const cae = String(extraccion?.cae || "").replace(/\D/g, "");
  const cbteTipo = Number(extraccion?.tipo_comprobante_arca) || null;
  if (cae.length !== 14 || !cbteTipo) return null;
  if (!solicitud.emisor_cuit || !solicitud.comprobante_pto_venta || !solicitud.comprobante_numero) return null;
  return { cae, cbteTipo };
}

// Se ejecuta en segundo plano al crear/corregir una solicitud: no demora el envío
// del afiliado y le ahorra a la departamental abrir trámites que ARCA ya rechazó.
async function constatarArcaAutomatico(solicitudId) {
  try {
    if (!arca.configuracion().configurado) return;
    const db = mysqlConnection.promise();
    const [rows] = await db.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0", [solicitudId]);
    if (rows.length === 0) return;
    const solicitud = rows[0];
    const extraccion = parseJsonSeguro(solicitud.extraccion_ia);
    const datos = datosConstatablesArca(solicitud, extraccion);
    if (!datos) return;

    const resultado = await arca.constatarComprobante({
      cuit_emisor: solicitud.emisor_cuit,
      pto_venta: solicitud.comprobante_pto_venta,
      numero: solicitud.comprobante_numero,
      fecha: moment(solicitud.fecha_comprobante).format("YYYY-MM-DD"),
      importe: solicitud.importe,
      cod_autorizacion: datos.cae,
      cbte_tipo: datos.cbteTipo,
    });

    const verificacion = parseJsonSeguro(solicitud.verificacion) || {};
    verificacion.arca = {
      resultado: resultado.resultado,
      aprobado: resultado.aprobado,
      observaciones: resultado.observaciones,
      errores: resultado.errores,
      cbte_tipo: datos.cbteTipo,
      cod_autorizacion: datos.cae,
      fecha_consulta: moment().format("YYYY-MM-DD HH:mm:ss"),
      consultado_por: null,
      origen: "automatica",
      entorno: resultado.entorno,
    };
    await db.query("UPDATE coseguro_solicitud SET verificacion = ? WHERE id = ?", [JSON.stringify(verificacion), solicitudId]);
    await registrarHistorial(db, {
      solicitud_id: solicitudId,
      usuario_id: null,
      usuario_rol: "sistema",
      tipo_operacion: "UPDATE",
      campo_modificado: "Constatación ARCA (automática)",
      valor_nuevo: resultado.aprobado
        ? "APROBADO: el comprobante existe en ARCA"
        : `RECHAZADO: ${(resultado.observaciones || []).map((o) => o.mensaje).join("; ") || "sin detalle"}`,
    });
  } catch (error) {
    // Si ARCA está caído o el login falla, no afecta el flujo: queda el botón manual
    console.error(`Constatación ARCA automática (solicitud ${solicitudId}):`, error.message);
  }
}

// ---------------------------------------------------------------------------
// Categorías generales del afiliado (api/data/coseguro-categorias-afiliado.js)
// ---------------------------------------------------------------------------
// Cuenta general («00») del rubro: con ella nace la solicitud cargada por categoría.
async function tipoGeneralDeCategoria(db, codigo) {
  const [filas] = await db.query(
    `SELECT t.id FROM coseguro_tipo_reintegro t
     INNER JOIN coseguro_imputacion i ON i.id = t.imputacion_id
     WHERE i.codigo = ? AND t.activo = 1 ORDER BY t.id LIMIT 1`,
    [codigo]
  );
  return filas[0]?.id ?? null;
}

function grupoDelTipo(tipo) {
  return tipo ? conGrupoVisual(tipo).grupo_codigo ?? null : null;
}

// Etiquetas de las casillas propias de las categorías, para nombrar un archivo aunque
// la prestación actual de la solicitud no tenga esa casilla.
const ETIQUETAS_ADJUNTOS_CATEGORIA = new Map();
for (const categoria of CATEGORIAS_AFILIADO) {
  for (const adjunto of categoria.adjuntos) {
    if (!ETIQUETAS_ADJUNTOS_CATEGORIA.has(adjunto.key)) ETIQUETAS_ADJUNTOS_CATEGORIA.set(adjunto.key, adjunto.label);
  }
}

function etiquetaAdjunto(key, config) {
  if (key === ADJUNTO_OTROS.key) return ADJUNTO_OTROS.label;
  return (config || []).find((adjunto) => adjunto.key === key)?.label || ETIQUETAS_ADJUNTOS_CATEGORIA.get(key) || key;
}

// Datos de presentación de la categoría: grupo actual de la prestación, nombre que ve
// el afiliado y si la prestación sigue siendo la cuenta general (sin clasificar).
function resumenCategoria(fila) {
  const grupoCodigo = grupoDelTipo({ cic_codigo: fila.tipo_cic_codigo, grupo_codigo: fila.tipo_grupo_codigo });
  const categoria = categoriaPorCodigo(fila.categoria_codigo);
  return {
    grupo_codigo: grupoCodigo,
    categoria_nombre: (categoriaPorCodigo(grupoCodigo) || categoria)?.nombre || null,
    // La que eligió el afiliado al cargar (no cambia aunque el personal reclasifique)
    categoria_elegida: categoria?.nombre || null,
    tipo_es_general: Boolean(categoria && !categoria.elige_prestacion && normalizarCicCodigo(fila.tipo_cic_codigo) === categoria.codigo),
    // En Subsidios el afiliado eligió el trámite: se le sigue mostrando por su nombre.
    elige_prestacion: Boolean(categoria?.elige_prestacion),
    clasificacion_pendiente: Number(fila.clasificacion_pendiente) === 1 ? 1 : 0,
  };
}

async function idsTiposDelGrupo(db, grupoCodigo) {
  const [tipos] = await db.query(
    `SELECT t.id, t.grupo_codigo, i.codigo AS cic_codigo
     FROM coseguro_tipo_reintegro t LEFT JOIN coseguro_imputacion i ON i.id = t.imputacion_id`
  );
  return tipos.filter((tipo) => grupoDelTipo(tipo) === grupoCodigo).map((tipo) => tipo.id);
}

// Filtros por rubro y por «sin clasificar»: los mismos en el listado y en la exportación.
async function condicionesClasificacion(db, filtros) {
  const condiciones = [];
  const params = [];
  const grupoCodigo = normalizarTexto(filtros.grupo_codigo);
  if (grupoCodigo) {
    if (!GRUPOS.some((grupo) => grupo.codigo === grupoCodigo)) throw crearErrorHttp("Rubro inválido", 400);
    const ids = await idsTiposDelGrupo(db, grupoCodigo);
    condiciones.push(ids.length ? `s.tipo_reintegro_id IN (${ids.map(() => "?").join(",")})` : "1 = 0");
    params.push(...ids);
  }
  if (normalizarBooleanoOpcional(filtros.sin_clasificar, "Filtro de clasificación")) {
    condiciones.push("s.clasificacion_pendiente = 1");
  }
  return { condiciones, params };
}

// ---------------------------------------------------------------------------
// Notas internas: sólo para el personal. Viven en su propia tabla para que ninguna
// consulta del hilo que ve el afiliado (coseguro_observacion) pueda traerlas.
// ---------------------------------------------------------------------------
const MAX_NOTA_INTERNA = 2000;

function normalizarNotaInterna(valor) {
  const nota = normalizarTexto(valor);
  if (nota && nota.length > MAX_NOTA_INTERNA) {
    throw crearErrorHttp(`La nota interna puede tener hasta ${MAX_NOTA_INTERNA} caracteres`, 400);
  }
  return nota;
}

function puedeUsarNotasInternas(cabecera, solicitud) {
  return ROLES_STAFF.includes(cabecera.rol) && tieneAreaCoseguro(cabecera) && puedeVerSolicitud(cabecera, solicitud);
}

async function listarNotasInternas(db, solicitudId) {
  const [notas] = await db.query(
    `SELECT n.id, n.usuario_id, n.usuario_rol, n.mensaje, n.estado_id, n.fecha_creacion,
            u.nombre AS usuario_nombre, u.apellido AS usuario_apellido, e.nombre AS estado_nombre
     FROM coseguro_nota_interna n
     LEFT JOIN usuario u ON u.id = n.usuario_id
     LEFT JOIN coseguro_estado e ON e.id = n.estado_id
     WHERE n.solicitud_id = ?
     ORDER BY n.fecha_creacion ASC, n.id ASC`,
    [solicitudId]
  );
  return notas;
}

async function guardarNotaInterna(connection, cabecera, solicitudId, mensaje, estadoId) {
  await connection.query(
    "INSERT INTO coseguro_nota_interna (solicitud_id, usuario_id, usuario_rol, mensaje, estado_id) VALUES (?, ?, ?, ?, ?)",
    [solicitudId, cabecera.id, cabecera.rol, mensaje, estadoId]
  );
}

// ---------------------------------------------------------------------------
// Odontología: nomenclador (código fijo, importe actualizable) e imputación de
// códigos a cada reintegro. La imputación guarda una foto del código, el nombre y el
// arancel: actualizar el nomenclador no altera los trámites ya auditados.
// ---------------------------------------------------------------------------
const ROLES_NOMENCLADOR = ["admin", "admin-central"];
const ESTADOS_IMPUTACION_ODONTOLOGICA = [
  ESTADO.INICIADA, ESTADO.REVISAR, ESTADO.REVISADA, ESTADO.APROBADA_DEPTO, ESTADO.APROBADA_CENTRAL,
];
const MAX_ITEMS_ODONTOLOGIA = 40;
const MAX_CODIGOS_POR_LOTE = 500;
const PROGRAMADO = { PENDIENTE: "PENDIENTE", APLICADO: "APLICADO", CANCELADO: "CANCELADO" };

function puedeImputarOdontologia(cabecera, solicitud) {
  return ROLES_GESTION.includes(cabecera.rol) && tieneAreaCoseguro(cabecera) && puedeVerSolicitud(cabecera, solicitud) &&
    ESTADOS_IMPUTACION_ODONTOLOGICA.includes(solicitud.estado_id);
}

function esSolicitudOdontologica(solicitud, grupoCodigo) {
  return grupoCodigo === GRUPO_ODONTOLOGIA || solicitud.categoria_codigo === GRUPO_ODONTOLOGIA;
}

function normalizarCodigoOdontologico(valor) {
  const codigo = String(valor ?? "").trim().toUpperCase();
  return /^[0-9A-Z][0-9A-Z.\-]{1,19}$/.test(codigo) ? codigo : null;
}

function normalizarNombreOdontologico(valor) {
  const nombre = normalizarTexto(valor);
  return nombre && nombre.length <= 160 ? nombre.replace(/\s+/g, " ") : null;
}

function fechaCivilHoy() {
  return moment().utcOffset(-180).format("YYYY-MM-DD");
}

function normalizarVigencia(valor) {
  if (!valorOpcionalInformado(valor)) return fechaCivilHoy();
  const fecha = normalizarFecha(valor);
  if (!fecha) throw crearErrorHttp("La fecha de vigencia es inválida", 400);
  return fecha;
}

// Un arancel con fecha posterior a hoy queda programado: empieza a regir ese día.
function esVigenciaFutura(fecha) {
  return typeof fecha === "string" && fecha > fechaCivilHoy();
}

function porcentajeAPuntosBase(valor) {
  return valor === null || valor === undefined || valor === "" ? null : decimalAPuntosBase(valor);
}

// Qué parte del arancel se reintegra: de 0 a 100, con hasta dos decimales.
// Vacío = sin definir (el importe de esos trámites lo decide quien aprueba).
function normalizarPorcentajeReintegro(valor) {
  if (!valorOpcionalInformado(valor)) return null;
  const puntosBase = decimalAPuntosBase(valor);
  if (puntosBase === null) {
    throw crearErrorHttp("El porcentaje de reintegro debe estar entre 0 y 100, con hasta dos decimales", 400);
  }
  return puntosBase / 100;
}

function normalizarItemsOdontologia(valor) {
  const items = typeof valor === "string" ? parseJsonSeguro(valor) : valor;
  if (!Array.isArray(items) || items.length > MAX_ITEMS_ODONTOLOGIA) {
    throw crearErrorHttp(`Indicá hasta ${MAX_ITEMS_ODONTOLOGIA} códigos odontológicos`, 400);
  }
  return items.map((item) => {
    const prestacionId = normalizarIdPositivo(item?.prestacion_id);
    const cantidad = item?.cantidad === undefined || item?.cantidad === null || item?.cantidad === ""
      ? 1 : normalizarEnteroSeguro(item.cantidad, { minimo: 1, maximo: 99 });
    const detalle = normalizarTexto(item?.detalle);
    if (!prestacionId) throw crearErrorHttp("Código odontológico inválido", 400);
    if (cantidad === null) throw crearErrorHttp("La cantidad de cada código debe ser un entero entre 1 y 99", 400);
    if (detalle && detalle.length > 160) throw crearErrorHttp("La aclaración de cada código puede tener hasta 160 caracteres", 400);
    return { prestacion_id: prestacionId, cantidad, detalle };
  });
}

// Total de aranceles y reintegro de un trámite. El reintegro de cada código es
// arancel × cantidad × porcentaje (la foto que quedó al imputarlo), en centavos exactos.
// Sólo hay reintegro calculado cuando todos los códigos tienen porcentaje, y nunca
// supera el importe del comprobante: no se devuelve más de lo que se pagó.
function resumirImputacionOdontologica(items, { importeComprobante = null } = {}) {
  let totalCentavos = 0;
  let reintegroCentavos = 0;
  const porcentajes = new Set();
  const sinPorcentaje = new Set();
  const salida = items.map((item) => {
    const subtotalCentavos = (importeACentavos(item.importe_unitario) || 0) * Number(item.cantidad || 0);
    totalCentavos += subtotalCentavos;
    const puntosBase = porcentajeAPuntosBase(item.porcentaje_reintegro);
    let reintegro = null;
    if (puntosBase === null) {
      sinPorcentaje.add(item.codigo);
    } else {
      const centavos = Number((BigInt(subtotalCentavos) * BigInt(puntosBase) + 5000n) / 10000n);
      reintegroCentavos += centavos;
      porcentajes.add(puntosBase);
      reintegro = centavosANumero(centavos);
    }
    return { ...item, subtotal: centavosANumero(subtotalCentavos), reintegro };
  });
  const completo = salida.length > 0 && sinPorcentaje.size === 0;
  const topeCentavos = importeACentavos(importeComprobante);
  const topeAplicado = completo && topeCentavos !== null && reintegroCentavos > topeCentavos;
  return {
    items: salida,
    total: centavosANumero(totalCentavos),
    // Lo que se propone como importe autorizado (null = no se puede calcular todavía).
    reintegro: completo ? centavosANumero(topeAplicado ? topeCentavos : reintegroCentavos) : null,
    reintegro_sin_tope: completo ? centavosANumero(reintegroCentavos) : null,
    tope_aplicado: topeAplicado,
    // Porcentaje único del trámite; null cuando los códigos tienen porcentajes distintos.
    porcentaje: completo && porcentajes.size === 1 ? [...porcentajes][0] / 100 : null,
    sin_porcentaje: [...sinPorcentaje],
  };
}

async function obtenerImputacionOdontologica(db, solicitudId, importeComprobante = null) {
  const [items] = await db.query(
    `SELECT so.id, so.prestacion_id, so.codigo, so.nombre, so.cantidad, so.importe_unitario, so.porcentaje_reintegro, so.detalle,
            so.usuario_id, so.fecha_creacion, u.nombre AS usuario_nombre, u.apellido AS usuario_apellido,
            p.importe AS importe_vigente, p.porcentaje_reintegro AS porcentaje_vigente, p.activo AS prestacion_activa
     FROM coseguro_solicitud_odonto so
     INNER JOIN coseguro_odonto_prestacion p ON p.id = so.prestacion_id
     LEFT JOIN usuario u ON u.id = so.usuario_id
     WHERE so.solicitud_id = ?
     ORDER BY so.id`,
    [solicitudId]
  );
  return resumirImputacionOdontologica(items, { importeComprobante });
}

function textoPorcentaje(valor) {
  const puntosBase = porcentajeAPuntosBase(valor);
  return puntosBase === null ? "" : `${String(puntosBase / 100).replace(".", ",")} %`;
}

function textoImputacionOdontologica(items) {
  return items.map((item) => {
    const porcentaje = textoPorcentaje(item.porcentaje_reintegro);
    return `${item.codigo} ×${item.cantidad}${item.detalle ? ` (${item.detalle})` : ""}${porcentaje ? ` al ${porcentaje}` : ""}`;
  }).join(", ") || "(sin códigos)";
}

const COLUMNAS_PRESTACION_ODONTO = "id, codigo, nombre, importe, porcentaje_reintegro, activo";

const SQL_NOMENCLADOR = `SELECT p.id, p.codigo, p.nombre, p.importe, p.porcentaje_reintegro, p.vigente_desde, p.activo, p.orden, p.fecha_modificacion,
        (SELECT COUNT(DISTINCT so.solicitud_id) FROM coseguro_solicitud_odonto so WHERE so.prestacion_id = p.id) AS usos
   FROM coseguro_odonto_prestacion p`;

// Cambios de arancel con fecha futura que todavía no rigen (a lo sumo uno por código).
async function obtenerArancelesProgramados(db) {
  const [filas] = await db.query(
    `SELECT g.id, g.prestacion_id, g.importe, g.vigente_desde, g.fecha_creacion,
            u.nombre AS usuario_nombre, u.apellido AS usuario_apellido
     FROM coseguro_odonto_arancel_programado g
     LEFT JOIN usuario u ON u.id = g.usuario_id
     WHERE g.estado = ?
     ORDER BY g.id`,
    [PROGRAMADO.PENDIENTE]
  );
  return new Map(filas.map((fila) => [Number(fila.prestacion_id), {
    id: fila.id,
    importe: fila.importe,
    vigente_desde: fila.vigente_desde,
    fecha_creacion: fila.fecha_creacion,
    usuario_nombre: fila.usuario_nombre ?? null,
    usuario_apellido: fila.usuario_apellido ?? null,
  }]));
}

// Pone en vigencia los aranceles programados cuya fecha ya llegó. Se llama antes de
// leer o usar un arancel, así el cambio rige desde su día sin depender de un proceso
// aparte. Bloquea primero el código y después su programación (el mismo orden que al
// programar), y vuelve a comprobar el estado bajo bloqueo: dos pedidos a la vez
// aplican el cambio una sola vez.
async function aplicarArancelesProgramados(db) {
  const hoy = fechaCivilHoy();
  const [vencidos] = await db.query(
    "SELECT DISTINCT prestacion_id FROM coseguro_odonto_arancel_programado WHERE estado = ? AND vigente_desde <= ?",
    [PROGRAMADO.PENDIENTE, hoy]
  );
  if (vencidos.length === 0) return 0;
  const ids = vencidos.map((fila) => fila.prestacion_id);
  const marcas = ids.map(() => "?").join(",");
  const connection = await db.getConnection();
  let transaccionIniciada = false;
  try {
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [prestaciones] = await connection.query(
      `SELECT id, importe FROM coseguro_odonto_prestacion WHERE id IN (${marcas}) ORDER BY id FOR UPDATE`, ids
    );
    const [pendientes] = await connection.query(
      `SELECT id, prestacion_id, importe, vigente_desde, usuario_id FROM coseguro_odonto_arancel_programado
       WHERE estado = ? AND vigente_desde <= ? AND prestacion_id IN (${marcas})
       ORDER BY vigente_desde, id FOR UPDATE`,
      [PROGRAMADO.PENDIENTE, hoy, ...ids]
    );
    const importes = new Map(prestaciones.map((fila) => [Number(fila.id), fila.importe]));
    for (const pendiente of pendientes) {
      const prestacionId = Number(pendiente.prestacion_id);
      if (!importes.has(prestacionId)) continue;
      const anterior = importes.get(prestacionId);
      const vigenteDesde = normalizarFecha(pendiente.vigente_desde) || hoy;
      await connection.query(
        "UPDATE coseguro_odonto_prestacion SET importe = ?, vigente_desde = ? WHERE id = ?",
        [pendiente.importe, vigenteDesde, prestacionId]
      );
      await registrarCambioNomenclador(connection, { id: pendiente.usuario_id }, prestacionId, "importe_programado", anterior, pendiente.importe, vigenteDesde);
      await connection.query(
        "UPDATE coseguro_odonto_arancel_programado SET estado = ?, fecha_resolucion = NOW() WHERE id = ? AND estado = ?",
        [PROGRAMADO.APLICADO, pendiente.id, PROGRAMADO.PENDIENTE]
      );
      importes.set(prestacionId, pendiente.importe);
    }
    await connection.commit();
    transaccionIniciada = false;
    return pendientes.length;
  } catch (error) {
    if (transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    throw error;
  } finally {
    connection.release();
  }
}

// Deja programado un arancel para una fecha futura. Un código tiene a lo sumo un
// cambio programado: el nuevo reemplaza al anterior. La fila del código ya está bloqueada.
async function programarArancelOdontologico(connection, cabecera, actual, importe, vigenteDesde) {
  const [anteriores] = await connection.query(
    "SELECT id, importe, vigente_desde FROM coseguro_odonto_arancel_programado WHERE prestacion_id = ? AND estado = ? FOR UPDATE",
    [actual.id, PROGRAMADO.PENDIENTE]
  );
  const repetido = anteriores.length === 1 && importeACentavos(anteriores[0].importe) === importeACentavos(importe) &&
    normalizarFecha(anteriores[0].vigente_desde) === vigenteDesde;
  if (repetido) return false;
  if (anteriores.length) {
    await connection.query(
      "UPDATE coseguro_odonto_arancel_programado SET estado = ?, fecha_resolucion = NOW(), resuelto_usuario_id = ? WHERE prestacion_id = ? AND estado = ?",
      [PROGRAMADO.CANCELADO, cabecera.id || null, actual.id, PROGRAMADO.PENDIENTE]
    );
  }
  await connection.query(
    "INSERT INTO coseguro_odonto_arancel_programado (prestacion_id, importe, vigente_desde, usuario_id) VALUES (?, ?, ?, ?)",
    [actual.id, importe, vigenteDesde, cabecera.id || null]
  );
  await registrarCambioNomenclador(connection, cabecera, actual.id, "programado", actual.importe, importe, vigenteDesde);
  return true;
}

async function registrarCambioNomenclador(connection, cabecera, prestacionId, campo, anterior, nuevo, vigenteDesde = null) {
  await connection.query(
    `INSERT INTO coseguro_odonto_prestacion_historial (prestacion_id, usuario_id, campo, valor_anterior, valor_nuevo, vigente_desde)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [prestacionId, cabecera.id || null, campo, anterior === null || anterior === undefined ? null : String(anterior),
      nuevo === null || nuevo === undefined ? null : String(nuevo), vigenteDesde]
  );
}

// Aplica a una fila bloqueada los cambios pedidos y deja constancia de cada uno.
// Un importe con fecha futura no toca el arancel de hoy: queda programado.
// Devuelve { actualizado, programado } para que el llamador arme su mensaje.
async function actualizarPrestacionOdontologica(connection, cabecera, actual, cambios) {
  const sets = [];
  const params = [];
  let programado = false;
  const cambioImporte = cambios.importe !== undefined && importeACentavos(cambios.importe) !== importeACentavos(actual.importe);
  if (cambioImporte && esVigenciaFutura(cambios.vigente_desde)) {
    programado = await programarArancelOdontologico(connection, cabecera, actual, cambios.importe, cambios.vigente_desde);
  } else if (cambioImporte) {
    sets.push("importe = ?", "vigente_desde = ?");
    params.push(cambios.importe, cambios.vigente_desde);
    await registrarCambioNomenclador(connection, cabecera, actual.id, "importe", actual.importe, cambios.importe, cambios.vigente_desde);
  }
  if (cambios.porcentaje_reintegro !== undefined &&
      porcentajeAPuntosBase(cambios.porcentaje_reintegro) !== porcentajeAPuntosBase(actual.porcentaje_reintegro)) {
    sets.push("porcentaje_reintegro = ?");
    params.push(cambios.porcentaje_reintegro);
    await registrarCambioNomenclador(connection, cabecera, actual.id, "porcentaje", actual.porcentaje_reintegro, cambios.porcentaje_reintegro);
  }
  if (cambios.nombre !== undefined && cambios.nombre !== actual.nombre) {
    sets.push("nombre = ?");
    params.push(cambios.nombre);
    await registrarCambioNomenclador(connection, cabecera, actual.id, "nombre", actual.nombre, cambios.nombre);
  }
  if (cambios.activo !== undefined && cambios.activo !== Number(actual.activo)) {
    sets.push("activo = ?");
    params.push(cambios.activo);
    await registrarCambioNomenclador(connection, cabecera, actual.id, "activo", Number(actual.activo), cambios.activo);
  }
  if (sets.length) {
    await connection.query(`UPDATE coseguro_odonto_prestacion SET ${sets.join(", ")} WHERE id = ?`, [...params, actual.id]);
  }
  return { actualizado: sets.length > 0, programado };
}

function categoriasParaCatalogo(tipos) {
  return CATEGORIAS_AFILIADO.map((categoria) => {
    if (!tipos.some((tipo) => tipo.grupo_codigo === categoria.codigo)) return null;
    const general = categoria.elige_prestacion ? null : tipos.find((tipo) => normalizarCicCodigo(tipo.cic_codigo) === categoria.codigo);
    return {
      codigo: categoria.codigo,
      nombre: categoria.nombre,
      descripcion: categoria.descripcion,
      icono: categoria.icono,
      tipo_reintegro_id: general?.id ?? null,
      // Sin cuenta general activa, el afiliado elige la prestación como hasta ahora.
      elige_prestacion: !general,
      adjuntos_config: general ? categoria.adjuntos : [],
    };
  }).filter(Boolean);
}

// ---------------------------------------------------------------------------
// GET /coseguro/catalogos — estados, tipos, conceptos, imputaciones, departamentales
// ---------------------------------------------------------------------------
router.get("/coseguro/catalogos", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_STAFF].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
      return res.status(401).json("No autorizado");
    }
    const db = mysqlConnection.promise();

    const [estados] = await db.query("SELECT * FROM coseguro_estado ORDER BY orden");
    const [tipos] = await db.query(
      `SELECT t.id, t.nombre, t.icono, t.imputacion_id, t.imputacion_detalle_id, t.requiere_pto_venta,
              CAST(t.adjuntos_config AS CHAR) AS adjuntos_config, i.codigo AS cic_codigo,
              t.modo_cobertura, t.porcentaje_cobertura, t.tope_reintegro,
              t.grupo_codigo, t.grupo_nombre, t.grupo_icono
       FROM coseguro_tipo_reintegro t
       LEFT JOIN coseguro_imputacion i ON i.id = t.imputacion_id
       WHERE t.activo = 1 ORDER BY t.nombre`
    );
    const [conceptos] = await db.query(
      `SELECT c.id, c.nombre, c.tipo_reintegro_id, c.imputacion_id, c.imputacion_detalle_id, i.codigo AS cic_codigo
       FROM coseguro_concepto c
       LEFT JOIN coseguro_imputacion i ON i.id = c.imputacion_id
       WHERE c.activo = 1 ORDER BY c.nombre`
    );
    const [imputaciones] = await db.query(
      `SELECT id, codigo, descripcion, tipo, parent_id, activo FROM coseguro_imputacion ORDER BY orden`
    );
    let departamentales = [];
    if (ROLES_STAFF.includes(cabecera.rol)) {
      const [rows] = await db.query("SELECT id, nombre FROM departamental WHERE habilitado = 'Y' ORDER BY nombre");
      departamentales = rows;
    }

    // Los estados que ve el afiliado usan el nombre público
    const estadosSalida = estados.map((e) => ({
      ...e,
      nombre_visible: cabecera.rol === "afiliado" && e.nombre_afiliado ? e.nombre_afiliado : e.nombre,
    }));

    const tiposSalida = tipos.map((t) => ({ ...conGrupoVisual(t), adjuntos_config: completarAdjuntos(parseJsonSeguro(t.adjuntos_config)) }));
    res.status(200).json({
      estados: estadosSalida,
      grupos: GRUPOS,
      categorias_afiliado: categoriasParaCatalogo(tiposSalida),
      tipos_reintegro: tiposSalida,
      conceptos,
      imputaciones,
      departamentales,
      limite_meses: 6,
      limites_archivos: LIMITES_ARCHIVOS,
      extraccion_ia_disponible: Boolean(process.env.GEMINI_API_KEY),
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los catálogos de coseguro");
  }
});

// ---------------------------------------------------------------------------
// Cobertura del reintegro por tipo (pantalla "Cobertura de reintegros").
// Igual que los valores predeterminados de temporadas: admin y admin-central
// configuran porcentajes que después se precargan (editables) en cada trámite.
// ---------------------------------------------------------------------------
const ROLES_COBERTURA = ["admin", "admin-central"];

// es_subsidio: el tipo es un subsidio/obsequio (p. ej. nacimiento) y la portada lo
// publica aparte. Se expone como boolean.
function conEsSubsidioBooleano(tipo) {
  return { ...tipo, es_subsidio: Number(tipo.es_subsidio) === 1 };
}

// En el PUT es opcional: undefined/null = se conserva el valor actual.
function normalizarEsSubsidio(valor) {
  if (valor === undefined || valor === null) return null;
  if (valor === true || valor === 1 || valor === "1" || valor === "true") return 1;
  if (valor === false || valor === 0 || valor === "0" || valor === "false") return 0;
  return undefined;
}

router.get("/coseguro/cobertura", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_COBERTURA.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");

    const [tipos] = await mysqlConnection.promise().query(
      `SELECT t.id, t.nombre, t.icono, t.orden, t.activo, t.modo_cobertura, t.porcentaje_cobertura, t.tope_reintegro,
              t.es_subsidio,
              (SELECT COUNT(*) FROM coseguro_solicitud s WHERE s.tipo_reintegro_id = t.id AND s.eliminado = 0) AS solicitudes
       FROM coseguro_tipo_reintegro t
       WHERE t.activo = 1
       ORDER BY t.orden`
    );
    res.status(200).json({ tipos: tipos.map(conEsSubsidioBooleano) });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener la configuración de cobertura");
  }
});

router.get("/coseguro/cobertura/historial", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_COBERTURA.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const tipoId = normalizarIdOpcional(req.query.tipo_reintegro_id, "Tipo de reintegro");
    const [historial] = await mysqlConnection.promise().query(
      `SELECT h.*, t.nombre AS tipo_nombre, u.nombre AS usuario_nombre, u.apellido AS usuario_apellido
       FROM coseguro_cobertura_historial h
       LEFT JOIN coseguro_tipo_reintegro t ON t.id = h.tipo_reintegro_id
       LEFT JOIN usuario u ON u.id = h.usuario_id
       ${tipoId ? "WHERE h.tipo_reintegro_id = ?" : ""}
       ORDER BY h.fecha DESC, h.id DESC`, tipoId ? [tipoId] : []
    );
    res.status(200).json({ historial });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al obtener el historial de cobertura");
  }
});

router.put("/coseguro/cobertura", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_COBERTURA.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");

    const items = Array.isArray(req.body.tipos) ? req.body.tipos : [];
    if (items.length === 0) return res.status(400).json("No se recibieron tipos de reintegro para actualizar");

    const errores = [];
    const normalizados = [];
    for (const item of items) {
      const id = normalizarIdPositivo(item.id);
      if (!id) continue;
      const modo = String(item.modo_cobertura || "").toUpperCase() === "PORCENTAJE" ? "PORCENTAJE" : "MANUAL";
      const esSubsidio = normalizarEsSubsidio(item.es_subsidio);
      if (esSubsidio === undefined) {
        errores.push(`El indicador de subsidio de "${normalizarTexto(item.nombre) || `tipo #${id}`}" es inválido`);
      }
      let porcentaje = null;
      let tope = null;
      if (modo === "PORCENTAJE") {
        porcentaje = normalizarImporte(item.porcentaje_cobertura);
        if (porcentaje === null || porcentaje <= 0 || porcentaje > 100) {
          errores.push(`El porcentaje de "${normalizarTexto(item.nombre) || `tipo #${id}`}" debe estar entre 0,01 y 100`);
        }
        const topeVacio = item.tope_reintegro === undefined || item.tope_reintegro === null || String(item.tope_reintegro).trim() === "";
        tope = topeVacio ? null : normalizarImporte(item.tope_reintegro, { permiteCero: false });
        if (!topeVacio && tope === null) errores.push(`El tope de "${normalizarTexto(item.nombre) || `tipo #${id}`}" debe ser un monto mayor a 0, con hasta dos decimales`);
      }
      normalizados.push({ id, modo, porcentaje, tope, esSubsidio });
    }
    if (errores.length > 0) return res.status(400).json(errores.join(" | "));
    if (normalizados.length === 0) return res.status(400).json("No se recibieron tipos de reintegro válidos");

    const db = mysqlConnection.promise();
    connection = await db.getConnection();
    await connection.beginTransaction();
    for (const item of normalizados) {
      const [tiposActuales] = await connection.query(
        "SELECT id, modo_cobertura, porcentaje_cobertura, tope_reintegro, es_subsidio FROM coseguro_tipo_reintegro WHERE id = ? FOR UPDATE", [item.id]
      );
      const anterior = tiposActuales.find((tipo) => idsPositivosIguales(tipo.id, item.id));
      if (!anterior) throw crearErrorHttp("Tipo de reintegro inválido", 400);
      const esSubsidioNuevo = item.esSubsidio ?? Number(anterior.es_subsidio);
      const tieneCambios = String(anterior.modo_cobertura) !== item.modo ||
        String(anterior.porcentaje_cobertura ?? "") !== String(item.porcentaje ?? "") ||
        String(anterior.tope_reintegro ?? "") !== String(item.tope ?? "") || Number(anterior.es_subsidio) !== esSubsidioNuevo;
      if (!tieneCambios) continue;
      await connection.query(
        `UPDATE coseguro_tipo_reintegro
            SET modo_cobertura = ?, porcentaje_cobertura = ?, tope_reintegro = ?, es_subsidio = COALESCE(?, es_subsidio)
          WHERE id = ?`,
        [item.modo, item.porcentaje, item.tope, item.esSubsidio, item.id]
      );
      await connection.query(
        `INSERT INTO coseguro_cobertura_historial
          (tipo_reintegro_id, usuario_id, usuario_rol, origen, modo_anterior, modo_nuevo,
           porcentaje_anterior, porcentaje_nuevo, tope_anterior, tope_nuevo, es_subsidio_anterior, es_subsidio_nuevo)
         VALUES (?, ?, ?, 'CAMBIO', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [item.id, cabecera.id, cabecera.rol, anterior.modo_cobertura, item.modo,
          anterior.porcentaje_cobertura, item.porcentaje, anterior.tope_reintegro, item.tope, anterior.es_subsidio, esSubsidioNuevo]
      );
    }
    await connection.commit();

    const [tipos] = await db.query(
      `SELECT id, nombre, icono, orden, activo, modo_cobertura, porcentaje_cobertura, tope_reintegro, es_subsidio
       FROM coseguro_tipo_reintegro WHERE activo = 1 ORDER BY orden`
    );
    res.status(200).json({ success: true, message: "Cobertura actualizada correctamente", tipos: tipos.map(conEsSubsidioBooleano) });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al actualizar la configuración de cobertura");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/perfil — CUIL/CBU guardados del afiliado (+ familiares)
// ---------------------------------------------------------------------------
router.get("/coseguro/perfil", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_STAFF].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
      return res.status(401).json("No autorizado");
    }
    let usuarioId = normalizarIdPositivo(cabecera.id);
    if (!usuarioId) return res.status(401).json("Identidad inválida");
    const usuarioFiltroId = normalizarIdOpcional(req.query.usuario_id, "Usuario");
    if (usuarioFiltroId && ROLES_STAFF.includes(cabecera.rol) && tieneAreaCoseguro(cabecera)) usuarioId = usuarioFiltroId;

    const db = mysqlConnection.promise();
    const [usuarios] = await db.query(
      `SELECT u.id, u.nombre, u.apellido, u.documento, u.cuil, u.cbu, u.departamental_id, d.nombre AS departamental_nombre
       FROM usuario u LEFT JOIN departamental d ON d.id = u.departamental_id WHERE u.id = ?`,
      [usuarioId]
    );
    if (usuarios.length === 0) return res.status(404).json("Usuario no encontrado");
    if (cabecera.rol === "departamental" &&
        !idsPositivosIguales(usuarios[0].departamental_id, cabecera.departamental_id)) {
      return res.status(401).json("No autorizado");
    }

    const [familiares] = await db.query(
      `SELECT u.id, u.nombre, u.apellido, u.documento, u.fecha_nacimiento, u.parentesco_id, p.nombre AS parentesco,
              TIMESTAMPDIFF(YEAR, u.fecha_nacimiento, CURDATE()) AS edad
       FROM usuario u LEFT JOIN parentesco p ON p.id = u.parentesco_id
       WHERE u.usuario_familiar_id = ? AND u.es_familiar = 'S' AND u.habilitado = 'Y'
       ORDER BY u.apellido, u.nombre`,
      [usuarioId]
    );

    // Pedido de cambio de datos en revisión (p. ej. el DNI que el afiliado cargó
    // y todavía no aprobó la departamental).
    const pendientes = await obtenerCambiosPendientesPorPersona(db, familiares.map((f) => f.id));
    res.status(200).json({
      usuario: usuarios[0],
      familiares: familiares.map((f) => {
        const cambioPendiente = pendientes.get(Number(f.id)) || null;
        return {
          ...f,
          dni_cargado: f.documento !== null && Number(f.documento) > 0,
          dni_en_revision: Boolean(cambioPendiente && cambioPendiente.campos.includes("documento")),
          cambio_pendiente: cambioPendiente,
        };
      }),
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al obtener el perfil del afiliado");
  }
});

// ---------------------------------------------------------------------------
// PUT /coseguro/familiares/:id/documento — carga obligatoria del DNI del familiar
// ---------------------------------------------------------------------------
// Staff (admin, admin-central, departamental con área Coseguro): pasa por
// services/usuarios-datos.js, que controla la jurisdicción (departamental sólo
// sobre afiliados/invitados de su sede), la regla de 6 a 8 dígitos, el DNI
// único y deja historial. Los errores se devuelven como texto plano, como el
// resto de este router.
async function actualizarDocumentoFamiliarStaff(req, res, cabecera, familiarId) {
  if (!tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
  if (!familiarId) return res.status(400).json("ID inválido");
  const documento = String(req.body?.documento ?? "").replace(/[\s.-]/g, "");
  if (!esDniValido(documento)) return res.status(400).json(DNI_MENSAJE);

  let connection;
  try {
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [familiares] = await connection.query(
      "SELECT id, usuario_familiar_id FROM usuario WHERE id = ? FOR UPDATE",
      [familiarId]
    );
    if (familiares.length === 0) {
      await connection.rollback();
      return res.status(404).json("Familiar no encontrado");
    }
    if (!normalizarIdPositivo(familiares[0].usuario_familiar_id)) {
      await connection.rollback();
      return res.status(422).json("La persona indicada no es un familiar a cargo de un afiliado");
    }
    const resultado = await actualizarDatosUsuario(connection, {
      actor: cabecera,
      usuarioId: familiarId,
      cambios: { documento },
      contexto: {
        origen: "coseguro",
        observaciones: "DNI del familiar cargado desde Coseguro médico",
        ...contextoDesdeRequest(req),
      },
    });
    await connection.commit();
    return res.status(200).json({
      success: true,
      message: resultado.cambios.length > 0 ? "DNI actualizado" : "El DNI no cambió",
      advertencias: resultado.advertencias,
      propagaciones: resultado.propagaciones,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json(error.message);
    return res.status(500).json("Error al actualizar el DNI del familiar");
  } finally {
    if (connection) connection.release();
  }
}

router.put("/coseguro/familiares/:id/documento", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    const familiarId = normalizarIdPositivo(req.params.id);
    if (ROLES_GESTION.includes(cabecera.rol)) {
      return await actualizarDocumentoFamiliarStaff(req, res, cabecera, familiarId);
    }
    // Afiliado: el DNI de un familiar a cargo NO se escribe directo. Queda en un
    // pedido de cambio PENDIENTE que aprueba la departamental del titular
    // (services/familiares-cambios.js); hasta entonces el coseguro de ese
    // familiar sigue pidiendo el DNI. Responde 202 {pendiente:true}.
    if (cabecera.rol !== "afiliado" || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    if (!familiarId) return res.status(400).json("ID inválido");
    const documento = String(req.body?.documento ?? "").replace(/[\s.-]/g, "");
    if (!esDniValido(documento)) return res.status(400).json(DNI_MENSAJE);
    return await pedirDocumentoFamiliarAfiliado(req, res, cabecera, familiarId, documento);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar el DNI del familiar");
  }
});

async function pedirDocumentoFamiliarAfiliado(req, res, cabecera, familiarId, documento) {
  let connection;
  try {
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [familiares] = await connection.query(
      "SELECT id, nombre, usuario_familiar_id FROM usuario WHERE id = ?",
      [familiarId]
    );
    if (familiares.length === 0) {
      await connection.rollback();
      return res.status(404).json("Familiar no encontrado");
    }
    if (!idsPositivosIguales(familiares[0].usuario_familiar_id, cabecera.id)) {
      await connection.rollback();
      return res.status(401).json("No autorizado");
    }
    const resultado = await solicitarCambioFamiliar(connection, {
      actor: cabecera,
      personaId: familiarId,
      datos: { documento },
    });
    await connection.commit();
    const nombre = familiares[0].nombre || "tu familiar";
    return res.status(202).json({
      success: true,
      pendiente: true,
      solicitud_id: resultado.solicitud_id,
      codigo: resultado.codigo,
      reemplazada: resultado.reemplazada,
      message: `Enviamos el DNI de ${nombre} a tu departamental para que lo apruebe. ` +
        `Cuando lo apruebe vas a poder cargar el reintegro de ${nombre}; te avisamos por notificación.`,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error?.statusCode) return res.status(error.statusCode).json(error.message);
    registrarErrorRuta(error);
    return res.status(500).json("Error al enviar el DNI del familiar");
  } finally {
    if (connection) connection.release();
  }
}

// ---------------------------------------------------------------------------
// GET /coseguro/afiliados-buscar — búsqueda de afiliados (staff, para carga presencial)
// ---------------------------------------------------------------------------
router.get("/coseguro/afiliados-buscar", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_GESTION.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");

    const q = normalizarTexto(req.query.q);
    if (!q || q.length < 2) return res.status(200).json([]);

    const condiciones = ["r.nombre = 'afiliado'", "u.habilitado = 'Y'", "u.usuario_familiar_id IS NULL"];
    const params = [];
    if (cabecera.rol === "departamental") {
      condiciones.push("u.departamental_id = ?");
      params.push(cabecera.departamental_id);
    }
    condiciones.push("(u.nombre LIKE ? OR u.apellido LIKE ? OR CAST(u.documento AS CHAR) LIKE ? OR CONCAT(u.apellido, ' ', u.nombre) LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);

    const [rows] = await mysqlConnection.promise().query(
      `SELECT u.id, u.nombre, u.apellido, u.documento, u.departamental_id, d.nombre AS departamental_nombre
       FROM usuario u
       INNER JOIN rol r ON r.id = u.rol_id
       LEFT JOIN departamental d ON d.id = u.departamental_id
       WHERE ${condiciones.join(" AND ")}
       ORDER BY u.apellido, u.nombre
       LIMIT 15`,
      params
    );
    res.status(200).json(rows);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al buscar afiliados");
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/extraer-comprobante — extracción automática con IA
// ---------------------------------------------------------------------------
router.post("/coseguro/extraer-comprobante", verifyToken, manejarUploadCoseguro, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_GESTION].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");

    const files = req.files || [];
    if (files.length === 0) return res.status(400).json("No se recibió ningún archivo");

    const resultado = await extraerDatosComprobanteIA(files);
    if (!resultado.disponible) {
      return res.status(200).json({ disponible: false, motivo: resultado.motivo });
    }

    const datos = resultado.datos || {};
    const validaciones = {
      cuit_valido: datos.cuit_emisor ? validarCuit(datos.cuit_emisor) : null,
      fecha_valida: Boolean(datos.fecha),
      dentro_de_6_meses: datos.fecha ? moment(datos.fecha).isSameOrAfter(moment().subtract(6, "months"), "day") : null,
    };
    res.status(200).json({ disponible: true, datos, validaciones });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al extraer los datos del comprobante");
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/verificar-duplicados — chequeo previo desde el formulario
// ---------------------------------------------------------------------------
router.post("/coseguro/verificar-duplicados", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_GESTION].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();

    const usuarioId = cabecera.rol === "afiliado"
      ? normalizarIdPositivo(cabecera.id)
      : normalizarIdOpcional(req.body.usuario_id, "Usuario");
    const excluirId = normalizarIdOpcional(req.body.solicitud_id, "Solicitud");
    if (cabecera.rol === "afiliado" && !usuarioId) return res.status(401).json("Identidad inválida");

    const comprobantes = await buscarDuplicadosComprobante(db, {
      emisor_cuit: normalizarDigitos(req.body.emisor_cuit, 11),
      comprobante_pto_venta: normalizarDigitos(req.body.comprobante_pto_venta, 5),
      comprobante_numero: normalizarDigitos(req.body.comprobante_numero, 20),
      usuario_id: usuarioId,
      excluirId,
    });
    const hashes = Array.isArray(req.body.hashes) ? req.body.hashes.filter((h) => /^[a-f0-9]{64}$/i.test(String(h))) : [];
    const archivos = await buscarDuplicadosArchivo(db, hashes, excluirId);
    const esAfiliado = cabecera.rol === "afiliado";

    res.status(200).json({
      duplicado_comprobante: comprobantes.length > 0,
      duplicado_archivo: archivos.length > 0,
      comprobantes: esAfiliado ? duplicadosVisiblesAfiliado(cabecera, comprobantes, "id") : comprobantes,
      archivos: esAfiliado ? duplicadosVisiblesAfiliado(cabecera, archivos, "solicitud_id") : archivos,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al verificar duplicados");
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/verificar-archivo — chequeo de UN archivo al momento de subirlo
// al formulario (contra TODO el histórico, incluyendo imágenes rotadas/espejadas).
// Permite avisarle al afiliado antes de que envíe un formulario en vano.
// ---------------------------------------------------------------------------
router.post("/coseguro/verificar-archivo", verifyToken, manejarUploadCoseguro, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_GESTION].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const file = (req.files || [])[0];
    if (!file) return res.status(400).json("No se recibió ningún archivo");

    const db = mysqlConnection.promise();
    const sha = sha256(file.buffer);
    const phashes = await calcularPhashes(file.buffer, file.mimetype);
    const excluirId = normalizarIdOpcional(req.body.solicitud_id, "Solicitud");
    const duplicados = await buscarDuplicadosArchivo(db, [sha], excluirId, phashes ? [phashes] : []);

    if (duplicados.length === 0) return res.status(200).json({ duplicado: false });
    if (cabecera.rol === "afiliado") {
      // Sin datos de la solicitud de otra persona (ver duplicadosVisiblesAfiliado)
      const propia = duplicados.find((fila) => idsPositivosIguales(fila.usuario_id, cabecera.id));
      const visible = propia || duplicados[0];
      return res.status(200).json({
        duplicado: true,
        coincidencia: visible.coincidencia,
        solicitud_id: propia ? propia.solicitud_id : null,
        estado: propia ? propia.estado_afiliado || propia.estado : null,
        mismo_afiliado: Boolean(propia),
      });
    }
    const dup = duplicados[0];
    res.status(200).json({
      duplicado: true,
      coincidencia: dup.coincidencia, // 'archivo' (idéntico) | 'imagen' (rotada/espejada/recomprimida)
      solicitud_id: dup.solicitud_id,
      estado: dup.estado,
      mismo_afiliado: true,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al verificar el archivo");
  }
});

// ---------------------------------------------------------------------------
// Validación y armado de los datos de una solicitud (crear/editar)
// ---------------------------------------------------------------------------
async function validarDatosSolicitud(db, cabecera, body, opciones) {
  const errores = [];
  const advertencias = [];
  const esStaff = ROLES_GESTION.includes(cabecera.rol);

  // Categoría general: la elige el afiliado; el personal conserva la de la solicitud.
  // Un trámite que ya tiene categoría la mantiene aunque el afiliado no la reenvíe: de
  // lo contrario, omitiéndola podría elegir por su cuenta una prestación técnica con
  // las casillas (más livianas) de la categoría y sin reabrir la clasificación.
  const categoriaEntrada = cabecera.rol === "afiliado" && valorOpcionalInformado(body.categoria_codigo)
    ? body.categoria_codigo
    : opciones.categoriaActual;
  const categoriaInformada = cabecera.rol === "afiliado" && valorOpcionalInformado(categoriaEntrada);
  const categoria = categoriaPorCodigo(categoriaEntrada);
  if (categoriaInformada && !categoria) errores.push("Elegí una categoría válida");
  const tipoGeneralId = categoria && !categoria.elige_prestacion ? await tipoGeneralDeCategoria(db, categoria.codigo) : null;
  // Subsidios (cada uno pide documentación distinta) o un rubro sin cuenta general:
  // la prestación se elige dentro de la categoría.
  const eligePrestacion = !categoria || categoria.elige_prestacion || !tipoGeneralId;
  const cargaPorCategoria = Boolean(categoriaInformada && categoria && !eligePrestacion);

  let tipoReintegroId = normalizarIdPositivo(body.tipo_reintegro_id);
  // El afiliado que carga por categoría no elige prestación: va la cuenta general del
  // rubro, salvo que esté corrigiendo un trámite que el personal ya clasificó.
  let conservaClasificacion = false;
  if (cargaPorCategoria) {
    conservaClasificacion = categoria.codigo === opciones.categoriaActual && tipoReintegroId !== null &&
      idsPositivosIguales(tipoReintegroId, opciones.tipoActualId);
    if (!conservaClasificacion) tipoReintegroId = tipoGeneralId;
  }
  if (!tipoReintegroId) errores.push(categoriaInformada && categoria ? "Elegí qué trámite querés iniciar" : "Seleccioná el tipo de reintegro");

  let tipo = null;
  if (tipoReintegroId) {
    const [tipos] = await db.query(
      `SELECT t.id, t.nombre, t.requiere_pto_venta, CAST(t.adjuntos_config AS CHAR) AS adjuntos_config, t.imputacion_id, t.imputacion_detalle_id,
              t.modo_cobertura, t.porcentaje_cobertura, t.tope_reintegro, t.grupo_codigo, i.codigo AS cic_codigo
       FROM coseguro_tipo_reintegro t LEFT JOIN coseguro_imputacion i ON i.id = t.imputacion_id
       WHERE t.id = ? AND t.activo = 1`,
      [tipoReintegroId]
    );
    if (tipos.length === 0) errores.push("Tipo de reintegro inválido");
    else tipo = { ...tipos[0], adjuntos_config: parseJsonSeguro(tipos[0].adjuntos_config) || [] };
  }
  if (categoriaInformada && categoria && eligePrestacion && tipo && grupoDelTipo(tipo) !== categoria.codigo) {
    errores.push("El trámite elegido no corresponde a la categoría");
  }
  // Mientras la prestación siga siendo la cuenta general, el comprobante puede ser un
  // bono sin punto de venta ni CUIT: esos datos se exigen al clasificar.
  const cargaGeneral = Boolean(categoria && !eligePrestacion && tipo && idsPositivosIguales(tipo.id, tipoGeneralId));

  let conceptoIds = [];
  const conceptosInformados = body.concepto_ids !== undefined ? body.concepto_ids : body.concepto_id;
  if (cargaPorCategoria) {
    // El afiliado no elige conceptos: conserva los que haya clasificado el personal.
    conceptoIds = conservaClasificacion ? (opciones.conceptosActuales || []).map(normalizarIdPositivo).filter(Boolean) : [];
  } else if (valorOpcionalInformado(conceptosInformados) && conceptosInformados !== "[]" && !(Array.isArray(conceptosInformados) && conceptosInformados.length === 0)) {
    conceptoIds = normalizarListaIdsPositivos(conceptosInformados, { maximoItems: 16 });
    if (!conceptoIds) { errores.push("Conceptos inválidos"); conceptoIds = []; }
  }
  if (tipo) {
    const [conceptosPermitidos] = await db.query(
      "SELECT id, nombre FROM coseguro_concepto WHERE tipo_reintegro_id = ? AND activo = 1 ORDER BY nombre", [tipoReintegroId]
    );
    const idsPermitidos = new Set(conceptosPermitidos.map((concepto) => concepto.id));
    if (conceptosPermitidos.length && !conceptoIds.length && !cargaPorCategoria) errores.push("Seleccioná al menos un concepto");
    if (conceptoIds.some((id) => !idsPermitidos.has(id))) errores.push("Los conceptos deben pertenecer al tipo de reintegro elegido");
    conceptoIds.sort((a, b) => conceptosPermitidos.findIndex((c) => c.id === a) - conceptosPermitidos.findIndex((c) => c.id === b));
  }
  const conceptoId = conceptoIds[0] || null;

  const fechaComprobante = normalizarFecha(body.fecha_comprobante);
  if (!fechaComprobante) errores.push("La fecha del comprobante es obligatoria");
  else {
    if (moment(fechaComprobante).isAfter(moment(), "day")) errores.push("La fecha del comprobante no puede ser futura");
    const dentroDe6Meses = moment(fechaComprobante).isSameOrAfter(moment().subtract(6, "months"), "day");
    // Si es una edición y la fecha no cambió, no se re-aplica la regla de antigüedad:
    // la solicitud ya fue aceptada con esa fecha (evita trabar correcciones pedidas por la departamental)
    const fechaOriginal = opciones.fechaOriginal ? moment(opciones.fechaOriginal).format("YYYY-MM-DD") : null;
    if (!dentroDe6Meses && fechaOriginal === fechaComprobante) {
      advertencias.push("El comprobante supera los 6 meses de antigüedad (fecha ya aceptada previamente)");
    } else if (!dentroDe6Meses) {
      if (cabecera.rol === "afiliado") {
        errores.push("El comprobante tiene más de 6 meses de antigüedad. Por favor comunicate con tu departamental para gestionar este reintegro.");
      } else if (String(body.forzar_antiguedad) === "1" || body.forzar_antiguedad === true) {
        advertencias.push("Comprobante con más de 6 meses de antigüedad (cargado con autorización de la departamental)");
      } else {
        errores.push("ANTIGUEDAD:El comprobante tiene más de 6 meses de antigüedad. Confirmá si querés cargarlo de todas formas.");
      }
    }
  }

  const requierePtoVenta = cargaGeneral ? false : (tipo ? Number(tipo.requiere_pto_venta) === 1 : true);
  const ptoVenta = normalizarDigitos(body.comprobante_pto_venta, 5);
  const numero = normalizarDigitos(body.comprobante_numero, 20);
  if (!numero) errores.push("El número de comprobante es obligatorio");
  if (requierePtoVenta) {
    if (!ptoVenta) errores.push("El punto de venta del comprobante es obligatorio (los primeros 4-5 dígitos, ej: 00001)");
    else if (ptoVenta.length < 4) errores.push("El punto de venta debe tener 4 o 5 dígitos");
    if (numero && numero.length < 6) errores.push("El número de comprobante debe tener al menos 6 dígitos (completalo con ceros a la izquierda si hace falta)");
  }

  const emisorNombre = normalizarTexto(body.emisor_nombre);
  if (!emisorNombre) errores.push("El nombre del emisor del comprobante es obligatorio");

  const emisorCuit = normalizarDigitos(body.emisor_cuit, 11);
  if (requierePtoVenta && !emisorCuit) errores.push("El CUIT del emisor es obligatorio (11 dígitos, sin guiones)");
  if (emisorCuit && !validarCuit(emisorCuit)) errores.push("El CUIT del emisor no es válido (verificá los 11 dígitos)");

  const importe = normalizarImporte(body.importe);
  if (importe === null || importe <= 0) errores.push("El importe del comprobante es obligatorio y debe ser mayor a 0");
  const otraCobertura = normalizarOtraCobertura(
    body.importe_otra_cobertura === undefined ? opciones.otraCoberturaActual : body.importe_otra_cobertura,
    importe
  );
  if (importe !== null && otraCobertura === null) errores.push(ERROR_OTRA_COBERTURA);

  const cuil = normalizarDigitos(body.cuil_afiliado, 11);
  if (!cuil) errores.push("El CUIL del afiliado es obligatorio (11 dígitos, sin guiones)");
  else if (!validarCuit(cuil)) errores.push("El CUIL ingresado no es válido (verificá los 11 dígitos)");

  // Los separadores son habituales al pegar una CBU. No truncar dígitos ni limitar el banco.
  const cbu = typeof body.cbu === "string" ? body.cbu.replace(/[\s.-]/g, "") : null;
  if (!cbu) errores.push("El CBU es obligatorio para depositar el reintegro (22 dígitos)");
  else if (cbu.length !== 22) errores.push("El CBU debe tener exactamente 22 dígitos");
  else if (!validarCbu(cbu)) errores.push("El CBU ingresado no es válido (verificá los 22 dígitos)");

  // Familiar a cargo (solicitante). NULL = titular
  const familiarInformado = valorOpcionalInformado(body.familiar_usuario_id) &&
    body.familiar_usuario_id !== 0 && body.familiar_usuario_id !== "0";
  let familiarId = familiarInformado ? normalizarIdPositivo(body.familiar_usuario_id) : null;
  if (familiarInformado && !familiarId) {
    errores.push("El familiar seleccionado no es válido");
  } else if (familiarId) {
    const [familiares] = await db.query(
      "SELECT id, documento, nombre, apellido FROM usuario WHERE id = ? AND usuario_familiar_id = ? AND es_familiar = 'S'",
      [familiarId, opciones.usuarioId]
    );
    if (familiares.length === 0) {
      errores.push("El familiar seleccionado no figura a cargo del afiliado titular");
      familiarId = null;
    } else if (!familiares[0].documento || Number(familiares[0].documento) <= 0) {
      errores.push(`Falta cargar el DNI de ${familiares[0].nombre} ${familiares[0].apellido}. Cargalo antes de continuar (si ya se pidió el cambio, tiene que aprobarlo la departamental).`);
    }
  }

  let cantidadSesiones = null;
  if (valorOpcionalInformado(body.cantidad_sesiones)) {
    cantidadSesiones = normalizarIdPositivo(body.cantidad_sesiones);
    if (!cantidadSesiones) errores.push("La cantidad de sesiones debe ser un entero mayor a 0");
  }

  // La categoría sólo se guarda cuando rige (subsidios o rubro con cuenta general).
  const categoriaCodigo = categoria && (categoria.elige_prestacion || tipoGeneralId) ? categoria.codigo : null;
  // Clasificación pendiente: la abre la carga por categoría del afiliado y la cierra
  // cualquier guardado del personal.
  let clasificacionPendiente = Number(opciones.clasificacionActual) === 1 ? 1 : 0;
  if (esStaff) clasificacionPendiente = 0;
  else if (cargaPorCategoria && !conservaClasificacion) clasificacionPendiente = 1;
  else if (categoriaInformada && categoria && eligePrestacion) clasificacionPendiente = 0;

  return {
    errores,
    advertencias,
    tipo,
    concepto_ids: conceptoIds,
    adjuntos: adjuntosEfectivos(categoriaCodigo, tipo?.adjuntos_config),
    datos: {
      categoria_codigo: categoriaCodigo,
      clasificacion_pendiente: clasificacionPendiente,
      tipo_reintegro_id: tipoReintegroId,
      concepto_id: conceptoId,
      fecha_comprobante: fechaComprobante,
      comprobante_pto_venta: ptoVenta,
      comprobante_numero: numero,
      emisor_nombre: emisorNombre,
      emisor_cuit: emisorCuit,
      importe,
      importe_otra_cobertura: otraCobertura,
      cuil_afiliado: cuil,
      cbu,
      observaciones: normalizarTexto(body.observaciones),
      familiar_usuario_id: familiarId,
      cantidad_sesiones: cantidadSesiones,
      periodo_prestacion: fechaComprobante ? fechaComprobante.slice(0, 7) : null,
    },
  };
}

function archivosPorSlot(files) {
  const mapa = new Map();
  for (const file of files || []) {
    const slot = String(file.fieldname || "").toUpperCase();
    if (!SLOTS_VALIDOS.includes(slot)) continue;
    if (!mapa.has(slot)) mapa.set(slot, []);
    mapa.get(slot).push(file);
  }
  return mapa;
}

function validarLimitesArchivos(files = [], existentes = [], eliminados = []) {
  const eliminar = new Set(eliminados);
  const cantidades = new Map();
  let total = 0;
  let pesoTotal = 0;
  const agregar = (slot, bytes) => {
    const key = String(slot || "").toUpperCase();
    const cantidad = (cantidades.get(key) || 0) + 1;
    cantidades.set(key, cantidad);
    if (cantidad > LIMITES_ARCHIVOS.por_tipo) throw crearErrorHttp("Podés conservar hasta 5 archivos por tipo de comprobante", 400);
    total += 1;
    if (total > LIMITES_ARCHIVOS.total) throw crearErrorHttp("La solicitud puede tener hasta 20 archivos", 400);
    pesoTotal += bytes;
    if (pesoTotal > LIMITES_ARCHIVOS.peso_total_bytes) throw crearErrorHttp("Los archivos de la solicitud superan el máximo total de 50 MB", 400);
  };
  for (const archivo of existentes) {
    if (!eliminar.has(Number(archivo.id))) agregar(archivo.tipo_adjunto, Number(archivo.tamanio) || MAX_ARCHIVO_COSEGURO_BYTES);
  }
  for (const file of files) {
    const slot = String(file.fieldname || "").toUpperCase();
    if (!SLOTS_VALIDOS.includes(slot)) throw crearErrorHttp("Tipo de comprobante no permitido", 400);
    const bytes = file.buffer?.length ?? Number(file.size);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_ARCHIVO_COSEGURO_BYTES) {
      throw crearErrorHttp("Cada archivo debe pesar entre 1 byte y 5 MB", 400);
    }
    agregar(slot, bytes);
  }
  return { cantidad: total, peso_total_bytes: pesoTotal };
}

// ---------------------------------------------------------------------------
// POST /coseguro/solicitudes — crear solicitud
// ---------------------------------------------------------------------------
router.post("/coseguro/solicitudes", verifyToken, manejarUploadCoseguro, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  let bloqueoDuplicadosAdquirido = false;
  const archivosSubidos = [];
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_GESTION].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const aprobarDepartamental = normalizarBooleanoOpcional(req.body.aprobar_departamental, "Aprobación por departamental");
    if (aprobarDepartamental) validarAprobacionDepartamental(cabecera, { estado_id: ESTADO.INICIADA, departamental_id: cabecera.departamental_id });
    validarLimitesArchivos(req.files);
    const db = mysqlConnection.promise();

    // ¿Para qué afiliado es la solicitud?
    let usuarioId = normalizarIdPositivo(cabecera.id);
    if (ROLES_GESTION.includes(cabecera.rol)) {
      if (!req.body.usuario_id) return res.status(400).json("Indicá el afiliado titular de la solicitud");
      usuarioId = normalizarIdPositivo(req.body.usuario_id);
    }
    if (!usuarioId) return res.status(400).json("Afiliado inválido");
    const [titulares] = await db.query(
      `SELECT u.id, u.departamental_id, u.nombre, u.apellido, u.habilitado,
              u.bloqueo_tipo, u.bloqueo_modulos, u.bloqueo_mensaje,
              u.usuario_familiar_id, r.nombre AS rol
       FROM usuario u INNER JOIN rol r ON r.id = u.rol_id WHERE u.id = ?`,
      [usuarioId]
    );
    if (titulares.length === 0) return res.status(404).json("Afiliado no encontrado");
    const titular = titulares[0];
    if (titular.rol !== "afiliado" || titular.habilitado !== "Y" || titular.usuario_familiar_id !== null) {
      return res.status(422).json("El titular debe ser un afiliado principal habilitado");
    }
    if (cabecera.rol === "departamental" &&
        !idsPositivosIguales(titular.departamental_id, cabecera.departamental_id)) {
      return res.status(403).json("El afiliado pertenece a otra departamental");
    }
    const titularOriginal = await obtenerTitularReasignacion(db, cabecera,
      { usuario_id: usuarioId, departamental_id: titular.departamental_id },
      { usuario_id: req.body.usuario_original_id ?? usuarioId });
    exigirAltaParaUsuario(titular, "coseguro");

    let validacion = await validarDatosSolicitud(db, cabecera, req.body, { usuarioId });

    // Archivos requeridos según el tipo de reintegro
    const slots = archivosPorSlot(req.files);
    if (validacion.tipo) {
      for (const adjunto of validacion.adjuntos) {
        if (Number(adjunto.requerido) === 1 && !slots.has(adjunto.key)) {
          validacion.errores.push(`Falta adjuntar: ${adjunto.label}`);
        }
      }
    }
    if ((req.files || []).length === 0) validacion.errores.push("Adjuntá al menos un comprobante");

    // Firma
    const firmaBase64 = req.body.firma || null;
    if (cabecera.rol === "afiliado" && !firmaBase64) validacion.errores.push("La firma es obligatoria para enviar la solicitud");

    if (validacion.errores.length > 0) return res.status(400).json(validacion.errores.join(" | "));

    let datos = validacion.datos;
    const forzarDuplicado = ROLES_GESTION.includes(cabecera.rol) && (String(req.body.forzar_duplicado) === "1" || req.body.forzar_duplicado === true);

    // Duplicados por número de comprobante
    const duplicadosComprobante = await buscarDuplicadosComprobante(db, {
      emisor_cuit: datos.emisor_cuit,
      comprobante_pto_venta: datos.comprobante_pto_venta,
      comprobante_numero: datos.comprobante_numero,
      usuario_id: usuarioId,
    });
    if (duplicadosComprobante.length > 0 && !forzarDuplicado) {
      return res.status(409).json(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosComprobante, "comprobante")
        : `Ya existe una solicitud con ese número de comprobante (solicitud C-${duplicadosComprobante[0].id} de ${duplicadosComprobante[0].afiliado}, estado: ${duplicadosComprobante[0].estado}). No se puede cargar dos veces el mismo comprobante.`
      );
    }

    // Duplicados por archivo: idéntico (SHA-256) o misma imagen transformada (hash perceptual)
    const preparacion = await prepararHashesArchivos(req.files);
    if (preparacion.repetidoInterno) {
      return res.status(400).json(
        "Subiste la misma imagen en dos casillas distintas (aunque esté rotada o espejada sigue siendo la misma). Cada casilla debe llevar el documento que corresponde."
      );
    }
    const hashes = (req.files || []).map((f) => f.sha256Calculado);
    const phashSets = (req.files || []).map((f) => f.phashes).filter(Boolean);
    const duplicadosArchivo = await buscarDuplicadosArchivo(db, hashes, null, phashSets);
    if (duplicadosArchivo.length > 0 && !forzarDuplicado) {
      const dup = duplicadosArchivo[0];
      const detalle = dup.coincidencia === "imagen" ? " (la imagen coincide aunque esté rotada, espejada o recomprimida)" : "";
      return res.status(409).json(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosArchivo, "archivo", detalle)
        : `Uno de los archivos adjuntos ya fue presentado en la solicitud C-${dup.solicitud_id} (${dup.afiliado})${detalle}. No se puede subir el mismo comprobante dos veces.`
      );
    }

    let departamentalId = titular.departamental_id !== null ? titular.departamental_id : (cabecera.departamental_id || null);

    const verificacion = {
      cuit_emisor_valido: datos.emisor_cuit ? validarCuit(datos.emisor_cuit) : null,
      cuil_valido: validarCuit(datos.cuil_afiliado),
      cbu_valido: validarCbu(datos.cbu),
      duplicados_forzados: forzarDuplicado && (duplicadosComprobante.length > 0 || duplicadosArchivo.length > 0),
      advertencias: validacion.advertencias,
    };
    const extraccionIA = parseJsonSeguro(req.body.extraccion_ia);

    connection = await db.getConnection();
    bloqueoDuplicadosAdquirido = await adquirirBloqueoDuplicados(connection);
    await connection.beginTransaction();
    transaccionIniciada = true;

    // La decisión final se toma bajo un bloqueo asesor y la fila del titular se
    // vuelve a validar: así dos altas simultáneas no pueden pasar ambos chequeos.
    const [titularesBloqueados] = await connection.query(
      `SELECT u.id, u.departamental_id, u.habilitado, u.usuario_familiar_id, r.nombre AS rol,
              u.bloqueo_tipo, u.bloqueo_modulos, u.bloqueo_mensaje
       FROM usuario u INNER JOIN rol r ON r.id = u.rol_id
       WHERE u.id = ? FOR UPDATE`,
      [usuarioId]
    );
    if (titularesBloqueados.length === 0) throw crearErrorHttp("Afiliado no encontrado", 404);
    const titularBloqueado = titularesBloqueados[0];
    exigirAltaParaUsuario(titularBloqueado, "coseguro");
    if (titularBloqueado.rol !== "afiliado" || titularBloqueado.habilitado !== "Y" || titularBloqueado.usuario_familiar_id !== null) {
      throw crearErrorHttp("El titular debe ser un afiliado principal habilitado", 422);
    }
    if (cabecera.rol === "departamental" &&
        !idsPositivosIguales(titularBloqueado.departamental_id, cabecera.departamental_id)) {
      throw crearErrorHttp("El afiliado pertenece a otra departamental", 403);
    }
    departamentalId = titularBloqueado.departamental_id ?? (cabecera.departamental_id || null);
    await obtenerTitularReasignacion(connection, cabecera,
      { usuario_id: usuarioId, departamental_id: titularBloqueado.departamental_id },
      { usuario_id: titularOriginal.id }, { bloquear: true });

    validacion = await validarDatosSolicitud(connection, cabecera, req.body, { usuarioId });
    if (validacion.tipo) {
      for (const adjunto of validacion.adjuntos) {
        if (Number(adjunto.requerido) === 1 && !slots.has(adjunto.key)) {
          validacion.errores.push(`Falta adjuntar: ${adjunto.label}`);
        }
      }
    }
    if ((req.files || []).length === 0) validacion.errores.push("Adjuntá al menos un comprobante");
    if (validacion.errores.length > 0) throw crearErrorHttp(validacion.errores.join(" | "), 400);
    datos = validacion.datos;
    verificacion.advertencias = validacion.advertencias;

    const duplicadosComprobanteFinales = await buscarDuplicadosComprobante(connection, {
      emisor_cuit: datos.emisor_cuit,
      comprobante_pto_venta: datos.comprobante_pto_venta,
      comprobante_numero: datos.comprobante_numero,
      usuario_id: usuarioId,
    });
    if (duplicadosComprobanteFinales.length > 0 && !forzarDuplicado) {
      const duplicado = duplicadosComprobanteFinales[0];
      throw crearErrorHttp(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosComprobanteFinales, "comprobante")
        : `Ya existe una solicitud con ese número de comprobante (solicitud C-${duplicado.id}, estado: ${duplicado.estado}).`,
        409
      );
    }
    const duplicadosArchivoFinales = await buscarDuplicadosArchivo(connection, hashes, null, phashSets);
    if (duplicadosArchivoFinales.length > 0 && !forzarDuplicado) {
      throw crearErrorHttp(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosArchivoFinales, "archivo")
        : `Uno de los archivos adjuntos ya fue presentado en la solicitud C-${duplicadosArchivoFinales[0].solicitud_id}.`,
        409
      );
    }
    verificacion.duplicados_forzados = forzarDuplicado && (
      duplicadosComprobanteFinales.length > 0 || duplicadosArchivoFinales.length > 0
    );
    const duplicadoComprobanteForzado =
      forzarDuplicado && duplicadosComprobanteFinales.length > 0 ? 1 : 0;

    // Subir firma y archivos a S3
    let firmaArchivo = null;
    if (firmaBase64) {
      firmaArchivo = await subirFirmaBase64(firmaBase64);
      archivosSubidos.push(firmaArchivo);
    }

    // Foto de la cobertura vigente: el afiliado ve desde el inicio cuánto se le reintegraría
    const cobertura = coberturaParaSolicitud(validacion.tipo, null, datos.importe, datos.importe_otra_cobertura);
    const estadoInicial = aprobarDepartamental ? ESTADO.APROBADA_DEPTO : ESTADO.INICIADA;

    const [resultado] = await connection.query(
      `INSERT INTO coseguro_solicitud
        (usuario_id, familiar_usuario_id, departamental_id, creado_por_usuario_id, estado_id,
         tipo_reintegro_id, concepto_id, fecha_comprobante, comprobante_pto_venta, comprobante_numero,
         emisor_nombre, emisor_cuit, importe, porcentaje_cobertura_aplicado, importe_estimado,
         cuil_afiliado, cbu, observaciones, cantidad_sesiones,
         periodo_prestacion, firma_archivo, extraccion_ia, verificacion, duplicado_forzado,
         usuario_original_id, modo_cobertura_aplicado, tope_reintegro_aplicado, cobertura_fecha_aplicada, cobertura_origen_aplicado,
         categoria_codigo, clasificacion_pendiente, importe_otra_cobertura)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        usuarioId, datos.familiar_usuario_id, departamentalId, cabecera.id, estadoInicial,
        datos.tipo_reintegro_id, datos.concepto_id, datos.fecha_comprobante, datos.comprobante_pto_venta,
        datos.comprobante_numero, datos.emisor_nombre, datos.emisor_cuit, datos.importe,
        cobertura.porcentaje, cobertura.estimado, datos.cuil_afiliado,
        datos.cbu, datos.observaciones, datos.cantidad_sesiones, datos.periodo_prestacion, firmaArchivo,
         extraccionIA ? JSON.stringify(extraccionIA) : null, JSON.stringify(verificacion),
         duplicadoComprobanteForzado,
         titularOriginal.id, cobertura.modo, cobertura.tope, cobertura.fecha, cobertura.origen,
         datos.categoria_codigo, datos.clasificacion_pendiente, datos.importe_otra_cobertura,
      ]
    );
    const solicitudId = resultado.insertId;
    if (aprobarDepartamental) await connection.query(
      "UPDATE coseguro_solicitud SET fecha_aprobacion_departamental = NOW(), aprobado_departamental_usuario_id = ? WHERE id = ?", [cabecera.id, solicitudId]
    );
    await guardarConceptosSolicitud(connection, solicitudId, validacion.concepto_ids);
    await connection.query(
      `UPDATE coseguro_solicitud s INNER JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       LEFT JOIN coseguro_imputacion i ON i.id = t.imputacion_id
       SET s.imputacion_id = t.imputacion_id, s.cic_codigo = i.codigo WHERE s.id = ?`, [solicitudId]
    );

    for (const [slot, files] of slots.entries()) {
      for (const file of files) {
        const key = await subirArchivoCoseguro(file, `sol${solicitudId}_${slot.toLowerCase()}`);
        archivosSubidos.push(key);
        await connection.query(
          `INSERT INTO coseguro_archivo (solicitud_id, tipo_adjunto, archivo, nombre_original, mime, tamanio, sha256, phash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [solicitudId, slot, key, file.originalname || null, file.mimetype || null, file.size || null, file.sha256Calculado, file.phashes ? JSON.stringify(file.phashes) : null]
        );
      }
    }

    // Guardar CUIL/CBU en el perfil del afiliado para las próximas solicitudes
    // (con historial_usuario; la ruta ya autorizó al actor sobre el afiliado).
    await actualizarDatosUsuario(connection, {
      actor: cabecera,
      usuarioId,
      cambios: { cuil: datos.cuil_afiliado, cbu: datos.cbu },
      contexto: {
        origen: "coseguro",
        observaciones: `CUIL/CBU tomados de la solicitud de reintegro C-${solicitudId}`,
        ...contextoDesdeRequest(req),
      },
      opciones: { propagar: false, autorizacionPrevia: true },
    });

    await registrarHistorial(connection, {
      solicitud_id: solicitudId,
      usuario_id: cabecera.id,
      usuario_rol: cabecera.rol,
      tipo_operacion: "CREATE",
      estado_nuevo_id: ESTADO.INICIADA,
      observacion: cabecera.rol === "afiliado" ? "Solicitud cargada por el afiliado" : `Solicitud cargada presencialmente por ${cabecera.rol}`,
    });

    if (aprobarDepartamental) {
      await registrarHistorial(connection, { solicitud_id: solicitudId, usuario_id: cabecera.id, usuario_rol: cabecera.rol,
        tipo_operacion: "CAMBIO_ESTADO", estado_anterior_id: ESTADO.INICIADA, estado_nuevo_id: estadoInicial });
      await notificarAprobacionDepartamental(connection, { id: solicitudId, usuario_id: usuarioId });
    } else await notificarUsuariosDepartamental(connection, departamentalId, "COSEGURO_NUEVA",
      `Nueva solicitud de reintegro C-${solicitudId}`,
      `${titular.apellido}, ${titular.nombre} cargó una solicitud de reintegro para revisar.`,
      { solicitud_id: solicitudId, estado_id: ESTADO.INICIADA });
    if (!idsPositivosIguales(titularOriginal.id, usuarioId)) await registrarReasignacion(connection, cabecera,
      { id: solicitudId, usuario_id: titularOriginal.id, estado_id: estadoInicial }, usuarioId);

    await connection.commit();
    transaccionIniciada = false;
    archivosSubidos.length = 0;

    // Constatación en ARCA en segundo plano (si la IA leyó el CAE del comprobante)
    void constatarArcaAutomatico(solicitudId);

    res.status(201).json({ success: true, id: solicitudId, estado_id: estadoInicial, message: aprobarDepartamental ? "Solicitud guardada y aprobada por departamental" : "Solicitud de reintegro enviada correctamente" });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    await limpiarArchivosSubidos(archivosSubidos);
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al crear la solicitud de reintegro");
  } finally {
    if (connection && bloqueoDuplicadosAdquirido) await liberarBloqueoDuplicados(connection);
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/solicitudes — tabla con filtros, paginado y orden
// ---------------------------------------------------------------------------
const COLUMNAS_ORDEN = {
  id: "s.id",
  fecha_creacion: "s.fecha_creacion",
  fecha_comprobante: "s.fecha_comprobante",
  afiliado: "u.apellido",
  departamental: "d.nombre",
  tipo_reintegro: "t.nombre",
  concepto: "c.nombre",
  importe: "s.importe",
  importe_autorizado: SQL_IMPORTE_AUTORIZADO,
  estado: "e.orden",
};

// Búsqueda libre de reintegros: la misma condición en el listado y en la
// exportación CSV, así el archivo trae exactamente lo que se ve en la tabla.
// Las dos consultas unen los mismos alias (s, u, fam, d, t, c, e).
// El código de la solicitud ("C-22", "C22" o "#22", que es como lo manda el
// front) trae esa solicitud y nada más; cualquier otro texto busca amplio.
function condicionBusquedaSolicitudes(search) {
  const codigo = leerCodigoBuscado(search, "C");
  if (codigo) return { sql: "s.id = ?", params: [codigo.id] };
  return {
    sql: `(CONCAT('#', s.id) LIKE ? OR DATE_FORMAT(s.fecha_creacion, '%d/%m/%Y') LIKE ?
      OR u.nombre LIKE ? OR u.apellido LIKE ? OR CAST(u.documento AS CHAR) LIKE ?
      OR CONCAT(u.apellido, ', ', u.nombre) LIKE ? OR fam.nombre LIKE ? OR fam.apellido LIKE ?
      OR CONCAT(fam.apellido, ', ', fam.nombre) LIKE ? OR d.nombre LIKE ? OR t.nombre LIKE ? OR c.nombre LIKE ?
      OR CONCAT_WS('-', s.comprobante_pto_venta, s.comprobante_numero) LIKE ? OR s.comprobante_numero LIKE ?
      OR s.emisor_nombre LIKE ? OR s.emisor_cuit LIKE ? OR CAST(s.importe AS CHAR) LIKE ?
      OR CAST(${SQL_IMPORTE_AUTORIZADO} AS CHAR) LIKE ? OR CAST(s.importe_estimado AS CHAR) LIKE ?
      OR e.nombre LIKE ? OR e.nombre_afiliado LIKE ?)`,
    params: Array(21).fill(`%${search}%`),
  };
}

router.get("/coseguro/solicitudes", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_STAFF].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();

    const page = req.query.page === undefined
      ? 1
      : normalizarEnteroSeguro(req.query.page, { minimo: 1 });
    const pageSize = req.query.pageSize === undefined
      ? 10
      : normalizarEnteroSeguro(req.query.pageSize, { minimo: 1, maximo: 100 });
    if (page === null || pageSize === null || !Number.isSafeInteger((page - 1) * pageSize)) {
      return res.status(400).json("Paginación inválida");
    }

    const orderBySolicitado = normalizarTexto(req.query.orderBy);
    if (orderBySolicitado && !Object.prototype.hasOwnProperty.call(COLUMNAS_ORDEN, orderBySolicitado)) {
      return res.status(400).json("Columna de orden inválida");
    }
    const orderTypeSolicitado = normalizarTexto(req.query.orderType)?.toLowerCase() || "desc";
    if (!["asc", "desc"].includes(orderTypeSolicitado)) return res.status(400).json("Dirección de orden inválida");
    const orderBy = orderBySolicitado ? COLUMNAS_ORDEN[orderBySolicitado] : "s.fecha_creacion";
    const orderType = orderTypeSolicitado.toUpperCase();

    let estadosFiltro = null;
    if (valorOpcionalInformado(req.query.estado_id)) {
      estadosFiltro = normalizarListaIdsPositivos(req.query.estado_id, { maximoItems: Object.keys(ESTADO).length });
      const estadosValidos = new Set(Object.values(ESTADO));
      if (!estadosFiltro || estadosFiltro.some((estado) => !estadosValidos.has(estado))) {
        return res.status(400).json("Filtro de estados inválido");
      }
    }
    const departamentalFiltroIds = normalizarDepartamentalesFiltro(req.query);
    const cicFiltro = normalizarCicFiltro(req.query.cic_codigo);
    const imputacionesFiltro = normalizarImputacionesFiltro(req.query.cic_codigos);
    const tipoReintegroFiltroId = normalizarIdOpcional(req.query.tipo_reintegro_id, "Tipo de reintegro");
    const conceptoFiltroId = normalizarIdOpcional(req.query.concepto_id, "Concepto");
    const usuarioFiltroId = normalizarIdOpcional(req.query.usuario_id, "Usuario");
    const fechaDesde = normalizarFechaFiltro(req.query.fecha_desde, "Fecha desde");
    const fechaHasta = normalizarFechaFiltro(req.query.fecha_hasta, "Fecha hasta");
    const solicitudDesde = normalizarFechaFiltro(req.query.fecha_solicitud_desde, "Fecha de solicitud desde");
    const solicitudHasta = normalizarFechaFiltro(req.query.fecha_solicitud_hasta, "Fecha de solicitud hasta");
    const importeMin = normalizarImporteFiltro(req.query.importe_min, "Importe mínimo");
    const importeMax = normalizarImporteFiltro(req.query.importe_max, "Importe máximo");
    const conDuplicados = normalizarBooleanoOpcional(req.query.con_duplicados, "Filtro de duplicados");
    validarRangoFiltros(fechaDesde, fechaHasta, "fechas de comprobante");
    validarRangoFiltros(solicitudDesde, solicitudHasta, "fechas de solicitud");
    validarRangoFiltros(importeMin, importeMax, "importes");
    const clasificacion = ROLES_STAFF.includes(cabecera.rol) ? await condicionesClasificacion(db, req.query) : { condiciones: [], params: [] };

    const condiciones = ["s.eliminado = 0", ...clasificacion.condiciones];
    const params = [...clasificacion.params];

    // Scope por rol
    if (cabecera.rol === "afiliado") {
      condiciones.push("s.usuario_id = ?");
      params.push(cabecera.id);
    } else if (cabecera.rol === "departamental") {
      condiciones.push("s.departamental_id = ?");
      params.push(cabecera.departamental_id);
    } else if (cabecera.rol === "auditor") {
      condiciones.push("s.estado_id IN (?, ?, ?, ?)");
      params.push(ESTADO.APROBADA_CENTRAL, ESTADO.EXPORTADO, ESTADO.PENDIENTE_ACREDITACION, ESTADO.LIQUIDADO);
    }

    if (estadosFiltro) {
      condiciones.push(`s.estado_id IN (${estadosFiltro.map(() => "?").join(",")})`);
      params.push(...estadosFiltro);
    }
    if (departamentalFiltroIds && cabecera.rol !== "departamental" && cabecera.rol !== "afiliado") {
      condiciones.push(`s.departamental_id IN (${departamentalFiltroIds.map(() => "?").join(",")})`);
      params.push(...departamentalFiltroIds);
    }
    if (cicFiltro) { condiciones.push("s.cic_codigo = ?"); params.push(cicFiltro); }
    if (imputacionesFiltro && ROLES_STAFF.includes(cabecera.rol)) {
      const imputaciones = condicionImputaciones(imputacionesFiltro);
      condiciones.push(imputaciones.sql);
      params.push(...imputaciones.params);
    }
    if (tipoReintegroFiltroId) {
      condiciones.push("s.tipo_reintegro_id = ?");
      params.push(tipoReintegroFiltroId);
    }
    if (conceptoFiltroId) {
      condiciones.push("EXISTS (SELECT 1 FROM coseguro_solicitud_concepto scf WHERE scf.solicitud_id = s.id AND scf.concepto_id = ?)");
      params.push(conceptoFiltroId);
    }
    if (usuarioFiltroId && ROLES_STAFF.includes(cabecera.rol)) {
      condiciones.push("s.usuario_id = ?");
      params.push(usuarioFiltroId);
    }
    if (fechaDesde) {
      condiciones.push("s.fecha_comprobante >= ?");
      params.push(fechaDesde);
    }
    if (fechaHasta) {
      condiciones.push("s.fecha_comprobante <= ?");
      params.push(fechaHasta);
    }
    if (solicitudDesde) {
      condiciones.push("DATE(s.fecha_creacion) >= ?");
      params.push(solicitudDesde);
    }
    if (solicitudHasta) {
      condiciones.push("DATE(s.fecha_creacion) <= ?");
      params.push(solicitudHasta);
    }
    // Misma semántica que la exportación: filtra por el importe efectivo (autorizado si existe)
    if (importeMin !== null) {
      condiciones.push(`${SQL_IMPORTE_REINTEGRO} >= ?`);
      params.push(importeMin);
    }
    if (importeMax !== null) {
      condiciones.push(`${SQL_IMPORTE_REINTEGRO} <= ?`);
      params.push(importeMax);
    }
    const search = normalizarTexto(req.query.search);
    if (search) {
      const busqueda = condicionBusquedaSolicitudes(search);
      condiciones.push(busqueda.sql);
      params.push(...busqueda.params);
    }

    // Marca de posibles duplicados (mismo comprobante o mismo archivo en otra solicitud activa)
    const subqueryDuplicados = SQL_POSIBLES_DUPLICADOS;

    if (conDuplicados) condiciones.push(`${subqueryDuplicados} > 0`);

    const where = condiciones.join(" AND ");
    const [countRows] = await db.query(
      `SELECT COUNT(*) AS total
       FROM coseguro_solicitud s
       INNER JOIN usuario u ON u.id = s.usuario_id
       LEFT JOIN usuario fam ON fam.id = s.familiar_usuario_id
       LEFT JOIN departamental d ON d.id = s.departamental_id
       LEFT JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       LEFT JOIN coseguro_concepto c ON c.id = s.concepto_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       WHERE ${where}`,
      params
    );
    const totalItems = Number(countRows[0].total);

    const [rows] = await db.query(
      `SELECT s.id, s.usuario_id, s.familiar_usuario_id, s.departamental_id, s.estado_id,
              s.tipo_reintegro_id, s.concepto_id, s.fecha_comprobante, s.comprobante_pto_venta,
              s.comprobante_numero, s.emisor_nombre, s.emisor_cuit, s.importe, ${SQL_IMPORTE_AUTORIZADO} AS importe_autorizado,
              s.importe_otra_cobertura, ${SQL_IMPORTE_NETO} AS importe_neto,
              s.porcentaje_cobertura_aplicado, s.importe_estimado, s.fecha_aprobacion_central, s.aprobado_central_usuario_id,
              s.cantidad_sesiones, s.cic_codigo, s.fecha_creacion, s.fecha_modificacion, s.fecha_pago,
              s.categoria_codigo, s.clasificacion_pendiente,
              u.nombre AS afiliado_nombre, u.apellido AS afiliado_apellido, u.documento AS afiliado_documento,
              fam.nombre AS familiar_nombre, fam.apellido AS familiar_apellido,
              d.nombre AS departamental_nombre,
              t.nombre AS tipo_reintegro, t.icono AS tipo_icono,
              t.grupo_codigo AS tipo_grupo_codigo,
              (SELECT timp.codigo FROM coseguro_imputacion timp WHERE timp.id = t.imputacion_id) AS tipo_cic_codigo,
              c.nombre AS concepto,
              e.nombre AS estado, e.nombre_afiliado AS estado_nombre_afiliado, e.color AS estado_color, e.color_texto AS estado_color_texto,
              JSON_UNQUOTE(JSON_EXTRACT(s.verificacion, '$.arca.resultado')) AS arca_resultado,
              ${subqueryDuplicados} AS posibles_duplicados
       FROM coseguro_solicitud s
       INNER JOIN usuario u ON u.id = s.usuario_id
       LEFT JOIN usuario fam ON fam.id = s.familiar_usuario_id
       LEFT JOIN departamental d ON d.id = s.departamental_id
       LEFT JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       LEFT JOIN coseguro_concepto c ON c.id = s.concepto_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       WHERE ${where}
       ORDER BY ${orderBy} ${orderType}, s.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize]
    );

    // Resumen por estado (para chips del listado) con el mismo scope pero sin filtro de estado
    await completarConceptosSolicitudes(db, rows);
    const results = rows.map((row) => ({
      ...row,
      ...resumenCategoria(row),
      tipo_grupo_codigo: undefined,
      tipo_cic_codigo: undefined,
      estado_visible: cabecera.rol === "afiliado" && row.estado_nombre_afiliado ? row.estado_nombre_afiliado : row.estado,
      puede_editar: puedeEditarSolicitud(cabecera, row),
      puede_eliminar: puedeEliminarSolicitud(cabecera, row),
      transiciones: transicionesDisponibles(cabecera, row.estado_id, idsPositivosIguales(row.usuario_id, cabecera.id)),
    }));

    res.status(200).json({ results, totalItems, page, pageSize });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al obtener las solicitudes de reintegro");
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/solicitudes/:id — detalle completo
// ---------------------------------------------------------------------------
router.get("/coseguro/solicitudes/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    const [rows] = await db.query(
      `SELECT s.*, u.nombre AS afiliado_nombre, u.apellido AS afiliado_apellido, u.documento AS afiliado_documento,
              original.nombre AS afiliado_original_nombre, original.apellido AS afiliado_original_apellido, original.documento AS afiliado_original_documento,
              u.email AS afiliado_email, u.telefono AS afiliado_telefono,
              fam.nombre AS familiar_nombre, fam.apellido AS familiar_apellido, fam.documento AS familiar_documento,
              pfam.nombre AS familiar_parentesco,
              d.nombre AS departamental_nombre,
              t.nombre AS tipo_reintegro, t.icono AS tipo_icono, t.requiere_pto_venta,
              CAST(t.adjuntos_config AS CHAR) AS adjuntos_config,
              t.grupo_codigo AS tipo_grupo_codigo,
              (SELECT timp.codigo FROM coseguro_imputacion timp WHERE timp.id = t.imputacion_id) AS tipo_cic_codigo,
              c.nombre AS concepto,
              e.nombre AS estado, e.nombre_afiliado AS estado_nombre_afiliado, e.color AS estado_color, e.color_texto AS estado_color_texto,
              imp.codigo AS imputacion_codigo, imp.descripcion AS imputacion_descripcion,
              impd.descripcion AS imputacion_detalle_descripcion,
              creador.nombre AS creador_nombre, creador.apellido AS creador_apellido,
              aprdep.nombre AS aprobo_departamental_nombre, aprdep.apellido AS aprobo_departamental_apellido,
              aprcen.nombre AS aprobo_central_nombre, aprcen.apellido AS aprobo_central_apellido,
              CAST(s.extraccion_ia AS CHAR) AS extraccion_ia_str, CAST(s.verificacion AS CHAR) AS verificacion_str
       FROM coseguro_solicitud s
       INNER JOIN usuario u ON u.id = s.usuario_id
       LEFT JOIN usuario original ON original.id = s.usuario_original_id
       LEFT JOIN usuario fam ON fam.id = s.familiar_usuario_id
       LEFT JOIN parentesco pfam ON pfam.id = fam.parentesco_id
       LEFT JOIN departamental d ON d.id = s.departamental_id
       LEFT JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       LEFT JOIN coseguro_concepto c ON c.id = s.concepto_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       LEFT JOIN coseguro_imputacion imp ON imp.id = s.imputacion_id
       LEFT JOIN coseguro_imputacion impd ON impd.id = s.imputacion_detalle_id
       LEFT JOIN usuario creador ON creador.id = s.creado_por_usuario_id
       LEFT JOIN usuario aprdep ON aprdep.id = s.aprobado_departamental_usuario_id
       LEFT JOIN usuario aprcen ON aprcen.id = s.aprobado_central_usuario_id
       WHERE s.id = ? AND s.eliminado = 0`,
      [solicitudId]
    );
    if (rows.length === 0) return res.status(404).json("Solicitud no encontrada");
    const solicitud = rows[0];
    if (!puedeVerSolicitud(cabecera, solicitud)) return res.status(401).json("No autorizado");

    const [archivos] = await db.query(
      "SELECT id, tipo_adjunto, archivo, nombre_original, mime, tamanio, sha256, phash, fecha_creacion FROM coseguro_archivo WHERE solicitud_id = ? ORDER BY id",
      [solicitudId]
    );
    // Las solicitudes cargadas por categoría conservan las casillas de la categoría
    const adjuntosConfig = adjuntosEfectivos(solicitud.categoria_codigo, parseJsonSeguro(solicitud.adjuntos_config));
    const archivosFirmados = await Promise.all(
      archivos.map(async (a) => ({
        ...a,
        label: etiquetaAdjunto(a.tipo_adjunto, adjuntosConfig),
        url: await getSignedFileUrlFromS3(a.archivo).catch(() => null),
      }))
    );

    const [observaciones] = await db.query(
      `SELECT o.id, o.usuario_id, o.usuario_rol, o.mensaje, o.estado_id, o.fecha_creacion,
              u.nombre AS usuario_nombre, u.apellido AS usuario_apellido, e.nombre AS estado_nombre
       FROM coseguro_observacion o
       LEFT JOIN usuario u ON u.id = o.usuario_id
       LEFT JOIN coseguro_estado e ON e.id = o.estado_id
       WHERE o.solicitud_id = ?
       ORDER BY o.fecha_creacion ASC, o.id ASC`,
      [solicitudId]
    );

    let historial = [];
    if (ROLES_STAFF.includes(cabecera.rol)) {
      const [hist] = await db.query(
        `SELECT h.*, u.nombre AS usuario_nombre, u.apellido AS usuario_apellido,
                ea.nombre AS estado_anterior, en.nombre AS estado_nuevo
         FROM coseguro_historial h
         LEFT JOIN usuario u ON u.id = h.usuario_id
         LEFT JOIN coseguro_estado ea ON ea.id = h.estado_anterior_id
         LEFT JOIN coseguro_estado en ON en.id = h.estado_nuevo_id
         WHERE h.solicitud_id = ?
         ORDER BY h.fecha DESC, h.id DESC`,
        [solicitudId]
      );
      historial = hist;
    }

    // Duplicados potenciales para revisión rápida del staff
    let duplicados = { comprobantes: [], archivos: [] };
    if (ROLES_STAFF.includes(cabecera.rol)) {
      duplicados.comprobantes = await buscarDuplicadosComprobante(db, {
        emisor_cuit: solicitud.emisor_cuit,
        comprobante_pto_venta: solicitud.comprobante_pto_venta,
        comprobante_numero: solicitud.comprobante_numero,
        usuario_id: solicitud.usuario_id,
        excluirId: solicitudId,
      });
      duplicados.archivos = await buscarDuplicadosArchivo(
        db,
        archivos.map((a) => a.sha256).filter(Boolean),
        solicitudId,
        archivos.map((a) => parsearPhash(a.phash)).filter(Boolean)
      );
    }

    await completarConceptosSolicitudes(db, [solicitud]);
    const firmaUrl = solicitud.firma_archivo ? await getSignedFileUrlFromS3(solicitud.firma_archivo).catch(() => null) : null;

    // Sólo el personal: notas internas y auditoría odontológica. Para el afiliado las
    // claves ni siquiera viajan en la respuesta.
    const categoriaResumen = resumenCategoria(solicitud);
    let notasInternas;
    let odontologia;
    if (ROLES_STAFF.includes(cabecera.rol)) {
      notasInternas = await listarNotasInternas(db, solicitudId);
      const esOdontologica = esSolicitudOdontologica(solicitud, categoriaResumen.grupo_codigo);
      // El «arancel de hoy» de cada código tiene que incluir los cambios programados que ya rigen.
      if (esOdontologica) await aplicarArancelesProgramados(db);
      const imputacion = await obtenerImputacionOdontologica(db, solicitudId, importeNeto(solicitud));
      odontologia = {
        aplica: esOdontologica || imputacion.items.length > 0,
        puede_imputar: esOdontologica && puedeImputarOdontologia(cabecera, solicitud),
        ...imputacion,
      };
    }

    res.status(200).json({
      ...solicitud,
      ...categoriaResumen,
      importe_neto: importeNeto(solicitud),
      importe_autorizado: ESTADOS_CON_AUTORIZACION.includes(solicitud.estado_id) || ["admin", "admin-central"].includes(cabecera.rol)
        ? solicitud.importe_autorizado : null,
      tipo_grupo_codigo: undefined,
      tipo_cic_codigo: undefined,
      notas_internas: notasInternas,
      odontologia,
      adjuntos_config: adjuntosConfig,
      limites_archivos: LIMITES_ARCHIVOS,
      extraccion_ia: parseJsonSeguro(solicitud.extraccion_ia_str),
      verificacion: parseJsonSeguro(solicitud.verificacion_str),
      extraccion_ia_str: undefined,
      verificacion_str: undefined,
      estado_visible: cabecera.rol === "afiliado" && solicitud.estado_nombre_afiliado ? solicitud.estado_nombre_afiliado : solicitud.estado,
      firma_url: firmaUrl,
      archivos: archivosFirmados,
      observaciones_hilo: observaciones,
      historial,
      duplicados,
      puede_editar: puedeEditarSolicitud(cabecera, solicitud),
      puede_eliminar: puedeEliminarSolicitud(cabecera, solicitud),
      transiciones: transicionesDisponibles(cabecera, solicitud.estado_id, idsPositivosIguales(solicitud.usuario_id, cabecera.id)),
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el detalle de la solicitud");
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/solicitudes/:id/constancia — PDF para presentar ante la Corte
// ---------------------------------------------------------------------------
router.get("/coseguro/solicitudes/:id/constancia", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_STAFF].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();
    const [rows] = await db.query(
      `SELECT s.*, u.nombre AS afiliado_nombre, u.apellido AS afiliado_apellido,
              u.documento AS afiliado_documento, u.legajo AS afiliado_legajo,
              u.email AS afiliado_email, u.telefono AS afiliado_telefono,
              u.direccion AS afiliado_direccion, u.dependencia_judicial AS afiliado_dependencia_judicial,
              d.nombre AS departamental_nombre, t.nombre AS tipo_reintegro, c.nombre AS concepto,
              DATE_FORMAT(s.fecha_aprobacion_central, '%Y-%m-%d') AS fecha_aprobacion_central_civil,
              DATE_FORMAT(s.fecha_comprobante, '%Y-%m-%d') AS fecha_comprobante_civil
       FROM coseguro_solicitud s
       INNER JOIN usuario u ON u.id = s.usuario_id
       LEFT JOIN departamental d ON d.id = s.departamental_id
       LEFT JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       LEFT JOIN coseguro_concepto c ON c.id = s.concepto_id
       WHERE s.id = ? AND s.eliminado = 0`,
      [solicitudId]
    );
    if (!rows.length) return res.status(404).json("Solicitud no encontrada");
    const solicitud = rows[0];
    if (!puedeVerSolicitud(cabecera, solicitud)) return res.status(401).json("No autorizado");
    if (![ESTADO.APROBADA_CENTRAL, ESTADO.EXPORTADO, ESTADO.PENDIENTE_ACREDITACION, ESTADO.LIQUIDADO].includes(solicitud.estado_id)) {
      return res.status(409).json("La constancia está disponible a partir de la aprobación de Servicios Sociales");
    }
    await completarConceptosSolicitudes(db, [solicitud]);
    const pdf = await generarConstanciaReintegro(solicitud);
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="constancia_reintegro_${solicitudId}.pdf"`,
      "Cache-Control": "private, no-store",
    });
    return res.status(200).send(pdf);
  } catch (error) {
    registrarErrorRuta(error);
    return res.status(500).json("Error al generar la constancia de reintegro");
  }
});

// ---------------------------------------------------------------------------
// PUT /coseguro/solicitudes/:id — editar solicitud
// ---------------------------------------------------------------------------
const ETIQUETAS_CAMPOS = {
  categoria_codigo: "Categoría",
  clasificacion_pendiente: "Clasificación pendiente",
  tipo_reintegro_id: "Tipo de reintegro",
  concepto_id: "Concepto",
  fecha_comprobante: "Fecha del comprobante",
  comprobante_pto_venta: "Punto de venta",
  comprobante_numero: "Número de comprobante",
  emisor_nombre: "Emisor",
  emisor_cuit: "CUIT emisor",
  importe: "Importe",
  importe_otra_cobertura: "Importe de otra cobertura",
  porcentaje_cobertura_aplicado: "Porcentaje de cobertura",
  modo_cobertura_aplicado: "Modo de cobertura",
  tope_reintegro_aplicado: "Tope de cobertura",
  cobertura_fecha_aplicada: "Fecha de configuración de cobertura",
  cobertura_origen_aplicado: "Origen de la cobertura",
  usuario_original_id: "Afiliado original",
  departamental_id: "Departamental",
  firma_archivo: "Firma",
  importe_estimado: "Reintegro estimado",
  cuil_afiliado: "CUIL",
  cbu: "CBU",
  observaciones: "Observaciones",
  familiar_usuario_id: "Familiar a cargo (solicitante)",
  cantidad_sesiones: "Cantidad de sesiones",
  importe_autorizado: "Importe autorizado",
  imputacion_id: "Imputación",
  imputacion_detalle_id: "Detalle de imputación",
  cic_codigo: "C.I.C.",
  periodo_prestacion: "Período de la prestación",
};

function parsearCamposCentral(body, { periodoOriginal = null } = {}) {
  const campos = {};
  if (body.importe_autorizado !== undefined) {
    const vacio = !valorOpcionalInformado(body.importe_autorizado);
    campos.importe_autorizado = vacio ? null : normalizarImporte(body.importe_autorizado);
    if (!vacio && campos.importe_autorizado === null) {
      throw crearErrorHttp("El importe autorizado debe ser un monto no negativo, con hasta dos decimales", 400);
    }
  }
  for (const campo of ["imputacion_id", "imputacion_detalle_id"]) {
    if (body[campo] !== undefined) {
      campos[campo] = normalizarIdOpcional(body[campo], ETIQUETAS_CAMPOS[campo]);
    }
  }
  if (body.cic_codigo !== undefined) {
    campos.cic_codigo = valorOpcionalInformado(body.cic_codigo) ? normalizarCicCodigo(body.cic_codigo) : null;
    if (valorOpcionalInformado(body.cic_codigo) && !campos.cic_codigo) {
      throw crearErrorHttp("El C.I.C. debe ser un código numérico entero o con un punto (máximo 20 caracteres)", 400);
    }
  }
  if (body.periodo_prestacion !== undefined) {
    const periodo = String(body.periodo_prestacion || "").trim();
    if (periodo !== "" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) {
      // Los registros antiguos pueden conservar su período sin reinterpretarlo.
      // Una edición del valor debe usar el formato actual de mes y año.
      if (typeof body.periodo_prestacion !== "string" || body.periodo_prestacion !== periodoOriginal) {
        throw crearErrorHttp("El período de prestación debe tener formato YYYY-MM", 400);
      }
      campos.periodo_prestacion = periodoOriginal;
    } else {
      campos.periodo_prestacion = periodo || null;
    }
  }
  return campos;
}

async function validarCamposCentral(connection, solicitud, campos, { aprobar = false } = {}) {
  const cambios = { ...campos };
  const tieneCampo = (campo) => Object.prototype.hasOwnProperty.call(cambios, campo);
  if (tieneCampo("imputacion_id") && !idsPositivosIguales(cambios.imputacion_id, solicitud.imputacion_id) &&
      !tieneCampo("imputacion_detalle_id")) {
    // Un detalle pertenece a una cuenta: no se arrastra al elegir otro C.I.C.
    cambios.imputacion_detalle_id = null;
  }
  if (tieneCampo("cic_codigo")) {
    const codigo = cambios.cic_codigo;
    const [cuentas] = codigo ? await connection.query(
      "SELECT id, codigo FROM coseguro_imputacion WHERE codigo = ? AND tipo = 'CUENTA' AND activo = 1", [codigo]
    ) : [[]];
    cambios.imputacion_id = cuentas[0]?.id || null;
    cambios.imputacion_detalle_id = null;
  }
  const efectivos = { ...solicitud, ...cambios };
  if (aprobar || solicitud.estado_id === ESTADO.APROBADA_CENTRAL) {
    const importe = normalizarImporte(efectivos.importe_autorizado);
    if (importe === null) {
      throw crearErrorHttp("Completá el importe autorizado por Servicios Sociales", 400);
    }
    cambios.importe_autorizado = importe;
  }
  if (efectivos.importe_autorizado != null && efectivos.importe != null) {
    const neto = importeNeto(efectivos);
    if (neto === null || importeACentavos(efectivos.importe_autorizado) > importeACentavos(neto)) {
      // Si se corrigió un comprobante en revisión, el afiliado y la departamental no
      // pueden ajustar el borrador de Servicios Sociales. Se vuelve a pedir al aprobar.
      if (!aprobar && !tieneCampo("importe_autorizado")) cambios.importe_autorizado = null;
      else throw crearErrorHttp("El importe autorizado no puede superar el total del comprobante menos lo cubierto por terceros", 400);
    }
  }
  if (aprobar || tieneCampo("cic_codigo") || tieneCampo("imputacion_id") || tieneCampo("imputacion_detalle_id")) {
    const imputacionId = normalizarIdPositivo(efectivos.imputacion_id);
    const detalleId = normalizarIdOpcional(efectivos.imputacion_detalle_id, "Detalle de imputación");
    if (!imputacionId) {
      const codigoLibre = tieneCampo("cic_codigo") || !tieneCampo("imputacion_id") ? normalizarCicCodigo(efectivos.cic_codigo) : null;
      if (aprobar && !codigoLibre) throw crearErrorHttp("Completá el C.I.C. para aprobar por Servicios Sociales", 400);
      if (detalleId) throw crearErrorHttp("Seleccioná un C.I.C. para el detalle de imputación", 400);
      cambios.cic_codigo = codigoLibre;
    } else {
      const [cuentas] = await connection.query(
        "SELECT codigo FROM coseguro_imputacion WHERE id = ? AND tipo = 'CUENTA' AND activo = 1",
        [imputacionId]
      );
      const codigo = normalizarCicCodigo(cuentas[0]?.codigo);
      if (!codigo) throw crearErrorHttp("El C.I.C. debe corresponder a una cuenta activa con código válido", 400);
      cambios.cic_codigo = codigo;
      if (detalleId) {
        const [detalles] = await connection.query(
          "SELECT id FROM coseguro_imputacion WHERE id = ? AND tipo = 'DETALLE' AND parent_id = ? AND activo = 1",
          [detalleId, imputacionId]
        );
        if (detalles.length === 0) throw crearErrorHttp("El detalle de imputación no pertenece al C.I.C. seleccionado", 400);
      }
      if (aprobar) {
        cambios.imputacion_id = imputacionId;
        cambios.imputacion_detalle_id = detalleId;
      }
    }
  }
  return cambios;
}

function validarAprobacionCentral(cabecera, solicitud) {
  if (!["admin-central", "admin"].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
    throw crearErrorHttp("No tenés permisos para aprobar por Servicios Sociales", 403);
  }
  if (!transicionesDisponibles(cabecera, solicitud.estado_id, false).includes(ESTADO.APROBADA_CENTRAL)) {
    throw crearErrorHttp("La solicitud debe estar aprobada por departamental para aprobar por Servicios Sociales", 409);
  }
}

router.put("/coseguro/solicitudes/:id", verifyToken, manejarUploadCoseguro, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  let bloqueoDuplicadosAdquirido = false;
  const archivosSubidos = [];
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    const aprobarServiciosSociales = normalizarBooleanoOpcional(req.body.aprobar_servicios_sociales, "Aprobación por Servicios Sociales");
    const aprobarDepartamental = normalizarBooleanoOpcional(req.body.aprobar_departamental, "Aprobación por departamental");
    if (aprobarDepartamental && aprobarServiciosSociales) throw crearErrorHttp("Seleccioná una sola etapa de aprobación", 400);
    const db = mysqlConnection.promise();

    const [rows] = await db.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0", [solicitudId]);
    if (rows.length === 0) return res.status(404).json("Solicitud no encontrada");
    let solicitud = rows[0];
    if (!puedeEditarSolicitud(cabecera, solicitud)) {
      return res.status(401).json("No tenés permisos para modificar esta solicitud en su estado actual");
    }
    if (aprobarServiciosSociales) validarAprobacionCentral(cabecera, solicitud);
    if (aprobarDepartamental) validarAprobacionDepartamental(cabecera, solicitud);
    let titularAsignado = await obtenerTitularReasignacion(db, cabecera, solicitud, req.body);

    // La validación necesita la clasificación vigente: el afiliado que corrige un trámite
    // cargado por categoría conserva la prestación y los conceptos que definió el personal.
    const [conceptosVigentes] = await db.query(
      "SELECT concepto_id FROM coseguro_solicitud_concepto WHERE solicitud_id = ? ORDER BY concepto_id", [solicitudId]
    );
    const opcionesEdicion = (fila, titularId) => ({
      usuarioId: titularId,
      fechaOriginal: fila.fecha_comprobante,
      categoriaActual: fila.categoria_codigo,
      tipoActualId: fila.tipo_reintegro_id,
      otraCoberturaActual: fila.importe_otra_cobertura,
      clasificacionActual: fila.clasificacion_pendiente,
      conceptosActuales: conceptosVigentes.map((concepto) => concepto.concepto_id),
    });
    let validacion = await validarDatosSolicitud(db, cabecera, req.body, opcionesEdicion(solicitud, titularAsignado.id));

    // Archivos: los requeridos deben quedar cubiertos entre los existentes (no eliminados) y los nuevos
    const archivosEliminadosRaw = parseJsonSeguro(req.body.archivos_eliminados) || [];
    if (!Array.isArray(archivosEliminadosRaw)) return res.status(400).json("La lista de archivos eliminados es inválida");
    const eliminarIds = archivosEliminadosRaw.map(normalizarIdPositivo);
    if (eliminarIds.some((id) => !id)) return res.status(400).json("La lista de archivos eliminados contiene IDs inválidos");
    let [archivosActuales] = await db.query("SELECT id, tipo_adjunto, sha256, archivo, tamanio FROM coseguro_archivo WHERE solicitud_id = ?", [solicitudId]);
    validarLimitesArchivos(req.files, archivosActuales, eliminarIds);
    let restantes = archivosActuales.filter((a) => !eliminarIds.includes(a.id));
    const slots = archivosPorSlot(req.files);
    if (validacion.tipo) {
      for (const adjunto of validacion.adjuntos) {
        const tieneExistente = restantes.some((a) => a.tipo_adjunto === adjunto.key);
        const tieneNuevo = slots.has(adjunto.key);
        if (Number(adjunto.requerido) === 1 && !tieneExistente && !tieneNuevo) {
          validacion.errores.push(`Falta adjuntar: ${adjunto.label}`);
        }
      }
    }
    if (restantes.length === 0 && (req.files || []).length === 0) validacion.errores.push("La solicitud debe conservar al menos un comprobante adjunto");

    if (validacion.errores.length > 0) return res.status(400).json(validacion.errores.join(" | "));

    let datos = validacion.datos;
    const forzarDuplicado = ROLES_GESTION.includes(cabecera.rol) && (String(req.body.forzar_duplicado) === "1" || req.body.forzar_duplicado === true);

    const duplicadosComprobante = await buscarDuplicadosComprobante(db, {
      emisor_cuit: datos.emisor_cuit,
      comprobante_pto_venta: datos.comprobante_pto_venta,
      comprobante_numero: datos.comprobante_numero,
      usuario_id: titularAsignado.id,
      excluirId: solicitudId,
    });
    if (duplicadosComprobante.length > 0 && !forzarDuplicado) {
      return res.status(409).json(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosComprobante, "comprobante")
        : `Ya existe otra solicitud con ese número de comprobante (solicitud C-${duplicadosComprobante[0].id}, estado: ${duplicadosComprobante[0].estado}).`
      );
    }
    const preparacion = await prepararHashesArchivos(req.files);
    if (preparacion.repetidoInterno) {
      return res.status(400).json(
        "Subiste la misma imagen en dos casillas distintas (aunque esté rotada o espejada sigue siendo la misma)."
      );
    }
    const hashesNuevos = (req.files || []).map((f) => f.sha256Calculado);
    const phashSetsNuevos = (req.files || []).map((f) => f.phashes).filter(Boolean);
    const duplicadosArchivo = await buscarDuplicadosArchivo(db, hashesNuevos, solicitudId, phashSetsNuevos);
    if (duplicadosArchivo.length > 0 && !forzarDuplicado) {
      const dup = duplicadosArchivo[0];
      const detalle = dup.coincidencia === "imagen" ? " (la imagen coincide aunque esté rotada, espejada o recomprimida)" : "";
      return res.status(409).json(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosArchivo, "archivo", detalle)
        : `Uno de los archivos adjuntos ya fue presentado en la solicitud C-${dup.solicitud_id}${detalle}.`
      );
    }

    // Campos exclusivos de servicios sociales / admin
    let camposCentral = ["admin-central", "admin"].includes(cabecera.rol)
      ? parsearCamposCentral(req.body, { periodoOriginal: solicitud.periodo_prestacion })
      : {};

    connection = await db.getConnection();
    bloqueoDuplicadosAdquirido = await adquirirBloqueoDuplicados(connection);
    await connection.beginTransaction();
    transaccionIniciada = true;

    const [solicitudesBloqueadas] = await connection.query(
      "SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0 FOR UPDATE",
      [solicitudId]
    );
    if (solicitudesBloqueadas.length === 0) throw crearErrorHttp("Solicitud no encontrada", 404);
    solicitud = solicitudesBloqueadas[0];
    if (!puedeEditarSolicitud(cabecera, solicitud)) {
      throw crearErrorHttp("No tenés permisos para modificar esta solicitud en su estado actual", 409);
    }
    if (aprobarServiciosSociales) validarAprobacionCentral(cabecera, solicitud);
    if (aprobarDepartamental) validarAprobacionDepartamental(cabecera, solicitud);
    titularAsignado = await obtenerTitularReasignacion(connection, cabecera, solicitud, req.body, { bloquear: true });
    const reasignada = !idsPositivosIguales(titularAsignado.id, solicitud.usuario_id);
    camposCentral = ["admin-central", "admin"].includes(cabecera.rol)
      ? parsearCamposCentral(req.body, { periodoOriginal: solicitud.periodo_prestacion })
      : {};
    validacion = await validarDatosSolicitud(connection, cabecera, req.body, opcionesEdicion(solicitud, titularAsignado.id));
    if (validacion.errores.length > 0) throw crearErrorHttp(validacion.errores.join(" | "), 400);
    datos = validacion.datos;
    camposCentral = await validarCamposCentral(connection, {
      ...solicitud, importe: datos.importe, importe_otra_cobertura: datos.importe_otra_cobertura,
    }, camposCentral, { aprobar: aprobarServiciosSociales });

    [archivosActuales] = await connection.query(
      "SELECT id, tipo_adjunto, sha256, archivo, tamanio FROM coseguro_archivo WHERE solicitud_id = ? FOR UPDATE",
      [solicitudId]
    );
    restantes = archivosActuales.filter((archivo) => !eliminarIds.includes(archivo.id));
    // La fila del trámite y sus archivos están bloqueados: dos ediciones concurrentes
    // deben cumplir el límite acumulado con los archivos efectivamente vigentes.
    validarLimitesArchivos(req.files, archivosActuales, eliminarIds);
    if (restantes.some((archivo) => hashesNuevos.includes(archivo.sha256))) {
      throw crearErrorHttp("Este comprobante ya está adjunto a la solicitud", 400);
    }
    if (validacion.tipo) {
      for (const adjunto of validacion.adjuntos) {
        const tieneExistente = restantes.some((archivo) => archivo.tipo_adjunto === adjunto.key);
        const tieneNuevo = slots.has(adjunto.key);
        if (Number(adjunto.requerido) === 1 && !tieneExistente && !tieneNuevo) {
          throw crearErrorHttp(`Falta adjuntar: ${adjunto.label}`, 400);
        }
      }
    }
    if (restantes.length === 0 && (req.files || []).length === 0) {
      throw crearErrorHttp("La solicitud debe conservar al menos un comprobante adjunto", 400);
    }

    const duplicadosComprobanteFinales = await buscarDuplicadosComprobante(connection, {
      emisor_cuit: datos.emisor_cuit,
      comprobante_pto_venta: datos.comprobante_pto_venta,
      comprobante_numero: datos.comprobante_numero,
      usuario_id: titularAsignado.id,
      excluirId: solicitudId,
    });
    if (duplicadosComprobanteFinales.length > 0 && !forzarDuplicado) {
      throw crearErrorHttp(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosComprobanteFinales, "comprobante")
        : `Ya existe otra solicitud con ese número de comprobante (solicitud C-${duplicadosComprobanteFinales[0].id}).`,
        409
      );
    }
    const duplicadosArchivoFinales = await buscarDuplicadosArchivo(
      connection,
      hashesNuevos,
      solicitudId,
      phashSetsNuevos
    );
    if (duplicadosArchivoFinales.length > 0 && !forzarDuplicado) {
      throw crearErrorHttp(cabecera.rol === "afiliado"
        ? mensajeDuplicadoAfiliado(cabecera, duplicadosArchivoFinales, "archivo")
        : `Uno de los archivos adjuntos ya fue presentado en la solicitud C-${duplicadosArchivoFinales[0].solicitud_id}.`,
        409
      );
    }

    // Diff de campos para el historial
    const camposEditables = { ...datos };
    if (reasignada) {
      camposEditables.usuario_id = titularAsignado.id;
      camposEditables.departamental_id = titularAsignado.departamental_id;
      // Conservar el origen inmutable; la firma previa pertenece al titular anterior.
      if (!solicitud.usuario_original_id) camposEditables.usuario_original_id = solicitud.usuario_id;
      camposEditables.firma_archivo = null;
    }
    if (!idsPositivosIguales(datos.tipo_reintegro_id, solicitud.tipo_reintegro_id) && !("imputacion_id" in camposCentral) && !("cic_codigo" in camposCentral)) {
      const [cuentasTipo] = await connection.query("SELECT codigo FROM coseguro_imputacion WHERE id = ?", [validacion.tipo.imputacion_id]);
      camposEditables.imputacion_id = validacion.tipo.imputacion_id;
      camposEditables.imputacion_detalle_id = null;
      camposEditables.cic_codigo = cuentasTipo[0]?.codigo || null;
    }
    const [conceptosAnteriores] = await connection.query("SELECT concepto_id FROM coseguro_solicitud_concepto WHERE solicitud_id = ? ORDER BY concepto_id", [solicitudId]);
    const idsAnteriores = conceptosAnteriores.map((c) => c.concepto_id).sort((a,b) => a-b);
    if (JSON.stringify(idsAnteriores) !== JSON.stringify([...validacion.concepto_ids].sort((a,b) => a-b))) {
      await registrarHistorial(connection, { solicitud_id: solicitudId, usuario_id: cabecera.id, usuario_rol: cabecera.rol,
        tipo_operacion: "UPDATE", campo_modificado: "Conceptos", valor_anterior: JSON.stringify(idsAnteriores), valor_nuevo: JSON.stringify(validacion.concepto_ids) });
    }
    // La estimación de cobertura acompaña al importe/tipo vigentes de la solicitud
    const cobertura = coberturaParaSolicitud(validacion.tipo, solicitud, datos.importe, datos.importe_otra_cobertura);
    camposEditables.porcentaje_cobertura_aplicado = cobertura.porcentaje;
    camposEditables.importe_estimado = cobertura.estimado;
    camposEditables.modo_cobertura_aplicado = cobertura.modo;
    camposEditables.tope_reintegro_aplicado = cobertura.tope;
    camposEditables.cobertura_fecha_aplicada = cobertura.fecha;
    camposEditables.cobertura_origen_aplicado = cobertura.origen;
    if (!("periodo_prestacion" in camposCentral)) {
      // si central no lo tocó, se mantiene el derivado de la fecha de comprobante
      camposEditables.periodo_prestacion = datos.periodo_prestacion;
    } else {
      delete camposEditables.periodo_prestacion;
    }
    const duplicadoComprobanteForzado =
      forzarDuplicado && duplicadosComprobanteFinales.length > 0 ? 1 : 0;
    camposEditables.duplicado_forzado = duplicadoComprobanteForzado;
    const todosLosCampos = { ...camposEditables, ...camposCentral };

    const verificacionActual = parseJsonSeguro(solicitud.verificacion) || {};
    verificacionActual.duplicados_forzados = forzarDuplicado && (
      duplicadosComprobanteFinales.length > 0 || duplicadosArchivoFinales.length > 0
    );
    const camposArca = [
      "emisor_cuit",
      "comprobante_pto_venta",
      "comprobante_numero",
      "fecha_comprobante",
      "importe",
    ];
    const constatacionDesactualizada = camposArca.some((campo) => {
      const anterior = solicitud[campo] instanceof Date
        ? moment(solicitud[campo]).format("YYYY-MM-DD")
        : solicitud[campo];
      return !mismoValorSolicitud(campo, anterior, todosLosCampos[campo]);
    });
    if (constatacionDesactualizada) delete verificacionActual.arca;
    todosLosCampos.verificacion = JSON.stringify(verificacionActual);

    const camposCambiados = new Set();
    for (const [campo, valorNuevo] of Object.entries(todosLosCampos)) {
      const valorAnterior = solicitud[campo];
      const formatoFecha = campo === "cobertura_fecha_aplicada" ? "YYYY-MM-DD HH:mm:ss" : "YYYY-MM-DD";
      const anteriorNormalizado = valorAnterior instanceof Date ? moment(valorAnterior).format(formatoFecha) : valorAnterior;
      const nuevoNormalizado = valorNuevo instanceof Date ? moment(valorNuevo).format(formatoFecha) : valorNuevo;
      if (!mismoValorSolicitud(campo, anteriorNormalizado, nuevoNormalizado)) {
        camposCambiados.add(campo);
        await registrarHistorial(connection, {
          solicitud_id: solicitudId,
          usuario_id: cabecera.id,
          usuario_rol: cabecera.rol,
          tipo_operacion: "UPDATE",
          campo_modificado: ETIQUETAS_CAMPOS[campo] || campo,
          valor_anterior: anteriorNormalizado,
          valor_nuevo: nuevoNormalizado,
        });
      }
    }

    // Si cambian los datos del comprobante, la constatación de ARCA guardada queda desactualizada
    const sets = [];
    const setParams = [];
    for (const [campo, valor] of Object.entries(todosLosCampos)) {
      sets.push(`${campo} = ?`);
      setParams.push(valor);
    }

    // Reenvío del afiliado: si estaba en "Revisar solicitud", pasa a "Solicitud revisada"
    let estadoNuevo = null;
    if (aprobarServiciosSociales) {
      estadoNuevo = ESTADO.APROBADA_CENTRAL;
      sets.push("estado_id = ?", "fecha_aprobacion_central = NOW()", "aprobado_central_usuario_id = ?");
      setParams.push(estadoNuevo, cabecera.id);
    } else if (cabecera.rol === "afiliado" && solicitud.estado_id === ESTADO.REVISAR) {
      estadoNuevo = ESTADO.REVISADA;
      sets.push("estado_id = ?");
      setParams.push(estadoNuevo);
    } else if (aprobarDepartamental) {
      estadoNuevo = ESTADO.APROBADA_DEPTO;
      sets.push("estado_id = ?", "fecha_aprobacion_departamental = NOW()", "aprobado_departamental_usuario_id = ?");
      setParams.push(estadoNuevo, cabecera.id);
    }

    setParams.push(solicitudId, solicitud.estado_id);
    const [actualizacionSolicitud] = await connection.query(
      `UPDATE coseguro_solicitud SET ${sets.join(", ")}
       WHERE id = ? AND estado_id = ? AND eliminado = 0`,
      setParams
    );
    if (actualizacionSolicitud.affectedRows !== 1) {
      throw crearErrorHttp("La solicitud cambió mientras se editaba. Recargá e intentá nuevamente.", 409);
    }

    await guardarConceptosSolicitud(connection, solicitudId, validacion.concepto_ids);

    // Archivos eliminados
    for (const archivoId of eliminarIds) {
      const archivo = archivosActuales.find((a) => a.id === archivoId);
      if (!archivo) continue;
      await connection.query("DELETE FROM coseguro_archivo WHERE id = ? AND solicitud_id = ?", [archivoId, solicitudId]);
      await registrarHistorial(connection, {
        solicitud_id: solicitudId,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "UPDATE",
        campo_modificado: `Adjunto ${archivo.tipo_adjunto}`,
        valor_anterior: archivo.archivo,
        valor_nuevo: "(eliminado)",
      });
    }

    // Archivos nuevos
    for (const [slot, files] of slots.entries()) {
      for (const file of files) {
        const key = await subirArchivoCoseguro(file, `sol${solicitudId}_${slot.toLowerCase()}`);
        archivosSubidos.push(key);
        await connection.query(
          `INSERT INTO coseguro_archivo (solicitud_id, tipo_adjunto, archivo, nombre_original, mime, tamanio, sha256, phash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [solicitudId, slot, key, file.originalname || null, file.mimetype || null, file.size || null, file.sha256Calculado, file.phashes ? JSON.stringify(file.phashes) : null]
        );
        await registrarHistorial(connection, {
          solicitud_id: solicitudId,
          usuario_id: cabecera.id,
          usuario_rol: cabecera.rol,
          tipo_operacion: "UPDATE",
          campo_modificado: `Adjunto ${slot}`,
          valor_anterior: null,
          valor_nuevo: file.originalname || key,
        });
      }
    }

    // Firma nueva (opcional en edición)
    if (req.body.firma) {
      const firmaArchivo = await subirFirmaBase64(req.body.firma);
      archivosSubidos.push(firmaArchivo);
      if (firmaArchivo) {
        await connection.query("UPDATE coseguro_solicitud SET firma_archivo = ? WHERE id = ?", [firmaArchivo, solicitudId]);
      }
    }

    // Actualizar CUIL/CBU del afiliado (con historial_usuario; la ruta ya
    // autorizó la edición de esta solicitud)
    await actualizarDatosUsuario(connection, {
      actor: cabecera,
      usuarioId: titularAsignado.id,
      cambios: { cuil: datos.cuil_afiliado, cbu: datos.cbu },
      contexto: {
        origen: "coseguro",
        observaciones: `CUIL/CBU corregidos en la solicitud de reintegro C-${solicitudId}`,
        ...contextoDesdeRequest(req),
      },
      opciones: { propagar: false, autorizacionPrevia: true },
    });

    const solicitudAsignada = { ...solicitud, usuario_id: titularAsignado.id, departamental_id: titularAsignado.departamental_id };
    if (reasignada) await registrarReasignacion(connection, cabecera, solicitud, titularAsignado.id);
    if (aprobarServiciosSociales || aprobarDepartamental) {
      await registrarHistorial(connection, {
        solicitud_id: solicitudId,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "CAMBIO_ESTADO",
        estado_anterior_id: solicitud.estado_id,
        estado_nuevo_id: estadoNuevo,
      });
      if (aprobarDepartamental) await notificarAprobacionDepartamental(connection, solicitudAsignada, solicitud.estado_id);
      else await notificarCambioEstadoAfiliado(connection, solicitudAsignada, solicitud.estado_id, estadoNuevo, null);
    } else if (estadoNuevo) {
      const mensajeRevision = normalizarTexto(req.body.mensaje_revision);
      await registrarHistorial(connection, {
        solicitud_id: solicitudId,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "CAMBIO_ESTADO",
        estado_anterior_id: solicitud.estado_id,
        estado_nuevo_id: estadoNuevo,
        observacion: mensajeRevision || "El afiliado reenvió la solicitud corregida",
      });
      if (mensajeRevision) {
        await connection.query(
          "INSERT INTO coseguro_observacion (solicitud_id, usuario_id, usuario_rol, mensaje, estado_id) VALUES (?, ?, ?, ?, ?)",
          [solicitudId, cabecera.id, cabecera.rol, mensajeRevision, estadoNuevo]
        );
      }
      await notificarUsuariosDepartamental(connection, solicitud.departamental_id, "COSEGURO_REVISADA",
        `Solicitud de reintegro C-${solicitudId} revisada`,
        `El afiliado corrigió y reenvió la solicitud C-${solicitudId}.${mensajeRevision ? " Mensaje: " + mensajeRevision : ""}`,
        { solicitud_id: solicitudId, estado_id: estadoNuevo });
    }

    await connection.commit();
    transaccionIniciada = false;
    archivosSubidos.length = 0;

    // Re-constatar en ARCA en segundo plano si cambiaron los datos del comprobante
    if (constatacionDesactualizada) void constatarArcaAutomatico(solicitudId);

    res.status(200).json({ success: true, message: aprobarServiciosSociales ? "Solicitud guardada y aprobada por Servicios Sociales" : aprobarDepartamental ? "Solicitud guardada y aprobada por departamental" : "Solicitud actualizada correctamente", estado_id: estadoNuevo || solicitud.estado_id });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    await limpiarArchivosSubidos(archivosSubidos);
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al actualizar la solicitud");
  } finally {
    if (connection && bloqueoDuplicadosAdquirido) await liberarBloqueoDuplicados(connection);
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// DELETE /coseguro/solicitudes/:id — eliminar (soft delete, antes de aprobación central)
// ---------------------------------------------------------------------------
router.delete("/coseguro/solicitudes/:id", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    connection = await db.getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [rows] = await connection.query(
      "SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0 FOR UPDATE",
      [solicitudId]
    );
    if (rows.length === 0) throw crearErrorHttp("Solicitud no encontrada", 404);
    const solicitud = rows[0];
    if (!puedeEliminarSolicitud(cabecera, solicitud)) {
      throw crearErrorHttp("No se puede eliminar esta solicitud en su estado actual o no tenés permisos", 409);
    }

    const [eliminacion] = await connection.query(
      `UPDATE coseguro_solicitud
       SET eliminado = 1, eliminado_usuario_id = ?, fecha_eliminacion = NOW()
       WHERE id = ? AND estado_id = ? AND eliminado = 0`,
      [cabecera.id, solicitudId, solicitud.estado_id]
    );
    if (eliminacion.affectedRows !== 1) throw crearErrorHttp("La solicitud cambió mientras se eliminaba", 409);
    await registrarHistorial(connection, {
      solicitud_id: solicitudId,
      usuario_id: cabecera.id,
      usuario_rol: cabecera.rol,
      tipo_operacion: "DELETE",
      observacion: normalizarTexto(req.body?.motivo) || "Solicitud eliminada",
    });
    await connection.commit();
    transaccionIniciada = false;
    res.status(200).json({ success: true, message: "Solicitud eliminada" });
  } catch (error) {
    if (connection && transaccionIniciada) await connection.rollback();
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al eliminar la solicitud");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// PUT /coseguro/solicitudes/:id/estado — cambio de estado con observación
// ---------------------------------------------------------------------------
router.put("/coseguro/solicitudes/:id/estado", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    const estadoNuevo = normalizarIdPositivo(req.body.estado_id);
    const observacion = normalizarTexto(req.body.observacion);
    if (!solicitudId || !estadoNuevo) return res.status(400).json("Datos inválidos");
    // Nota interna opcional que acompaña la decisión: el afiliado nunca la ve.
    const notaInterna = ROLES_STAFF.includes(cabecera.rol) ? normalizarNotaInterna(req.body.observacion_interna) : null;

    const db = mysqlConnection.promise();
    connection = await db.getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [rows] = await connection.query(
      "SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0 FOR UPDATE",
      [solicitudId]
    );
    if (rows.length === 0) throw crearErrorHttp("Solicitud no encontrada", 404);
    const solicitud = rows[0];
    if (!puedeVerSolicitud(cabecera, solicitud)) throw crearErrorHttp("No autorizado", 403);

    const esPropia = idsPositivosIguales(solicitud.usuario_id, cabecera.id);
    const permitidas = transicionesDisponibles(cabecera, solicitud.estado_id, esPropia);
    if (!permitidas.includes(estadoNuevo)) {
      throw crearErrorHttp("Transición de estado no permitida para tu rol en el estado actual", 409);
    }
    // Al pedir revisión o rechazar, la observación es obligatoria para que el afiliado sepa qué pasó
    if ([ESTADO.REVISAR, ESTADO.RECHAZADA_DEPTO, ESTADO.RECHAZADA_CENTRAL].includes(estadoNuevo) && !observacion) {
      throw crearErrorHttp("Ingresá una observación para el afiliado explicando el motivo", 400);
    }

    const sets = ["estado_id = ?"];
    const params = [estadoNuevo];
    if (estadoNuevo === ESTADO.APROBADA_DEPTO) {
      validarAprobacionDepartamental(cabecera, solicitud);
      await validarSolicitudParaAprobacionDepartamental(connection, cabecera, solicitud);
      sets.push("fecha_aprobacion_departamental = NOW()", "aprobado_departamental_usuario_id = ?");
      params.push(cabecera.id);
    }
    if (estadoNuevo === ESTADO.APROBADA_CENTRAL) {
      validarAprobacionCentral(cabecera, solicitud);
      const campos = parsearCamposCentral(req.body, { periodoOriginal: solicitud.periodo_prestacion });
      if (req.body.importe_otra_cobertura !== undefined) {
        const otraCobertura = normalizarOtraCobertura(req.body.importe_otra_cobertura, solicitud.importe);
        if (otraCobertura === null) throw crearErrorHttp(ERROR_OTRA_COBERTURA);
        if (otraCobertura !== normalizarImporte(solicitud.importe_otra_cobertura ?? 0)) {
          campos.importe_otra_cobertura = otraCobertura;
          campos.importe_estimado = coberturaParaSolicitud(
            { id: solicitud.tipo_reintegro_id }, solicitud, solicitud.importe, otraCobertura
          ).estimado;
        }
      }
      const camposCentral = await validarCamposCentral(connection, solicitud, campos, { aprobar: true });
      for (const [campo, valorNuevo] of Object.entries(camposCentral)) {
        sets.push(`${campo} = ?`);
        params.push(valorNuevo);
        if (!mismoValorSolicitud(campo, solicitud[campo], valorNuevo)) {
          await registrarHistorial(connection, {
            solicitud_id: solicitudId,
            usuario_id: cabecera.id,
            usuario_rol: cabecera.rol,
            tipo_operacion: "UPDATE",
            campo_modificado: ETIQUETAS_CAMPOS[campo],
            valor_anterior: solicitud[campo],
            valor_nuevo: valorNuevo,
          });
        }
      }
      // Servicios Sociales fija la imputación al aprobar: la clasificación queda resuelta.
      sets.push("fecha_aprobacion_central = NOW()", "aprobado_central_usuario_id = ?", "clasificacion_pendiente = 0");
      params.push(cabecera.id);
    }
    if (estadoNuevo === ESTADO.LIQUIDADO) {
      const fechaPagoInformada = req.body.fecha_pago !== undefined && req.body.fecha_pago !== null && String(req.body.fecha_pago).trim() !== "";
      const fechaPago = fechaPagoInformada ? parsearFechaFlexible(req.body.fecha_pago) : moment().format("YYYY-MM-DD HH:mm:ss");
      if (!fechaPago) throw crearErrorHttp("La fecha de pago no tiene un formato válido", 400);
      sets.push("fecha_pago = ?");
      params.push(fechaPago);
    }
    params.push(solicitudId, solicitud.estado_id);
    const [actualizacionEstado] = await connection.query(
      `UPDATE coseguro_solicitud SET ${sets.join(", ")}
       WHERE id = ? AND estado_id = ? AND eliminado = 0`,
      params
    );
    if (actualizacionEstado.affectedRows !== 1) {
      throw crearErrorHttp("La solicitud cambió mientras se procesaba. Recargá e intentá nuevamente.", 409);
    }

    await registrarHistorial(connection, {
      solicitud_id: solicitudId,
      usuario_id: cabecera.id,
      usuario_rol: cabecera.rol,
      tipo_operacion: "CAMBIO_ESTADO",
      estado_anterior_id: solicitud.estado_id,
      estado_nuevo_id: estadoNuevo,
      observacion,
    });
    if (observacion) {
      await connection.query(
        "INSERT INTO coseguro_observacion (solicitud_id, usuario_id, usuario_rol, mensaje, estado_id) VALUES (?, ?, ?, ?, ?)",
        [solicitudId, cabecera.id, cabecera.rol, observacion, estadoNuevo]
      );
    }
    if (notaInterna) await guardarNotaInterna(connection, cabecera, solicitudId, notaInterna, estadoNuevo);

    // Notificaciones
    if (cabecera.rol === "afiliado" && estadoNuevo === ESTADO.CANCELADA) {
      await notificarUsuariosDepartamental(connection, solicitud.departamental_id, "COSEGURO_CANCELADA",
        `Solicitud de reintegro C-${solicitudId} cancelada`,
        `El afiliado canceló la solicitud C-${solicitudId}.${observacion ? " Motivo: " + observacion : ""}`,
        { solicitud_id: solicitudId, estado_id: estadoNuevo });
    } else {
      await notificarCambioEstadoAfiliado(connection, solicitud, solicitud.estado_id, estadoNuevo, observacion);
    }
    if (estadoNuevo === ESTADO.APROBADA_DEPTO) {
      await notificarUsuariosPorRol(connection, "admin-central", "COSEGURO_PARA_CONTROL",
        `Solicitud C-${solicitudId} aprobada por departamental`,
        `La solicitud de reintegro C-${solicitudId} quedó lista para el control de Servicios Sociales.`,
        { solicitud_id: solicitudId, estado_id: estadoNuevo });
    }

    await connection.commit();
    transaccionIniciada = false;
    res.status(200).json({ success: true, message: "Estado actualizado correctamente", estado_id: estadoNuevo });
  } catch (error) {
    if (connection && transaccionIniciada) await connection.rollback();
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al cambiar el estado de la solicitud");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/solicitudes/:id/observaciones — hilo de observaciones
// ---------------------------------------------------------------------------
router.post("/coseguro/solicitudes/:id/observaciones", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    const mensaje = normalizarTexto(req.body.mensaje);
    if (!solicitudId || !mensaje) return res.status(400).json("El mensaje es obligatorio");

    const db = mysqlConnection.promise();
    const [rows] = await db.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0", [solicitudId]);
    if (rows.length === 0) return res.status(404).json("Solicitud no encontrada");
    const solicitud = rows[0];
    if (!puedeVerSolicitud(cabecera, solicitud)) return res.status(401).json("No autorizado");

    connection = await db.getConnection();
    await connection.beginTransaction();

    // Si el afiliado responde estando en "Revisar solicitud" y marca reenviar, pasa a "Solicitud revisada"
    let estadoNuevo = null;
    if (cabecera.rol === "afiliado" && solicitud.estado_id === ESTADO.REVISAR &&
        (String(req.body.reenviar) === "1" || req.body.reenviar === true)) {
      estadoNuevo = ESTADO.REVISADA;
      await connection.query("UPDATE coseguro_solicitud SET estado_id = ? WHERE id = ?", [estadoNuevo, solicitudId]);
      await registrarHistorial(connection, {
        solicitud_id: solicitudId,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "CAMBIO_ESTADO",
        estado_anterior_id: solicitud.estado_id,
        estado_nuevo_id: estadoNuevo,
        observacion: mensaje,
      });
    }

    await connection.query(
      "INSERT INTO coseguro_observacion (solicitud_id, usuario_id, usuario_rol, mensaje, estado_id) VALUES (?, ?, ?, ?, ?)",
      [solicitudId, cabecera.id, cabecera.rol, mensaje, estadoNuevo || solicitud.estado_id]
    );
    await registrarHistorial(connection, {
      solicitud_id: solicitudId,
      usuario_id: cabecera.id,
      usuario_rol: cabecera.rol,
      tipo_operacion: "OBSERVACION",
      observacion: mensaje,
    });

    await notificarParticipantesChat(connection, {
      modulo: "coseguro", entidadId: solicitudId,
      entidad: { ...solicitud, estado_id: estadoNuevo || solicitud.estado_id }, autorId: cabecera.id,
      tipo: "COSEGURO_OBSERVACION", titulo: `Nuevo mensaje en la solicitud C-${solicitudId}`,
      mensaje, payload: { solicitud_id: solicitudId, estado_id: estadoNuevo || solicitud.estado_id },
    });

    await connection.commit();
    res.status(201).json({ success: true, message: "Observación registrada", estado_id: estadoNuevo || solicitud.estado_id });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    res.status(500).json("Error al registrar la observación");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/solicitudes/:id/notas-internas — nota privada del personal
// (no notifica ni aparece en el chat del afiliado)
// ---------------------------------------------------------------------------
router.post("/coseguro/solicitudes/:id/notas-internas", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    if (!ROLES_STAFF.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const mensaje = normalizarNotaInterna(req.body.mensaje);
    if (!mensaje) return res.status(400).json("Escribí la nota interna");

    const db = mysqlConnection.promise();
    const [rows] = await db.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0", [solicitudId]);
    if (rows.length === 0) return res.status(404).json("Solicitud no encontrada");
    if (!puedeUsarNotasInternas(cabecera, rows[0])) return res.status(401).json("No autorizado");

    await guardarNotaInterna(db, cabecera, solicitudId, mensaje, rows[0].estado_id);
    res.status(201).json({ success: true, notas_internas: await listarNotasInternas(db, solicitudId) });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al guardar la nota interna");
  }
});

// ---------------------------------------------------------------------------
// PUT /coseguro/solicitudes/:id/odontologia — códigos del nomenclador imputados
// al reintegro (reemplaza la lista completa)
// ---------------------------------------------------------------------------
router.put("/coseguro/solicitudes/:id/odontologia", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    if (!ROLES_GESTION.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const items = normalizarItemsOdontologia(req.body.items);

    // Un código nuevo se imputa con el arancel que rige hoy, programados incluidos.
    await aplicarArancelesProgramados(mysqlConnection.promise());
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;

    const [rows] = await connection.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0 FOR UPDATE", [solicitudId]);
    if (rows.length === 0) throw crearErrorHttp("Solicitud no encontrada", 404);
    const solicitud = rows[0];
    if (!puedeVerSolicitud(cabecera, solicitud)) throw crearErrorHttp("No autorizado", 403);
    const [tipos] = await connection.query(
      `SELECT t.grupo_codigo, i.codigo AS cic_codigo
       FROM coseguro_tipo_reintegro t LEFT JOIN coseguro_imputacion i ON i.id = t.imputacion_id WHERE t.id = ?`,
      [solicitud.tipo_reintegro_id]
    );
    if (!esSolicitudOdontologica(solicitud, grupoDelTipo(tipos[0]))) {
      throw crearErrorHttp("Los códigos del nomenclador se imputan en reintegros de odontología", 409);
    }
    if (!puedeImputarOdontologia(cabecera, solicitud)) {
      throw crearErrorHttp("La solicitud ya no admite cambios en los códigos odontológicos", 409);
    }

    const [anteriores] = await connection.query(
      "SELECT prestacion_id, codigo, nombre, cantidad, importe_unitario, porcentaje_reintegro, detalle FROM coseguro_solicitud_odonto WHERE solicitud_id = ? ORDER BY id FOR UPDATE",
      [solicitudId]
    );
    const idsPedidos = [...new Set(items.map((item) => item.prestacion_id))];
    const [prestaciones] = idsPedidos.length ? await connection.query(
      `SELECT ${COLUMNAS_PRESTACION_ODONTO} FROM coseguro_odonto_prestacion WHERE id IN (${idsPedidos.map(() => "?").join(",")})`,
      idsPedidos
    ) : [[]];

    const filas = items.map((item) => {
      const prestacion = prestaciones.find((fila) => fila.id === item.prestacion_id);
      // Un código que ya estaba imputado conserva su foto (aunque hoy valga otra cosa o
      // esté dado de baja); uno nuevo toma el arancel y el porcentaje vigentes. Si la
      // foto quedó sin porcentaje (se imputó antes de definirlo), se completa con el de hoy.
      const previa = anteriores.find((fila) => fila.prestacion_id === item.prestacion_id);
      if (!prestacion) throw crearErrorHttp("Uno de los códigos no existe en el nomenclador", 400);
      if (!previa && Number(prestacion.activo) !== 1) throw crearErrorHttp(`El código ${prestacion.codigo} está dado de baja`, 400);
      return {
        prestacion_id: prestacion.id,
        codigo: previa ? previa.codigo : prestacion.codigo,
        nombre: previa ? previa.nombre : prestacion.nombre,
        cantidad: item.cantidad,
        importe_unitario: previa ? previa.importe_unitario : prestacion.importe,
        porcentaje_reintegro: previa?.porcentaje_reintegro ?? prestacion.porcentaje_reintegro ?? null,
        detalle: item.detalle,
      };
    });

    await connection.query("DELETE FROM coseguro_solicitud_odonto WHERE solicitud_id = ?", [solicitudId]);
    for (const fila of filas) {
      await connection.query(
        `INSERT INTO coseguro_solicitud_odonto (solicitud_id, prestacion_id, codigo, nombre, cantidad, importe_unitario, porcentaje_reintegro, detalle, usuario_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [solicitudId, fila.prestacion_id, fila.codigo, fila.nombre, fila.cantidad, fila.importe_unitario, fila.porcentaje_reintegro, fila.detalle, cabecera.id]
      );
    }
    const antes = textoImputacionOdontologica(anteriores);
    const despues = textoImputacionOdontologica(filas);
    if (antes !== despues) {
      await registrarHistorial(connection, {
        solicitud_id: solicitudId,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "UPDATE",
        campo_modificado: "Códigos odontológicos",
        valor_anterior: antes,
        valor_nuevo: despues,
      });
    }

    await connection.commit();
    transaccionIniciada = false;
    const imputacion = await obtenerImputacionOdontologica(mysqlConnection.promise(), solicitudId, importeNeto(solicitud));
    res.status(200).json({ success: true, odontologia: { aplica: true, puede_imputar: true, ...imputacion } });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al guardar los códigos odontológicos");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// Nomenclador odontológico (pantalla «Nomenclador odontológico»).
// Lo consulta todo el personal de coseguro; lo mantienen admin y Servicios Sociales.
// ---------------------------------------------------------------------------
router.get("/coseguro/odontologia/nomenclador", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_STAFF.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();
    await aplicarArancelesProgramados(db);
    const [filas] = await db.query(`${SQL_NOMENCLADOR} ORDER BY p.codigo`);
    const programados = await obtenerArancelesProgramados(db);
    const prestaciones = filas.map((fila) => ({ ...fila, programado: programados.get(Number(fila.id)) || null }));
    res.status(200).json({ prestaciones, puede_editar: ROLES_NOMENCLADOR.includes(cabecera.rol), hoy: fechaCivilHoy() });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el nomenclador odontológico");
  }
});

router.get("/coseguro/odontologia/nomenclador/:id/historial", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_STAFF.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const prestacionId = normalizarIdPositivo(req.params.id);
    if (!prestacionId) return res.status(400).json("ID inválido");
    await aplicarArancelesProgramados(mysqlConnection.promise());
    const [historial] = await mysqlConnection.promise().query(
      `SELECT h.id, h.campo, h.valor_anterior, h.valor_nuevo, h.vigente_desde, h.fecha,
              u.nombre AS usuario_nombre, u.apellido AS usuario_apellido
       FROM coseguro_odonto_prestacion_historial h
       LEFT JOIN usuario u ON u.id = h.usuario_id
       WHERE h.prestacion_id = ?
       ORDER BY h.fecha DESC, h.id DESC`,
      [prestacionId]
    );
    res.status(200).json(historial);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el historial del código");
  }
});

router.post("/coseguro/odontologia/nomenclador", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_NOMENCLADOR.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const codigo = normalizarCodigoOdontologico(req.body.codigo);
    const nombre = normalizarNombreOdontologico(req.body.nombre);
    const importe = normalizarImporte(req.body.importe);
    if (!codigo) return res.status(400).json("El código debe tener entre 2 y 20 caracteres (números, letras, puntos o guiones)");
    if (!nombre) return res.status(400).json("Indicá el nombre de la prestación (hasta 160 caracteres)");
    if (importe === null) return res.status(400).json("El importe debe ser un monto no negativo, con hasta dos decimales");
    const vigenteDesde = normalizarVigencia(req.body.vigente_desde);
    // Un código nuevo se puede imputar en cuanto existe: su arancel no puede empezar a regir después.
    if (esVigenciaFutura(vigenteDesde)) {
      return res.status(400).json("Un código nuevo rige desde que se carga: elegí la fecha de hoy o una anterior. Para un arancel futuro, cargalo y después programá el cambio.");
    }
    const porcentaje = normalizarPorcentajeReintegro(req.body.porcentaje_reintegro);

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [existentes] = await connection.query("SELECT id FROM coseguro_odonto_prestacion WHERE codigo = ? FOR UPDATE", [codigo]);
    if (existentes.length) throw crearErrorHttp(`El código ${codigo} ya existe en el nomenclador`, 409);
    const [[orden]] = await connection.query("SELECT COALESCE(MAX(orden), 0) + 10 AS siguiente FROM coseguro_odonto_prestacion");
    const [alta] = await connection.query(
      "INSERT INTO coseguro_odonto_prestacion (codigo, nombre, importe, porcentaje_reintegro, vigente_desde, orden) VALUES (?, ?, ?, ?, ?, ?)",
      [codigo, nombre, importe, porcentaje, vigenteDesde, orden.siguiente]
    );
    await registrarCambioNomenclador(connection, cabecera, alta.insertId, "alta", null, importe, vigenteDesde);
    if (porcentaje !== null) await registrarCambioNomenclador(connection, cabecera, alta.insertId, "porcentaje", null, porcentaje);
    await connection.commit();
    transaccionIniciada = false;
    res.status(201).json({ success: true, id: alta.insertId, message: `Código ${codigo} agregado al nomenclador` });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al agregar el código");
  } finally {
    if (connection) connection.release();
  }
});

// Actualización de aranceles en lote: varios importes con una misma fecha de vigencia.
router.put("/coseguro/odontologia/nomenclador", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_NOMENCLADOR.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const pedidos = Array.isArray(req.body.items) ? req.body.items : null;
    if (!pedidos || pedidos.length === 0 || pedidos.length > 500) return res.status(400).json("Indicá los importes a actualizar");
    const vigenteDesde = normalizarVigencia(req.body.vigente_desde);
    const cambios = pedidos.map((pedido) => ({ id: normalizarIdPositivo(pedido?.id), importe: normalizarImporte(pedido?.importe) }));
    if (cambios.some((cambio) => !cambio.id)) return res.status(400).json("Uno de los códigos es inválido");
    if (cambios.some((cambio) => cambio.importe === null)) return res.status(400).json("Cada importe debe ser un monto no negativo, con hasta dos decimales");
    if (new Set(cambios.map((cambio) => cambio.id)).size !== cambios.length) return res.status(400).json("Hay códigos repetidos en la actualización");

    // Lo que ya tenía que regir se aplica antes: el «arancel anterior» del historial es el real.
    await aplicarArancelesProgramados(mysqlConnection.promise());
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [actuales] = await connection.query(
      `SELECT ${COLUMNAS_PRESTACION_ODONTO} FROM coseguro_odonto_prestacion
       WHERE id IN (${cambios.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`,
      cambios.map((cambio) => cambio.id)
    );
    if (actuales.length !== cambios.length) throw crearErrorHttp("Uno de los códigos ya no existe en el nomenclador", 404);
    let actualizados = 0;
    let programados = 0;
    for (const actual of actuales) {
      const cambio = cambios.find((item) => item.id === actual.id);
      const resultado = await actualizarPrestacionOdontologica(connection, cabecera, actual, { importe: cambio.importe, vigente_desde: vigenteDesde });
      if (resultado.actualizado) actualizados += 1;
      if (resultado.programado) programados += 1;
    }
    await connection.commit();
    transaccionIniciada = false;
    const futura = esVigenciaFutura(vigenteDesde);
    const cantidad = futura ? programados : actualizados;
    const message = futura
      ? (cantidad === 1 ? "Se programó 1 arancel" : `Se programaron ${cantidad} aranceles`)
      : (cantidad === 1 ? "Se actualizó 1 arancel" : `Se actualizaron ${cantidad} aranceles`);
    res.status(200).json({ success: true, actualizados, programados, vigente_desde: vigenteDesde, message });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al actualizar los aranceles");
  } finally {
    if (connection) connection.release();
  }
});

// Porcentaje del arancel que se reintegra, para varios códigos a la vez. Rige para los
// códigos que se imputen desde ahora: los trámites ya auditados conservan su porcentaje.
// Va antes de la ruta «/:id» para que «porcentaje» no se lea como un id.
router.put("/coseguro/odontologia/nomenclador/porcentaje", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_NOMENCLADOR.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const pedidos = Array.isArray(req.body.ids) ? req.body.ids : null;
    if (!pedidos || pedidos.length === 0 || pedidos.length > MAX_CODIGOS_POR_LOTE) return res.status(400).json("Indicá los códigos a los que se aplica el porcentaje");
    const ids = pedidos.map((id) => normalizarIdPositivo(id));
    if (ids.some((id) => !id)) return res.status(400).json("Uno de los códigos es inválido");
    if (new Set(ids).size !== ids.length) return res.status(400).json("Hay códigos repetidos en la actualización");
    if (req.body.porcentaje_reintegro === undefined) return res.status(400).json("Indicá el porcentaje de reintegro");
    const porcentaje = normalizarPorcentajeReintegro(req.body.porcentaje_reintegro);

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [actuales] = await connection.query(
      `SELECT ${COLUMNAS_PRESTACION_ODONTO} FROM coseguro_odonto_prestacion
       WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`,
      ids
    );
    if (actuales.length !== ids.length) throw crearErrorHttp("Uno de los códigos ya no existe en el nomenclador", 404);
    let actualizados = 0;
    for (const actual of actuales) {
      const resultado = await actualizarPrestacionOdontologica(connection, cabecera, actual, { porcentaje_reintegro: porcentaje });
      if (resultado.actualizado) actualizados += 1;
    }
    await connection.commit();
    transaccionIniciada = false;
    res.status(200).json({
      success: true,
      actualizados,
      porcentaje_reintegro: porcentaje,
      message: actualizados === 1 ? "Se actualizó el porcentaje de 1 código" : `Se actualizó el porcentaje de ${actualizados} códigos`,
    });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al actualizar el porcentaje de reintegro");
  } finally {
    if (connection) connection.release();
  }
});

// Cancela el cambio de arancel programado de un código: sigue rigiendo el arancel de hoy.
router.delete("/coseguro/odontologia/nomenclador/:id/programado", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_NOMENCLADOR.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const prestacionId = normalizarIdPositivo(req.params.id);
    if (!prestacionId) return res.status(400).json("ID inválido");

    // Si la fecha ya llegó, el cambio se aplica y deja de ser cancelable.
    await aplicarArancelesProgramados(mysqlConnection.promise());
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [actuales] = await connection.query(
      `SELECT ${COLUMNAS_PRESTACION_ODONTO} FROM coseguro_odonto_prestacion WHERE id = ? FOR UPDATE`, [prestacionId]
    );
    if (actuales.length === 0) throw crearErrorHttp("El código no existe en el nomenclador", 404);
    const [pendientes] = await connection.query(
      "SELECT id, importe, vigente_desde FROM coseguro_odonto_arancel_programado WHERE prestacion_id = ? AND estado = ? FOR UPDATE",
      [prestacionId, PROGRAMADO.PENDIENTE]
    );
    if (pendientes.length === 0) throw crearErrorHttp(`El código ${actuales[0].codigo} no tiene un cambio programado: puede que ya esté rigiendo`, 409);
    await connection.query(
      "UPDATE coseguro_odonto_arancel_programado SET estado = ?, fecha_resolucion = NOW(), resuelto_usuario_id = ? WHERE prestacion_id = ? AND estado = ?",
      [PROGRAMADO.CANCELADO, cabecera.id || null, prestacionId, PROGRAMADO.PENDIENTE]
    );
    for (const pendiente of pendientes) {
      await registrarCambioNomenclador(connection, cabecera, prestacionId, "programado_cancelado", pendiente.importe, null, normalizarFecha(pendiente.vigente_desde));
    }
    await connection.commit();
    transaccionIniciada = false;
    res.status(200).json({ success: true, message: `Se canceló el cambio programado del código ${actuales[0].codigo}` });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al cancelar el cambio programado");
  } finally {
    if (connection) connection.release();
  }
});

// Edición de un código: nombre, importe (con su vigencia), porcentaje de reintegro y
// alta/baja. El código no cambia.
router.put("/coseguro/odontologia/nomenclador/:id", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_NOMENCLADOR.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const prestacionId = normalizarIdPositivo(req.params.id);
    if (!prestacionId) return res.status(400).json("ID inválido");
    const cambios = {};
    if (req.body.nombre !== undefined) {
      cambios.nombre = normalizarNombreOdontologico(req.body.nombre);
      if (!cambios.nombre) return res.status(400).json("Indicá el nombre de la prestación (hasta 160 caracteres)");
    }
    if (req.body.importe !== undefined) {
      cambios.importe = normalizarImporte(req.body.importe);
      if (cambios.importe === null) return res.status(400).json("El importe debe ser un monto no negativo, con hasta dos decimales");
      cambios.vigente_desde = normalizarVigencia(req.body.vigente_desde);
    }
    if (req.body.porcentaje_reintegro !== undefined) cambios.porcentaje_reintegro = normalizarPorcentajeReintegro(req.body.porcentaje_reintegro);
    if (req.body.activo !== undefined) cambios.activo = normalizarBooleanoOpcional(req.body.activo, "Estado del código") ? 1 : 0;
    if (req.body.codigo !== undefined) {
      const codigo = normalizarCodigoOdontologico(req.body.codigo);
      cambios.codigoPedido = codigo || "";
    }

    if (cambios.importe !== undefined) await aplicarArancelesProgramados(mysqlConnection.promise());
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [actuales] = await connection.query(
      `SELECT ${COLUMNAS_PRESTACION_ODONTO} FROM coseguro_odonto_prestacion WHERE id = ? FOR UPDATE`, [prestacionId]
    );
    if (actuales.length === 0) throw crearErrorHttp("El código no existe en el nomenclador", 404);
    if (cambios.codigoPedido !== undefined && cambios.codigoPedido !== actuales[0].codigo) {
      throw crearErrorHttp("El código de una prestación no se modifica: dalo de baja y cargá uno nuevo", 400);
    }
    const resultado = await actualizarPrestacionOdontologica(connection, cabecera, actuales[0], cambios);
    await connection.commit();
    transaccionIniciada = false;
    const codigo = actuales[0].codigo;
    const message = resultado.programado
      ? `Cambio de arancel del código ${codigo} programado`
      : resultado.actualizado ? `Código ${codigo} actualizado` : "No había cambios para guardar";
    res.status(200).json({ success: true, programado: resultado.programado, message });
  } catch (error) {
    if (connection && transaccionIniciada) {
      try { await connection.rollback(); } catch (rollbackError) { registrarErrorRuta(rollbackError); }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al actualizar el código");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/archivos/:id/descargar — descarga individual (stream)
// ---------------------------------------------------------------------------
router.get("/coseguro/archivos/:id/descargar", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    const archivoId = normalizarIdPositivo(req.params.id);
    if (!archivoId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    const [rows] = await db.query(
      `SELECT a.*, s.usuario_id, s.departamental_id, s.estado_id
       FROM coseguro_archivo a INNER JOIN coseguro_solicitud s ON s.id = a.solicitud_id
       WHERE a.id = ? AND s.eliminado = 0`,
      [archivoId]
    );
    if (rows.length === 0) return res.status(404).json("Archivo no encontrado");
    if (!puedeVerSolicitud(cabecera, rows[0])) return res.status(401).json("No autorizado");

    const objeto = await getObjectBufferFromS3(rows[0].archivo);
    if (!objeto) return res.status(404).json("El archivo no está disponible");

    const nombre = rows[0].nombre_original || rows[0].archivo.split("/").pop();
    res.setHeader("Content-Type", objeto.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(nombre)}"`);
    res.status(200).send(objeto.buffer);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al descargar el archivo");
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/solicitudes/:id/zip — todos los adjuntos en un ZIP
// ---------------------------------------------------------------------------
router.get("/coseguro/solicitudes/:id/zip", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    const [rows] = await db.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0", [solicitudId]);
    if (rows.length === 0) return res.status(404).json("Solicitud no encontrada");
    if (!puedeVerSolicitud(cabecera, rows[0])) return res.status(401).json("No autorizado");

    const [archivos] = await db.query("SELECT * FROM coseguro_archivo WHERE solicitud_id = ? ORDER BY id", [solicitudId]);
    if (archivos.length === 0 && !rows[0].firma_archivo) return res.status(404).json("La solicitud no tiene archivos adjuntos");

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="reintegro_${solicitudId}_adjuntos.zip"`);

    const zip = archiver("zip", { zlib: { level: 6 } });
    zip.on("error", (err) => {
      console.log(err);
      res.destroy();
    });
    zip.pipe(res);

    let indice = 0;
    for (const archivo of archivos) {
      const objeto = await getObjectBufferFromS3(archivo.archivo).catch(() => null);
      if (!objeto) continue;
      indice += 1;
      const extension = archivo.archivo.split(".").pop();
      const nombre = `${String(indice).padStart(2, "0")}_${archivo.tipo_adjunto}.${extension}`;
      zip.append(objeto.buffer, { name: nombre });
    }
    if (rows[0].firma_archivo) {
      const firma = await getObjectBufferFromS3(rows[0].firma_archivo).catch(() => null);
      if (firma) zip.append(firma.buffer, { name: "firma.png" });
    }
    await zip.finalize();
  } catch (error) {
    registrarErrorRuta(error);
    if (!res.headersSent) res.status(500).json("Error al generar el ZIP");
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/afiliado/:usuarioId/historial — historial rápido del afiliado (staff)
// para detectar solicitudes repetidas de un vistazo
// ---------------------------------------------------------------------------
router.get("/coseguro/afiliado/:usuarioId/historial", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    // El auditor no participa de la revisión de duplicados: no accede al historial completo del afiliado
    if (!ROLES_GESTION.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const usuarioId = normalizarIdPositivo(req.params.usuarioId);
    if (!usuarioId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    if (cabecera.rol === "departamental") {
      const [usuarios] = await db.query("SELECT departamental_id FROM usuario WHERE id = ?", [usuarioId]);
      if (usuarios.length === 0) return res.status(404).json("Afiliado no encontrado");
      if (!idsPositivosIguales(usuarios[0].departamental_id, cabecera.departamental_id)) {
        return res.status(401).json("No autorizado");
      }
    }

    const [solicitudes] = await db.query(
      `SELECT s.id, s.estado_id, s.tipo_reintegro_id, s.concepto_id, s.fecha_comprobante,
              s.comprobante_pto_venta, s.comprobante_numero, s.emisor_nombre, s.emisor_cuit,
              s.importe, ${SQL_IMPORTE_AUTORIZADO} AS importe_autorizado, s.cantidad_sesiones, s.fecha_creacion, s.fecha_pago, s.eliminado,
              s.importe_otra_cobertura, ${SQL_IMPORTE_NETO} AS importe_neto,
              t.nombre AS tipo_reintegro, c.nombre AS concepto,
              e.nombre AS estado, e.color AS estado_color, e.color_texto AS estado_color_texto,
              fam.nombre AS familiar_nombre, fam.apellido AS familiar_apellido
       FROM coseguro_solicitud s
       LEFT JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       LEFT JOIN coseguro_concepto c ON c.id = s.concepto_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       LEFT JOIN usuario fam ON fam.id = s.familiar_usuario_id
       WHERE s.usuario_id = ?
       ORDER BY s.fecha_creacion DESC`,
      [usuarioId]
    );

    await completarConceptosSolicitudes(db, solicitudes);
    // Detectar repetidos dentro del propio historial (mismo comprobante o misma fecha+importe+emisor)
    const grupos = new Map();
    for (const s of solicitudes) {
      if (s.eliminado) continue;
      const claves = [];
      if (s.comprobante_numero) claves.push(`nro:${s.emisor_cuit || ""}|${s.comprobante_pto_venta || ""}|${s.comprobante_numero}`);
      claves.push(`imp:${moment(s.fecha_comprobante).format("YYYY-MM-DD")}|${s.importe}|${(s.emisor_nombre || "").toLowerCase().trim()}`);
      for (const clave of claves) {
        if (!grupos.has(clave)) grupos.set(clave, []);
        grupos.get(clave).push(s.id);
      }
    }
    const repetidos = new Set();
    for (const ids of grupos.values()) {
      if (ids.length > 1) ids.forEach((id) => repetidos.add(id));
    }

    const [usuario] = await db.query(
      `SELECT u.id, u.nombre, u.apellido, u.documento, u.cuil, u.cbu, d.nombre AS departamental_nombre
       FROM usuario u LEFT JOIN departamental d ON d.id = u.departamental_id WHERE u.id = ?`,
      [usuarioId]
    );

    res.status(200).json({
      usuario: usuario[0] || null,
      solicitudes: solicitudes.map((s) => ({ ...s, posible_repetida: repetidos.has(s.id) })),
      total: solicitudes.filter((s) => !s.eliminado).length,
      con_repetidos: repetidos.size > 0,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el historial del afiliado");
  }
});

// ---------------------------------------------------------------------------
// Exportación CSV para Tesorería (auditor)
// ---------------------------------------------------------------------------
function csvEscape(valor) {
  if (valor === null || valor === undefined) return "";
  const texto = String(valor);
  if (/[;"\r\n]/.test(texto)) return `"${texto.replace(/"/g, '""')}"`;
  return texto;
}

function formatearImporteCsv(valor) {
  if (valor === null || valor === undefined) return "";
  return Number(valor).toFixed(2).replace(".", ",");
}

const ESTADOS_VISIBLES_AUDITOR = [ESTADO.APROBADA_CENTRAL, ESTADO.EXPORTADO, ESTADO.PENDIENTE_ACREDITACION, ESTADO.LIQUIDADO];

async function consultarSolicitudesParaExportar(db, cabecera, filtros, { tesoreria = false } = {}) {
  const condiciones = ["s.eliminado = 0"];
  const params = [];
  const estadosValidos = new Set(Object.values(ESTADO));
  let estados = [ESTADO.APROBADA_CENTRAL];
  if (valorOpcionalInformado(filtros.estado_id)) {
    estados = normalizarListaIdsPositivos(filtros.estado_id, { maximoItems: estadosValidos.size });
    if (!estados || estados.some((estado) => !estadosValidos.has(estado))) {
      throw crearErrorHttp("Filtro de estados inválido", 400);
    }
  }
  // El auditor solo puede ver/exportar a partir de "Aprobado por servicios sociales"
  if (cabecera.rol === "auditor") {
    if (estados.some((estado) => !ESTADOS_VISIBLES_AUDITOR.includes(estado))) {
      throw crearErrorHttp("El filtro incluye estados fuera del alcance del auditor", 400);
    }
  }
  condiciones.push(`s.estado_id IN (${estados.map(() => "?").join(",")})`);
  params.push(...estados);

  const departamentalFiltroIds = normalizarDepartamentalesFiltro(filtros);
  const cicFiltro = normalizarCicFiltro(filtros.cic_codigo);
  const imputacionesFiltro = normalizarImputacionesFiltro(filtros.cic_codigos);
  const usuarioFiltroIds = normalizarUsuariosFiltro(filtros);
  const tipoReintegroFiltroId = normalizarIdOpcional(filtros.tipo_reintegro_id, "Tipo de reintegro");
  const conceptoFiltroId = normalizarIdOpcional(filtros.concepto_id, "Concepto");
  const fechaDesde = normalizarFechaFiltro(filtros.fecha_desde, "Fecha desde");
  const fechaHasta = normalizarFechaFiltro(filtros.fecha_hasta, "Fecha hasta");
  // Mismo filtro por fecha de solicitud que el listado: el CSV respeta lo que se ve en la tabla
  const solicitudDesde = normalizarFechaFiltro(filtros.fecha_solicitud_desde, "Fecha de solicitud desde");
  const solicitudHasta = normalizarFechaFiltro(filtros.fecha_solicitud_hasta, "Fecha de solicitud hasta");
  const importeMin = normalizarImporteFiltro(filtros.importe_min, "Importe mínimo");
  const importeMax = normalizarImporteFiltro(filtros.importe_max, "Importe máximo");
  const conDuplicados = normalizarBooleanoOpcional(filtros.con_duplicados, "Filtro de duplicados");
  validarRangoFiltros(fechaDesde, fechaHasta, "fechas de comprobante");
  validarRangoFiltros(solicitudDesde, solicitudHasta, "fechas de solicitud");
  validarRangoFiltros(importeMin, importeMax, "importes");
  const clasificacion = await condicionesClasificacion(db, filtros);
  condiciones.push(...clasificacion.condiciones);
  params.push(...clasificacion.params);

  if (cabecera.rol === "departamental") {
    condiciones.push("s.departamental_id = ?");
    params.push(cabecera.departamental_id);
  } else if (departamentalFiltroIds) {
    condiciones.push(`s.departamental_id IN (${departamentalFiltroIds.map(() => "?").join(",")})`);
    params.push(...departamentalFiltroIds);
  }
  if (usuarioFiltroIds) {
    condiciones.push(`s.usuario_id IN (${usuarioFiltroIds.map(() => "?").join(",")})`);
    params.push(...usuarioFiltroIds);
  }
  // Misma búsqueda que el listado (antes la exportación comparaba 7 columnas y
  // no entendía el "#22" que manda el front: el CSV salía vacío con la tabla llena)
  const search = normalizarTexto(filtros.search);
  if (search) {
    const busqueda = condicionBusquedaSolicitudes(search);
    condiciones.push(busqueda.sql);
    params.push(...busqueda.params);
  }
  if (cicFiltro) { condiciones.push("s.cic_codigo = ?"); params.push(cicFiltro); }
  if (imputacionesFiltro) {
    const imputaciones = condicionImputaciones(imputacionesFiltro);
    condiciones.push(imputaciones.sql);
    params.push(...imputaciones.params);
  }
  if (tipoReintegroFiltroId) {
    condiciones.push("s.tipo_reintegro_id = ?");
    params.push(tipoReintegroFiltroId);
  }
  if (conceptoFiltroId) {
    condiciones.push("EXISTS (SELECT 1 FROM coseguro_solicitud_concepto scf WHERE scf.solicitud_id = s.id AND scf.concepto_id = ?)");
    params.push(conceptoFiltroId);
  }
  if (fechaDesde) {
    condiciones.push("s.fecha_comprobante >= ?");
    params.push(fechaDesde);
  }
  if (fechaHasta) {
    condiciones.push("s.fecha_comprobante <= ?");
    params.push(fechaHasta);
  }
  if (solicitudDesde) {
    condiciones.push("DATE(s.fecha_creacion) >= ?");
    params.push(solicitudDesde);
  }
  if (solicitudHasta) {
    condiciones.push("DATE(s.fecha_creacion) <= ?");
    params.push(solicitudHasta);
  }
  if (importeMin !== null) {
    condiciones.push(`${SQL_IMPORTE_REINTEGRO} >= ?`);
    params.push(importeMin);
  }
  if (importeMax !== null) {
    condiciones.push(`${SQL_IMPORTE_REINTEGRO} <= ?`);
    params.push(importeMax);
  }
  if (valorOpcionalInformado(filtros.ids) && (!Array.isArray(filtros.ids) || filtros.ids.length > 0)) {
    const ids = normalizarListaIdsPositivos(filtros.ids, { maximoItems: MAX_SOLICITUDES_TESORERIA });
    if (!ids) throw crearErrorHttp("Lista de solicitudes inválida", 400);
    condiciones.push(`s.id IN (${ids.map(() => "?").join(",")})`);
    params.push(...ids);
  }
  if (conDuplicados) condiciones.push(`${SQL_POSIBLES_DUPLICADOS} > 0`);

  // Numeración dentro de la familia en orden de alta, también para integrantes
  // hoy inactivos. No usar el ID global del familiar como número de integrante.
  const camposTesoreria = tesoreria ? `
            u.legajo AS afiliado_legajo, s.categoria_codigo, t.grupo_codigo AS tipo_grupo_codigo,
            (SELECT it.codigo FROM coseguro_imputacion it WHERE it.id = t.imputacion_id) AS tipo_cic_codigo,
            DATE_FORMAT(s.fecha_comprobante, '%Y-%m-%d') AS fecha_comprobante_civil,
            DATE_FORMAT(s.fecha_aprobacion_central, '%Y-%m-%d') AS fecha_aprobacion_central_civil,
            CASE WHEN fam.usuario_familiar_id = s.usuario_id THEN
              (SELECT COUNT(*) FROM usuario miembro WHERE miembro.usuario_familiar_id = s.usuario_id
               AND miembro.es_familiar = 'S' AND miembro.id <= fam.id)
            END AS integrante,` : "";
  const [rows] = await db.query(
    `SELECT s.id, s.fecha_creacion, s.fecha_comprobante, s.comprobante_pto_venta, s.comprobante_numero,
            ${camposTesoreria}
            s.emisor_nombre, s.emisor_cuit, s.importe, ${SQL_IMPORTE_AUTORIZADO} AS importe_autorizado, s.cuil_afiliado, s.cbu,
            s.importe_otra_cobertura, ${SQL_IMPORTE_NETO} AS importe_neto, s.importe_estimado,
            s.cantidad_sesiones, s.cic_codigo, s.observaciones, s.estado_id, s.periodo_prestacion,
            s.fecha_aprobacion_departamental, s.fecha_aprobacion_central, s.fecha_exportacion, s.fecha_pago,
            u.nombre AS afiliado_nombre, u.apellido AS afiliado_apellido, u.documento AS afiliado_documento,
            fam.nombre AS familiar_nombre, fam.apellido AS familiar_apellido, fam.documento AS familiar_documento,
            d.nombre AS departamental_nombre, t.nombre AS tipo_reintegro, c.nombre AS concepto,
            e.nombre AS estado, imp.codigo AS imputacion_codigo, imp.descripcion AS imputacion, impd.descripcion AS imputacion_detalle
     FROM coseguro_solicitud s
     INNER JOIN usuario u ON u.id = s.usuario_id
     LEFT JOIN usuario fam ON fam.id = s.familiar_usuario_id
     LEFT JOIN departamental d ON d.id = s.departamental_id
     LEFT JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
     LEFT JOIN coseguro_concepto c ON c.id = s.concepto_id
     INNER JOIN coseguro_estado e ON e.id = s.estado_id
     LEFT JOIN coseguro_imputacion imp ON imp.id = s.imputacion_id
     LEFT JOIN coseguro_imputacion impd ON impd.id = s.imputacion_detalle_id
     WHERE ${condiciones.join(" AND ")}
     ORDER BY s.id ${tesoreria ? `LIMIT ${MAX_SOLICITUDES_TESORERIA + 1}` : ""}`,
    params
  );
  if (tesoreria && rows.length > MAX_SOLICITUDES_TESORERIA) {
    throw crearErrorHttp("Hay más de 5.000 solicitudes. Acotá las fechas para dividir la exportación.", 400);
  }
  await completarConceptosSolicitudes(db, rows);
  return rows;
}

// El archivo que se entrega para liquidar conserva el orden y la cantidad de columnas.
function generarCsvSolicitudes(rows, { incluirCobertura = false } = {}) {
  const encabezados = [
    "ID", "Fecha solicitud", "Departamental", "Afiliado", "DNI afiliado", "CUIL", "CBU",
    "Solicitante", "DNI solicitante", "Tipo de reintegro", "Concepto", "Fecha comprobante",
    "Punto de venta", "Numero comprobante", "Emisor", "CUIT emisor", "Importe", "Importe autorizado",
    "C.I.C.", "Imputacion", "Detalle imputacion", "Cantidad sesiones", "Periodo", "Estado",
    "Fecha aprobacion departamental", "Fecha aprobacion central", "Fecha exportacion", "Fecha de pago", "Observaciones",
    ...(incluirCobertura ? ["Otra cobertura", "Importe neto"] : []),
  ];
  const lineas = [encabezados.join(";")];
  for (const r of rows) {
    const solicitante = r.familiar_nombre ? `${r.familiar_apellido}, ${r.familiar_nombre}` : `${r.afiliado_apellido}, ${r.afiliado_nombre} (titular)`;
    const dniSolicitante = r.familiar_nombre ? r.familiar_documento : r.afiliado_documento;
    lineas.push([
      r.id,
      r.fecha_creacion ? moment(r.fecha_creacion).format("DD/MM/YYYY HH:mm") : "",
      csvEscape(r.departamental_nombre),
      csvEscape(`${r.afiliado_apellido}, ${r.afiliado_nombre}`),
      r.afiliado_documento || "",
      r.cuil_afiliado || "",
      r.cbu || "",
      csvEscape(solicitante),
      dniSolicitante || "",
      csvEscape(r.tipo_reintegro),
      csvEscape(r.concepto),
      r.fecha_comprobante ? moment(r.fecha_comprobante).format("DD/MM/YYYY") : "",
      r.comprobante_pto_venta || "",
      r.comprobante_numero || "",
      csvEscape(r.emisor_nombre),
      r.emisor_cuit || "",
      formatearImporteCsv(r.importe),
      formatearImporteCsv(r.importe_autorizado),
      r.cic_codigo || "",
      csvEscape(r.imputacion),
      csvEscape(r.imputacion_detalle),
      r.cantidad_sesiones || "",
      r.periodo_prestacion || "",
      csvEscape(r.estado),
      r.fecha_aprobacion_departamental ? moment(r.fecha_aprobacion_departamental).format("DD/MM/YYYY HH:mm") : "",
      r.fecha_aprobacion_central ? moment(r.fecha_aprobacion_central).format("DD/MM/YYYY HH:mm") : "",
      r.fecha_exportacion ? moment(r.fecha_exportacion).format("DD/MM/YYYY HH:mm") : "",
      r.fecha_pago ? moment(r.fecha_pago).format("DD/MM/YYYY HH:mm") : "",
      csvEscape(r.observaciones),
      ...(incluirCobertura ? [formatearImporteCsv(r.importe_otra_cobertura), formatearImporteCsv(r.importe_neto)] : []),
    ].join(";"));
  }
  return "﻿" + lineas.join("\r\n");
}

// POST /coseguro/exportar — genera el CSV (auditor y admin). No cambia estados.
router.post("/coseguro/exportar", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["auditor", "admin", "admin-central"].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();

    const rows = await consultarSolicitudesParaExportar(db, cabecera, req.body || {});
    if (rows.length === 0) return res.status(404).json("No hay solicitudes para exportar con esos filtros");

    const csv = generarCsvSolicitudes(rows);
    res.status(200).json({
      csv,
      ids: rows.map((r) => r.id),
      // Solo se ofrece cambiar de estado las que están en "Aprobado por servicios sociales"
      ids_exportables: rows.filter((r) => r.estado_id === ESTADO.APROBADA_CENTRAL).map((r) => r.id),
      total: rows.length,
      nombre_archivo: `reintegros_para_liquidar_${moment().format("YYYYMMDD_HHmm")}.csv`,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al generar la exportación");
  }
});

// La vista previa no lleva datos bancarios. Descargar tampoco cambia estados.
router.post("/coseguro/exportar/tesoreria", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["auditor", "admin", "admin-central"].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
      return res.status(401).json("No autorizado");
    }
    res.set("Cache-Control", "private, no-store");
    const { filtros, grupo, formato, versiones } = req.body || {};
    if (!filtros || typeof filtros !== "object" || Array.isArray(filtros)) {
      return res.status(400).json("Indicá los filtros de la bandeja");
    }
    if (formato !== "resumen" && (!["xlsx", "entrega"].includes(formato)
      || (grupo !== "todos" && !GRUPOS_TESORERIA.includes(grupo)))) {
      return res.status(400).json("Elegí un grupo y un formato de exportación válidos");
    }
    const rows = await consultarSolicitudesParaExportar(mysqlConnection.promise(), cabecera, filtros, { tesoreria: true });
    const { grupos, resumen } = prepararTesoreria(rows, ESTADO.APROBADA_CENTRAL);
    if (formato === "resumen") return res.json(resumen);

    const seleccion = (item) => grupo === "todos" || item.grupo === grupo;
    if (resumen.grupos.filter(seleccion).some((item) => versiones?.[item.grupo] !== item.version)) {
      return res.status(409).json("Cambiaron las solicitudes. Actualizá la vista previa antes de descargar.");
    }
    const elegidos = grupos.filter((item) => seleccion(item) && item.filas.length);
    if (!elegidos.length) return res.status(404).json("No hay solicitudes para ese grupo");
    const { enviarArchivos } = require("../services/coseguro-archivos-tesoreria");
    await enviarArchivos(res, elegidos, formato, moment().utcOffset(-180).format("YYYYMMDD_HHmm"), grupo === "todos");
  } catch (error) {
    if (!error.statusCode) registrarErrorRuta(error);
    if (res.headersSent) return res.destroy();
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "No se pudieron generar los archivos de Tesorería");
  }
});

// POST /coseguro/exportar/confirmar — marca las solicitudes como "Exportado para liquidar"
router.post("/coseguro/exportar/confirmar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = getCabecera(req);
    if (!["auditor", "admin"].includes(cabecera.rol)) return res.status(401).json("No autorizado");
    if (!Array.isArray(req.body.ids) || req.body.ids.length === 0) return res.status(400).json("No se indicaron solicitudes");
    const ids = normalizarListaIdsPositivos(req.body.ids, { maximoItems: MAX_SOLICITUDES_TESORERIA });
    if (!ids) return res.status(400).json("La lista de solicitudes contiene IDs inválidos");

    const db = mysqlConnection.promise();
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.query(
      `SELECT id, usuario_id, estado_id FROM coseguro_solicitud
       WHERE id IN (${ids.map(() => "?").join(",")}) AND eliminado = 0 AND estado_id = ? FOR UPDATE`,
      [...ids, ESTADO.APROBADA_CENTRAL]
    );
    // Los clientes anteriores envían sólo IDs. La descarga por grupo además
    // contrasta el lote aprobado bajo el bloqueo antes de cambiar el estado.
    if (req.body.versiones !== undefined) {
      const actuales = await consultarSolicitudesParaExportar(connection, cabecera, { ids }, { tesoreria: true });
      const { resumen } = prepararTesoreria(actuales, ESTADO.APROBADA_CENTRAL);
      if (rows.length !== ids.length || actuales.length !== ids.length || resumen.revisar.length ||
          resumen.grupos.some((g) => g.cantidad && req.body.versiones?.[g.grupo] !== g.version)) {
        await connection.rollback();
        return res.status(409).json("El lote cambió después de la descarga. Volvé a exportarlo antes de confirmar.");
      }
    }
    if (rows.length === 0) {
      await connection.rollback();
      return res.status(400).json("Ninguna de las solicitudes está en estado 'Aprobado por servicios sociales'");
    }

    const idsValidos = rows.map((r) => r.id);
    await connection.query(
      `UPDATE coseguro_solicitud SET estado_id = ?, fecha_exportacion = NOW(), exportado_usuario_id = ?
       WHERE id IN (${idsValidos.map(() => "?").join(",")})`,
      [ESTADO.EXPORTADO, cabecera.id, ...idsValidos]
    );
    const nombres = new Map();
    for (const solicitud of rows) {
      await registrarHistorial(connection, {
        solicitud_id: solicitud.id,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "EXPORT",
        estado_anterior_id: solicitud.estado_id,
        estado_nuevo_id: ESTADO.EXPORTADO,
        observacion: req.body.versiones ? "Exportado por grupo para Tesorería" : "Exportado en CSV para Tesorería",
      });
      await notificarCambioEstadoAfiliado(connection, solicitud, solicitud.estado_id, ESTADO.EXPORTADO, null, nombres);
    }

    await connection.commit();
    res.status(200).json({ success: true, message: `${idsValidos.length} solicitudes marcadas como "Exportado para liquidar"`, ids: idsValidos });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    res.status(500).json("Error al confirmar la exportación");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/estado-masivo — marcar varias como "Pendiente de acreditación"
// ---------------------------------------------------------------------------
router.post("/coseguro/estado-masivo", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = getCabecera(req);
    if (!["admin", "admin-central", "auditor"].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    if (!Array.isArray(req.body.ids) || req.body.ids.length === 0) return res.status(400).json("No se indicaron solicitudes");
    const ids = normalizarListaIdsPositivos(req.body.ids, { maximoItems: MAX_SOLICITUDES_TESORERIA });
    const estadoNuevo = normalizarIdPositivo(req.body.estado_id);
    if (!ids) return res.status(400).json("La lista de solicitudes contiene IDs inválidos");
    if (estadoNuevo !== ESTADO.PENDIENTE_ACREDITACION) return res.status(400).json("Esta acción solo permite pasar a 'Pendiente de acreditación'");

    const db = mysqlConnection.promise();
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.query(
      `SELECT id, usuario_id, estado_id FROM coseguro_solicitud
       WHERE id IN (${ids.map(() => "?").join(",")}) AND eliminado = 0 AND estado_id IN (?, ?) FOR UPDATE`,
      [...ids, ESTADO.APROBADA_CENTRAL, ESTADO.EXPORTADO]
    );
    if (rows.length === 0) {
      await connection.rollback();
      return res.status(400).json("Ninguna solicitud está en un estado válido para pasar a 'Pendiente de acreditación'");
    }
    const idsValidos = rows.map((r) => r.id);
    await connection.query(
      `UPDATE coseguro_solicitud SET estado_id = ? WHERE id IN (${idsValidos.map(() => "?").join(",")})`,
      [ESTADO.PENDIENTE_ACREDITACION, ...idsValidos]
    );
    const nombres = new Map();
    for (const solicitud of rows) {
      await registrarHistorial(connection, {
        solicitud_id: solicitud.id,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "CAMBIO_ESTADO",
        estado_anterior_id: solicitud.estado_id,
        estado_nuevo_id: ESTADO.PENDIENTE_ACREDITACION,
      });
      await notificarCambioEstadoAfiliado(connection, solicitud, solicitud.estado_id, ESTADO.PENDIENTE_ACREDITACION, null, nombres);
    }
    await connection.commit();
    res.status(200).json({ success: true, message: `${idsValidos.length} solicitudes pasaron a "Pendiente de acreditación"`, ids: idsValidos });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar los estados");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// Liquidación: el auditor sube el CSV del banco con los IDs acreditados + fecha/hora
// ---------------------------------------------------------------------------
function parsearCsvLiquidacion(buffer) {
  const texto = buffer.toString("utf8").replace(/^﻿/, "");
  const lineas = texto.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  const items = [];
  const erroresParseo = [];
  for (let i = 0; i < lineas.length; i++) {
    const linea = lineas[i];
    const separador = linea.includes(";") ? ";" : linea.includes("\t") ? "\t" : ",";
    const celdas = linea.split(separador).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
    const id = normalizarIdPositivo(celdas[0]);
    if (id === null) {
      // probablemente la fila de encabezados
      if (i === 0) continue;
      erroresParseo.push({ linea: i + 1, contenido: linea, motivo: "El ID no es un número válido" });
      continue;
    }
    // la fecha puede venir en una celda ("07/07/2026 14:30") o en dos separadas (fecha ; hora)
    let fecha = null;
    if (celdas.length >= 3 && celdas[1] && celdas[2] && !celdas[1].includes(":") && /^\d{1,2}:\d{2}/.test(celdas[2])) {
      fecha = parsearFechaFlexible(`${celdas[1]} ${celdas[2]}`);
    }
    if (!fecha && celdas[1]) fecha = parsearFechaFlexible(celdas[1]);
    if (!fecha) {
      for (let j = 2; j < celdas.length && !fecha; j++) fecha = parsearFechaFlexible(celdas[j]);
    }
    if (!fecha) {
      erroresParseo.push({ linea: i + 1, contenido: linea, motivo: "No se pudo interpretar la fecha/hora de acreditación" });
      continue;
    }
    items.push({ id, fecha_pago: fecha });
  }
  return { items, errores: erroresParseo };
}

// POST /coseguro/liquidacion/analizar — vista previa del CSV (sin aplicar cambios)
router.post("/coseguro/liquidacion/analizar", verifyToken, manejarUploadCsv, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["auditor", "admin"].includes(cabecera.rol)) return res.status(401).json("No autorizado");
    const file = (req.files || [])[0];
    if (!file) return res.status(400).json("Subí el archivo CSV con los IDs acreditados");

    const { items, errores } = parsearCsvLiquidacion(file.buffer);
    if (items.length === 0) {
      return res.status(400).json("El archivo no contiene filas válidas (se espera: ID; fecha y hora de acreditación)");
    }

    const db = mysqlConnection.promise();
    const ids = items.map((i) => i.id);
    const [rows] = await db.query(
      `SELECT s.id, s.estado_id, e.nombre AS estado, s.importe_autorizado, s.importe, s.importe_otra_cobertura,
              CONCAT(u.apellido, ', ', u.nombre) AS afiliado
       FROM coseguro_solicitud s
       INNER JOIN usuario u ON u.id = s.usuario_id
       INNER JOIN coseguro_estado e ON e.id = s.estado_id
       WHERE s.id IN (${ids.map(() => "?").join(",")}) AND s.eliminado = 0`,
      ids
    );
    const porId = new Map(rows.map((r) => [r.id, r]));

    const preview = items.map((item) => {
      const solicitud = porId.get(item.id);
      let situacion = "OK";
      let detalle = "";
      if (!solicitud) {
        situacion = "NO_ENCONTRADA";
        detalle = "No existe una solicitud con ese ID";
      } else if (![ESTADO.EXPORTADO, ESTADO.PENDIENTE_ACREDITACION].includes(solicitud.estado_id)) {
        situacion = "ESTADO_INVALIDO";
        detalle = `Estado actual: ${solicitud.estado}`;
      }
      return {
        id: item.id,
        fecha_pago: item.fecha_pago,
        situacion,
        detalle,
        afiliado: solicitud?.afiliado || null,
        estado_actual: solicitud?.estado || null,
        importe: solicitud ? solicitud.importe_autorizado ?? importeNeto(solicitud) : null,
      };
    });

    res.status(200).json({
      preview,
      errores_archivo: errores,
      total: items.length,
      aplicables: preview.filter((p) => p.situacion === "OK").length,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al analizar el archivo de liquidación");
  }
});

// POST /coseguro/liquidacion/confirmar — aplica: estado Liquidado + fecha de pago
router.post("/coseguro/liquidacion/confirmar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = getCabecera(req);
    if (!["auditor", "admin"].includes(cabecera.rol)) return res.status(401).json("No autorizado");
    if (!Array.isArray(req.body.items) || req.body.items.length === 0) {
      return res.status(400).json("No hay solicitudes válidas para liquidar");
    }
    const items = req.body.items.map((item) => ({
      id: normalizarIdPositivo(item?.id),
      fecha_pago: parsearFechaFlexible(item?.fecha_pago),
    }));
    if (items.some((item) => item.id === null || !item.fecha_pago)) {
      return res.status(400).json("La liquidación contiene IDs o fechas inválidos");
    }
    if (new Set(items.map((item) => item.id)).size !== items.length) {
      return res.status(400).json("La liquidación contiene solicitudes repetidas");
    }

    const db = mysqlConnection.promise();
    connection = await db.getConnection();
    await connection.beginTransaction();

    const ids = items.map((i) => i.id);
    const [rows] = await connection.query(
      `SELECT id, usuario_id, estado_id FROM coseguro_solicitud
       WHERE id IN (${ids.map(() => "?").join(",")}) AND eliminado = 0 AND estado_id IN (?, ?) FOR UPDATE`,
      [...ids, ESTADO.EXPORTADO, ESTADO.PENDIENTE_ACREDITACION]
    );
    const porId = new Map(rows.map((r) => [r.id, r]));
    let aplicadas = 0;
    for (const item of items) {
      const solicitud = porId.get(item.id);
      if (!solicitud) continue;
      await connection.query(
        "UPDATE coseguro_solicitud SET estado_id = ?, fecha_pago = ? WHERE id = ?",
        [ESTADO.LIQUIDADO, item.fecha_pago, item.id]
      );
      await registrarHistorial(connection, {
        solicitud_id: item.id,
        usuario_id: cabecera.id,
        usuario_rol: cabecera.rol,
        tipo_operacion: "LIQUIDACION",
        estado_anterior_id: solicitud.estado_id,
        estado_nuevo_id: ESTADO.LIQUIDADO,
        observacion: `Acreditación bancaria confirmada el ${moment(item.fecha_pago).format("DD/MM/YYYY HH:mm")}`,
      });
      await insertarNotificacion(connection, solicitud.usuario_id, "COSEGURO_ESTADO",
        `Tu reintegro C-${item.id} fue liquidado`,
        `El pago ya fue acreditado en tu cuenta el ${moment(item.fecha_pago).format("DD/MM/YYYY HH:mm")}.`,
        { solicitud_id: item.id, estado_id: ESTADO.LIQUIDADO, estado_nombre: "Liquidado" });
      aplicadas += 1;
    }
    if (aplicadas === 0) {
      await connection.rollback();
      return res.status(400).json("Ninguna solicitud estaba en un estado válido para liquidar");
    }

    await connection.commit();
    res.status(200).json({ success: true, message: `${aplicadas} solicitudes liquidadas correctamente`, aplicadas });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    res.status(500).json("Error al confirmar la liquidación");
  } finally {
    if (connection) connection.release();
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/estadisticas — dashboard (admin, admin-central, departamental)
// Los mismos filtros que la bandeja de Solicitudes (estado, departamentales, tipo o
// C.I.C., concepto, fechas, importe, rubro, sin clasificar, duplicados) y además
// varias imputaciones y varios afiliados. El rubro y «sin clasificar» se agregan en
// la ruta (condicionesClasificacion consulta la base).
// ---------------------------------------------------------------------------
function filtrosEstadisticas(cabecera, query) {
  const condiciones = ["s.eliminado = 0"];
  const params = [];
  const departamentalFiltroIds = normalizarDepartamentalesFiltro(query);
  const cicFiltro = normalizarCicFiltro(query.cic_codigo);
  const imputacionesFiltro = normalizarImputacionesFiltro(query.cic_codigos);
  const estadosFiltro = normalizarEstadosFiltro(query.estado_id);
  const tipoReintegroFiltroId = normalizarIdOpcional(query.tipo_reintegro_id, "Tipo de reintegro");
  const conceptoFiltroId = normalizarIdOpcional(query.concepto_id, "Concepto");
  const usuarioFiltroIds = normalizarUsuariosFiltro(query);
  const fechaDesde = normalizarFechaFiltro(query.fecha_desde, "Fecha desde");
  const fechaHasta = normalizarFechaFiltro(query.fecha_hasta, "Fecha hasta");
  const solicitudDesde = normalizarFechaFiltro(query.fecha_solicitud_desde, "Fecha de solicitud desde");
  const solicitudHasta = normalizarFechaFiltro(query.fecha_solicitud_hasta, "Fecha de solicitud hasta");
  const importeMin = normalizarImporteFiltro(query.importe_min, "Importe mínimo");
  const importeMax = normalizarImporteFiltro(query.importe_max, "Importe máximo");
  const conDuplicados = normalizarBooleanoOpcional(query.con_duplicados, "Filtro de duplicados");
  validarRangoFiltros(fechaDesde, fechaHasta, "fechas de comprobante");
  validarRangoFiltros(solicitudDesde, solicitudHasta, "fechas de solicitud");
  validarRangoFiltros(importeMin, importeMax, "importes");

  if (cabecera.rol === "auditor") {
    // El auditor solo ve trámites desde "Aprobado por servicios sociales"
    condiciones.push(`s.estado_id IN (${ESTADOS_VISIBLES_AUDITOR.map(() => "?").join(",")})`);
    params.push(...ESTADOS_VISIBLES_AUDITOR);
  }
  if (cabecera.rol === "departamental") {
    condiciones.push("s.departamental_id = ?");
    params.push(cabecera.departamental_id);
  } else if (departamentalFiltroIds) {
    condiciones.push(`s.departamental_id IN (${departamentalFiltroIds.map(() => "?").join(",")})`);
    params.push(...departamentalFiltroIds);
  }
  if (fechaDesde) {
    condiciones.push("s.fecha_comprobante >= ?");
    params.push(fechaDesde);
  }
  if (fechaHasta) {
    condiciones.push("s.fecha_comprobante <= ?");
    params.push(fechaHasta);
  }
  if (cicFiltro) { condiciones.push("s.cic_codigo = ?"); params.push(cicFiltro); }
  if (tipoReintegroFiltroId) {
    condiciones.push("s.tipo_reintegro_id = ?");
    params.push(tipoReintegroFiltroId);
  }
  if (conceptoFiltroId) {
    condiciones.push("EXISTS (SELECT 1 FROM coseguro_solicitud_concepto scf WHERE scf.solicitud_id = s.id AND scf.concepto_id = ?)");
    params.push(conceptoFiltroId);
  }
  if (usuarioFiltroIds) {
    condiciones.push(`s.usuario_id IN (${usuarioFiltroIds.map(() => "?").join(",")})`);
    params.push(...usuarioFiltroIds);
  }
  if (importeMin !== null) {
    condiciones.push(`${SQL_IMPORTE_REINTEGRO} >= ?`);
    params.push(importeMin);
  }
  if (importeMax !== null) {
    condiciones.push(`${SQL_IMPORTE_REINTEGRO} <= ?`);
    params.push(importeMax);
  }
  if (estadosFiltro) {
    condiciones.push(`s.estado_id IN (${estadosFiltro.map(() => "?").join(",")})`);
    params.push(...estadosFiltro);
  }
  if (imputacionesFiltro) {
    const imputaciones = condicionImputaciones(imputacionesFiltro);
    condiciones.push(imputaciones.sql);
    params.push(...imputaciones.params);
  }
  if (solicitudDesde) {
    condiciones.push("DATE(s.fecha_creacion) >= ?");
    params.push(solicitudDesde);
  }
  if (solicitudHasta) {
    condiciones.push("DATE(s.fecha_creacion) <= ?");
    params.push(solicitudHasta);
  }
  if (conDuplicados) condiciones.push(`${SQL_POSIBLES_DUPLICADOS} > 0`);
  return { where: condiciones.join(" AND "), params, usuarioFiltroIds };
}

router.get("/coseguro/estadisticas", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if ((!ROLES_GESTION.includes(cabecera.rol) && cabecera.rol !== "auditor") || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();
    const filtros = filtrosEstadisticas(cabecera, req.query);
    const clasificacion = await condicionesClasificacion(db, req.query);
    const where = [filtros.where, ...clasificacion.condiciones].join(" AND ");
    const params = [...filtros.params, ...clasificacion.params];
    const usuarioFiltroIds = filtros.usuarioFiltroIds;

    const [totales] = await db.query(
      `SELECT COUNT(*) AS cantidad, COUNT(DISTINCT s.usuario_id) AS afiliados,
              COALESCE(SUM(s.importe), 0) AS importe_comprobantes,
              COALESCE(SUM(s.importe_otra_cobertura), 0) AS importe_otra_cobertura,
              COALESCE(SUM(${SQL_IMPORTE_NETO}), 0) AS importe_solicitado,
              COALESCE(SUM(${SQL_IMPORTE_AUTORIZADO}), 0) AS importe_autorizado,
              COALESCE(SUM(CASE WHEN s.estado_id = ${ESTADO.LIQUIDADO} THEN ${SQL_IMPORTE_REINTEGRO} ELSE 0 END), 0) AS importe_liquidado,
              COALESCE(SUM(s.cantidad_sesiones), 0) AS sesiones
       FROM coseguro_solicitud s WHERE ${where}`,
      params
    );
    const [porEstado] = await db.query(
      `SELECT e.id, e.nombre, e.color, e.color_texto, COUNT(s.id) AS cantidad,
              COALESCE(SUM(${SQL_IMPORTE_REINTEGRO}), 0) AS importe
       FROM coseguro_estado e
       LEFT JOIN coseguro_solicitud s ON s.estado_id = e.id AND ${where}
       GROUP BY e.id, e.nombre, e.color, e.color_texto, e.orden
       ORDER BY e.orden`,
      params
    );
    const [porTipo] = await db.query(
      `SELECT t.nombre, COUNT(*) AS cantidad, COALESCE(SUM(${SQL_IMPORTE_NETO}), 0) AS importe,
              COALESCE(SUM(${SQL_IMPORTE_AUTORIZADO}), 0) AS importe_autorizado
       FROM coseguro_solicitud s INNER JOIN coseguro_tipo_reintegro t ON t.id = s.tipo_reintegro_id
       WHERE ${where} GROUP BY t.id, t.nombre ORDER BY cantidad DESC`,
      params
    );
    const [porConcepto] = await db.query(
      `SELECT c.nombre, COUNT(*) AS cantidad, COALESCE(SUM(${SQL_IMPORTE_NETO}), 0) AS importe,
              COALESCE(SUM(${SQL_IMPORTE_AUTORIZADO}), 0) AS importe_autorizado,
              COALESCE(SUM(s.cantidad_sesiones), 0) AS sesiones
       FROM coseguro_solicitud s INNER JOIN coseguro_solicitud_concepto sc ON sc.solicitud_id = s.id
       INNER JOIN coseguro_concepto c ON c.id = sc.concepto_id
       WHERE ${where} GROUP BY c.id, c.nombre ORDER BY cantidad DESC`,
      params
    );
    const [porImputacion] = await db.query(
      `SELECT COALESCE(s.cic_codigo, i.codigo, '(sin imputar)') AS codigo, COALESCE(i.descripcion, 'Sin imputación asignada') AS descripcion,
              COALESCE(d.descripcion, '') AS detalle,
              COUNT(*) AS cantidad, COALESCE(SUM(${SQL_IMPORTE_REINTEGRO}), 0) AS importe
       FROM coseguro_solicitud s
       LEFT JOIN coseguro_imputacion i ON i.id = s.imputacion_id
       LEFT JOIN coseguro_imputacion d ON d.id = s.imputacion_detalle_id
       WHERE ${where}
       GROUP BY s.cic_codigo, i.id, i.codigo, i.descripcion, d.id, d.descripcion
       ORDER BY importe DESC`,
      params
    );
    const [evolucion] = await db.query(
      `SELECT DATE_FORMAT(s.fecha_comprobante, '%Y-%m') AS mes, COUNT(*) AS cantidad,
              COALESCE(SUM(${SQL_IMPORTE_NETO}), 0) AS importe_solicitado,
              COALESCE(SUM(${SQL_IMPORTE_AUTORIZADO}), 0) AS importe_autorizado
       FROM coseguro_solicitud s WHERE ${where}
       GROUP BY mes ORDER BY mes DESC LIMIT 12`,
      params
    );
    const [porDepartamental] = await db.query(
      `SELECT COALESCE(d.nombre, 'Sin departamental') AS nombre, COUNT(*) AS cantidad,
              COALESCE(SUM(${SQL_IMPORTE_REINTEGRO}), 0) AS importe
       FROM coseguro_solicitud s LEFT JOIN departamental d ON d.id = s.departamental_id
       WHERE ${where} GROUP BY d.id, d.nombre ORDER BY cantidad DESC`,
      params
    );
    const [topAfiliados] = await db.query(
      `SELECT CONCAT(u.apellido, ', ', u.nombre) AS afiliado, u.id AS usuario_id, u.documento,
              COUNT(*) AS cantidad, COALESCE(SUM(${SQL_IMPORTE_REINTEGRO}), 0) AS importe,
              COALESCE(SUM(s.cantidad_sesiones), 0) AS sesiones
       FROM coseguro_solicitud s INNER JOIN usuario u ON u.id = s.usuario_id
       WHERE ${where} GROUP BY u.id, u.apellido, u.nombre, u.documento
       ORDER BY cantidad DESC LIMIT 10`,
      params
    );

    // Consumo mensual por concepto de los afiliados elegidos (ej: sesiones de psicología),
    // una fila por afiliado, mes y concepto
    let consumosAfiliado = null;
    if (usuarioFiltroIds) {
      const [consumos] = await db.query(
        `SELECT s.usuario_id, CONCAT(u.apellido, ', ', u.nombre) AS afiliado,
                DATE_FORMAT(s.fecha_comprobante, '%Y-%m') AS mes, c.nombre AS concepto,
                COUNT(*) AS solicitudes, COALESCE(SUM(COALESCE(s.cantidad_sesiones, 1)), 0) AS prestaciones,
                COALESCE(SUM(${SQL_IMPORTE_REINTEGRO}), 0) AS importe
         FROM coseguro_solicitud s
         INNER JOIN usuario u ON u.id = s.usuario_id
         LEFT JOIN coseguro_solicitud_concepto sc ON sc.solicitud_id = s.id
         LEFT JOIN coseguro_concepto c ON c.id = sc.concepto_id
         WHERE ${where}
         GROUP BY s.usuario_id, u.apellido, u.nombre, mes, c.id, c.nombre
         ORDER BY mes DESC, afiliado, prestaciones DESC`,
        params
      );
      consumosAfiliado = consumos;
    }

    res.status(200).json({
      totales: totales[0],
      por_estado: porEstado,
      por_tipo: porTipo,
      por_concepto: porConcepto,
      por_imputacion: porImputacion,
      evolucion_mensual: evolucion.reverse(),
      por_departamental: porDepartamental,
      top_afiliados: topAfiliados,
      consumos_afiliado: consumosAfiliado,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al obtener las estadísticas");
  }
});

// ---------------------------------------------------------------------------
// Constatación de comprobantes contra ARCA (WSCDC)
// ---------------------------------------------------------------------------
// GET /coseguro/arca/estado — informa si la integración está configurada
router.get("/coseguro/arca/estado", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_GESTION.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const config = arca.configuracion();
    res.status(200).json({
      configurado: config.configurado,
      entorno: config.entorno,
      tipos_comprobante: arca.TIPOS_COMPROBANTE_ARCA,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al consultar el estado de ARCA");
  }
});

// El error de constatarComprobante puede venir de arca.js (en español) o de fetch,
// fs y node-forge (en inglés: "fetch failed", "ENOENT…", "Invalid PEM…"). Al diálogo
// solo llega un motivo legible; el detalle técnico queda en el log.
function motivoErrorArca(error) {
  const mensaje = String(error?.message || "");
  if (error?.faultWsaa) return `rechazó el acceso del sistema (${error.faultWsaa})`;
  if (/^ARCA no está configurado/.test(mensaje)) return "la integración con ARCA no está configurada";
  if (/^Los datos del comprobante para ARCA/.test(mensaje)) return "los datos del comprobante no son válidos para consultar ARCA";
  // Un fault del WSCDC es un problema del servicio o de la autorización, no de los
  // datos (esos vuelven en <Errors> dentro de una respuesta normal). ARCA suele
  // mandarlo en español: se muestra tal cual salvo el genérico en inglés de .NET.
  if (/^WSCDC: /.test(mensaje)) {
    const fault = mensaje.slice("WSCDC: ".length).trim();
    if (fault && !/server was unable|unexpected|exception/i.test(fault)) return `el servicio respondió «${fault}»`;
    return "el servicio devolvió un error. Probá de nuevo más tarde";
  }
  if (/^(WSAA|WSCDC) devolvió HTTP 5\d\d/.test(mensaje)) return "el servicio no está respondiendo. Probá de nuevo más tarde";
  if (/^(WSAA|WSCDC) devolvió HTTP /.test(mensaje)) return `el servicio rechazó la consulta (${mensaje.replace(/^(WSAA|WSCDC) devolvió /, "")})`;
  if (/^WSAA no devolvió token/.test(mensaje)) return "no se obtuvo la autorización de acceso. Probá de nuevo más tarde";
  if (["ENOENT", "EACCES", "EISDIR"].includes(error?.code)) return "el servidor no pudo leer el certificado de ARCA";
  if (/PEM|ASN\.1|private key|certificate/i.test(mensaje)) return "el certificado de ARCA configurado en el servidor no es válido";
  return "el servicio no respondió (probá de nuevo más tarde)";
}

// POST /coseguro/solicitudes/:id/constatar-arca — valida la factura contra ARCA
// body: { cbte_tipo (código ARCA, ej 11 = Factura C), cod_autorizacion (CAE/CAI) }
router.post("/coseguro/solicitudes/:id/constatar-arca", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_GESTION.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const solicitudId = normalizarIdPositivo(req.params.id);
    if (!solicitudId) return res.status(400).json("ID inválido");

    const db = mysqlConnection.promise();
    const [rows] = await db.query("SELECT * FROM coseguro_solicitud WHERE id = ? AND eliminado = 0", [solicitudId]);
    if (rows.length === 0) return res.status(404).json("Solicitud no encontrada");
    const solicitud = rows[0];
    if (!puedeVerSolicitud(cabecera, solicitud)) return res.status(401).json("No autorizado");

    const cbteTipo = normalizarEnteroSeguro(req.body.cbte_tipo, { minimo: 1, maximo: 999 });
    const codAutorizacion = String(req.body.cod_autorizacion || "").replace(/\D/g, "");
    if (cbteTipo === null || !arca.TIPOS_COMPROBANTE_ARCA.some((tipo) => tipo.codigo === cbteTipo)) {
      return res.status(400).json("Indicá un tipo de comprobante ARCA válido");
    }
    if (codAutorizacion.length !== 14) return res.status(400).json("El CAE/CAI debe tener 14 dígitos");
    if (!solicitud.emisor_cuit) return res.status(400).json("La solicitud no tiene CUIT del emisor: no se puede constatar");
    if (!solicitud.comprobante_pto_venta) return res.status(400).json("La solicitud no tiene punto de venta: no se puede constatar");

    const config = arca.configuracion();
    if (!config.configurado) {
      return res.status(503).json("La integración con ARCA no está configurada (ver BD/COSEGURO_SETUP_IA_AFIP.md)");
    }

    let resultado;
    try {
      resultado = await arca.constatarComprobante({
        cuit_emisor: solicitud.emisor_cuit,
        pto_venta: solicitud.comprobante_pto_venta,
        numero: solicitud.comprobante_numero,
        fecha: moment(solicitud.fecha_comprobante).format("YYYY-MM-DD"),
        importe: solicitud.importe,
        cod_autorizacion: codAutorizacion,
        cbte_tipo: cbteTipo,
      });
    } catch (error) {
      console.log("Error WSAA/WSCDC:", error.message);
      // Errores típicos: servicio no autorizado en ARCA, certificado vencido, ARCA caído
      return res.status(502).json(`No se pudo consultar ARCA: ${motivoErrorArca(error)}`);
    }

    // Guardar el resultado en la verificación de la solicitud + historial
    const verificacion = parseJsonSeguro(solicitud.verificacion) || {};
    verificacion.arca = {
      resultado: resultado.resultado,
      aprobado: resultado.aprobado,
      observaciones: resultado.observaciones,
      errores: resultado.errores,
      cbte_tipo: cbteTipo,
      cod_autorizacion: codAutorizacion,
      fecha_consulta: moment().format("YYYY-MM-DD HH:mm:ss"),
      consultado_por: cabecera.id,
      origen: "manual",
      entorno: resultado.entorno,
    };
    await db.query("UPDATE coseguro_solicitud SET verificacion = ? WHERE id = ?", [JSON.stringify(verificacion), solicitudId]);
    await registrarHistorial(db, {
      solicitud_id: solicitudId,
      usuario_id: cabecera.id,
      usuario_rol: cabecera.rol,
      tipo_operacion: "UPDATE",
      campo_modificado: "Constatación ARCA",
      valor_nuevo: resultado.aprobado
        ? "APROBADO: el comprobante existe en ARCA"
        : `RECHAZADO: ${(resultado.observaciones || []).map((o) => o.mensaje).join("; ") || "sin detalle"}`,
    });

    res.status(200).json(verificacion.arca);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al constatar el comprobante");
  }
});

// GET /coseguro/estadisticas/export — Excel y CSV de consulta, sin transiciones de estado
router.get("/coseguro/estadisticas/export", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if ((!ROLES_GESTION.includes(cabecera.rol) && cabecera.rol !== "auditor") || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();

    const filtros = {
      ...req.query,
      estado_id: valorOpcionalInformado(req.query.estado_id)
        ? req.query.estado_id
        : cabecera.rol === "auditor" ? ESTADOS_VISIBLES_AUDITOR : Object.values(ESTADO),
    };
    const rows = await consultarSolicitudesParaExportar(db, cabecera, filtros);
    res.set("Cache-Control", "private, no-store");
    if (req.query.formato === "xlsx") {
      const { escribirExcelCoseguro } = require("../services/coseguro-excel");
      res.attachment(`reintegros_${moment().format("YYYYMMDD_HHmm")}.xlsx`);
      await escribirExcelCoseguro(res, rows, ESTADOS_CON_AUTORIZACION, ESTADO.LIQUIDADO);
      return;
    }
    const csv = generarCsvSolicitudes(rows, { incluirCobertura: true });
    res.status(200).json({ csv, total: rows.length, nombre_archivo: `reintegros_${moment().format("YYYYMMDD_HHmm")}.csv` });
  } catch (error) {
    registrarErrorRuta(error);
    if (res.headersSent) return res.destroy();
    res.removeHeader("Content-Disposition");
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al exportar las estadísticas");
  }
});

// ===========================================================================
// SUBSIDIOS DE ALOJAMIENTO POR SALUD (cruce Turismo ↔ Servicios Sociales)
//
// Cuando un afiliado viaja por un tratamiento médico marca su reserva de
// turismo como "por salud" y adjunta certificados médicos. Turismo procesa la
// reserva física con su flujo normal; acá Servicios Sociales valida el
// subsidio del 100% en dos pasos (departamental → admin-central) y asume el
// costo operativo de la estadía (reserva_salud.precio_cubierto).
// La separación de áreas aplica igual que en los reintegros: solo staff con
// área coseguro puede tocar estos endpoints.
// ===========================================================================
// Códigos del estado (reserva_salud.estado). Los nombres que ve la gente viven
// en el frontend (coseguro.model.ts › SUBSIDIO_SALUD_ESTADOS), fuente única de
// todo el sistema: el backend sólo maneja los códigos.
const SUBSIDIO_ESTADO = {
  PENDIENTE: "PENDIENTE",
  APROBADA_DEPARTAMENTAL: "APROBADA_DEPARTAMENTAL",
  APROBADA: "APROBADA",
  RECHAZADA: "RECHAZADA",
};

function transicionesSubsidioSalud(cabecera, estado) {
  if (!tieneAreaCoseguro(cabecera)) return [];
  const porRol = {
    departamental: {
      [SUBSIDIO_ESTADO.PENDIENTE]: [SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL, SUBSIDIO_ESTADO.RECHAZADA],
    },
    "admin-central": {
      [SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL]: [SUBSIDIO_ESTADO.APROBADA, SUBSIDIO_ESTADO.RECHAZADA],
    },
    admin: {
      [SUBSIDIO_ESTADO.PENDIENTE]: [SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL, SUBSIDIO_ESTADO.RECHAZADA],
      [SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL]: [SUBSIDIO_ESTADO.APROBADA, SUBSIDIO_ESTADO.RECHAZADA],
    },
  };
  return (porRol[cabecera.rol] || {})[estado] || [];
}

function puedeVerSubsidio(cabecera, subsidio) {
  if (cabecera.rol === "afiliado") {
    return tieneAreaCoseguro(cabecera) && idsPositivosIguales(subsidio.usuario_id, cabecera.id);
  }
  if (!ROLES_STAFF.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return false;
  if (cabecera.rol === "departamental") return idsPositivosIguales(subsidio.afiliado_departamental_id, cabecera.departamental_id);
  return true;
}

async function notificarStaffCoseguroPorRol(connection, rolNombre, tipo, titulo, mensaje, payload) {
  const [usuarios] = await connection.query(
    `SELECT u.id FROM usuario u INNER JOIN rol r ON r.id = u.rol_id
     WHERE r.nombre = ? AND u.habilitado = 'Y' AND u.area_coseguro = 1`,
    [rolNombre]
  );
  for (const u of usuarios) await insertarNotificacion(connection, u.id, tipo, titulo, mensaje, payload);
}

const SQL_SUBSIDIO_BASE = `
  SELECT rs.*, r.modalidad, r.fecha_inicio, r.fecha_fin, r.precio_total, r.estado_reserva_id,
         er.nombre AS estado_reserva,
         COALESCE(sv.nombre, ch.nombre) AS alojamiento,
         CASE WHEN r.convenio_hotel_id IS NOT NULL THEN 'CONVENIO' ELSE 'PROPIO' END AS tipo_alojamiento,
         u.nombre AS afiliado_nombre, u.apellido AS afiliado_apellido, u.documento AS afiliado_documento,
         u.departamental_id AS afiliado_departamental_id, d.nombre AS departamental_nombre,
         aprdep.nombre AS aprobo_departamental_nombre, aprdep.apellido AS aprobo_departamental_apellido,
         resol.nombre AS resolvio_nombre, resol.apellido AS resolvio_apellido,
         imp.codigo AS imputacion_codigo, imp.descripcion AS imputacion_descripcion,
         (SELECT COUNT(*) FROM reserva_salud_archivo a WHERE a.reserva_salud_id = rs.id) AS certificados
  FROM reserva_salud rs
  INNER JOIN reserva r ON r.id = rs.reserva_id
  LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
  LEFT JOIN servicio sv ON sv.id = r.servicio_id
  LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
  INNER JOIN usuario u ON u.id = rs.usuario_id
  LEFT JOIN departamental d ON d.id = u.departamental_id
  LEFT JOIN usuario aprdep ON aprdep.id = rs.aprobado_departamental_usuario_id
  LEFT JOIN usuario resol ON resol.id = rs.resuelto_usuario_id
  LEFT JOIN coseguro_imputacion imp ON imp.id = rs.imputacion_id`;

function mapearSubsidio(cabecera, row) {
  return { ...row, transiciones: transicionesSubsidioSalud(cabecera, row.estado) };
}

// ---------------------------------------------------------------------------
// GET /coseguro/subsidios-salud — bandeja de validación (staff con área coseguro)
// ---------------------------------------------------------------------------
router.get("/coseguro/subsidios-salud", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!ROLES_STAFF.includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) return res.status(401).json("No autorizado");
    const db = mysqlConnection.promise();

    const condiciones = ["1=1"];
    const params = [];
    if (cabecera.rol === "departamental") {
      condiciones.push("u.departamental_id = ?");
      params.push(cabecera.departamental_id);
    }
    if (valorOpcionalInformado(req.query.estado)) {
      const estados = typeof req.query.estado === "string"
        ? [...new Set(req.query.estado.split(",").map((estado) => estado.trim()))]
        : null;
      if (!estados || estados.length === 0 || estados.some((estado) => !SUBSIDIO_ESTADO[estado])) {
        return res.status(400).json("Filtro de estados inválido");
      }
      condiciones.push(`rs.estado IN (${estados.map(() => "?").join(",")})`);
      params.push(...estados);
    }
    const search = normalizarTexto(req.query.search);
    if (search && search.length > 200) return res.status(400).json("La búsqueda es demasiado larga");
    const codigo = search ? leerCodigoBuscado(search, "T") : null;
    if (codigo) {
      // "T-120" es el código del expediente (id de la reserva): trae ese y nada más
      condiciones.push("rs.reserva_id = ?");
      params.push(codigo.id);
    } else if (search) {
      // Sin el estado: el buscador comparaba códigos internos que nadie ve (para eso
      // están los botones de estado). El DNI se muestra con puntos ("40.759.125"):
      // escrito así, se busca sin ellos.
      const like = `%${search}%`;
      const likeDocumento = /^\d{1,3}(\.\d{3})+$/.test(search) ? `%${search.replace(/\./g, "")}%` : like;
      condiciones.push(`(CAST(rs.reserva_id AS CHAR) LIKE ? OR u.nombre LIKE ? OR u.apellido LIKE ?
        OR CONCAT(u.apellido, ', ', u.nombre) LIKE ? OR CAST(u.documento AS CHAR) LIKE ?
        OR COALESCE(sv.nombre, ch.nombre) LIKE ? OR d.nombre LIKE ?
        OR DATE_FORMAT(r.fecha_inicio, '%d/%m/%Y') LIKE ? OR DATE_FORMAT(r.fecha_fin, '%d/%m/%Y') LIKE ?
        OR CAST(r.precio_total AS CHAR) LIKE ? OR rs.motivo LIKE ? OR rs.centro_medico LIKE ?)`);
      params.push(like, like, like, like, likeDocumento, ...Array(7).fill(like));
    }

    const [rows] = await db.query(
      `${SQL_SUBSIDIO_BASE}
       WHERE ${condiciones.join(" AND ")}
       ORDER BY FIELD(rs.estado, 'PENDIENTE', 'APROBADA_DEPARTAMENTAL', 'APROBADA', 'RECHAZADA'), rs.fecha_creacion DESC`,
      params
    );

    const [conteos] = await db.query(
      `SELECT rs.estado, COUNT(*) AS cantidad
       FROM reserva_salud rs INNER JOIN usuario u ON u.id = rs.usuario_id
       ${cabecera.rol === "departamental" ? "WHERE u.departamental_id = ?" : ""}
       GROUP BY rs.estado`,
      cabecera.rol === "departamental" ? [cabecera.departamental_id] : []
    );

    res.status(200).json({
      results: rows.map((row) => mapearSubsidio(cabecera, row)),
      conteos: Object.fromEntries(conteos.map((c) => [c.estado, Number(c.cantidad)])),
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los subsidios por salud");
  }
});

// ---------------------------------------------------------------------------
// GET /coseguro/subsidios-salud/:id — detalle (staff con área coseguro o afiliado dueño)
// ---------------------------------------------------------------------------
router.get("/coseguro/subsidios-salud/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_STAFF].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
      return res.status(401).json("No autorizado");
    }
    const subsidioId = normalizarIdPositivo(req.params.id);
    if (!subsidioId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    const [rows] = await db.query(`${SQL_SUBSIDIO_BASE} WHERE rs.id = ?`, [subsidioId]);
    if (rows.length === 0) return res.status(404).json("Subsidio no encontrado");
    const subsidio = rows[0];
    if (!puedeVerSubsidio(cabecera, subsidio)) return res.status(401).json("No autorizado");

    const [archivos] = await db.query(
      "SELECT id, archivo, nombre_original, mime, tamanio, fecha_creacion FROM reserva_salud_archivo WHERE reserva_salud_id = ? ORDER BY id",
      [subsidioId]
    );
    const archivosFirmados = await Promise.all(
      archivos.map(async (a) => ({ ...a, url: await getSignedFileUrlFromS3(a.archivo).catch(() => null) }))
    );

    res.status(200).json({ ...mapearSubsidio(cabecera, subsidio), archivos: archivosFirmados });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el subsidio por salud");
  }
});

// ---------------------------------------------------------------------------
// POST /coseguro/subsidios-salud/:id/archivos — carga de certificados médicos
// (afiliado dueño mientras no esté resuelto, o staff de gestión con área coseguro)
// ---------------------------------------------------------------------------
router.post("/coseguro/subsidios-salud/:id/archivos", verifyToken, manejarUploadCoseguro, async (req, res) => {
  try {
    const cabecera = getCabecera(req);
    if (!["afiliado", ...ROLES_GESTION].includes(cabecera.rol) || !tieneAreaCoseguro(cabecera)) {
      return res.status(401).json("No autorizado");
    }
    const subsidioId = normalizarIdPositivo(req.params.id);
    if (!subsidioId) return res.status(400).json("ID inválido");
    const db = mysqlConnection.promise();

    const [rows] = await db.query(`${SQL_SUBSIDIO_BASE} WHERE rs.id = ?`, [subsidioId]);
    if (rows.length === 0) return res.status(404).json("Subsidio no encontrado");
    const subsidio = rows[0];

    const esDuenio = cabecera.rol === "afiliado" && puedeVerSubsidio(cabecera, subsidio);
    const esGestion = ROLES_GESTION.includes(cabecera.rol) && tieneAreaCoseguro(cabecera) && puedeVerSubsidio(cabecera, subsidio);
    if (!esDuenio && !esGestion) return res.status(401).json("No autorizado");
    if ([SUBSIDIO_ESTADO.APROBADA, SUBSIDIO_ESTADO.RECHAZADA].includes(subsidio.estado) && !esGestion) {
      return res.status(400).json("El subsidio ya fue resuelto: no se pueden agregar certificados");
    }

    const files = req.files || [];
    if (files.length === 0) return res.status(400).json("Adjuntá al menos un certificado médico");

    for (const file of files) {
      const key = await subirArchivoCoseguro(file, `salud${subsidioId}_certificado`);
      await db.query(
        `INSERT INTO reserva_salud_archivo (reserva_salud_id, archivo, nombre_original, mime, tamanio, subido_por_usuario_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [subsidioId, key, file.originalname || null, file.mimetype || null, file.size || null, cabecera.id]
      );
    }
    res.status(201).json({ success: true, message: "Certificados cargados correctamente", cantidad: files.length });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al cargar los certificados médicos");
  }
});

// ---------------------------------------------------------------------------
// PUT /coseguro/subsidios-salud/:id/estado — doble validación del subsidio.
// departamental (área coseguro): PENDIENTE → APROBADA_DEPARTAMENTAL | RECHAZADA
// admin-central (área coseguro): APROBADA_DEPARTAMENTAL → APROBADA | RECHAZADA
// Al aprobar, Servicios Sociales asume el costo (precio_cubierto) y la reserva
// queda con precio_total = 0 (100% de descuento para el afiliado).
// ---------------------------------------------------------------------------
router.put("/coseguro/subsidios-salud/:id/estado", verifyToken, async (req, res) => {
  let connection;
  let transaccionIniciada = false;
  let archivoReservaActivo = false;
  try {
    const cabecera = getCabecera(req);
    const subsidioId = normalizarIdPositivo(req.params.id);
    const estadoNuevo = String(req.body.estado || "").toUpperCase();
    const observacion = normalizarTexto(req.body.observacion);
    if (!subsidioId || !SUBSIDIO_ESTADO[estadoNuevo]) return res.status(400).json("Datos inválidos");

    const db = mysqlConnection.promise();
    connection = await db.getConnection();
    await connection.beginTransaction();
    transaccionIniciada = true;
    const [subsidiosBloqueados] = await connection.query(
      "SELECT id, reserva_id FROM reserva_salud WHERE id = ? FOR UPDATE",
      [subsidioId]
    );
    if (subsidiosBloqueados.length === 0) throw crearErrorHttp("Subsidio no encontrado", 404);
    await connection.query("SELECT id FROM reserva WHERE id = ? FOR UPDATE", [subsidiosBloqueados[0].reserva_id]);
    const [rows] = await connection.query(`${SQL_SUBSIDIO_BASE} WHERE rs.id = ?`, [subsidioId]);
    if (rows.length === 0) throw crearErrorHttp("Subsidio no encontrado", 404);
    const subsidio = rows[0];
    if (!puedeVerSubsidio(cabecera, subsidio)) throw crearErrorHttp("No autorizado", 403);

    const permitidas = transicionesSubsidioSalud(cabecera, subsidio.estado);
    if (!permitidas.includes(estadoNuevo)) {
      throw crearErrorHttp("Transición no permitida para tu rol en el estado actual del subsidio", 409);
    }
    if (estadoNuevo === SUBSIDIO_ESTADO.RECHAZADA && !observacion) {
      throw crearErrorHttp("Ingresá una observación para el afiliado explicando el motivo del rechazo", 400);
    }
    if ([SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL, SUBSIDIO_ESTADO.APROBADA].includes(estadoNuevo) && Number(subsidio.certificados) === 0) {
      throw crearErrorHttp("No se puede aprobar un subsidio sin certificados médicos cargados", 400);
    }

    // Imputación contable opcional al aprobar (igual que en los reintegros)
    let imputacionId = null;
    let imputacionDetalleId = null;
    let cicCodigo = null;
    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA) {
      const imputacionInformada = valorOpcionalInformado(req.body.imputacion_id);
      const detalleInformado = valorOpcionalInformado(req.body.imputacion_detalle_id);
      imputacionId = imputacionInformada ? normalizarIdPositivo(req.body.imputacion_id) : null;
      imputacionDetalleId = detalleInformado ? normalizarIdPositivo(req.body.imputacion_detalle_id) : null;
      if (imputacionInformada && !imputacionId) throw crearErrorHttp("Imputación inválida", 400);
      if (detalleInformado && !imputacionDetalleId) throw crearErrorHttp("Detalle de imputación inválido", 400);
      if (imputacionId) {
        const [imps] = await connection.query("SELECT codigo FROM coseguro_imputacion WHERE id = ? AND tipo = 'CUENTA'", [imputacionId]);
        if (imps.length === 0) throw crearErrorHttp("Imputación inválida", 400);
        cicCodigo = imps[0].codigo;
      }
    }

    const sets = ["estado = ?", "observacion_resolucion = ?"];
    const params = [estadoNuevo, observacion];
    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL) {
      sets.push("fecha_aprobacion_departamental = NOW()", "aprobado_departamental_usuario_id = ?");
      params.push(cabecera.id);
    }
    if ([SUBSIDIO_ESTADO.APROBADA, SUBSIDIO_ESTADO.RECHAZADA].includes(estadoNuevo)) {
      sets.push("fecha_resolucion = NOW()", "resuelto_usuario_id = ?");
      params.push(cabecera.id);
    }
    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA) {
      // Foto del costo operativo que asume Servicios Sociales para pagarle al hotel
      const precioCubierto = normalizarImporte(subsidio.precio_total);
      if (precioCubierto === null) throw crearErrorHttp("La reserva tiene un precio total inválido", 409);
      sets.push("precio_cubierto = ?", "imputacion_id = ?", "imputacion_detalle_id = ?", "cic_codigo = ?");
      params.push(precioCubierto, imputacionId, imputacionDetalleId, cicCodigo);
    }
    params.push(subsidioId, subsidio.estado);
    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA) {
      await archivarVersionReservaAntesDeReemplazo(
        connection,
        subsidio.reserva_id,
        { id: cabecera.id, rol: cabecera.rol },
        "CORRECCION"
      );
      archivoReservaActivo = true;
    }
    const [actualizacionSubsidio] = await connection.query(
      `UPDATE reserva_salud SET ${sets.join(", ")} WHERE id = ? AND estado = ?`,
      params
    );
    if (actualizacionSubsidio.affectedRows !== 1) {
      throw crearErrorHttp("El subsidio cambió mientras se procesaba. Recargá e intentá nuevamente.", 409);
    }

    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA) {
      // 100% de descuento para el afiliado: la reserva queda en $0
      await connection.query("UPDATE reserva SET precio_total = 0 WHERE id = ?", [subsidio.reserva_id]);
      await connection.query(
        `INSERT INTO historial_reserva (reserva_id, tipo_operacion, campo_modificado, valor_anterior, valor_nuevo, usuario_modificador_id, observaciones)
         VALUES (?, 'UPDATE', 'Subsidio por salud (100%)', ?, '0', ?, ?)`,
        [subsidio.reserva_id, String(subsidio.precio_total ?? ""), cabecera.id,
         `Servicios Sociales aprobó el subsidio de alojamiento por salud y asume el costo operativo ($${normalizarImporte(subsidio.precio_total) || 0}).${observacion ? " " + observacion : ""}`]
      );
    } else {
      await connection.query(
        `INSERT INTO historial_reserva (reserva_id, tipo_operacion, campo_modificado, valor_anterior, valor_nuevo, usuario_modificador_id, observaciones)
         VALUES (?, 'UPDATE', 'Subsidio por salud', ?, ?, ?, ?)`,
        [subsidio.reserva_id, subsidio.estado, estadoNuevo, cabecera.id, observacion]
      );
    }

    // Notificaciones: siempre al afiliado; al aprobar la departamental, a Servicios Sociales
    const titulo = `Subsidio por salud de tu reserva T-${subsidio.reserva_id}`;
    let mensaje;
    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL) {
      mensaje = "Tu departamental validó los certificados. Falta la aprobación final de Servicios Sociales.";
    } else if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA) {
      mensaje = "Servicios Sociales aprobó el subsidio: tu alojamiento queda bonificado al 100%.";
    } else {
      mensaje = `El subsidio fue rechazado. Motivo: ${observacion}. La reserva mantiene la tarifa normal: podés continuarla o cancelarla desde Mis gestiones.`;
    }
    await insertarNotificacion(connection, subsidio.usuario_id, "RESERVA_SALUD", titulo, mensaje, {
      reserva_id: subsidio.reserva_id,
      reserva_salud_id: subsidioId,
      estado: estadoNuevo,
    });
    if (estadoNuevo === SUBSIDIO_ESTADO.APROBADA_DEPARTAMENTAL) {
      await notificarStaffCoseguroPorRol(connection, "admin-central", "RESERVA_SALUD_PARA_CONTROL",
        `Subsidio por salud de la reserva T-${subsidio.reserva_id} para aprobar`,
        `${subsidio.afiliado_apellido}, ${subsidio.afiliado_nombre}: la departamental validó los certificados médicos. Falta la aprobación final de Servicios Sociales.`,
        { reserva_id: subsidio.reserva_id, reserva_salud_id: subsidioId, estado: estadoNuevo });
    }

    if (archivoReservaActivo) {
      await cerrarGuardiaArchivoReserva(connection, subsidio.reserva_id);
      archivoReservaActivo = false;
    }
    await connection.commit();
    transaccionIniciada = false;
    res.status(200).json({ success: true, message: "Subsidio actualizado correctamente", estado: estadoNuevo });
  } catch (error) {
    if (connection && transaccionIniciada) {
      await connection.rollback();
      if (archivoReservaActivo) {
        try {
          await limpiarTokenGuardiaArchivoReserva(connection);
        } catch (_) {
          // El rollback ya revirtió el archivo y la guardia de tabla.
        }
      }
    }
    registrarErrorRuta(error);
    res.status(error.statusCode || 500).json(error.statusCode ? error.message : "Error al cambiar el estado del subsidio por salud");
  } finally {
    if (connection) connection.release();
  }
});

router.__test = Object.freeze({
  categoriasParaCatalogo,
  resumenCategoria,
  etiquetaAdjunto,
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
  adquirirBloqueoDuplicados,
  buscarDuplicadosComprobante,
  calcularReintegroEstimado,
  condicionBusquedaSolicitudes,
  consultarSolicitudesParaExportar,
  generarCsvSolicitudes,
  decodificarFirmaBase64,
  detectarMimeArchivo,
  importeACentavos,
  idsPositivosIguales,
  liberarBloqueoDuplicados,
  filtrosEstadisticas,
  normalizarBooleanoOpcional,
  normalizarCicCodigo,
  normalizarDepartamentalesFiltro,
  validarDatosSolicitud,
  validarCamposCentral,
  parsearCamposCentral,
  transicionesDisponibles,
  completarConceptosSolicitudes,
  duplicadosVisiblesAfiliado,
  mensajeDuplicadoAfiliado,
  notificarCambioEstadoAfiliado,
  normalizarEnteroSeguro,
  normalizarFecha,
  normalizarIdPositivo,
  normalizarImporte,
  normalizarListaIdsPositivos,
  parsearCsvLiquidacion,
  puedeVerSubsidio,
  puedeEliminarSolicitud,
  coberturaParaSolicitud,
  obtenerTitularReasignacion,
  registrarReasignacion,
  validarAprobacionDepartamental,
  validarSolicitudParaAprobacionDepartamental,
  tieneAreaCoseguro,
  validarContenidoArchivo,
  validarLimitesArchivos,
  manejarUploadCoseguro,
  almacenamientoCoseguro,
  verifyToken,
});

module.exports = router;
