const express = require("express");
const { recursoUnico } = require("../services/reserva-recurso-unico");
const { ocupacionesSecundarias, bloqueSuperponeReserva } = require("../services/ocupacion-recursos-predio");
const router = express.Router();

const mysqlConnection = require("../connection/connection");
const { registrarErrorRuta } = require("../services/errores");

const jwt = require("jsonwebtoken");

const bcryptjs = require("bcryptjs");

const { normalizarCredencialesSignin } = require("../security/signin-input");
const { validarPassword } = require("../security/password-policy");
const { DNI_MENSAJE, esDniValido } = require("../security/dni");
const { verificarTokenConAutorizacionActual, resolverAccesoFamiliar, ErrorSesionUsuario } = require("../security/autorizacion-sesion");
const { crearSesion } = require("../security/sesiones-persistentes");
const { ingresarPredio } = require("../security/predios-acceso");
const { datosPublicosAcceso, exigirAccesoCuenta, exigirAltaParaUsuario, ErrorRestriccionCuenta, cuerpoRestriccion } = require("../security/restricciones-cuenta");
const { datosPadron } = require("../data/padron");
const { condicionModuloNotificacion } = require("../services/notificaciones-modulos");
const { crearNotificacion, obtenerPreferenciasNotificaciones, guardarPreferenciasNotificaciones } = require("../services/notificaciones");
const { leerCodigoBuscado } = require("../services/busqueda-codigos");
const {
  construirVisibilidadServicioSql,
  construirCatalogoServicioSql,
  cumpleFiltroTipado,
  servicioVisibleParaActor,
} = require("../services/turismo-catalogo");
const { armarDestinos } = require("../services/turismo-destinos");
const { sqlNombreCategoria } = require("../data/coseguro-categorias-afiliado");
const { SQL_IMPORTE_AUTORIZADO, SQL_IMPORTE_NETO } = require("../services/coseguro-importes").sqlImportesCoseguro("cs");

const multer = require("../security/multipart");

const moment = require("moment"); // para formatear fechas
const {
  obtenerCalendarioAlternativoServicio,
  obtenerCapacidadRecursos,
  obtenerOcupacionNochesRecurso,
  obtenerSnapshotDisponibilidad,
  obtenerServicios,
  parsearParametrosBusquedaDisponibilidad,
  parsearServicioIdsCsv,
  recursoAdmitePersonas,
} = require("../services/servicios-disponibilidad");
const {
  CATALOGOS_HISTORIAL_RESERVA,
  CATALOGOS_HISTORIAL_USUARIO,
  crearEnriquecimientoHistorial,
} = require("../services/historial-legible");
const {
  aplicarDescuentoEnPuntosBase,
  calcularEdadEnFecha,
  centavosANumero,
  decimalACentavos,
  decimalAPuntosBase,
  diferenciaDiasCivil,
  fechaCivilAIndice,
  normalizarFechaCivil,
  obtenerFechaCivilArgentina,
  obtenerNochesReserva,
  redondearCentavosAPesos,
  revertirDescuentoEnPuntosBase,
  sumarCentavos,
  sumarDiasFechaCivil,
  validarCbu,
  validarCuitCuil,
  validarRangoReservaTemporal,
} = require("../services/valores-dominio");
const {
  archivarVersionReservaAntesDeReemplazo,
  cerrarGuardiaArchivoReserva,
  limpiarTokenGuardiaArchivoReserva,
} = require("../services/reserva-version-archivo");
const {
  estadoInicialSorteoPermitido,
  esEstadoReservaTerminal,
  obtenerEstadoRecursoTrasLiberacion,
  obtenerEstadoRecursoTrasRechazo,
  validarAdjudicacionSorteo,
  validarBajaInscripcionSorteo,
  validarRespuestaAdjudicacion,
} = require("../services/sorteos-vigencia");
const {
  ESTADO_APROBADA,
  ESTADO_CANCELADA,
  ESTADO_CONVENIO_RECHAZADO,
  ESTADO_INICIADA,
  ESTADO_RECHAZADA,
  ESTADO_VERIFICADA,
  PLAZO_RESPUESTA_HORAS,
  asegurarSinReservaIniciadaAfiliado,
  expirarPropuestaConvenioEnTransaccion,
  obtenerEstadoAltaTurismo,
  validarTransicionTurismo,
} = require("../services/reservas-turismo");
const {
  adquirirHoldTurismo,
  asegurarSinHoldAjenoEnTransaccion,
  consumirHoldEnTransaccion,
  contarHoldsActivosPorBloque,
  crearEventoInvalidacionHold,
  liberarHoldTurismo,
  obtenerEstadoHold,
  obtenerHoldIdActivoPorToken,
  obtenerNumerosParcelasRetenidas,
  obtenerRecursosRetenidos,
  renovarLatidoHoldTurismo,
  validarHoldParaReservaEnTransaccion,
} = require("../services/turismo-reserva-holds");
const {
  calcularDescuentos,
  construirPersonasParaDescuento,
  guardarReservaDescuentos,
  obtenerDescuentosReserva,
  obtenerDescuentosReservaCrudos,
  resolverDescuentosSolicitados,
} = require("../services/descuentos-reserva");
const {
  ESTADO_PENDIENTE_TITULAR, MENSAJE_CBU, esFamiliar, obtenerGrupoReserva, exigirAfiliacionVigente, exigirCbu,
  validarAdultoResponsable, registrarSolicitudTitular,
  asegurarSinSolicitudTitularPendiente, decidirSolicitudTitular, cerrarSolicitudesTitularDelSorteo,
  obtenerPersonasSolicitudes,
} = require("../services/reservas-familiares");
// «¿Quién firma?» en la carga del staff y el envío a firmar («Pendiente de firma»).
// Se usa con el prefijo para no chocar con nombres de otros módulos en este archivo.
const reservasFirma = require("../services/reservas-firma");
const {
  validarAceptacionPolitica, guardarAceptacionPolitica, confirmarCancelacionPolitica, obtenerCancelacionRegistrada,
} = require("../services/politica-cancelacion");
// «Cancelar a pedido de la persona afiliada» y las condiciones del detalle.
const {
  CANALES_PEDIDO_CANCELACION, ORIGEN_CANCELACION_STAFF_A_PEDIDO, REGLA_CANCELACION_SIN_FIRMA,
  esCargaPropiaDepartamental, puedeCancelarAPedido,
} = require("../services/reservas-turismo");
const { obtenerCargaReserva, obtenerCondicionesReserva } = require("../services/politica-cancelacion");
const { avisarCancelacionAPedido, textoAvisoCancelacionAfiliadoStaff } = require("../services/reservas-cancelacion-avisos");
const { obtenerMejorDescuentoAdicionalesDia } = require("../services/descuento-adicionales");
const { validarRangosEdadTemporada, tiposConEdadAutomatica } = require("../services/temporadas-edades");
// Precios de adicionales por reglas (temporadas, bloques y catálogo del predio): el motor.
const preciosAdicionales = require("../services/adicionales-precios");
const {
  actualizarDatosUsuario,
  autorizarEdicionUsuario,
  camposEditables: camposEditablesUsuario,
  cargarUsuarioObjetivo,
  contextoDesdeRequest,
  cuerpoErrorUsuario,
  extraerCambiosUsuario,
  puedeGestionarUsuario,
  resumenResultado,
} = require("../services/usuarios-datos");
const {
  consultarConCambiosOpcionales,
  cuerpoErrorCambio,
  extraerDatosSolicitados,
  obtenerCambiosPendientesPorPersona,
  solicitarCambioFamiliar,
  solicitarCambioVinculo,
} = require("../services/familiares-cambios");

const HISTORIAL_USUARIO_LEGIBLE = crearEnriquecimientoHistorial(
  CATALOGOS_HISTORIAL_USUARIO
);
const { fuenteHistorialReserva } = require("../services/historial-cuenta-predio");
const HISTORIAL_RESERVA_LEGIBLE = crearEnriquecimientoHistorial(
  CATALOGOS_HISTORIAL_RESERVA
);

// S3 INICIO
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const bucketName = process.env.BUCKET_NAME;
const bucketRegion = process.env.BUCKET_REGION;
const accessKey = process.env.ACCESS_KEY;
const secretAccessKey = process.env.SECRET_ACCESS_KEY;

const crypto = require("crypto");

const s3SignedUrlExpiresConfigurado = Number(process.env.S3_SIGNED_URL_EXPIRES_SECONDS || "3600");
const S3_SIGNED_URL_EXPIRES_SECONDS = Number.isSafeInteger(s3SignedUrlExpiresConfigurado)
  && s3SignedUrlExpiresConfigurado >= 60
  && s3SignedUrlExpiresConfigurado <= 86400
  ? s3SignedUrlExpiresConfigurado
  : 3600;

const MIME_BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
};

const EXTENSION_BY_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

const MIME_IMAGEN_RASTER_PERMITIDO = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

function contenidoCoincideConMime(file) {
  const buffer = file?.buffer;
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;

  switch (file.mimetype) {
    case "image/jpeg":
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case "image/png":
      return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/gif":
      return buffer.subarray(0, 6).toString("ascii") === "GIF87a" || buffer.subarray(0, 6).toString("ascii") === "GIF89a";
    case "image/webp":
      return buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    case "application/pdf":
      return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
    default:
      return false;
  }
}

function archivosSubidos(req) {
  if (req.file) return [req.file];
  if (Array.isArray(req.files)) return req.files;
  if (req.files && typeof req.files === "object") return Object.values(req.files).flat();
  return [];
}

function validarContenidoArchivos(req, res, next) {
  if (archivosSubidos(req).every(contenidoCoincideConMime)) {
    next();
    return;
  }
  res.status(400).json("El contenido del archivo no coincide con un formato permitido");
}

const s3 = new S3Client({
  credentials: {
    accessKeyId: accessKey,
    secretAccessKey: secretAccessKey,
  },
  region: bucketRegion,
});

// Áreas por usuario: los roles departamental y admin-central pueden estar limitados a
// Turismo y/o Coseguro (usuario.area_turismo / usuario.area_coseguro, asignadas por el
// admin). Acá solo importa el área Turismo: un empleado "departamental con coseguro"
// no puede manipular reservas turísticas regulares. Los tokens emitidos antes de la
// migración no traen los flags y se tratan como habilitados (default 1).
const ROLES_CON_AREA = ["departamental", "admin-central"];

function moduloHabilitado(cabecera, campo) {
  if (cabecera.rol !== "afiliado") return true;
  const valor = cabecera[campo];
  // Los tokens emitidos antes de la migracion conservan acceso hasta el
  // siguiente inicio de sesion. Las columnas nuevas nacen habilitadas.
  return valor === undefined || valor === null || Number(valor) === 1;
}

function tieneModuloTurismo(cabecera) {
  return moduloHabilitado(cabecera, "modulo_turismo");
}

function tieneModuloCoseguro(cabecera) {
  return moduloHabilitado(cabecera, "modulo_coseguro");
}

function tieneModuloOlimpiadas(cabecera) {
  return moduloHabilitado(cabecera, "modulo_olimpiadas");
}

function tieneAreaTurismo(cabecera) {
  if (!tieneModuloTurismo(cabecera)) return false;
  if (!ROLES_CON_AREA.includes(cabecera.rol)) return true;
  return cabecera.area_turismo === undefined || cabecera.area_turismo === null || Number(cabecera.area_turismo) === 1;
}

function puedeVerDatosSaludReserva(cabecera) {
  if (cabecera.rol === "admin") return true;
  if (cabecera.rol === "afiliado") return tieneModuloCoseguro(cabecera);
  return ["departamental", "admin-central", "auditor"].includes(cabecera.rol) &&
    Number(cabecera.area_coseguro) === 1;
}

function getMimeTypeFromFileName(fileName, fallback = "application/octet-stream") {
  const extension = (fileName || "").split(".").pop().toLowerCase();
  return MIME_BY_EXTENSION[extension] || fallback;
}

function getSafeFileExtension(originalName, mimeType) {
  return EXTENSION_BY_MIME[mimeType] || "bin";
}

function isS3ObjectNotFound(error) {
  return (
    error?.name === "NoSuchKey" ||
    error?.name === "NotFound" ||
    error?.$metadata?.httpStatusCode === 404
  );
}

async function streamToBuffer(stream) {
  if (!stream) {
    return null;
  }

  if (Buffer.isBuffer(stream)) {
    return stream;
  }

  if (stream instanceof Uint8Array) {
    return Buffer.from(stream);
  }

  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function uploadBufferToS3({ key, buffer, contentType }) {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: buffer,
      ContentType: contentType || getMimeTypeFromFileName(key),
    })
  );
}

async function uploadBase64ToS3({ key, value, defaultContentType = "image/png" }) {
  if (typeof value !== "string" || value.length > 3 * 1024 * 1024) {
    const error = new Error("La firma es invalida o supera el limite permitido");
    error.statusCode = 400;
    throw error;
  }
  const dataUriMatch = value.match(/^data:(image\/png);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (value.startsWith("data:") && !dataUriMatch) {
    const error = new Error("La firma debe ser una imagen PNG");
    error.statusCode = 400;
    throw error;
  }
  const contentType = dataUriMatch ? "image/png" : defaultContentType;
  const base64Payload = (dataUriMatch ? dataUriMatch[2] : value).replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64Payload)) {
    const error = new Error("La firma no contiene base64 valido");
    error.statusCode = 400;
    throw error;
  }
  const buffer = Buffer.from(base64Payload, "base64");
  if (!contenidoCoincideConMime({ buffer, mimetype: "image/png" })) {
    const error = new Error("La firma no contiene una imagen PNG valida");
    error.statusCode = 400;
    throw error;
  }

  await uploadBufferToS3({
    key,
    buffer,
    contentType,
  });
}

async function getObjectBufferFromS3(key) {
  try {
    const object = await s3.send(
      new GetObjectCommand({
        Bucket: bucketName,
        Key: key,
      })
    );

    return {
      buffer: await streamToBuffer(object.Body),
      contentType: object.ContentType || getMimeTypeFromFileName(key, "image/jpeg"),
    };
  } catch (error) {
    if (isS3ObjectNotFound(error)) {
      return null;
    }
    throw error;
  }
}

async function getSignedFileUrlFromS3(key) {
  if (!key) {
    return null;
  }

  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
    }),
    { expiresIn: Number.isFinite(S3_SIGNED_URL_EXPIRES_SECONDS) ? S3_SIGNED_URL_EXPIRES_SECONDS : 3600 }
  );
}

async function deleteFileFromS3(key) {
  if (!key) {
    return;
  }

  await s3.send(
    new DeleteObjectCommand({
      Bucket: bucketName,
      Key: key,
    })
  );
}

// La firma de un alta se sube dentro de la transacción: si después se revierte, no quedó en
// ninguna reserva y se borra de S3. Si el borrado falla, queda en el log y sigue el error del alta.
async function borrarFirmaDeAltaRevertida(key) {
  if (!key) return;
  try {
    await deleteFileFromS3(key);
  } catch (error) {
    console.error("No se pudo borrar la firma de un alta revertida", error?.name || error?.code);
  }
}
// S3 FIN

// Multer arma los errores de límite en inglés ("File too large", "Too many files"…)
// y el front los muestra tal cual: se traducen por código. Los errores propios del
// fileFilter ya vienen en español y se respetan.
function mensajeErrorUpload(error, { tamanio, cantidad, porDefecto }) {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE" && tamanio) return tamanio;
    if ((error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") && cantidad) return cantidad;
    return porDefecto;
  }
  return error?.message || porDefecto;
}

const uploadConvenioHotel = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 11,
    fileSize: 10 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === "fotos" && MIME_IMAGEN_RASTER_PERMITIDO.has(file.mimetype)) {
      return cb(null, true);
    }
    if (file.fieldname === "tarifario_pdf" && file.mimetype === "application/pdf") {
      return cb(null, true);
    }
    return cb(new Error("Solo se permiten fotos de imagen y un PDF tarifario"));
  },
});

const procesarUploadConvenioHotel = uploadConvenioHotel.fields([
  { name: "fotos", maxCount: 10 },
  { name: "tarifario_pdf", maxCount: 1 },
]);

function manejarUploadConvenioHotel(req, res, next) {
  procesarUploadConvenioHotel(req, res, (error) => {
    if (error) {
      return res.status(400).json(mensajeErrorUpload(error, {
        tamanio: "Cada archivo puede pesar hasta 10 MB",
        cantidad: "Podés subir hasta 10 fotos y un PDF tarifario",
        porDefecto: "No se pudieron procesar los archivos",
      }));
    }
    return validarContenidoArchivos(req, res, next);
  });
}

const uploadTurismoPropuesta = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fileSize: 8 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === "imagen" && MIME_IMAGEN_RASTER_PERMITIDO.has(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new Error("Solo se permite una imagen"));
  },
}).single("imagen");

function manejarUploadTurismoPropuesta(req, res, next) {
  uploadTurismoPropuesta(req, res, (error) => {
    if (error) {
      return res.status(400).json(mensajeErrorUpload(error, {
        tamanio: "La imagen puede pesar hasta 8 MB",
        cantidad: "Subí una sola imagen",
        porDefecto: "No se pudo procesar la imagen",
      }));
    }
    return validarContenidoArchivos(req, res, next);
  });
}

const uploadTurismoTestimonio = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === "foto" && MIME_IMAGEN_RASTER_PERMITIDO.has(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new Error("Solo se permite una imagen de perfil"));
  },
}).single("foto");

function manejarUploadTurismoTestimonio(req, res, next) {
  uploadTurismoTestimonio(req, res, (error) => {
    if (error) {
      return res.status(400).json(mensajeErrorUpload(error, {
        tamanio: "La foto puede pesar hasta 5 MB",
        cantidad: "Subí una sola foto",
        porDefecto: "No se pudo procesar la foto",
      }));
    }
    return validarContenidoArchivos(req, res, next);
  });
}

const uploadLoginImagen = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fileSize: 15 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (
      file.fieldname === "imagen" &&
      ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)
    ) {
      return cb(null, true);
    }
    return cb(new Error("Solo se permiten imágenes JPG, PNG o WebP"));
  },
}).single("imagen");

function manejarUploadLoginImagen(req, res, next) {
  uploadLoginImagen(req, res, (error) => {
    if (error) {
      return res.status(400).json(mensajeErrorUpload(error, {
        tamanio: "La imagen puede pesar hasta 15 MB",
        cantidad: "Subí una sola imagen",
        porDefecto: "No se pudo procesar la imagen",
      }));
    }
    return validarContenidoArchivos(req, res, next);
  });
}

router.get("/login/imagenes", async (req, res) => {
  try {
    const imagenes = await obtenerImagenesLogin(mysqlConnection.promise(), { soloActivas: true });
    res.status(200).json(imagenes);
  } catch (error) {
    console.error("Error al obtener las imagenes del login:", error);
    res.status(500).json("Error al obtener las imagenes del login");
  }
});

router.get("/admin/login/imagenes", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const imagenes = await obtenerImagenesLogin(mysqlConnection.promise());
    res.status(200).json(imagenes);
  } catch (error) {
    console.error("Error al obtener la galeria del login:", error);
    res.status(500).json("Error al obtener la galeria del login");
  }
});

router.post("/admin/login/imagenes", verifyToken, manejarUploadLoginImagen, async (req, res) => {
  let archivo = null;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }
    if (!req.file) {
      return res.status(400).json("La imagen es requerida");
    }

    const datos = validarDatosImagenLogin(req.body);
    if (datos.error) {
      return res.status(400).json(datos.error);
    }

    archivo = await subirImagenLogin(req.file);
    const db = mysqlConnection.promise();
    const [resultado] = await db.query(
      `
        INSERT INTO login_imagen
          (archivo, nombre_original, activo, orden)
        VALUES (?, ?, ?, ?)
      `,
      [archivo, req.file.originalname, datos.activo, datos.orden]
    );

    const imagenes = await obtenerImagenesLogin(db, { imagenId: resultado.insertId });
    res.status(201).json(imagenes[0]);
  } catch (error) {
    if (archivo) {
      try {
        await deleteFileFromS3(archivo);
      } catch (deleteError) {
        console.error("No se pudo limpiar el archivo de login luego del error:", deleteError);
      }
    }
    console.error("Error al crear la imagen del login:", error);
    res.status(500).json("Error al crear la imagen del login");
  }
});

router.put("/admin/login/imagenes/:id", verifyToken, manejarUploadLoginImagen, async (req, res) => {
  let connection;
  let archivoNuevo = null;
  let archivoAnterior = null;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const imagenId = normalizarIdPositivo(req.params.id);
    if (!imagenId) {
      return res.status(400).json("ID invalido");
    }
    const datos = validarDatosImagenLogin(req.body);
    if (datos.error) {
      return res.status(400).json(datos.error);
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [existentes] = await connection.query(
      "SELECT * FROM login_imagen WHERE id = ? LIMIT 1 FOR UPDATE",
      [imagenId]
    );
    if (existentes.length === 0) {
      await connection.rollback();
      return res.status(404).json("Imagen del login no encontrada");
    }

    archivoAnterior = existentes[0].archivo;
    archivoNuevo = req.file ? await subirImagenLogin(req.file) : archivoAnterior;
    const nombreOriginal = req.file ? req.file.originalname : existentes[0].nombre_original;

    await connection.query(
      `
        UPDATE login_imagen
        SET archivo = ?, nombre_original = ?, activo = ?, orden = ?
        WHERE id = ?
      `,
      [archivoNuevo, nombreOriginal, datos.activo, datos.orden, imagenId]
    );
    await connection.commit();

    if (req.file && archivoAnterior && archivoAnterior !== archivoNuevo) {
      try {
        await deleteFileFromS3(archivoAnterior);
      } catch (deleteError) {
        console.error("No se pudo borrar la version anterior de la imagen del login:", deleteError);
      }
    }

    const imagenes = await obtenerImagenesLogin(mysqlConnection.promise(), { imagenId });
    res.status(200).json(imagenes[0]);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    if (req.file && archivoNuevo && archivoNuevo !== archivoAnterior) {
      try {
        await deleteFileFromS3(archivoNuevo);
      } catch (deleteError) {
        console.error("No se pudo limpiar la nueva imagen del login:", deleteError);
      }
    }
    console.error("Error al actualizar la imagen del login:", error);
    res.status(500).json("Error al actualizar la imagen del login");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.delete("/admin/login/imagenes/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const imagenId = normalizarIdPositivo(req.params.id);
    if (!imagenId) {
      return res.status(400).json("ID invalido");
    }

    const db = mysqlConnection.promise();
    const [existentes] = await db.query(
      "SELECT archivo FROM login_imagen WHERE id = ? LIMIT 1",
      [imagenId]
    );
    if (existentes.length === 0) {
      return res.status(404).json("Imagen del login no encontrada");
    }

    await db.query("DELETE FROM login_imagen WHERE id = ?", [imagenId]);
    try {
      await deleteFileFromS3(existentes[0].archivo);
    } catch (deleteError) {
      console.error("No se pudo borrar de S3 la imagen eliminada del login:", deleteError);
    }

    res.status(200).json({ id: imagenId });
  } catch (error) {
    console.error("Error al eliminar la imagen del login:", error);
    res.status(500).json("Error al eliminar la imagen del login");
  }
});

router.post("/signin", async (req, res) => {
  const { documento, password, recordar, validas } = normalizarCredencialesSignin(req.body);

  async function ingresarCuentaPredio() {
    try {
      const resultado = await ingresarPredio({ db: mysqlConnection.promise(), identificador: documento, password, recordar, predioCodigo: req.body?.predio });
      return res.status(200).json(resultado);
    } catch (e) {
      const status = e.statusCode || e.status;
      if (status && status < 500) return res.status(status).json({ mensaje: e.message, codigo: e.codigo || e.code, ...(e.predios ? { predios: e.predios } : {}) });
      console.error("[signin-predio] Operación no disponible:", e?.code || "error_interno");
      return res.status(503).json({ mensaje: "No pudimos verificar el acceso al predio. Volvé a intentar en unos minutos." });
    }
  }

  // Los DNI generales existentes conservan prioridad; una contraseña incorrecta
  // nunca cambia silenciosamente de identidad. Un selector resuelve homónimos.
  if (req.body?.predio || !/^\d{1,10}$/.test(documento)) {
    if (!/^[a-zA-Z0-9._-]{1,60}$/.test(documento) || !password || password.length > 128) return res.status(400).json("Usuario o contraseña inválidos");
    return ingresarCuentaPredio();
  }

  if (!validas) {
    return res.status(400).json("Documento o contraseña invalidos");
  }

  const query = `
    SELECT u.id, u.nombre, u.apellido, u.documento, u.email, u.password, u.departamental_id, rol.nombre AS rol, u.habilitado,
           u.area_turismo, u.area_coseguro,
           u.modulo_turismo, u.modulo_coseguro, u.modulo_olimpiadas, u.rol_id, u.es_familiar, u.usuario_familiar_id,
           u.bloqueo_tipo, u.bloqueo_modulos, u.bloqueo_mensaje, u.requiere_cambio_clave
    FROM usuario as u
    INNER JOIN rol ON rol.id = u.rol_id
    WHERE u.documento = ? AND u.password IS NOT NULL
      AND (u.rol_id <> 4 OR (u.es_familiar = 'S' AND u.usuario_familiar_id IS NOT NULL))
  `;
  const queryParams = [documento];

  mysqlConnection.query(query, queryParams, async (err, rows, fields) => {
    if (!err) {
      if (rows.length > 0 && (await bcryptjs.compare(password, rows[0].password))) {
        if (rows[0].habilitado === "N") {
          res.status(403).json("Usuario inhabilitado");
        } else {
          const passwordHash = rows[0].password;
          delete rows[0].password;
          let data = rows[0];

          try {
            exigirAccesoCuenta(data);
            data = await resolverAccesoFamiliar(datosPublicosAcceso(data), mysqlConnection.promise());
            const sesion = await crearSesion({ db: mysqlConnection.promise(), data, recordar, password: passwordHash });
            res.status(200).json(sesion);
          } catch (tokenError) {
            if (tokenError instanceof ErrorRestriccionCuenta) return res.status(tokenError.statusCode).json(cuerpoRestriccion(tokenError));
            if (tokenError instanceof ErrorSesionUsuario) return res.status(403).json(tokenError.message);
            console.error("Error al emitir token de acceso:", tokenError);
            res.status(500).json("Error interno");
          }
        }
      } else if (!rows.length) {
        return ingresarCuentaPredio();
      } else {
        res.status(401).send();
      }
    } else {
      console.log(err);
      res.status(500).json("Error interno");
    }
  });
});

// Permisos actuales de la sesion. El middleware reemplaza los claims
// autorizativos del JWT con los valores vigentes de la base en cada llamada.
router.get("/sesion/permisos", verifyToken, (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    return res.status(200).json({
      id: cabecera.id,
      rol_id: cabecera.rol_id,
      rol: cabecera.rol,
      departamental_id: cabecera.departamental_id,
      habilitado: cabecera.habilitado,
      area_turismo: cabecera.area_turismo,
      area_coseguro: cabecera.area_coseguro,
      modulo_turismo: cabecera.modulo_turismo,
      modulo_coseguro: cabecera.modulo_coseguro,
      modulo_olimpiadas: cabecera.modulo_olimpiadas,
      es_familiar: cabecera.es_familiar,
      acceso_familiar_turismo: cabecera.acceso_familiar_turismo,
      titular_usuario_id: cabecera.titular_usuario_id,
      bloqueo: cabecera.bloqueo,
      requiere_cambio_clave: cabecera.requiere_cambio_clave,
    });
  } catch (_error) {
    return res.status(403).json("Error en la sesion");
  }
});

router.get("/new/token", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);
  if (cabecera.rol === "admin" || cabecera.rol === "cliente") {
    const id = cabecera.id;
    const [rows] = await mysqlConnection.promise().query(
      'select usuario.id, \
                                usuario.nombre, \
                                usuario.apellido, \
                                usuario.documento, \
                                usuario.email, \
                                rol.nombre AS rol, \
                                usuario.habilitado, \
                                usuario.validado, \
                                usuario.cliente as client_id \
                                FROM usuario \
                                INNER JOIN rol ON rol.id = usuario.rol \
                                WHERE usuario.id = ? AND usuario.habilitado = "Y"',
      [id]
    );
    if (rows.length > 0) {
      let data = JSON.stringify(rows[0]);
      jwt.sign(
        { data },
        process.env.JWT_SECRET,
        { expiresIn: "8h" },
        (err, token) => {
          res.status(200).json({ token });
        }
      );
    } else {
      res.status(401).send();
    }
  } else {
    res.status(401).send();
  }
});

// Foto de la credencial como data URI (base64 desde S3): la usan el carnet y la
// página pública de verificación. Sin foto o si S3 falla, null (se ve la genérica).
async function fotoCredencialDataUri(fotoArchivo) {
  if (!fotoArchivo) return null;
  try {
    const fotoObject = await getObjectBufferFromS3(fotoArchivo);
    return fotoObject?.buffer
      ? `data:${fotoObject.contentType};base64,${fotoObject.buffer.toString("base64")}`
      : null;
  } catch (readError) {
    console.error("Error leyendo foto desde S3:", readError);
    return null;
  }
}

router.get("/credencial-digital", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) {
      const userId = cabecera.id;

      // El código del QR vale por el día: si ya se generó uno hoy se reutiliza,
      // así la credencial abierta en otro dispositivo (o una captura de hoy)
      // sigue verificando. Recién al día siguiente se genera uno nuevo.
      const [actuales] = await mysqlConnection
        .promise()
        .query(
          `SELECT hash_credencial, DATE(fecha_hash_credencial) = CURDATE() AS es_de_hoy
          FROM usuario
          WHERE id = ?`,
          [userId]
        );
      const actual = actuales[0];
      const reutilizarHash = Boolean(actual)
        && Number(actual.es_de_hoy) === 1
        && typeof actual.hash_credencial === 'string'
        && actual.hash_credencial.length === 50;

      if (!reutilizarHash) {
        // Generar hash aleatorio de 50 caracteres
        const hashCredencial = crypto.randomBytes(25).toString('hex'); // 25 bytes = 50 caracteres hex
        const fechaActual = new Date();

        await mysqlConnection
          .promise()
          .query(
            `UPDATE usuario SET
              hash_credencial = ?,
              fecha_hash_credencial = ?
            WHERE id = ?`,
            [hashCredencial, fechaActual, userId]
          );
      }

      // Obtener los datos del usuario actualizados
      const [rows] = await mysqlConnection
        .promise()
        .query(
          `SELECT
            id,
            nombre,
            apellido,
            fecha_nacimiento,
            hash_credencial as hash,
            documento as dni,
            foto_archivo
          FROM usuario
          WHERE id = ?`,
          [userId]
        );

      if (rows.length > 0) {
        const usuario = rows[0];

        // Formatear la fecha de nacimiento a string (YYYY-MM-DD)
        if (usuario.fecha_nacimiento) {
          usuario.fecha_nacimiento = formatearFechaSQL(usuario.fecha_nacimiento);
        }

        // Si tiene foto, prepararla para envío (como base64)
        if (usuario.foto_archivo) {
          usuario.foto_data = await fotoCredencialDataUri(usuario.foto_archivo);
        }

        res.status(200).json(usuario);
      } else {
        res.status(404).json("Usuario no encontrado");
      }
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener la credencial digital");
  }
});

router.get("/credencial-digital/verificacion/:hash", async (req, res) => {
  try {
    console.log("Verificando hash:", req.params.hash);
    const hash = req.params.hash;

    // Validar que el hash tenga exactamente 50 caracteres
    if (!hash || hash.length !== 50) {
      return res.status(400).json({
        estado: "Inexistente",
        descripcion: "Hash inválido"
      });
    }

    // Buscar el usuario por hash_credencial
    const [rows] = await mysqlConnection
      .promise()
      .query(
        `SELECT
          id,
          hash_credencial,
          DATE(fecha_hash_credencial) AS fecha_validez,
          CURDATE() AS fecha_actual,
          nombre,
          apellido,
          documento,
          foto_archivo
        FROM usuario
        WHERE hash_credencial = ?`,
        [hash]
      );
    // Con datos personales: que ningún intermediario guarde la respuesta
    res.set("Cache-Control", "no-store");

    // Si no se encuentra el hash
    if (rows.length === 0) {
      return res.status(404).json({
        estado: "Inexistente",
        descripcion: "Credencial no encontrada"
      });
    }

    const usuario = rows[0];

    // La vigencia es la fecha civil actual de Argentina, no una ventana móvil
    // de 24 horas que permitiría reutilizar una captura del día anterior.
    if (!usuario.fecha_validez || String(usuario.fecha_validez) !== String(usuario.fecha_actual)) {
      return res.status(200).json({
        estado: "Expirada",
        descripcion: "La credencial no es válida en la fecha actual"
      });
    }

    // Sólo con el código vigente: quien escanea compara el nombre, la foto y el
    // DNI con la persona que tiene adelante. Expirada o Inexistente nunca los llevan.
    return res.status(200).json({
      estado: "Vigente",
      descripcion: "Credencial válida en la fecha actual",
      titular: {
        nombre: usuario.nombre || "",
        apellido: usuario.apellido || "",
        dni: usuario.documento != null ? String(usuario.documento) : null,
        foto_data: await fotoCredencialDataUri(usuario.foto_archivo),
      },
    });

  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json({
      estado: "Inexistente",
      descripcion: "Error interno del servidor"
    });
  }
});

router.get("/lugares", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental" ||
        cabecera.rol === "admin-central"
      ) && tieneAreaTurismo(cabecera)
    ) {
      let rows;
      try {
        const visibilidad = construirCatalogoServicioSql(cabecera);
        [rows] = await mysqlConnection
          .promise()
          .query(`
            SELECT lugar
            FROM (
              SELECT s.lugar FROM servicio s INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
               WHERE ${visibilidad.sql} AND ts.codigo <> 'CONVENIO_HOTELERO'
                 AND s.lugar IS NOT NULL AND s.lugar <> ''
              UNION
              SELECT ch.ciudad AS lugar FROM convenio_hotel ch
               INNER JOIN servicio s ON s.id = ch.servicio_id
               WHERE ch.activo = 1 AND ${visibilidad.sql}
                 AND ch.ciudad IS NOT NULL AND ch.ciudad <> ''
            ) lugares
            ORDER BY lugar ASC
          `, [...visibilidad.params, ...visibilidad.params]);
      } catch (queryError) {
        if (!esErrorTemporadaAltaNoMigrada(queryError)) {
          throw queryError;
        }
        [rows] = await mysqlConnection
          .promise()
          .query("SELECT lugar FROM servicio WHERE activo = 1 AND estado_aprobacion = 'APROBADO' AND propietario_departamental_id IS NULL GROUP BY lugar ORDER BY lugar ASC");
      }
      const lugares = rows.map(row => row.lugar);
      res.status(200).json(lugares);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los lugares");
  }
});

// Destinos del buscador: lugares propios del sindicato (con su nombre) y, aparte, las
// ciudades de los convenios hoteleros. Mismo alcance que /lugares, que se conserva
// para las versiones del sitio que todavía lo usan.
router.get("/turismo/destinos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental", "admin-central"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }
    const db = mysqlConnection.promise();
    let servicios;
    let convenios = [];
    try {
      const visibilidad = construirCatalogoServicioSql(cabecera);
      [servicios] = await db.query(
        `SELECT s.nombre, s.lugar
           FROM servicio s INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
          WHERE ${visibilidad.sql} AND ts.codigo <> 'CONVENIO_HOTELERO'
            AND s.lugar IS NOT NULL AND s.lugar <> ''
          ORDER BY s.nombre ASC`,
        visibilidad.params
      );
      [convenios] = await db.query(
        `SELECT ch.nombre, ch.ciudad, ch.provincia
           FROM convenio_hotel ch INNER JOIN servicio s ON s.id = ch.servicio_id
          WHERE ch.activo = 1 AND ${visibilidad.sql}
            AND ch.ciudad IS NOT NULL AND ch.ciudad <> ''
          ORDER BY ch.ciudad ASC, ch.nombre ASC`,
        visibilidad.params
      );
    } catch (queryError) {
      if (!esErrorTemporadaAltaNoMigrada(queryError)) throw queryError;
      [servicios] = await db.query(
        "SELECT nombre, lugar FROM servicio WHERE activo = 1 AND estado_aprobacion = 'APROBADO' AND propietario_departamental_id IS NULL ORDER BY nombre ASC"
      );
      convenios = [];
    }
    res.status(200).json(armarDestinos({ servicios, convenios }));
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los destinos");
  }
});

// Rango de precio total estimado de un servicio para unas fechas y un grupo
// (adultos/niños/bebés). Lo usan el catálogo con fechas (/servicios) y las
// tarjetas de la búsqueda (/servicios/precios). null/null si las tarifas no
// cubren todas las noches.
async function estimarRangoPrecioServicio(db, servicio, criterios, cabecera) {
  let precio_minimo = null;
  let precio_maximo = null;
  const { fecha_inicio, fecha_fin, adultos, ninos, bebes } = criterios;
  const nochesSolicitud = obtenerNochesReserva(fecha_inicio, fecha_fin, 366);

  if (servicio.modelo_tarifa === "PRECIO_UNICO") {
    const [recursosPrecioUnico] = await db.query(
      "SELECT id FROM recurso WHERE servicio_id = ? AND activo = 1 ORDER BY orden, id",
      [servicio.id]
    );
    const totales = [];
    for (const recursoPrecioUnico of recursosPrecioUnico) {
      try {
        const cotizacion = await calcularTarifaBaseReserva(db, {
          recursoId: recursoPrecioUnico.id,
          regimenId: null,
          personas: [{ id: cabecera.id, usuario_id: cabecera.id }],
          fechaInicio: fecha_inicio,
          fechaFin: fecha_fin,
          departamentalId: cabecera.departamental_id,
        });
        const total = decimalACentavos(cotizacion.total);
        if (total !== null) totales.push(total);
      } catch (error) {
        if (!["TARIFA_INCOMPLETA", "TARIFA_AMBIGUA", "TARIFA_REGLA_INCOMPLETA"].includes(error?.codigo)) {
          throw error;
        }
      }
    }
    if (totales.length) {
      precio_minimo = centavosANumero(Math.min(...totales));
      precio_maximo = centavosANumero(Math.max(...totales));
    }
  } else {

  const preciosMinimosCentavos = [];
  const preciosMaximosCentavos = [];
  let estimacionCompleta = nochesSolicitud.length > 0;

  // Procesar cada día del rango
  for (const fechaString of nochesSolicitud) {

    let precioMinimoDiaCentavos = 0;
    let precioMaximoDiaCentavos = 0;
    const acumularRangoTarifa = (filas, cantidad) => {
      if (cantidad === 0) return true;
      const minimo = decimalACentavos(filas?.[0]?.precio_min);
      const maximo = decimalACentavos(filas?.[0]?.precio_max);
      const subtotalMinimo = minimo === null ? null : minimo * cantidad;
      const subtotalMaximo = maximo === null ? null : maximo * cantidad;
      if (!Number.isSafeInteger(subtotalMinimo) || !Number.isSafeInteger(subtotalMaximo)) {
        return false;
      }
      const nuevoMinimo = sumarCentavos(precioMinimoDiaCentavos, subtotalMinimo);
      const nuevoMaximo = sumarCentavos(precioMaximoDiaCentavos, subtotalMaximo);
      if (nuevoMinimo === null || nuevoMaximo === null) return false;
      precioMinimoDiaCentavos = nuevoMinimo;
      precioMaximoDiaCentavos = nuevoMaximo;
      return true;
    };

    // Procesar adultos (18 años o más)
    if (adultos > 0) {
      const [tarifasAdultos] = await db.query(`
SELECT MIN(t.precio) as precio_min, MAX(t.precio) as precio_max
FROM tarifa t
INNER JOIN recurso r ON t.recurso_id = r.id
WHERE r.servicio_id = ?
AND (t.edad_maxima IS NULL OR t.edad_maxima >= 18)
AND t.fecha_inicio <= ?
AND t.fecha_fin >= ?
AND t.eliminado = 0
  `, [servicio.id, fechaString, fechaString]);

      estimacionCompleta = acumularRangoTarifa(tarifasAdultos, adultos) && estimacionCompleta;
    }

    // Procesar niños (entre 2 y 5 años inclusivo)
    if (ninos > 0) {
      const [tarifasninos] = await db.query(`
SELECT MIN(t.precio) as precio_min, MAX(t.precio) as precio_max
FROM tarifa t
INNER JOIN recurso r ON t.recurso_id = r.id
WHERE r.servicio_id = ?
AND (t.edad_minima IS NULL OR t.edad_minima <= 17)
AND (t.edad_maxima IS NULL OR t.edad_maxima >= 2)
AND t.fecha_inicio <= ?
AND t.fecha_fin >= ?
AND t.eliminado = 0
  `, [servicio.id, fechaString, fechaString]);

      estimacionCompleta = acumularRangoTarifa(tarifasninos, ninos) && estimacionCompleta;
    }

    // Procesar bebés (menores de 2 años)
    if (bebes > 0) {
      const [tarifasBebes] = await db.query(`
        SELECT MIN(t.precio) as precio_min, MAX(t.precio) as precio_max
        FROM tarifa t
        INNER JOIN recurso r ON t.recurso_id = r.id
        WHERE r.servicio_id = ?
          AND (t.edad_maxima IS NULL OR t.edad_maxima < 2)
          AND t.fecha_inicio <= ?
          AND t.fecha_fin >= ?
          AND t.eliminado = 0
      `, [servicio.id, fechaString, fechaString]);

      estimacionCompleta = acumularRangoTarifa(tarifasBebes, bebes) && estimacionCompleta;
    }

    preciosMinimosCentavos.push(precioMinimoDiaCentavos);
    preciosMaximosCentavos.push(precioMaximoDiaCentavos);
  }

  // Sumar todos los días
  const totalMinimoCentavos = sumarCentavos(...preciosMinimosCentavos);
  const totalMaximoCentavos = sumarCentavos(...preciosMaximosCentavos);
  if (estimacionCompleta && totalMinimoCentavos !== null && totalMaximoCentavos !== null) {
    precio_minimo = centavosANumero(totalMinimoCentavos);
    precio_maximo = centavosANumero(totalMaximoCentavos);
  }
  }
  return { precio_minimo, precio_maximo };
}

router.get(["/servicios", "/departamental/servicios"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental" ||
        cabecera.rol === "admin-central"
      ) && (tieneAreaTurismo(cabecera) || (req.path === "/departamental/servicios" && cabecera.rol === "afiliado"))
    ) {
      const db = mysqlConnection.promise();
      const holdIdExcluir = await resolverHoldIdExcluir(db, cabecera, req.query.hold_token);
      const lugar = req.query.lugar;
      const hayParametrosDisponibilidad =
        req.query.fecha_inicio !== undefined ||
        req.query.fecha_fin !== undefined ||
        req.query.adultos !== undefined ||
        req.query.ninos !== undefined ||
        req.query.bebes !== undefined;

      let criteriosDisponibilidad = null;
      if (hayParametrosDisponibilidad) {
        const parseo = parsearParametrosBusquedaDisponibilidad(req.query, {
          requireFechas: true,
          requirePersonas: true,
        });

        if (parseo.error) {
          return res.status(422).json(parseo.error);
        }

        criteriosDisponibilidad = parseo.value;
      }

      const esCatalogoDepartamental = req.path === "/departamental/servicios";
      const visibilidad = construirCatalogoServicioSql(cabecera, {
        departamental: esCatalogoDepartamental,
        origen: req.query.origen,
      });
      let query = `SELECT s.id, s.nombre, s.lugar, s.rating, s.codigo, s.descripcion,
                          s.modelo_tarifa, s.unidad_cobro, s.permite_acompanantes,
                          s.max_personas_reserva, s.etiqueta_identificador,
                          s.propietario_departamental_id,
                          (SELECT d.nombre FROM departamental d WHERE d.id = s.propietario_departamental_id) AS propietario_nombre,
                          s.alcance_departamental,
                          (SELECT ch.id FROM convenio_hotel ch WHERE ch.servicio_id = s.id AND ch.activo = 1 LIMIT 1) AS convenio_hotel_id,
                          ts.codigo AS tipo_codigo,
                          (SELECT rp.id FROM recurso rp
                            WHERE rp.servicio_id = s.id AND rp.activo = 1
                            ORDER BY rp.es_recurso_principal DESC, rp.orden ASC, rp.id ASC
                            LIMIT 1) AS recurso_principal_id
                     FROM servicio s INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
                    WHERE ${visibilidad.sql} AND ts.activo = 1${esCatalogoDepartamental ? '' : " AND ts.codigo <> 'CONVENIO_HOTELERO'"}`;
      let params = [...visibilidad.params];
      if (lugar) {
        query += " AND s.lugar = ?";
        params.push(lugar);
      }
      query += " ORDER BY s.orden ASC, s.nombre ASC";

      // Obtener los servicios (filtrados o no)
      const [servicios] = await db.query(query, params);

      // Obtener todas las imagenes de servicios
      const [imagenes] = servicios.length
        ? await db.query(
          `SELECT id, servicio_id, archivo FROM imagen_servicio
            WHERE servicio_id IN (${servicios.map(() => "?").join(",")})`,
          servicios.map((servicio) => servicio.id)
        )
        : [[]];

      const disponibilidadPorServicio = new Map();
      const sorteosActivosPorServicio = new Map();
      let bloquesDisponiblesPorServicio = new Map();
      if (criteriosDisponibilidad && servicios.length > 0) {
        await ejecutarMantenimientoBloquesAlta(db);

        const disponibilidadSnapshot = await obtenerSnapshotDisponibilidad(db, {
          servicioIds: servicios.map((servicio) => Number(servicio.id)),
          fechaInicio: criteriosDisponibilidad.fecha_inicio,
          fechaFin: criteriosDisponibilidad.fecha_fin,
          adultos: criteriosDisponibilidad.adultos,
          ninos: criteriosDisponibilidad.ninos,
          bebes: criteriosDisponibilidad.bebes,
          totalPersonas: criteriosDisponibilidad.total_personas,
          departamentalId: cabecera.departamental_id,
          holdIdExcluir,
        });

        disponibilidadSnapshot.forEach((item) => {
          disponibilidadPorServicio.set(Number(item.servicio_id), item);
        });

        bloquesDisponiblesPorServicio = await obtenerBloquesDisponiblesPorServicio(db, {
          servicioIds: servicios.map((servicio) => Number(servicio.id)),
          fechaInicio: criteriosDisponibilidad.fecha_inicio,
          fechaFin: criteriosDisponibilidad.fecha_fin,
          holdIdExcluir,
        });

        try {
          const servicioIds = servicios.map((servicio) => Number(servicio.id));
          const placeholders = servicioIds.map(() => "?").join(",");
          const [sorteosRows] = await db.query(
            `
              SELECT
                bf.servicio_id,
                s.id AS sorteo_id,
                s.nombre AS sorteo_nombre,
                bf.id AS bloque_fecha_id,
                bf.nombre AS bloque_nombre,
                bf.fecha_inicio,
                bf.fecha_fin,
                COUNT(bfr.id) AS recursos_disponibles
              FROM bloque_fecha bf
              INNER JOIN sorteo s ON s.id = bf.sorteo_id
              INNER JOIN bloque_fecha_recurso bfr ON bfr.bloque_fecha_id = bf.id
              WHERE bf.servicio_id IN (${placeholders})
                AND bf.estado = 'ACTIVO'
                AND bf.modalidad = 'SORTEO'
                AND s.estado = 'ACTIVO'
                AND bfr.estado IN ('DISPONIBLE', 'SORTEO')
                AND s.fecha_inicio_inscripcion <= CURDATE()
                AND s.fecha_fin_inscripcion >= CURDATE()
                AND bf.fecha_inicio < ?
                AND bf.fecha_fin > ?
              GROUP BY bf.id, s.id
              ORDER BY bf.fecha_inicio ASC
            `,
            [...servicioIds, criteriosDisponibilidad.fecha_fin, criteriosDisponibilidad.fecha_inicio]
          );

          sorteosRows.forEach((row) => {
            const servicioId = Number(row.servicio_id);
            if (!sorteosActivosPorServicio.has(servicioId)) {
              sorteosActivosPorServicio.set(servicioId, []);
            }
            sorteosActivosPorServicio.get(servicioId).push({
              sorteo_id: Number(row.sorteo_id),
              nombre: row.sorteo_nombre,
              bloque_fecha_id: Number(row.bloque_fecha_id),
              bloque_nombre: row.bloque_nombre,
              fecha_inicio: formatearFechaSQL(row.fecha_inicio),
              fecha_fin: formatearFechaSQL(row.fecha_fin),
              recursos_disponibles: Number(row.recursos_disponibles)
            });
          });
        } catch (error) {
          if (!esErrorTemporadaAltaNoMigrada(error)) {
            throw error;
          }
        }
      }

      // Mapear imagenes por servicio_id
      const imagenesConUrlPorServicio = await Promise.all(
        imagenes.map(async (img) => {
          try {
            return {
              ...img,
              archivo_url: await getSignedFileUrlFromS3(img.archivo),
            };
          } catch (error) {
            console.error("Error generando URL firmada para imagen de servicio:", error);
            return {
              ...img,
              archivo_url: null,
            };
          }
        })
      );

      const imagenesPorServicio = {};
      imagenesConUrlPorServicio.forEach((img) => {
        if (!imagenesPorServicio[img.servicio_id]) {
          imagenesPorServicio[img.servicio_id] = [];
        }
        imagenesPorServicio[img.servicio_id].push({
          id: img.id,
          archivo: img.archivo_url,
        });
      });

      // Agregar campo imagenes y precios a cada servicio
      const serviciosConImagenes = await Promise.all(servicios.map(async (servicio) => {
        // Calcular precios solo si se proporcionan las fechas y al menos una persona
        const { precio_minimo, precio_maximo } = criteriosDisponibilidad
          ? await estimarRangoPrecioServicio(db, servicio, criteriosDisponibilidad, cabecera)
          : { precio_minimo: null, precio_maximo: null };

        const disponibilidadBase = disponibilidadPorServicio.get(Number(servicio.id)) || null;
        let calendario = null;

        if (criteriosDisponibilidad && disponibilidadBase) {
          calendario = {
            fechas_habilitadas: [],
            rangos_disponibles: [],
          };

          if (disponibilidadBase.sin_disponibilidad) {
            calendario = await obtenerCalendarioAlternativoServicio(db, {
              servicioId: Number(servicio.id),
              fechaInicio: criteriosDisponibilidad.fecha_inicio,
              fechaFin: criteriosDisponibilidad.fecha_fin,
              adultos: criteriosDisponibilidad.adultos,
              ninos: criteriosDisponibilidad.ninos,
              bebes: criteriosDisponibilidad.bebes,
              totalPersonas: criteriosDisponibilidad.total_personas,
              departamentalId: cabecera.departamental_id,
              horizonteDias: 45,
              maxResultados: 12,
              holdIdExcluir,
              incluirNoches: false,
            });
          }
        }

        const respuestaServicio = {
          ...servicio,
          tipo: servicio.tipo_codigo,
          imagenes: imagenesPorServicio[servicio.id] || [],
          precio_minimo,
          precio_maximo,
        };

        if (disponibilidadBase) {
          const disponibilidad = {
            disponibles: disponibilidadBase.disponibles,
            lugares_disponibles: disponibilidadBase.disponibles,
            cupo_disponible: disponibilidadBase.disponibles,
            total: disponibilidadBase.total,
            total_disponibles: disponibilidadBase.total,
            ultimos_lugares: disponibilidadBase.ultimos_lugares,
            sin_disponibilidad: disponibilidadBase.sin_disponibilidad,
            actualizado_en: disponibilidadBase.actualizado_en,
            calendario: calendario || {
              fechas_habilitadas: [],
              rangos_disponibles: [],
            },
          };

          respuestaServicio.disponibilidad = disponibilidad;
          respuestaServicio.disponibles = disponibilidad.disponibles;
          respuestaServicio.lugares_disponibles = disponibilidad.disponibles;
          respuestaServicio.cupo_disponible = disponibilidad.disponibles;
          respuestaServicio.total_disponibles = disponibilidad.total;
        }

        const sorteosServicio = sorteosActivosPorServicio.get(Number(servicio.id)) || [];
        const bloquesServicio = bloquesDisponiblesPorServicio.get(Number(servicio.id)) || [];
        if (bloquesServicio.length > 0) {
          respuestaServicio.bloques_disponibles = bloquesServicio;
        }

        if (sorteosServicio.length > 0) {
          respuestaServicio.sorteo_activo = sorteosServicio[0];
          respuestaServicio.sorteos_activos = sorteosServicio;
          respuestaServicio.modalidades_disponibles = Array.from(new Set([
            "FECHA_LIBRE",
            ...bloquesServicio.map((bloque) => bloque.modalidad),
            "SORTEO"
          ]));
        } else {
          respuestaServicio.modalidades_disponibles = Array.from(new Set([
            "FECHA_LIBRE",
            ...bloquesServicio.map((bloque) => bloque.modalidad)
          ]));
        }

        return respuestaServicio;
      }));
      res.status(200).json(serviciosConImagenes);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los servicios");
  }
});

function responderErrorHold(res, error) {
  const status = Number(error?.statusCode);
  if (!Number.isInteger(status) || status < 400 || status > 599) return false;
  const payload = {
    message: error.message,
    codigo: error.codigo || "HOLD_ERROR",
  };
  if (error.detalles && typeof error.detalles === "object") {
    Object.assign(payload, error.detalles);
  }
  res.status(status).json(payload);
  return true;
}

async function resolverHoldIdExcluir(connection, cabecera, holdToken) {
  if (holdToken === undefined || holdToken === null || holdToken === "") return null;
  return obtenerHoldIdActivoPorToken(connection, {
    actorUsuarioId: cabecera.id,
    holdToken,
  });
}

function emitirInvalidacionDisponibilidad(req, hold, motivo) {
  const evento = crearEventoInvalidacionHold(hold, motivo);
  if (evento) req.app.get("io")?.emit("servicios:disponibilidad:invalidada", evento);
}

function puedeUsarHoldsTurismo(cabecera) {
  return ["admin", "departamental", "afiliado"].includes(cabecera?.rol)
    && tieneAreaTurismo(cabecera);
}

router.get("/turismo/reserva-elegibilidad", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!puedeUsarHoldsTurismo(cabecera)) return res.status(403).json({ message: "No autorizado" });
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const { esRolCargaAdministrativa, usuarioReservaId, grupoReserva, requiereAprobacionTitular } = await resolverTitularReservaAlta(
      connection, cabecera, req.query.usuario_id, { validarCbuObligatorio: false });
    // Sólo para el staff que carga: si nunca entró a Mi AJB, no va a ver el aviso para firmar.
    const ingresoMiAjb = esRolCargaAdministrativa
      ? await reservasFirma.consultarIngresoMiAjb(connection, usuarioReservaId)
      : undefined;
    // La misma regla que el envío («una sola reserva Iniciada a la vez»), avisada
    // antes de empezar: si no, la persona la descubría al tocar «Enviar», después
    // de apartar el lugar, cargar a todos y firmar. Una reserva que espera la firma
    // y al firmarse queda Iniciada también cuenta.
    let reservaIniciada = null;
    if (!esRolCargaAdministrativa && obtenerEstadoAltaTurismo(cabecera.rol) === ESTADO_INICIADA) {
      const iniciada = await asegurarSinReservaIniciadaAfiliado(connection, usuarioReservaId);
      const firmaPendiente = iniciada ? null : await reservasFirma.buscarFirmaPendienteIniciada(connection, usuarioReservaId);
      const existente = iniciada || firmaPendiente;
      if (existente) {
        reservaIniciada = {
          id: Number(existente.id),
          estado: existente.estado || null,
          servicio: existente.servicio || null,
          recurso: existente.recurso || null,
          fecha_inicio: existente.fecha_inicio || null,
          fecha_fin: existente.fecha_fin || null,
          espera_firma: !iniciada,
        };
      }
    }
    await connection.commit();
    return res.json({ puede_reservar: grupoReserva.cbuCompleto, cbu_completo: grupoReserva.cbuCompleto,
      requiere_aprobacion_titular: requiereAprobacionTitular, titular_usuario_id: Number(grupoReserva.titular.id),
      mensaje: grupoReserva.cbuCompleto ? null : MENSAJE_CBU,
      reserva_iniciada: reservaIniciada,
      ...(ingresoMiAjb === undefined ? {} : { ingreso_mi_ajb: ingresoMiAjb }) });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    return res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "No se pudo verificar el perfil", codigo: error.codigo });
  } finally { if (connection) connection.release(); }
});

router.get("/reservas/aprobaciones-titular", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) return res.status(403).json({ message: "No autorizado" });
    const db = mysqlConnection.promise();
    const [reservas] = await db.query(
      `SELECT r.id, er.nombre AS estado, u.nombre AS solicitante_nombre, u.apellido AS solicitante_apellido,
              COALESCE(s.nombre, 'Convenio hotelero') AS servicio, COALESCE(rec.nombre, ch.nombre) AS recurso,
              DATE_FORMAT(r.fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
              DATE_FORMAT(r.fecha_fin, '%Y-%m-%d') AS fecha_fin, r.precio_total, r.modalidad,
              a.fecha_solicitud, a.vence_en, a.correo_enviado_en
         FROM reserva_aprobacion_titular a INNER JOIN reserva r ON r.id = a.reserva_id
         INNER JOIN estado_reserva er ON er.id = r.estado_reserva_id
         INNER JOIN usuario u ON u.id = a.solicitante_usuario_id
         LEFT JOIN recurso rec ON rec.id = r.recurso_id
         LEFT JOIN servicio s ON s.id = COALESCE(r.servicio_id, rec.servicio_id)
         LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
        WHERE a.titular_usuario_id = ? AND a.decision = 'PENDIENTE' AND er.nombre = ?
          AND (a.vence_en IS NULL OR a.vence_en > NOW())
        ORDER BY a.fecha_solicitud DESC LIMIT 100`, [cabecera.id, ESTADO_PENDIENTE_TITULAR]);
    // La tarjeta muestra quiénes viajan: el aviso le pide al titular que los revise.
    const personas = await obtenerPersonasSolicitudes(db, reservas.map((reserva) => reserva.id));
    return res.json({ reservas: reservas.map((reserva) => ({
      ...reserva, personas: personas.get(Number(reserva.id)) || [], puede_aprobar_titular: true,
    })) });
  } catch (error) {
    registrarErrorRuta(error);
    return res.status(500).json({ message: "No se pudieron cargar las solicitudes de tus familiares" });
  }
});

router.put("/reserva/:id/aprobacion-titular", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) return res.status(403).json({ message: "No autorizado" });
    const reservaId = normalizarIdPositivo(req.params.id);
    if (!reservaId) return res.status(400).json({ message: "Reserva inválida" });
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const reserva = await decidirSolicitudTitular(connection, { reservaId, actorId: cabecera.id, accion: req.body.accion });
    if (reserva.vencida) {
      // Venció el plazo: la baja queda firme y se le explica al titular.
      await connection.commit();
      emitirInvalidacionDisponibilidad(req, reserva, "RESERVA_RESPUESTA_TITULAR");
      return res.status(409).json({
        message: "Venció el plazo para responder: la solicitud se dio de baja y se liberó el lugar.",
        codigo: "APROBACION_TITULAR_VENCIDA",
      });
    }
    if (req.body.accion === "APROBAR") {
      await notificarStaffTurismo(connection, cabecera.departamental_id, "RESERVA_TITULAR_APROBADA",
        `Reserva T-${reservaId} aprobada por el titular`, "El titular aprobó la solicitud de su familiar. Ya está disponible para gestión administrativa.",
        { reserva_id: reservaId, estado: reserva.estado }, cabecera.id);
    }
    await connection.commit();
    emitirInvalidacionDisponibilidad(req, reserva, "RESERVA_RESPUESTA_TITULAR");
    return res.json({ success: true, reserva: { id: reservaId, estado: reserva.estado }, estado: reserva.estado });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    return res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "No se pudo responder la solicitud", codigo: error.codigo });
  } finally { if (connection) connection.release(); }
});

router.post("/turismo/reserva-holds", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!puedeUsarHoldsTurismo(cabecera)) {
      return res.status(401).json({ message: "No autorizado", codigo: "HOLD_NO_AUTORIZADO" });
    }
    const actorId = normalizarIdPositivo(cabecera.id);
    const titularId = cabecera.rol === "afiliado"
      ? actorId
      : normalizarIdPositivo(req.body.titular_usuario_id ?? req.body.usuario_id);
    await resolverTitularReservaAlta(mysqlConnection.promise(), cabecera, titularId);
    const resultado = await adquirirHoldTurismo(mysqlConnection.promise(), {
      actorUsuarioId: actorId,
      actorRol: cabecera.rol,
      actorDepartamentalId: cabecera.departamental_id,
      titularUsuarioId: titularId,
      servicioId: req.body.servicio_id,
      recursoId: req.body.recurso_id,
      bloqueFechaId: req.body.bloque_fecha_id,
      modalidad: req.body.modalidad,
      fechaInicio: req.body.fecha_inicio,
      fechaFin: req.body.fecha_fin,
      totalPersonas: req.body.total_personas ?? (
        Number(req.body.adultos || 0) + Number(req.body.ninos || 0) + Number(req.body.bebes || 0) || null
      ),
      holdToken: req.body.hold_token,
      // Latido (v2): sólo los bundles que lo declaran reciben el plazo corto.
      soportaLatido: req.body.soporta_latido === true,
      reanudar: req.body.reanudar === true,
      reemplazarHoldPropio: req.body.reemplazar_hold_propio === true,
    });
    const {
      creado,
      hold_anterior: holdAnterior,
      hold_liberado: holdLiberado,
      ...respuesta
    } = resultado;
    if (holdLiberado) emitirInvalidacionDisponibilidad(req, holdLiberado, "HOLD_LIBERADO");
    if (holdAnterior) emitirInvalidacionDisponibilidad(req, holdAnterior, "HOLD_REEMPLAZADO");
    emitirInvalidacionDisponibilidad(req, respuesta, respuesta.reemplazado ? "HOLD_REEMPLAZADO" : "HOLD_CREADO");
    return res.status(creado ? 201 : 200).json(respuesta);
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    return res.status(500).json({ message: "No pudimos guardar temporalmente el alojamiento.", codigo: "HOLD_ERROR_INTERNO" });
  }
});

router.get(["/turismo/reserva-holds", "/turismo/reserva-holds/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!puedeUsarHoldsTurismo(cabecera)) {
      return res.status(401).json({ message: "No autorizado", codigo: "HOLD_NO_AUTORIZADO" });
    }
    const resultado = await obtenerEstadoHold(mysqlConnection.promise(), {
      actorUsuarioId: cabecera.id,
      holdId: req.params.id || null,
    });
    if (req.params.id && !resultado.hold) {
      return res.status(404).json({ message: "Reserva temporal no encontrada.", codigo: "HOLD_NO_ENCONTRADO" });
    }
    return res.status(200).json(resultado);
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    return res.status(500).json({ message: "No pudimos consultar la reserva temporal.", codigo: "HOLD_ERROR_INTERNO" });
  }
});

router.delete("/turismo/reserva-holds/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!puedeUsarHoldsTurismo(cabecera)) {
      return res.status(401).json({ message: "No autorizado", codigo: "HOLD_NO_AUTORIZADO" });
    }
    const resultado = await liberarHoldTurismo(mysqlConnection.promise(), {
      actorUsuarioId: cabecera.id,
      holdId: req.params.id,
      holdToken: req.body?.hold_token,
    });
    emitirInvalidacionDisponibilidad(req, resultado.hold, resultado.estado === "VENCIDO" ? "HOLD_VENCIDO" : "HOLD_LIBERADO");
    const { hold: _hold, ...respuesta } = resultado;
    return res.status(200).json(respuesta);
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    return res.status(500).json({ message: "No pudimos liberar la reserva temporal.", codigo: "HOLD_ERROR_INTERNO" });
  }
});

// Latido del formulario de reserva: body { hold_token, segundo_plano? }.
// Nunca revive un hold; los códigos HOLD_LATIDO_PERDIDO (409), HOLD_VENCIDO
// (410), HOLD_REEMPLAZADO (409) y HOLD_NO_ACTIVO (409) le dicen al front qué hacer.
router.post("/turismo/reserva-holds/:id/latido", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!puedeUsarHoldsTurismo(cabecera)) {
      return res.status(401).json({ message: "No autorizado", codigo: "HOLD_NO_AUTORIZADO" });
    }
    const resultado = await renovarLatidoHoldTurismo(mysqlConnection.promise(), {
      actorUsuarioId: cabecera.id,
      holdId: req.params.id,
      holdToken: req.body?.hold_token,
      segundoPlano: req.body?.segundo_plano === true,
    });
    return res.status(200).json(resultado);
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    return res.status(500).json({ message: "No pudimos renovar la reserva temporal.", codigo: "HOLD_ERROR_INTERNO" });
  }
});

router.get("/turismo/propuestas", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "admin-central", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const propuestas = await obtenerPropuestasTurismo(mysqlConnection.promise());
    res.status(200).json(propuestas);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener las propuestas de turismo");
  }
});

router.get("/admin/turismo/propuestas", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const propuestas = await obtenerPropuestasTurismo(mysqlConnection.promise());
    res.status(200).json(propuestas);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener las propuestas de turismo");
  }
});

router.put("/admin/turismo/propuestas/:id", verifyToken, manejarUploadTurismoPropuesta, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const propuestaId = normalizarIdPositivo(req.params.id);
    if (!propuestaId) {
      return res.status(400).json("ID invalido");
    }

    const titulo = normalizarTexto(req.body.titulo);
    const link = normalizarTexto(req.body.link);
    if (!titulo || !link) {
      return res.status(400).json("Titulo y link son requeridos");
    }
    if (!/^https?:\/\//i.test(link)) {
      return res.status(400).json("El link debe comenzar con http:// o https://");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [existentes] = await connection.query(
      "SELECT * FROM turismo_propuesta WHERE id = ? LIMIT 1 FOR UPDATE",
      [propuestaId]
    );
    if (existentes.length === 0) {
      await connection.rollback();
      return res.status(404).json("Propuesta de turismo no encontrada");
    }

    let imagenArchivo = existentes[0].imagen_archivo;
    if (req.file) {
      imagenArchivo = await subirImagenTurismoPropuesta(req.file);
    }

    await connection.query(
      `
        UPDATE turismo_propuesta
        SET titulo = ?,
            link = ?,
            imagen_archivo = ?
        WHERE id = ?
      `,
      [titulo, link, imagenArchivo, propuestaId]
    );

    await connection.commit();

    const propuestas = await obtenerPropuestasTurismo(mysqlConnection.promise(), propuestaId);
    res.status(200).json(propuestas[0]);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar la propuesta de turismo");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.get("/turismo/testimonios", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "admin-central", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const testimonios = await obtenerTestimoniosTurismo(mysqlConnection.promise(), { soloActivos: true });
    res.status(200).json(testimonios);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los testimonios de turismo");
  }
});

router.get("/admin/turismo/testimonios", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const testimonios = await obtenerTestimoniosTurismo(mysqlConnection.promise());
    res.status(200).json(testimonios);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los testimonios de turismo");
  }
});

router.post("/admin/turismo/testimonios", verifyToken, manejarUploadTurismoTestimonio, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const datos = validarDatosTestimonioTurismo(req.body);
    if (datos.error) {
      return res.status(400).json(datos.error);
    }

    let fotoArchivo = null;
    if (req.file) {
      fotoArchivo = await subirFotoTurismoTestimonio(req.file);
    }

    const db = mysqlConnection.promise();
    const [resultado] = await db.query(
      `
        INSERT INTO turismo_testimonio (nombre, localidad, estrellas, comentario, foto_archivo, activo, orden)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [datos.nombre, datos.localidad, datos.estrellas, datos.comentario, fotoArchivo, datos.activo, datos.orden]
    );

    const testimonios = await obtenerTestimoniosTurismo(db, { testimonioId: resultado.insertId });
    res.status(201).json(testimonios[0]);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al crear el testimonio de turismo");
  }
});

router.put("/admin/turismo/testimonios/:id", verifyToken, manejarUploadTurismoTestimonio, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const testimonioId = normalizarIdPositivo(req.params.id);
    if (!testimonioId) {
      return res.status(400).json("ID invalido");
    }

    const datos = validarDatosTestimonioTurismo(req.body);
    if (datos.error) {
      return res.status(400).json(datos.error);
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [existentes] = await connection.query(
      "SELECT * FROM turismo_testimonio WHERE id = ? LIMIT 1 FOR UPDATE",
      [testimonioId]
    );
    if (existentes.length === 0) {
      await connection.rollback();
      return res.status(404).json("Testimonio de turismo no encontrado");
    }

    let fotoArchivo = existentes[0].foto_archivo;
    if (req.file) {
      fotoArchivo = await subirFotoTurismoTestimonio(req.file);
    } else if (normalizarBoolean(req.body.quitar_foto)) {
      fotoArchivo = null;
    }

    await connection.query(
      `
        UPDATE turismo_testimonio
        SET nombre = ?,
            localidad = ?,
            estrellas = ?,
            comentario = ?,
            foto_archivo = ?,
            activo = ?,
            orden = ?
        WHERE id = ?
      `,
      [datos.nombre, datos.localidad, datos.estrellas, datos.comentario, fotoArchivo, datos.activo, datos.orden, testimonioId]
    );

    await connection.commit();

    const testimonios = await obtenerTestimoniosTurismo(mysqlConnection.promise(), { testimonioId });
    res.status(200).json(testimonios[0]);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar el testimonio de turismo");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.delete("/admin/turismo/testimonios/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const testimonioId = normalizarIdPositivo(req.params.id);
    if (!testimonioId) {
      return res.status(400).json("ID invalido");
    }

    const db = mysqlConnection.promise();
    const [resultado] = await db.query(
      "DELETE FROM turismo_testimonio WHERE id = ?",
      [testimonioId]
    );

    if (resultado.affectedRows === 0) {
      return res.status(404).json("Testimonio de turismo no encontrado");
    }

    res.status(200).json({ id: testimonioId });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al eliminar el testimonio de turismo");
  }
});

router.get("/admin/convenios-hoteleros", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const db = mysqlConnection.promise();
    const [hoteles] = await db.query(`
      SELECT
        id,
        servicio_id,
        nombre,
        ciudad,
        provincia,
        coordenadas_maps,
        latitud,
        longitud,
        descripcion,
        tarifario_pdf_archivo,
        activo,
        fecha_creacion,
        fecha_modificacion
      FROM convenio_hotel
      ORDER BY nombre ASC
    `);

    const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(
      db,
      hoteles.map((hotel) => hotel.id),
      { incluirImagenesServicio: true }
    );
    const respuesta = await Promise.all(hoteles.map((hotel) => (
      firmarConvenioHotel(hotel, imagenesPorHotel.get(Number(hotel.id)) || [])
    )));

    res.status(200).json(respuesta);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los convenios hoteleros");
  }
});

router.get("/admin/convenios-hoteleros/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const hotelId = normalizarIdPositivo(req.params.id);
    if (!hotelId) {
      return res.status(400).json("ID invalido");
    }

    const db = mysqlConnection.promise();
    const [hoteles] = await db.query(
      `
        SELECT
          id,
          servicio_id,
          nombre,
          ciudad,
          provincia,
          coordenadas_maps,
          latitud,
          longitud,
          descripcion,
          tarifario_pdf_archivo,
          activo,
          fecha_creacion,
          fecha_modificacion
        FROM convenio_hotel
        WHERE id = ?
        LIMIT 1
      `,
      [hotelId]
    );

    if (hoteles.length === 0) {
      return res.status(404).json("Convenio hotelero no encontrado");
    }

    const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(
      db,
      [hotelId],
      { incluirImagenesServicio: true }
    );
    const respuesta = await firmarConvenioHotel(hoteles[0], imagenesPorHotel.get(hotelId) || []);

    res.status(200).json(respuesta);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el convenio hotelero");
  }
});

router.post("/admin/convenios-hoteleros", verifyToken, manejarUploadConvenioHotel, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    return res.status(409).json({
      message: "Crea los convenios desde Gestion de Turismo para mantener servicio, alcance e historial sincronizados",
      codigo: "CONVENIO_GESTION_CATALOGO_REQUERIDA",
    });

    const nombre = normalizarTexto(req.body.nombre);
    const ciudad = normalizarTexto(req.body.ciudad);
    const provincia = normalizarTexto(req.body.provincia);
    const coordenadasMaps = normalizarTexto(req.body.coordenadas_maps);
    const descripcion = normalizarTexto(req.body.descripcion);
    const latitud = normalizarNumeroNullable(req.body.latitud);
    const longitud = normalizarNumeroNullable(req.body.longitud);
    const activo = req.body.activo === undefined ? 1 : normalizarBooleanoBinarioEstricto(req.body.activo);
    const fotos = req.files?.fotos || [];
    const pdf = req.files?.tarifario_pdf?.[0] || null;

    if (!nombre || !ciudad || !provincia || !coordenadasMaps) {
      return res.status(400).json("Nombre, ciudad, provincia y coordenadas son requeridos");
    }
    if (activo === null
      || (req.body.latitud !== undefined && req.body.latitud !== "" && latitud === null)
      || (req.body.longitud !== undefined && req.body.longitud !== "" && longitud === null)
      || (latitud !== null && (latitud < -90 || latitud > 90))
      || (longitud !== null && (longitud < -180 || longitud > 180))) {
      return res.status(400).json("Coordenadas o estado activo inválidos");
    }
    if (fotos.length > 10) {
      return res.status(400).json("Se pueden subir hasta 10 fotos");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    let tarifarioPdfArchivo = null;
    if (pdf) {
      tarifarioPdfArchivo = await subirArchivoConvenioHotel(pdf, "tarifario");
    }

    const [result] = await connection.query(
      `
        INSERT INTO convenio_hotel (
          nombre,
          ciudad,
          provincia,
          coordenadas_maps,
          latitud,
          longitud,
          descripcion,
          tarifario_pdf_archivo,
          activo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [nombre, ciudad, provincia, coordenadasMaps, latitud, longitud, descripcion || null, tarifarioPdfArchivo, activo]
    );

    const hotelId = result.insertId;
    for (let index = 0; index < fotos.length; index++) {
      const archivo = await subirArchivoConvenioHotel(fotos[index], "foto");
      await connection.query(
        "INSERT INTO convenio_hotel_imagen (convenio_hotel_id, archivo, orden) VALUES (?, ?, ?)",
        [hotelId, archivo, index]
      );
    }

    await connection.commit();

    const [hoteles] = await mysqlConnection.promise().query(
      "SELECT * FROM convenio_hotel WHERE id = ?",
      [hotelId]
    );
    const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(mysqlConnection.promise(), [hotelId]);
    const respuesta = await firmarConvenioHotel(hoteles[0], imagenesPorHotel.get(hotelId) || []);

    res.status(201).json(respuesta);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error al crear el convenio hotelero");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/admin/convenios-hoteleros/:id", verifyToken, manejarUploadConvenioHotel, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const hotelId = normalizarIdPositivo(req.params.id);
    if (!hotelId) {
      return res.status(400).json("ID invalido");
    }

    const nombre = normalizarTexto(req.body.nombre);
    const ciudad = normalizarTexto(req.body.ciudad);
    const provincia = normalizarTexto(req.body.provincia);
    const coordenadasMaps = normalizarTexto(req.body.coordenadas_maps);
    const descripcion = normalizarTexto(req.body.descripcion);
    const latitud = normalizarNumeroNullable(req.body.latitud);
    const longitud = normalizarNumeroNullable(req.body.longitud);
    const activo = req.body.activo === undefined ? 1 : normalizarBooleanoBinarioEstricto(req.body.activo);
    const fotos = req.files?.fotos || [];
    const pdf = req.files?.tarifario_pdf?.[0] || null;

    if (!nombre || !ciudad || !provincia || !coordenadasMaps) {
      return res.status(400).json("Nombre, ciudad, provincia y coordenadas son requeridos");
    }
    if (activo === null
      || (req.body.latitud !== undefined && req.body.latitud !== "" && latitud === null)
      || (req.body.longitud !== undefined && req.body.longitud !== "" && longitud === null)
      || (latitud !== null && (latitud < -90 || latitud > 90))
      || (longitud !== null && (longitud < -180 || longitud > 180))) {
      return res.status(400).json("Coordenadas o estado activo inválidos");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [existentes] = await connection.query(
      "SELECT * FROM convenio_hotel WHERE id = ? LIMIT 1 FOR UPDATE",
      [hotelId]
    );
    if (existentes.length === 0) {
      await connection.rollback();
      return res.status(404).json("Convenio hotelero no encontrado");
    }
    if (existentes[0].servicio_id) {
      await connection.rollback();
      return res.status(409).json({
        message: "Este convenio esta vinculado al catalogo. Editalo desde Gestion de Turismo",
        codigo: "CONVENIO_GESTION_CATALOGO_REQUERIDA",
        servicio_id: Number(existentes[0].servicio_id),
      });
    }

    const [imagenesActuales] = await connection.query(
      "SELECT id FROM convenio_hotel_imagen WHERE convenio_hotel_id = ? ORDER BY orden ASC, id ASC",
      [hotelId]
    );
    const imagenesSolicitadas = parseArrayDesdeFormulario(req.body.imagenes_existentes);
    const envioListaImagenes = Object.prototype.hasOwnProperty.call(req.body, "imagenes_existentes");
    const idsSolicitados = imagenesSolicitadas
      .map((item) => normalizarIdPositivo(typeof item === "object" ? item.id : item))
      .filter(Boolean);
    const idsActuales = imagenesActuales.map((imagen) => Number(imagen.id));
    const idsAConservar = envioListaImagenes
      ? idsSolicitados.filter((id) => idsActuales.includes(id))
      : idsActuales;

    if (idsAConservar.length + fotos.length > 10) {
      await connection.rollback();
      return res.status(400).json("Se pueden conservar/subir hasta 10 fotos");
    }

    if (envioListaImagenes) {
      if (idsAConservar.length > 0) {
        const placeholders = idsAConservar.map(() => "?").join(",");
        await connection.query(
          `DELETE FROM convenio_hotel_imagen WHERE convenio_hotel_id = ? AND id NOT IN (${placeholders})`,
          [hotelId, ...idsAConservar]
        );
      } else {
        await connection.query(
          "DELETE FROM convenio_hotel_imagen WHERE convenio_hotel_id = ?",
          [hotelId]
        );
      }

      for (let index = 0; index < idsAConservar.length; index++) {
        await connection.query(
          "UPDATE convenio_hotel_imagen SET orden = ? WHERE id = ? AND convenio_hotel_id = ?",
          [index, idsAConservar[index], hotelId]
        );
      }
    }

    let tarifarioPdfArchivo = existentes[0].tarifario_pdf_archivo || null;
    if (pdf) {
      tarifarioPdfArchivo = await subirArchivoConvenioHotel(pdf, "tarifario");
    }

    await connection.query(
      `
        UPDATE convenio_hotel
        SET nombre = ?,
            ciudad = ?,
            provincia = ?,
            coordenadas_maps = ?,
            latitud = ?,
            longitud = ?,
            descripcion = ?,
            tarifario_pdf_archivo = ?,
            activo = ?
        WHERE id = ?
      `,
      [nombre, ciudad, provincia, coordenadasMaps, latitud, longitud, descripcion || null, tarifarioPdfArchivo, activo, hotelId]
    );

    const ordenInicial = idsAConservar.length;
    for (let index = 0; index < fotos.length; index++) {
      const archivo = await subirArchivoConvenioHotel(fotos[index], "foto");
      await connection.query(
        "INSERT INTO convenio_hotel_imagen (convenio_hotel_id, archivo, orden) VALUES (?, ?, ?)",
        [hotelId, archivo, ordenInicial + index]
      );
    }

    await connection.commit();

    const [hoteles] = await mysqlConnection.promise().query(
      "SELECT * FROM convenio_hotel WHERE id = ?",
      [hotelId]
    );
    const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(mysqlConnection.promise(), [hotelId]);
    const respuesta = await firmarConvenioHotel(hoteles[0], imagenesPorHotel.get(hotelId) || []);

    res.status(200).json(respuesta);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar el convenio hotelero");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.patch("/admin/convenios-hoteleros/:id/activo", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const hotelId = normalizarIdPositivo(req.params.id);
    if (!hotelId) {
      return res.status(400).json("ID invalido");
    }

    const [[hotel]] = await mysqlConnection.promise().query(
      "SELECT servicio_id FROM convenio_hotel WHERE id = ? LIMIT 1",
      [hotelId]
    );
    if (!hotel) return res.status(404).json("Convenio hotelero no encontrado");
    if (hotel.servicio_id) {
      return res.status(409).json({
        message: "Este convenio esta vinculado al catalogo. Editalo desde Gestion de Turismo",
        codigo: "CONVENIO_GESTION_CATALOGO_REQUERIDA",
        servicio_id: Number(hotel.servicio_id),
      });
    }

    const activo = normalizarBooleanActivo(req.body.activo, true);
    const [result] = await mysqlConnection.promise().query(
      "UPDATE convenio_hotel SET activo = ? WHERE id = ?",
      [activo, hotelId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json("Convenio hotelero no encontrado");
    }

    res.status(200).json({ message: "Convenio hotelero actualizado", activo: activo === 1 });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar el estado del convenio hotelero");
  }
});

router.get("/convenios-hoteleros", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "admin-central", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const ciudad = normalizarTexto(req.query.ciudad || req.query.lugar);
    const visibilidad = construirCatalogoServicioSql(cabecera);
    const params = [...visibilidad.params];
    let filtroCiudad = "";
    if (ciudad) {
      filtroCiudad = "AND ciudad = ?";
      params.push(ciudad);
    }

    const db = mysqlConnection.promise();
    const [hoteles] = await db.query(
      `
        SELECT
          ch.id,
          ch.servicio_id,
          ch.nombre,
          ch.ciudad,
          ch.provincia,
          ch.coordenadas_maps,
          ch.latitud,
          ch.longitud,
          ch.descripcion,
          ch.tarifario_pdf_archivo,
          s.direccion,
          s.tarifario_pdf_url AS servicio_tarifario_pdf_url,
          s.formulario_adhesion_url,
          ch.activo,
          ch.fecha_creacion,
          ch.fecha_modificacion
        FROM convenio_hotel ch
        INNER JOIN servicio s ON s.id = ch.servicio_id
        INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id AND ts.codigo = 'CONVENIO_HOTELERO'
        WHERE ch.activo = 1 AND ${visibilidad.sql}
          ${filtroCiudad}
        ORDER BY ch.nombre ASC
      `,
      params
    );

    const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(
      db,
      hoteles.map((hotel) => hotel.id),
      { incluirImagenesServicio: true }
    );
    const respuesta = await Promise.all(hoteles.map((hotel) => (
      firmarConvenioHotel(hotel, imagenesPorHotel.get(Number(hotel.id)) || [])
    )));

    res.status(200).json(respuesta);
  } catch (error) {
    registrarErrorRuta(error);
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return res.status(200).json([]);
    }
    res.status(500).json("Error al obtener los convenios hoteleros");
  }
});

router.get("/convenios-hoteleros/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "admin-central", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const hotelId = normalizarIdPositivo(req.params.id);
    if (!hotelId) {
      return res.status(400).json("ID invalido");
    }

    const db = mysqlConnection.promise();
    const visibilidad = construirVisibilidadServicioSql(cabecera, "s");
    const [hoteles] = await db.query(
      `
        SELECT
          ch.id,
          ch.servicio_id,
          ch.nombre,
          ch.ciudad,
          ch.provincia,
          ch.coordenadas_maps,
          ch.latitud,
          ch.longitud,
          ch.descripcion,
          ch.tarifario_pdf_archivo,
          s.direccion,
          s.tarifario_pdf_url AS servicio_tarifario_pdf_url,
          s.formulario_adhesion_url,
          ch.activo,
          ch.fecha_creacion,
          ch.fecha_modificacion
        FROM convenio_hotel ch
        INNER JOIN servicio s ON s.id = ch.servicio_id
        INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id AND ts.codigo = 'CONVENIO_HOTELERO'
        WHERE ch.id = ? AND ch.activo = 1 AND ${visibilidad.sql}
        LIMIT 1
      `,
      [hotelId, ...visibilidad.params]
    );

    if (hoteles.length === 0) {
      return res.status(404).json("Convenio hotelero no encontrado");
    }

    const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(
      db,
      [hotelId],
      { incluirImagenesServicio: true }
    );
    const respuesta = await firmarConvenioHotel(hoteles[0], imagenesPorHotel.get(hotelId) || []);

    res.status(200).json(respuesta);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el convenio hotelero");
  }
});

// Precio total estimado de las tarjetas de la búsqueda de turismo. El catálogo se
// pide sin fechas (la disponibilidad va por /servicios/disponibilidad, separada
// entre servicios grupales y de sólo titular); esto completa el precio con las
// fechas y el grupo buscados, una sola vez por búsqueda.
const MAXIMO_SERVICIOS_PRECIOS = 60;
router.get("/servicios/precios", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      !(
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental" ||
        cabecera.rol === "admin-central"
      ) || !tieneAreaTurismo(cabecera)
    ) {
      return res.status(401).json("No autorizado");
    }

    const parseo = parsearParametrosBusquedaDisponibilidad(req.query, {
      requireFechas: true,
      requirePersonas: true,
    });
    if (parseo.error) {
      return res.status(422).json(parseo.error);
    }

    const servicioIds = parsearServicioIdsCsv(req.query.servicio_ids).slice(0, MAXIMO_SERVICIOS_PRECIOS);
    if (!servicioIds.length) return res.status(200).json([]);

    const db = mysqlConnection.promise();
    const visibilidad = construirVisibilidadServicioSql(cabecera, "s");
    const [servicios] = await db.query(
      `SELECT s.id, s.modelo_tarifa FROM servicio s INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
        WHERE ${visibilidad.sql} AND s.id IN (${servicioIds.map(() => "?").join(",")})
          AND ts.activo = 1 AND ts.codigo <> 'CONVENIO_HOTELERO'`,
      [...visibilidad.params, ...servicioIds]
    );

    const precios = [];
    for (const servicio of servicios) {
      try {
        const rango = await estimarRangoPrecioServicio(db, servicio, parseo.value, cabecera);
        precios.push({ servicio_id: Number(servicio.id), ...rango });
      } catch (error) {
        // Un servicio con tarifas rotas no deja a los demás sin precio.
        registrarErrorRuta(error, "turismo:precio-estimado");
        precios.push({ servicio_id: Number(servicio.id), precio_minimo: null, precio_maximo: null });
      }
    }
    res.status(200).json(precios);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al estimar los precios de los servicios");
  }
});

router.get("/servicios/disponibilidad", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental" ||
        cabecera.rol === "admin-central"
      ) && tieneAreaTurismo(cabecera)
    ) {
      const parseo = parsearParametrosBusquedaDisponibilidad(req.query, {
        requireFechas: true,
        requirePersonas: true,
      });

      if (parseo.error) {
        return res.status(422).json(parseo.error);
      }

      const servicioIds = parsearServicioIdsCsv(req.query.servicio_ids);
      const db = mysqlConnection.promise();
      const holdIdExcluir = await resolverHoldIdExcluir(db, cabecera, req.query.hold_token);
      const visibilidad = construirVisibilidadServicioSql(cabecera, "s");
      const condicionesVisibles = [visibilidad.sql];
      const parametrosVisibles = [...visibilidad.params];
      if (req.query.lugar) { condicionesVisibles.push("s.lugar = ?"); parametrosVisibles.push(req.query.lugar); }
      if (servicioIds.length) {
        condicionesVisibles.push(`s.id IN (${servicioIds.map(() => "?").join(",")})`);
        parametrosVisibles.push(...servicioIds);
      }
      const [serviciosVisibles] = await db.query(
        `SELECT s.id FROM servicio s INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
          WHERE ${condicionesVisibles.join(" AND ")} AND ts.activo = 1 AND ts.codigo <> 'CONVENIO_HOTELERO'`,
        parametrosVisibles
      );
      const servicioIdsVisibles = serviciosVisibles.map((servicio) => Number(servicio.id));
      if (!servicioIdsVisibles.length) return res.status(200).json([]);

      // Al editar una reserva, el snapshot no debe contarla como ocupación.
      // El afiliado solo puede excluir una reserva propia (el cupo real lo
      // valida igual el PUT dentro de la transacción).
      let reservaExcluirId = normalizarIdPositivo(req.query.reserva_excluir_id);
      if (reservaExcluirId !== null && cabecera.rol === "afiliado") {
        const [reservaExcluir] = await db.query(
          "SELECT usuario_id FROM reserva WHERE id = ?",
          [reservaExcluirId]
        );
        const duenioReserva = normalizarIdPositivo(reservaExcluir?.[0]?.usuario_id);
        if (duenioReserva === null || duenioReserva !== normalizarIdPositivo(cabecera.id)) {
          reservaExcluirId = null;
        }
      }

      const snapshot = await obtenerSnapshotDisponibilidad(db, {
        lugar: null,
        servicioIds: servicioIdsVisibles,
        fechaInicio: parseo.value.fecha_inicio,
        fechaFin: parseo.value.fecha_fin,
        adultos: parseo.value.adultos,
        ninos: parseo.value.ninos,
        bebes: parseo.value.bebes,
        totalPersonas: parseo.value.total_personas,
        departamentalId: cabecera.departamental_id,
        reservaExcluirId,
        holdIdExcluir,
      });

      res.status(200).json(snapshot);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener disponibilidad de servicios");
  }
});

router.get("/servicios/:id/disponibilidad", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental" ||
        cabecera.rol === "admin-central"
      ) && tieneAreaTurismo(cabecera)
    ) {
      const servicioId = normalizarIdPositivo(req.params.id);
      if (servicioId === null) {
        return res.status(404).json("Servicio inexistente");
      }

      const parseo = parsearParametrosBusquedaDisponibilidad(req.query, {
        requireFechas: true,
        requirePersonas: true,
      });

      if (parseo.error) {
        return res.status(422).json(parseo.error);
      }

      const db = mysqlConnection.promise();
      const holdIdExcluir = await resolverHoldIdExcluir(db, cabecera, req.query.hold_token);
      const servicioVisible = await servicioVisibleParaActor(db, cabecera, servicioId);
      if (!servicioVisible) return res.status(404).json("Servicio inexistente");
      const servicios = await obtenerServicios(db, { servicioId });
      if (servicios.length === 0) {
        return res.status(404).json("Servicio inexistente");
      }

      // Al editar, la propia reserva no cuenta como ocupación (solo si es del afiliado).
      let reservaExcluirId = normalizarIdPositivo(req.query.reserva_excluir_id);
      if (reservaExcluirId !== null && cabecera.rol === "afiliado") {
        const [reservaExcluir] = await db.query(
          "SELECT usuario_id FROM reserva WHERE id = ?",
          [reservaExcluirId]
        );
        const duenioReserva = normalizarIdPositivo(reservaExcluir?.[0]?.usuario_id);
        if (duenioReserva === null || duenioReserva !== normalizarIdPositivo(cabecera.id)) {
          reservaExcluirId = null;
        }
      }
      const horizonteDiasRaw = normalizarEnteroNoNegativoOpcional(req.query.horizonte_dias, 365);
      if (horizonteDiasRaw === undefined) {
        return res.status(400).json("El horizonte de fechas es inválido");
      }

      const calendario = await obtenerCalendarioAlternativoServicio(db, {
        servicioId,
        servicio: servicios[0],
        fechaInicio: parseo.value.fecha_inicio,
        fechaFin: parseo.value.fecha_fin,
        adultos: parseo.value.adultos,
        ninos: parseo.value.ninos,
        bebes: parseo.value.bebes,
        totalPersonas: parseo.value.total_personas,
        departamentalId: cabecera.departamental_id,
        holdIdExcluir,
        reservaExcluirId,
        ...(horizonteDiasRaw ? { horizonteDias: horizonteDiasRaw } : {}),
      });

      const horizonteBloquesDiasRaw = normalizarEnteroNoNegativoOpcional(
        req.query.horizonte_bloques_dias,
        180
      );
      if (horizonteBloquesDiasRaw === undefined) {
        return res.status(400).json("El horizonte de bloques es inválido");
      }
      const horizonteBloquesDias = horizonteBloquesDiasRaw ?? 0;
      const fechaInicioBloques = horizonteBloquesDias > 0
        ? sumarDiasFechaSQL(parseo.value.fecha_inicio, -horizonteBloquesDias)
        : parseo.value.fecha_inicio;
      const fechaFinBloques = horizonteBloquesDias > 0
        ? sumarDiasFechaSQL(parseo.value.fecha_fin, horizonteBloquesDias)
        : parseo.value.fecha_fin;

      const bloquesDisponiblesMap = await obtenerBloquesDisponiblesPorServicio(db, {
        servicioId,
        fechaInicio: fechaInicioBloques,
        fechaFin: fechaFinBloques,
        holdIdExcluir,
      });
      calendario.bloques_disponibles = bloquesDisponiblesMap.get(servicioId) || [];
      // Sin alternativas también es una respuesta válida: el front muestra el
      // aviso amable en lugar de tratarlo como error.
      res.status(200).json(calendario);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    if (responderErrorHold(res, error)) return;
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener fechas alternativas");
  }
});

router.get("/recursos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (["admin", "admin-central", "afiliado", "departamental"].includes(cabecera.rol) && tieneAreaTurismo(cabecera)) {
      const servicioId = req.query.servicio;
      const visibilidad = construirVisibilidadServicioSql(cabecera, "s");
      let query = `SELECT r.id, r.servicio_id, r.nombre, r.grupo_recurso_id,
                          r.codigo, r.categoria, r.descripcion, r.cupo_maximo
                     FROM recurso r INNER JOIN servicio s ON s.id = r.servicio_id
                    WHERE r.activo = 1 AND ${visibilidad.sql}`;
      let params = [...visibilidad.params];
      if (servicioId) {
        query += " AND r.servicio_id = ?";
        params.push(servicioId);
      }
      query += " ORDER BY r.categoria, r.orden, r.nombre";
      const [rows] = await mysqlConnection.promise().query(query, params);
      res.status(200).json(rows);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los recursos");
  }
});

router.get("/adicionales", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (["admin", "afiliado", "departamental"].includes(cabecera.rol) && tieneAreaTurismo(cabecera)) {
      // Catálogo de los editores de temporadas: sólo lo que se cobra por día (sin ventas del predio).
      const [rows] = await consultarAdicionalesPorDia(
        mysqlConnection.promise(),
        (porDia) => `SELECT a.id, a.nombre FROM adicional a WHERE 1 = 1 ${porDia} ORDER BY a.nombre ASC`
      );
      res.status(200).json(rows);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los adicionales");
  }
});

router.get("/sorteos/activos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const db = mysqlConnection.promise();
    await ejecutarMantenimientoBloquesAlta(db);

    const servicioId = normalizarIdPositivo(req.query.servicio_id);
    const hoy = obtenerFechaCivilHoyArgentina();
    const params = [hoy, hoy];
    let filtroServicio = "";
    if (servicioId) {
      filtroServicio = " AND bf.servicio_id = ?";
      params.push(servicioId);
    }

    const [rows] = await db.query(
      `
        SELECT
          s.id AS sorteo_id,
          s.nombre AS sorteo_nombre,
          s.descripcion,
          s.fecha_inicio_inscripcion,
          s.fecha_fin_inscripcion,
          s.estado AS sorteo_estado,
          bf.id AS bloque_fecha_id,
          bf.servicio_id,
          bf.nombre AS bloque_nombre,
          bf.fecha_inicio,
          bf.fecha_fin,
          srv.nombre AS servicio_nombre,
          srv.lugar,
          COUNT(bfr.id) AS recursos_disponibles
        FROM sorteo s
        INNER JOIN bloque_fecha bf ON bf.sorteo_id = s.id
        INNER JOIN servicio srv ON srv.id = bf.servicio_id
        INNER JOIN bloque_fecha_recurso bfr ON bfr.bloque_fecha_id = bf.id
        WHERE s.estado = 'ACTIVO'
          AND bf.estado = 'ACTIVO'
          AND bf.modalidad = 'SORTEO'
          AND bfr.estado IN ('DISPONIBLE', 'SORTEO')
          AND s.fecha_inicio_inscripcion <= ?
          AND s.fecha_fin_inscripcion >= ?
          ${filtroServicio}
        GROUP BY s.id, bf.id, srv.id
        ORDER BY s.fecha_inicio_inscripcion ASC, bf.fecha_inicio ASC
      `,
      params
    );

    const sorteosMap = new Map();
    rows.forEach((row) => {
      const sorteoId = Number(row.sorteo_id);
      if (!sorteosMap.has(sorteoId)) {
        sorteosMap.set(sorteoId, {
          id: sorteoId,
          nombre: row.sorteo_nombre,
          descripcion: row.descripcion,
          fecha_inicio_inscripcion: formatearFechaSQL(row.fecha_inicio_inscripcion),
          fecha_fin_inscripcion: formatearFechaSQL(row.fecha_fin_inscripcion),
          estado: row.sorteo_estado,
          bloques: []
        });
      }

      sorteosMap.get(sorteoId).bloques.push({
        id: Number(row.bloque_fecha_id),
        servicio_id: Number(row.servicio_id),
        servicio_nombre: row.servicio_nombre,
        lugar: row.lugar,
        nombre: row.bloque_nombre,
        fecha_inicio: formatearFechaSQL(row.fecha_inicio),
        fecha_fin: formatearFechaSQL(row.fecha_fin),
        recursos_disponibles: Number(row.recursos_disponibles)
      });
    });

    res.status(200).json(Array.from(sorteosMap.values()));
  } catch (error) {
    registrarErrorRuta(error);
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return res.status(200).json([]);
    }
    res.status(500).json("Error al obtener sorteos activos");
  }
});

router.get("/sorteos/inscripcion-activa", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const db = mysqlConnection.promise();
    const inscripcion = await obtenerInscripcionSorteoActiva(db, cabecera.id);

    res.status(200).json({
      activa: !!inscripcion,
      inscripcion
    });
  } catch (error) {
    registrarErrorRuta(error);
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return res.status(200).json({ activa: false, inscripcion: null });
    }
    res.status(500).json("Error al obtener la inscripción activa");
  }
});

// La persona afiliada se da de baja de su inscripción a un sorteo antes de que se
// sortee (si no, sólo puede tener una y no hay forma de cambiarla). Queda
// «Cancelada» (id 13), como las demás bajas del afiliado. No libera ninguna unidad:
// la inscripción no tiene recurso hasta la adjudicación.
router.put("/sorteos/inscripciones/:id/cancelar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    if (!reservaId) {
      return res.status(400).json({ message: "La inscripción no es válida", codigo: "ID_INVALIDO" });
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    // Mismo candado que adjudicar y cerrar el sorteo: o se da de baja o se sortea.
    const [inscripciones] = await connection.query(
      `SELECT r.id, r.usuario_id, r.recurso_id, r.estado_reserva_id, er.nombre AS estado_nombre,
              s.estado AS sorteo_estado, s.nombre AS sorteo_nombre
         FROM reserva r
         LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
         LEFT JOIN sorteo s ON s.id = r.sorteo_id
        WHERE r.id = ? AND r.modalidad = 'SORTEO'
        FOR UPDATE`,
      [reservaId]
    );
    if (inscripciones.length === 0) {
      await connection.rollback();
      return res.status(404).json({ message: "No encontramos la inscripción al sorteo", codigo: "INSCRIPCION_NO_ENCONTRADA" });
    }
    const inscripcion = inscripciones[0];
    const [adjudicaciones] = await connection.query(
      "SELECT id FROM sorteo_adjudicacion_respuesta WHERE reserva_id = ? LIMIT 1 FOR UPDATE",
      [reservaId]
    );
    const error = validarBajaInscripcionSorteo({
      esPropietario: Number(inscripcion.usuario_id) === Number(cabecera.id),
      recursoId: inscripcion.recurso_id,
      tieneAdjudicacion: adjudicaciones.length > 0,
      estadoReserva: inscripcion.estado_nombre,
      estadoSorteo: inscripcion.sorteo_estado,
    });
    if (error) {
      await connection.rollback();
      const status = error.codigo === "INSCRIPCION_AJENA" ? 403 : 409;
      return res.status(status).json({ message: error.mensaje, codigo: error.codigo });
    }

    const [actualizacion] = await connection.query(
      `UPDATE reserva SET estado_reserva_id = ?, fecha_modificacion = NOW()
        WHERE id = ? AND estado_reserva_id = ?`,
      [ESTADO_RESERVA_CANCELADA_ID, reservaId, inscripcion.estado_reserva_id]
    );
    if (actualizacion.affectedRows !== 1) {
      throw crearErrorNegocio("La inscripción cambió de estado. Volvé a cargarla.", 409, "RESERVA_MODIFICADA");
    }
    await registrarHistorialReserva(
      connection,
      reservaId,
      "UPDATE",
      cabecera.id,
      req,
      [{ campo: "estado_reserva_id", valorAnterior: inscripcion.estado_reserva_id, valorNuevo: ESTADO_RESERVA_CANCELADA_ID }],
      "Baja de la inscripción al sorteo pedida por la persona afiliada"
    );
    // Si esperaba al titular, ya no tiene nada que aprobar.
    await connection.query(
      "UPDATE reserva_aprobacion_titular SET decision = 'CANCELADA', fecha_respuesta = NOW() WHERE reserva_id = ? AND decision = 'PENDIENTE'",
      [reservaId]
    );
    if (inscripcion.estado_nombre === ESTADO_PENDIENTE_TITULAR) {
      await connection.query(
        `UPDATE notificacion SET leida = 1, fecha_lectura = COALESCE(fecha_lectura, NOW())
          WHERE tipo = 'RESERVA_APROBACION_TITULAR'
            AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.reserva_id')) = ?`,
        [String(reservaId)]
      );
    }

    await connection.commit();
    res.status(200).json({
      id: reservaId,
      estado: ESTADO_CANCELADA,
      message: `Te diste de baja del sorteo${inscripcion.sorteo_nombre ? ` «${inscripcion.sorteo_nombre}»` : ""}. Ya podés anotarte en otro.`,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al dar de baja la inscripción al sorteo");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// Búsqueda de titulares para altas presenciales de Turismo. Mantiene el
// contrato de /coseguro/afiliados-buscar, pero aplica el módulo y la
// jurisdicción propios de Turismo.
router.get("/turismo/afiliados-buscar", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const q = normalizarTexto(req.query.q);
    if (!q || q.length < 2) return res.status(200).json([]);
    if (q.length > 100) return res.status(400).json("La búsqueda es demasiado larga");

    const condiciones = [
      "r.nombre = 'afiliado'",
      "u.habilitado = 'Y'",
      "u.usuario_familiar_id IS NULL",
      "u.modulo_turismo = 1",
    ];
    const params = [];
    if (cabecera.rol === "departamental") {
      const departamentalId = normalizarIdPositivo(cabecera.departamental_id);
      if (!departamentalId) return res.status(403).json("No tienes una departamental asignada");
      condiciones.push("u.departamental_id = ?");
      params.push(departamentalId);
    }
    condiciones.push(
      "(u.nombre LIKE ? OR u.apellido LIKE ? OR CAST(u.documento AS CHAR) LIKE ? OR CONCAT(u.apellido, ' ', u.nombre) LIKE ?)"
    );
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);

    const [rows] = await mysqlConnection.promise().query(
      `SELECT u.id, u.nombre, u.apellido, u.documento, u.departamental_id,
              u.modulo_coseguro, d.nombre AS departamental_nombre
         FROM usuario u
         INNER JOIN rol r ON r.id = u.rol_id
         LEFT JOIN departamental d ON d.id = u.departamental_id
        WHERE ${condiciones.join(" AND ")}
        ORDER BY u.apellido, u.nombre
        LIMIT 15`,
      params
    );
    return res.status(200).json(rows.map((row) => ({
      ...row,
      modulo_coseguro: Number(row.modulo_coseguro) === 1 ? 1 : 0,
    })));
  } catch (error) {
    registrarErrorRuta(error);
    return res.status(500).json("Error al buscar afiliados de Turismo");
  }
});

// El query parser de Express puede entregar arrays (?leida=0&leida=0):
// siempre se toma el primer valor escalar.
function primerValorQuery(valor) {
  return Array.isArray(valor) ? valor[0] : valor;
}

router.get("/notificaciones/preferencias", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    const usuarioId = normalizarIdPositivo(cabecera.id);
    if (!usuarioId || !["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }
    const preferencias = await obtenerPreferenciasNotificaciones(mysqlConnection.promise(), usuarioId);
    return res.status(200).json({ preferencias });
  } catch (error) {
    registrarErrorRuta(error);
    return res.status(500).json("Error al obtener la configuración de notificaciones");
  }
});

router.put("/notificaciones/preferencias", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    const usuarioId = normalizarIdPositivo(cabecera.id);
    if (!usuarioId || !["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }
    const preferencias = await guardarPreferenciasNotificaciones(mysqlConnection.promise(), usuarioId, req.body);
    return res.status(200).json({ preferencias });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json(error.message);
    registrarErrorRuta(error);
    return res.status(500).json("Error al guardar la configuración de notificaciones");
  }
});

router.get("/notificaciones", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }
    const usuarioId = normalizarIdPositivo(cabecera.id);
    if (!usuarioId) return res.status(401).json("No autorizado");
    if (["limit", "page", "leida", "modulo", "buscar", "desde", "hasta"]
      .some((campo) => Array.isArray(req.query[campo]))) {
      return res.status(400).json("Los filtros de notificaciones son inválidos");
    }

    // Paginación (por defecto se comporta como la versión histórica: primeras 40).
    // El tope de página evita que el OFFSET se serialice en notación exponencial.
    const limite = req.query.limit === undefined ? 40 : normalizarIdPositivo(req.query.limit);
    const pagina = req.query.page === undefined ? 1 : normalizarIdPositivo(req.query.page);
    if (!limite || limite > 100 || !pagina || pagina > 100_000) {
      return res.status(400).json("La paginación es inválida");
    }
    const offset = (pagina - 1) * limite;

    const condicionesVisibilidad = ["n.usuario_id = ?"];
    const paramsVisibilidad = [usuarioId];

    const modulosOcultos = cabecera.rol === "admin" ? [] : ["traslados"];
    if (cabecera.rol === "afiliado") {
      if (!tieneModuloTurismo(cabecera)) modulosOcultos.push("turismo");
      if (!tieneModuloCoseguro(cabecera)) modulosOcultos.push("coseguro", "salud");
      if (!tieneModuloOlimpiadas(cabecera)) modulosOcultos.push("olimpiadas");
    }
    for (const moduloOculto of modulosOcultos) {
      const condicionOculta = condicionModuloNotificacion(moduloOculto);
      condicionesVisibilidad.push(`NOT ${condicionOculta.sql}`);
      paramsVisibilidad.push(...condicionOculta.params);
    }
    const condiciones = [...condicionesVisibilidad];
    const params = [...paramsVisibilidad];

    const leidaParam = primerValorQuery(req.query.leida);
    if (leidaParam !== undefined && leidaParam !== "0" && leidaParam !== "1") {
      return res.status(400).json("El filtro de lectura es inválido");
    }

    const moduloParam = primerValorQuery(req.query.modulo);
    if (typeof moduloParam === "string" && moduloParam) {
      const condicionModulo = condicionModuloNotificacion(moduloParam);
      if (!condicionModulo) {
        return res.status(400).json("Módulo inválido");
      }
      condiciones.push(condicionModulo.sql);
      params.push(...condicionModulo.params);
    }

    const buscarParam = primerValorQuery(req.query.buscar);
    const buscar = typeof buscarParam === "string" ? buscarParam.trim() : "";
    if (buscar.length > 200) return res.status(400).json("La búsqueda es demasiado larga");
    if (buscar) {
      condiciones.push("(n.titulo LIKE ? OR n.mensaje LIKE ?)");
      params.push(`%${buscar}%`, `%${buscar}%`);
    }

    const esFechaValida = valor => normalizarFechaCivil(valor) !== null;
    const desdeParam = primerValorQuery(req.query.desde);
    const hastaParam = primerValorQuery(req.query.hasta);
    if (desdeParam !== undefined && !esFechaValida(desdeParam)) {
      return res.status(400).json("La fecha desde es inválida");
    }
    if (hastaParam !== undefined && !esFechaValida(hastaParam)) {
      return res.status(400).json("La fecha hasta es inválida");
    }
    if (desdeParam && hastaParam && desdeParam > hastaParam) {
      return res.status(400).json("La fecha desde no puede ser posterior a la fecha hasta");
    }
    if (esFechaValida(desdeParam)) {
      condiciones.push("n.fecha_creacion >= ?");
      params.push(`${desdeParam} 00:00:00`);
    }
    if (esFechaValida(hastaParam)) {
      condiciones.push("n.fecha_creacion < DATE_ADD(?, INTERVAL 1 DAY)");
      params.push(`${hastaParam} 00:00:00`);
    }

    const whereBusqueda = condiciones.join(" AND ");
    const hayBusqueda = condiciones.length > condicionesVisibilidad.length;
    const whereLista = leidaParam === undefined ? whereBusqueda : `${whereBusqueda} AND n.leida = ?`;
    const paramsLista = leidaParam === undefined ? params : [...params, Number(leidaParam)];
    const db = mysqlConnection.promise();

    const [rows] = await db.query(
      `
        SELECT
          n.id,
          n.tipo,
          n.titulo,
          n.mensaje,
          n.leida,
          n.fecha_creacion,
          n.fecha_lectura,
          CAST(n.payload AS CHAR) AS payload,
          (SELECT sar.estado FROM sorteo_adjudicacion_respuesta sar
            WHERE sar.notificacion_id = n.id AND sar.usuario_id = n.usuario_id
            ORDER BY sar.id DESC LIMIT 1) AS adjudicacion_estado
        FROM notificacion n
        WHERE ${whereLista}
        ORDER BY n.fecha_creacion DESC, n.id DESC
        LIMIT ? OFFSET ?
      `,
      [...paramsLista, limite, offset]
    );

    const notificaciones = rows.map(row => ({
      id: Number(row.id),
      tipo: row.tipo,
      titulo: row.titulo,
      mensaje: row.mensaje,
      leida: row.leida === 1 || row.leida === true,
      fecha_creacion: row.fecha_creacion,
      fecha_lectura: row.fecha_lectura,
      payload: parseJsonSeguro(row.payload),
      adjudicacion_estado: row.adjudicacion_estado || null
    }));

    // La campana necesita las no leídas globales. La bandeja también necesita
    // las de la búsqueda, independientemente de la pestaña de lectura activa.
    let total, noLeidas, noLeidasFiltradas;
    if (!hayBusqueda && leidaParam !== "1" && pagina === 1 && rows.length < limite) {
      // La primera página ya contiene todas las no leídas visibles.
      total = rows.length;
      noLeidas = notificaciones.filter((n) => !n.leida).length;
      noLeidasFiltradas = noLeidas;
    } else {
      // Sin búsqueda, ambos contadores coinciden. Con búsqueda, el global
      // mantiene su filtro indexable por usuario y lectura, sin repetir los LIKE.
      const globalSql = hayBusqueda
        ? `, (SELECT COUNT(*) FROM notificacion n WHERE ${condicionesVisibilidad.join(" AND ")} AND n.leida = 0) AS no_leidas`
        : "";
      const totalSql = leidaParam === "1" ? "COUNT(CASE WHEN n.leida = 1 THEN 1 END)" : "COUNT(*)";
      const [cuentas] = await db.query(
        `SELECT ${totalSql} AS total,
                COUNT(CASE WHEN n.leida = 0 THEN 1 END) AS no_leidas_filtradas
                ${globalSql}
           FROM notificacion n
          WHERE ${whereBusqueda}${leidaParam === "0" ? " AND n.leida = 0" : ""}`,
        hayBusqueda ? [...paramsVisibilidad, ...params] : params
      );
      total = Number(cuentas[0].total);
      noLeidasFiltradas = Number(cuentas[0].no_leidas_filtradas);
      noLeidas = hayBusqueda ? Number(cuentas[0].no_leidas) : noLeidasFiltradas;
    }

    res.status(200).json({
      notificaciones,
      no_leidas: noLeidas,
      no_leidas_filtradas: noLeidasFiltradas,
      total,
      pagina,
      paginas: Math.max(1, Math.ceil(total / limite)),
      hay_mas: offset + rows.length < total
    });
  } catch (error) {
    registrarErrorRuta(error);
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return res.status(200).json({ notificaciones: [], no_leidas: 0, no_leidas_filtradas: 0, total: 0, pagina: 1, paginas: 1, hay_mas: false });
    }
    res.status(500).json("Error al obtener notificaciones");
  }
});

router.put("/notificaciones/leidas", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }

    const [result] = await mysqlConnection.promise().query(
      `
        UPDATE notificacion
        SET leida = 1,
            fecha_lectura = COALESCE(fecha_lectura, NOW())
        WHERE usuario_id = ? AND leida = 0
      `,
      [cabecera.id]
    );

    res.status(200).json({
      message: "Notificaciones marcadas como leidas",
      actualizadas: Number(result.affectedRows || 0)
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al marcar notificaciones");
  }
});

router.put("/notificaciones/:id/leida", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }

    const notificacionId = normalizarIdPositivo(req.params.id);
    if (!notificacionId) {
      return res.status(400).json("ID invalido");
    }

    const [result] = await mysqlConnection.promise().query(
      `
        UPDATE notificacion
        SET leida = 1,
            fecha_lectura = COALESCE(fecha_lectura, NOW())
        WHERE id = ? AND usuario_id = ?
      `,
      [notificacionId, cabecera.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json("Notificacion no encontrada");
    }

    res.status(200).json({ message: "Notificacion marcada como leida" });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al marcar notificacion");
  }
});

// ---------------------------------------------------------------------------
// Lectura de los hilos de chat (badge de "no leídos" del chat flotante).
// Guarda, por usuario y entidad, el id del último mensaje visto.
// ---------------------------------------------------------------------------
// La tabla de cada hilo la resuelve api/socket/chat-tiempo-real.js (CONFIGURACION_CHAT);
// acá solo se valida el nombre del módulo: beneficios -> beneficio_observacion.beneficio_id.
const MODULOS_OBSERVACION = ["turismo", "turismo-gestion", "coseguro", "traslados", "olimpiadas", "beneficios"];

router.get("/observaciones/:modulo/:entidadId/lectura", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }
    const modulo = req.params.modulo;
    const entidadId = normalizarIdPositivo(req.params.entidadId);
    if (!MODULOS_OBSERVACION.includes(modulo) || !entidadId) {
      return res.status(400).json("Parámetros inválidos");
    }

    const [rows] = await mysqlConnection.promise().query(
      "SELECT ultima_observacion_id FROM observacion_lectura WHERE usuario_id = ? AND modulo = ? AND entidad_id = ?",
      [cabecera.id, modulo, entidadId]
    );
    res.status(200).json({ ultima_observacion_id: rows.length ? Number(rows[0].ultima_observacion_id) : 0 });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener la lectura del chat");
  }
});

router.put("/observaciones/:modulo/:entidadId/lectura", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }
    const modulo = req.params.modulo;
    const entidadId = normalizarIdPositivo(req.params.entidadId);
    const ultimaObservacionId = normalizarIdPositivo(req.body.ultima_observacion_id);
    if (!MODULOS_OBSERVACION.includes(modulo) || !entidadId || !ultimaObservacionId) {
      return res.status(400).json("Parámetros inválidos");
    }

    await mysqlConnection.promise().query(
      `INSERT INTO observacion_lectura (usuario_id, modulo, entidad_id, ultima_observacion_id)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         ultima_observacion_id = GREATEST(ultima_observacion_id, VALUES(ultima_observacion_id))`,
      [cabecera.id, modulo, entidadId, ultimaObservacionId]
    );
    res.status(200).json({ success: true });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al marcar el chat como leído");
  }
});

router.get("/sorteos/adjudicaciones/pendiente", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const adjudicacion = await obtenerPremioSorteoPendiente(mysqlConnection.promise(), cabecera.id);
    res.status(200).json({
      pendiente: !!adjudicacion,
      adjudicacion
    });
  } catch (error) {
    registrarErrorRuta(error);
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return res.status(200).json({ pendiente: false, adjudicacion: null });
    }
    res.status(500).json("Error al obtener la adjudicación pendiente");
  }
});

router.put("/sorteos/adjudicaciones/:id/aceptar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const adjudicacionId = normalizarIdPositivo(req.params.id);
    if (!adjudicacionId) {
      return res.status(400).json("ID invalido");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const adjudicacion = await obtenerPremioSorteoPorAdjudicacion(connection, {
      adjudicacionId,
      usuarioId: cabecera.id,
      forUpdate: true
    });

    if (!adjudicacion) {
      await connection.rollback();
      return res.status(404).json("Adjudicación no encontrada");
    }

    if (adjudicacion.estado !== "PENDIENTE") {
      await connection.rollback();
      return res.status(409).json("La adjudicación ya fue respondida");
    }

    const errorVigencia = validarRespuestaAdjudicacion({
      estadoBloque: adjudicacion.bloque_estado,
      estadoSorteo: adjudicacion.sorteo_estado,
      fechaInicioBloque: adjudicacion.bloque_fecha_inicio,
      hoy: obtenerFechaCivilHoyArgentina(),
    });
    if (errorVigencia) {
      throw crearErrorNegocio(errorVigencia.mensaje, 409, errorVigencia.codigo);
    }

    await connection.query(
      `
        UPDATE sorteo_adjudicacion_respuesta
        SET estado = 'ACEPTADA',
            fecha_respuesta = NOW()
        WHERE id = ?
      `,
      [adjudicacionId]
    );

    if (adjudicacion.notificacion_id) {
      await connection.query(
        `
          UPDATE notificacion
          SET leida = 1,
              fecha_lectura = COALESCE(fecha_lectura, NOW())
          WHERE id = ? AND usuario_id = ?
        `,
        [adjudicacion.notificacion_id, cabecera.id]
      );
    }

    await registrarHistorialReserva(
      connection,
      adjudicacion.reserva_id,
      "UPDATE",
      cabecera.id,
      req,
      [{ campo: "sorteo_adjudicacion_respuesta.estado", valorAnterior: "PENDIENTE", valorNuevo: "ACEPTADA" }],
      "Aceptacion de premio adjudicado por afiliado"
    );

    await connection.commit();
    res.status(200).json({ message: "Premio aceptado", reserva_id: adjudicacion.reserva_id });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al aceptar premio");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/sorteos/adjudicaciones/:id/rechazar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const adjudicacionId = normalizarIdPositivo(req.params.id);
    if (!adjudicacionId) {
      return res.status(400).json("ID invalido");
    }

    if (req.body?.confirmacion !== true) {
      return res.status(400).json("Confirmá que querés rechazar el premio");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const adjudicacion = await obtenerPremioSorteoPorAdjudicacion(connection, {
      adjudicacionId,
      usuarioId: cabecera.id,
      forUpdate: true
    });

    if (!adjudicacion) {
      await connection.rollback();
      return res.status(404).json("Adjudicación no encontrada");
    }

    if (adjudicacion.estado !== "PENDIENTE") {
      await connection.rollback();
      return res.status(409).json("La adjudicación ya fue respondida");
    }

    const errorVigencia = validarRespuestaAdjudicacion({
      estadoBloque: adjudicacion.bloque_estado,
      estadoSorteo: adjudicacion.sorteo_estado,
      fechaInicioBloque: adjudicacion.bloque_fecha_inicio,
      hoy: obtenerFechaCivilHoyArgentina(),
    });
    if (errorVigencia) {
      throw crearErrorNegocio(errorVigencia.mensaje, 409, errorVigencia.codigo);
    }
    const estadoRecursoLiberado = obtenerEstadoRecursoTrasRechazo({
      estadoBloque: adjudicacion.bloque_estado,
      estadoSorteo: adjudicacion.sorteo_estado,
    });

    const [reservaRows] = await connection.query(
      "SELECT id, estado_reserva_id, recurso_id, observaciones FROM reserva WHERE id = ? FOR UPDATE",
      [adjudicacion.reserva_id]
    );
    if (reservaRows.length === 0) {
      await connection.rollback();
      return res.status(404).json("Reserva no encontrada");
    }

    const reservaAnterior = reservaRows[0];
    const observaciones = req.body.observaciones || null;
    const estadoNoAdjudicadaId = await obtenerEstadoReservaId(connection, "No adjudicada", ESTADO_RESERVA_RECHAZADA_ID);

    await connection.query(
      `
        UPDATE sorteo_adjudicacion_respuesta
        SET estado = 'RECHAZADA',
            fecha_respuesta = NOW(),
            observaciones = ?
        WHERE id = ?
      `,
      [observaciones, adjudicacionId]
    );

    await connection.query(
      `
        UPDATE reserva
        SET estado_reserva_id = ?,
            recurso_id = NULL,
            observaciones = COALESCE(?, observaciones),
            fecha_modificacion = NOW()
        WHERE id = ?
      `,
      [estadoNoAdjudicadaId, observaciones, adjudicacion.reserva_id]
    );

    await connection.query(
      `
        UPDATE bloque_fecha_recurso
        SET estado = ?,
            reserva_id = NULL
        WHERE bloque_fecha_id = ?
          AND recurso_id = ?
          AND reserva_id = ?
      `,
      [estadoRecursoLiberado, adjudicacion.bloque_fecha_id, adjudicacion.recurso_id, adjudicacion.reserva_id]
    );

    if (adjudicacion.notificacion_id) {
      await connection.query(
        `
          UPDATE notificacion
          SET leida = 1,
              fecha_lectura = COALESCE(fecha_lectura, NOW())
          WHERE id = ? AND usuario_id = ?
        `,
        [adjudicacion.notificacion_id, cabecera.id]
      );
    }

    await registrarHistorialReserva(
      connection,
      adjudicacion.reserva_id,
      "UPDATE",
      cabecera.id,
      req,
      [
        { campo: "estado_reserva_id", valorAnterior: reservaAnterior.estado_reserva_id, valorNuevo: estadoNoAdjudicadaId },
        { campo: "recurso_id", valorAnterior: reservaAnterior.recurso_id, valorNuevo: null },
        { campo: "sorteo_adjudicacion_respuesta.estado", valorAnterior: "PENDIENTE", valorNuevo: "RECHAZADA" }
      ],
      "Rechazo de premio adjudicado por afiliado"
    );

    await connection.commit();
    res.status(200).json({ message: "Premio rechazado" });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al rechazar premio");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.get("/admin/sorteos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const db = mysqlConnection.promise();
    await ejecutarMantenimientoBloquesAlta(db);
    const [sorteos] = await db.query(
      `SELECT id, nombre, descripcion, fecha_inicio_inscripcion, fecha_fin_inscripcion, estado, fecha_creacion
       FROM sorteo
       ORDER BY fecha_creacion DESC, id DESC`
    );

    if (sorteos.length === 0) {
      return res.status(200).json([]);
    }

    const sorteoIds = sorteos.map((sorteo) => sorteo.id);
    const [bloques] = await db.query(
      `
        SELECT
          bf.id,
          bf.sorteo_id,
          bf.servicio_id,
          bf.temporada_tarifa_id,
          bf.nombre,
          bf.modalidad,
          bf.fecha_inicio,
          bf.fecha_fin,
          bf.estado,
          srv.nombre AS servicio_nombre,
          srv.lugar
        FROM bloque_fecha bf
        INNER JOIN servicio srv ON srv.id = bf.servicio_id
        WHERE bf.sorteo_id IN (?)
        ORDER BY bf.fecha_inicio ASC, bf.id ASC
      `,
      [sorteoIds]
    );

    const bloqueIds = bloques.map((bloque) => bloque.id);
    let recursos = [];
    if (bloqueIds.length > 0) {
      const [recursosRows] = await db.query(
        `
          SELECT bfr.bloque_fecha_id, bfr.recurso_id, bfr.estado, bfr.reserva_id, r.nombre AS recurso_nombre
          FROM bloque_fecha_recurso bfr
          INNER JOIN recurso r ON r.id = bfr.recurso_id
          WHERE bfr.bloque_fecha_id IN (?)
          ORDER BY r.nombre ASC
        `,
        [bloqueIds]
      );
      recursos = recursosRows;
    }

    const recursosPorBloque = new Map();
    recursos.forEach((recurso) => {
      if (!recursosPorBloque.has(recurso.bloque_fecha_id)) {
        recursosPorBloque.set(recurso.bloque_fecha_id, []);
      }
      recursosPorBloque.get(recurso.bloque_fecha_id).push({
        recurso_id: Number(recurso.recurso_id),
        nombre: recurso.recurso_nombre,
        estado: recurso.estado,
        reserva_id: recurso.reserva_id
      });
    });

    const bloquesPorSorteo = new Map();
    bloques.forEach((bloque) => {
      if (!bloquesPorSorteo.has(bloque.sorteo_id)) {
        bloquesPorSorteo.set(bloque.sorteo_id, []);
      }
      bloquesPorSorteo.get(bloque.sorteo_id).push({
        id: Number(bloque.id),
        servicio_id: Number(bloque.servicio_id),
        servicio_nombre: bloque.servicio_nombre,
        lugar: bloque.lugar,
        nombre: bloque.nombre,
        modalidad: bloque.modalidad,
        fecha_inicio: formatearFechaSQL(bloque.fecha_inicio),
        fecha_fin: formatearFechaSQL(bloque.fecha_fin),
        estado: bloque.estado,
        recursos: recursosPorBloque.get(bloque.id) || []
      });
    });

    res.status(200).json(sorteos.map((sorteo) => ({
      id: Number(sorteo.id),
      nombre: sorteo.nombre,
      descripcion: sorteo.descripcion,
      fecha_inicio_inscripcion: formatearFechaSQL(sorteo.fecha_inicio_inscripcion),
      fecha_fin_inscripcion: formatearFechaSQL(sorteo.fecha_fin_inscripcion),
      estado: sorteo.estado,
      fecha_creacion: sorteo.fecha_creacion,
      bloques: bloquesPorSorteo.get(sorteo.id) || []
    })));
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener sorteos");
  }
});

router.post("/admin/sorteos", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const {
      nombre,
      descripcion,
      fecha_inicio_inscripcion,
      fecha_fin_inscripcion,
      estado = "BORRADOR",
      bloques = []
    } = req.body;

    if (!nombre || !fecha_inicio_inscripcion || !fecha_fin_inscripcion) {
      return res.status(400).json("Faltan campos requeridos");
    }
    const nombreSorteo = normalizarTexto(nombre);
    const inicioInscripcion = formatearFechaSQL(fecha_inicio_inscripcion);
    const finInscripcion = formatearFechaSQL(fecha_fin_inscripcion);
    const estadoSorteo = String(estado || "BORRADOR").trim().toUpperCase();
    if (
      !nombreSorteo || nombreSorteo.length > 150 || !inicioInscripcion || !finInscripcion ||
      inicioInscripcion > finInscripcion || !estadoInicialSorteoPermitido(estadoSorteo)
    ) {
      return res.status(400).json("Nombre, fechas o estado del sorteo no válidos");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [sorteoResult] = await connection.query(
      `INSERT INTO sorteo (nombre, descripcion, fecha_inicio_inscripcion, fecha_fin_inscripcion, estado)
       VALUES (?, ?, ?, ?, ?)`,
      [nombreSorteo, descripcion || null, inicioInscripcion, finInscripcion, estadoSorteo]
    );

    const sorteoId = sorteoResult.insertId;

    const clavesRecursos = new Set();
    for (let indiceBloque = 0; indiceBloque < (Array.isArray(bloques) ? bloques.length : 0); indiceBloque++) {
      const bloque = bloques[indiceBloque];
      const servicioId = normalizarIdPositivo(bloque.servicio_id);
      const recursosIds = Array.isArray(bloque.recursos)
        ? bloque.recursos.map(normalizarIdPositivo).filter(Boolean)
        : [];
      const inicioBloque = formatearFechaSQL(bloque.fecha_inicio);
      const finBloque = formatearFechaSQL(bloque.fecha_fin);

      if (
        !servicioId || !normalizarTexto(bloque.nombre) || !inicioBloque || !finBloque ||
        diferenciaDiasCivil(inicioBloque, finBloque) <= 0 || inicioBloque <= finInscripcion ||
        recursosIds.length === 0 || new Set(recursosIds).size !== recursosIds.length
      ) {
        throw crearErrorNegocio(`El bloque ${indiceBloque + 1} tiene datos, fechas o recursos inválidos`, 400);
      }
      const [recursosValidos] = await connection.query(
        `SELECT id FROM recurso WHERE servicio_id = ? AND id IN (${recursosIds.map(() => "?").join(",")}) FOR UPDATE`,
        [servicioId, ...recursosIds]
      );
      if (recursosValidos.length !== recursosIds.length) {
        throw crearErrorNegocio(`El bloque ${indiceBloque + 1} contiene recursos ajenos al servicio`, 400);
      }
      for (const recursoId of recursosIds) {
        const clave = `${recursoId}:${inicioBloque}:${finBloque}`;
        if (clavesRecursos.has(clave)) throw crearErrorNegocio("Un recurso está repetido en el mismo rango de sorteo", 400);
        clavesRecursos.add(clave);
      }

      const [bloqueResult] = await connection.query(
        `INSERT INTO bloque_fecha
          (sorteo_id, servicio_id, nombre, modalidad, fecha_inicio, fecha_fin, estado)
         VALUES (?, ?, ?, 'SORTEO', ?, ?, 'ACTIVO')`,
        [sorteoId, servicioId, normalizarTexto(bloque.nombre), inicioBloque, finBloque]
      );

      for (const recursoId of recursosIds) {
        await connection.query(
          `INSERT INTO bloque_fecha_recurso (bloque_fecha_id, recurso_id, estado)
           VALUES (?, ?, 'SORTEO')`,
          [bloqueResult.insertId, recursoId]
        );
      }
    }

    await connection.commit();
    res.status(201).json({ id: sorteoId, message: "Sorteo creado correctamente" });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al crear sorteo");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/admin/sorteos/:id", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    const { nombre, descripcion, fecha_inicio_inscripcion, fecha_fin_inscripcion, estado } = req.body;
    if (!sorteoId || !nombre || !fecha_inicio_inscripcion || !fecha_fin_inscripcion || !estado) {
      return res.status(400).json("Faltan campos requeridos");
    }

    const nombreSorteo = normalizarTexto(nombre);
    const inicio = formatearFechaSQL(fecha_inicio_inscripcion);
    const fin = formatearFechaSQL(fecha_fin_inscripcion);
    const estadoSorteo = String(estado).trim().toUpperCase();
    if (!nombreSorteo || nombreSorteo.length > 150 || !inicio || !fin || inicio > fin || !["BORRADOR", "ACTIVO", "CERRADO", "CANCELADO"].includes(estadoSorteo)) {
      return res.status(400).json("Nombre, fechas o estado del sorteo no válidos");
    }
    if (estadoSorteo === "CANCELADO") {
      return res.status(409).json("Usá la operación de cancelación para cerrar también bloques e inscripciones");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [sorteos] = await connection.query("SELECT id FROM sorteo WHERE id = ? FOR UPDATE", [sorteoId]);
    if (sorteos.length === 0) throw crearErrorNegocio("Sorteo no encontrado", 404);
    const [bloquesInvalidos] = await connection.query(
      "SELECT id FROM bloque_fecha WHERE sorteo_id = ? AND fecha_inicio <= ? LIMIT 1 FOR UPDATE",
      [sorteoId, fin]
    );
    if (bloquesInvalidos.length > 0) {
      throw crearErrorNegocio("La inscripción debe cerrar antes del inicio de todos los bloques", 409);
    }
    await connection.query(
      `UPDATE sorteo
       SET nombre = ?, descripcion = ?, fecha_inicio_inscripcion = ?, fecha_fin_inscripcion = ?, estado = ?
       WHERE id = ?`,
      [nombreSorteo, descripcion || null, inicio, fin, estadoSorteo, sorteoId]
    );
    await connection.commit();

    res.status(200).json({ message: "Sorteo actualizado correctamente" });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    res.status(500).json("Error al actualizar sorteo");
  } finally {
    if (connection) connection.release();
  }
});

router.delete("/admin/sorteos/:id", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    if (!sorteoId) {
      return res.status(400).json("ID invalido");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [sorteos] = await connection.query("SELECT id, estado FROM sorteo WHERE id = ? FOR UPDATE", [sorteoId]);
    if (sorteos.length === 0) throw crearErrorNegocio("Sorteo no encontrado", 404);
    if (sorteos[0].estado === "CANCELADO") throw crearErrorNegocio("El sorteo ya está cancelado", 409);

    const [reservas] = await connection.query(
      `SELECT r.id, r.estado_reserva_id
       FROM reserva r
       LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
       WHERE r.sorteo_id = ?
         AND COALESCE(er.nombre, '') NOT IN ('Cancelada', 'Rechazada', 'No adjudicada')
       FOR UPDATE`,
      [sorteoId]
    );
    const [estadosCancelacion] = await connection.query(
      "SELECT id FROM estado_reserva WHERE nombre IN ('Cancelada', 'Rechazada') ORDER BY nombre = 'Cancelada' DESC LIMIT 1"
    );
    if (estadosCancelacion.length === 0) throw crearErrorNegocio("No existe un estado de cancelación configurado", 409);
    const estadoCancelacionId = Number(estadosCancelacion[0].id);

    for (const reserva of reservas) {
      await registrarHistorialReserva(
        connection,
        reserva.id,
        "UPDATE",
        cabecera.id,
        req,
        [{ campo: "estado_reserva_id", valorAnterior: reserva.estado_reserva_id, valorNuevo: estadoCancelacionId }],
        `Cancelación integral del sorteo ${sorteoId}`
      );
    }
    // Sólo las que seguían vivas (las mismas que quedan en el historial): una
    // inscripción ya rechazada, cancelada o no adjudicada conserva su estado.
    const reservasCancelables = reservas.map((reserva) => Number(reserva.id));
    if (reservasCancelables.length > 0) {
      await connection.query(
        "UPDATE reserva SET estado_reserva_id = ?, fecha_modificacion = NOW() WHERE id IN (?)",
        [estadoCancelacionId, reservasCancelables]
      );
      // Las que esperaban al titular: su solicitud no puede quedar pendiente para siempre.
      await cerrarSolicitudesTitularDelSorteo(connection, { reservaIds: reservasCancelables, cierre: "CANCELADO" });
    }
    await connection.query(
      `UPDATE bloque_fecha_recurso bfr
       INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
       SET bfr.estado = 'LIBERADO', bfr.reserva_id = NULL
       WHERE bf.sorteo_id = ?`,
      [sorteoId]
    );
    await connection.query(
      "UPDATE sorteo_adjudicacion_respuesta SET estado = 'RECHAZADA', fecha_respuesta = COALESCE(fecha_respuesta, NOW()) WHERE sorteo_id = ? AND estado = 'PENDIENTE'",
      [sorteoId]
    );
    await connection.query("UPDATE bloque_fecha SET estado = 'CANCELADO' WHERE sorteo_id = ?", [sorteoId]);
    await connection.query("UPDATE sorteo SET estado = 'CANCELADO' WHERE id = ?", [sorteoId]);
    await connection.commit();
    res.status(200).json({ message: "Sorteo cancelado correctamente" });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    res.status(500).json("Error al cancelar sorteo");
  } finally {
    if (connection) connection.release();
  }
});

router.post("/admin/bloques", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const {
      nombre,
      servicio_id,
      modalidad = MODALIDAD_BLOQUE,
      fecha_inicio,
      fecha_fin,
      recursos = [],
      sorteo_id = null,
      tarifas = null
    } = req.body;
    const servicioId = normalizarIdPositivo(servicio_id);
    const modalidadNormalizada = normalizarModalidad(modalidad);
    const recursosIds = Array.isArray(recursos) ? recursos.map(normalizarIdPositivo).filter(Boolean) : [];

    if (!nombre || !servicioId || !fecha_inicio || !fecha_fin || recursosIds.length === 0) {
      return res.status(400).json("Faltan campos requeridos");
    }

    if (modalidadNormalizada === MODALIDAD_SORTEO && !normalizarIdPositivo(sorteo_id)) {
      return res.status(400).json("Debe seleccionar un sorteo para bloques de sorteo");
    }

    if (!tarifas || !Array.isArray(tarifas.configuracion_servicios) || tarifas.configuracion_servicios.length === 0) {
      return res.status(400).json("Debe cargar tarifas para los recursos del bloque");
    }

    // Con reglas (tarifas.adicionales_reglas), los adicionales van a nivel bloque y no por tramo.
    const reglasAdicionales = leerReglasAdicionalesPayload(tarifas);
    if (reglasAdicionales) {
      quitarAdicionalesPorTramo(tarifas.configuracion_servicios);
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const placeholders = recursosIds.map(() => "?").join(",");
    const [recursosServicio] = await connection.query(
      `SELECT id FROM recurso WHERE id IN (${placeholders}) AND servicio_id = ? FOR UPDATE`,
      [...recursosIds, servicioId]
    );

    if (recursosServicio.length !== recursosIds.length) {
      await connection.rollback();
      return res.status(400).json("Todos los recursos seleccionados deben pertenecer al servicio elegido");
    }

    const [bloquesSolapados] = await connection.query(
      `
        SELECT bf.id, bf.nombre
        FROM bloque_fecha_recurso bfr
        INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
        WHERE bfr.recurso_id IN (${placeholders})
          AND bf.estado = 'ACTIVO'
          AND bfr.estado IN ('DISPONIBLE','SORTEO','VENTA_DIRECTA','RESERVADO','ASIGNADO')
          AND bf.fecha_inicio < ?
          AND bf.fecha_fin > ?
        LIMIT 1
        FOR UPDATE
      `,
      [...recursosIds, fecha_fin, fecha_inicio]
    );

    if (bloquesSolapados.length > 0) {
      await connection.rollback();
      return res.status(409).json({
        message: `Hay recursos seleccionados que ya pertenecen al bloque activo "${bloquesSolapados[0].nombre}"`
      });
    }

    if (await bloqueSuperponeReserva(connection, recursosIds, fecha_inicio, fecha_fin)) {
      await connection.rollback();
      return res.status(409).json({ message: "Un recurso seleccionado ya tiene una reserva en esas fechas." });
    }
    const errorCoberturaTarifas = validarCoberturaTarifasBloque(tarifas.configuracion_servicios, {
      fechaInicio: fecha_inicio,
      fechaFin: fecha_fin,
      recursosIds
    });

    if (errorCoberturaTarifas) {
      await connection.rollback();
      return res.status(400).json({ message: errorCoberturaTarifas });
    }

    await validarSolapamientoTarifasExistentes(connection, {
      configuracionServicios: tarifas.configuracion_servicios,
      origenes: ["GENERAL", "BLOQUE"]
    });

    const temporada = await crearTemporadaTarifasDesdeConfiguracion(connection, {
      nombre_campania: tarifas.nombre_campania || `Bloque ${nombre}`,
      fecha_inicio,
      fecha_fin,
      configuracion_servicios: tarifas.configuracion_servicios,
      porcentajes_tipo_persona: tarifas.porcentajes_tipo_persona || [],
      origen: "BLOQUE",
      usuario_id: cabecera.id
    });
    await guardarReglasAdicionalesBloque(connection, {
      temporadaId: temporada.temporadaId,
      reglas: reglasAdicionales,
      usuarioId: cabecera.id,
    });

    const [bloqueResult] = await connection.query(
      `INSERT INTO bloque_fecha (sorteo_id, servicio_id, temporada_tarifa_id, nombre, modalidad, fecha_inicio, fecha_fin, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVO')`,
      [
        modalidadNormalizada === MODALIDAD_SORTEO ? normalizarIdPositivo(sorteo_id) : null,
        servicioId,
        temporada.temporadaId,
        nombre,
        modalidadNormalizada,
        fecha_inicio,
        fecha_fin
      ]
    );

    for (const recursoId of recursosIds) {
      await connection.query(
        `INSERT INTO bloque_fecha_recurso (bloque_fecha_id, recurso_id, estado)
         VALUES (?, ?, ?)`,
        [bloqueResult.insertId, recursoId, modalidadNormalizada === MODALIDAD_SORTEO ? "SORTEO" : "DISPONIBLE"]
      );
    }

    await connection.commit();
    res.status(201).json({
      id: bloqueResult.insertId,
      temporada_tarifa_id: temporada.temporadaId,
      message: "Bloque creado correctamente"
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorNegocio(error));
    }
    res.status(500).json("Error al crear bloque");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/admin/bloques/:id", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const bloqueId = normalizarIdPositivo(req.params.id);
    const {
      nombre,
      servicio_id,
      modalidad = MODALIDAD_BLOQUE,
      fecha_inicio,
      fecha_fin,
      recursos = [],
      sorteo_id = null,
      tarifas = null
    } = req.body;
    const servicioId = normalizarIdPositivo(servicio_id);
    const modalidadNormalizada = normalizarModalidad(modalidad);
    const recursosIds = Array.isArray(recursos) ? recursos.map(normalizarIdPositivo).filter(Boolean) : [];

    if (!bloqueId || !nombre || !servicioId || !fecha_inicio || !fecha_fin || recursosIds.length === 0) {
      return res.status(400).json("Faltan campos requeridos");
    }

    if (modalidadNormalizada === MODALIDAD_SORTEO && !normalizarIdPositivo(sorteo_id)) {
      return res.status(400).json("Debe seleccionar un sorteo para bloques de sorteo");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [bloques] = await connection.query(
      "SELECT id, temporada_tarifa_id FROM bloque_fecha WHERE id = ? FOR UPDATE",
      [bloqueId]
    );
    if (bloques.length === 0) {
      await connection.rollback();
      return res.status(404).json("Bloque no encontrado");
    }

    const [reservas] = await connection.query(
      `SELECT id FROM reserva
       WHERE bloque_fecha_id = ?
         AND COALESCE(estado_reserva_id, ?) NOT IN (?)
       LIMIT 1
       FOR UPDATE`,
      [bloqueId, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
    );
    if (reservas.length > 0) {
      await connection.rollback();
      return res.status(409).json("No se puede editar un bloque con reservas o inscripciones");
    }

    const placeholders = recursosIds.map(() => "?").join(",");
    const [recursosServicio] = await connection.query(
      `SELECT id FROM recurso WHERE id IN (${placeholders}) AND servicio_id = ? FOR UPDATE`,
      [...recursosIds, servicioId]
    );
    if (recursosServicio.length !== recursosIds.length) {
      await connection.rollback();
      return res.status(400).json("Todos los recursos seleccionados deben pertenecer al servicio elegido");
    }

    const [bloquesSolapados] = await connection.query(
      `
        SELECT bf.id, bf.nombre
        FROM bloque_fecha_recurso bfr
        INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
        WHERE bfr.recurso_id IN (${placeholders})
          AND bf.id <> ?
          AND bf.estado = 'ACTIVO'
          AND bfr.estado IN ('DISPONIBLE','SORTEO','VENTA_DIRECTA','RESERVADO','ASIGNADO')
          AND bf.fecha_inicio < ?
          AND bf.fecha_fin > ?
        LIMIT 1
        FOR UPDATE
      `,
      [...recursosIds, bloqueId, fecha_fin, fecha_inicio]
    );
    if (bloquesSolapados.length > 0) {
      await connection.rollback();
      return res.status(409).json({
        message: `Hay recursos seleccionados que ya pertenecen al bloque activo "${bloquesSolapados[0].nombre}"`
      });
    }

    if (await bloqueSuperponeReserva(connection, recursosIds, fecha_inicio, fecha_fin)) {
      await connection.rollback();
      return res.status(409).json({ message: "Un recurso seleccionado ya tiene una reserva en esas fechas." });
    }
    let temporadaTarifaId = bloques[0].temporada_tarifa_id || null;
    if (tarifas && Array.isArray(tarifas.configuracion_servicios) && tarifas.configuracion_servicios.length > 0) {
      // Con reglas (tarifas.adicionales_reglas), los adicionales van a nivel bloque y no por tramo.
      const reglasAdicionales = leerReglasAdicionalesPayload(tarifas);
      if (reglasAdicionales) {
        quitarAdicionalesPorTramo(tarifas.configuracion_servicios);
      }
      const errorCoberturaTarifas = validarCoberturaTarifasBloque(tarifas.configuracion_servicios, {
        fechaInicio: fecha_inicio,
        fechaFin: fecha_fin,
        recursosIds
      });

      if (errorCoberturaTarifas) {
        await connection.rollback();
        return res.status(400).json({ message: errorCoberturaTarifas });
      }

      await validarSolapamientoTarifasExistentes(connection, {
        configuracionServicios: tarifas.configuracion_servicios,
        excludeTemporadaTarifaId: temporadaTarifaId,
        origenes: ["GENERAL", "BLOQUE"]
      });

      const temporadaAnteriorId = temporadaTarifaId;
      const temporada = await crearTemporadaTarifasDesdeConfiguracion(connection, {
        nombre_campania: tarifas.nombre_campania || `Bloque ${nombre}`,
        fecha_inicio,
        fecha_fin,
        configuracion_servicios: tarifas.configuracion_servicios,
        porcentajes_tipo_persona: tarifas.porcentajes_tipo_persona || [],
        origen: "BLOQUE",
        usuario_id: cabecera.id
      });
      temporadaTarifaId = temporada.temporadaId;
      await guardarReglasAdicionalesBloque(connection, {
        temporadaId: temporada.temporadaId,
        reglas: reglasAdicionales,
        usuarioId: cabecera.id,
      });

      if (temporadaAnteriorId) {
        // La temporada anterior ya no se borra (el borrado arrastraba su historial): sus
        // tarifas y adicionales quedan dados de baja como REEMPLAZADO, con lote, y la fila de
        // temporada_tarifa queda sin precios vigentes (ni reglas de adicionales).
        const baja = await darDeBajaTarifasTemporada(connection, {
          temporadaId: temporadaAnteriorId,
          usuarioId: cabecera.id,
        });
        await darDeBajaReglasAdicionalesTemporada(connection, temporadaAnteriorId);
        await guardarHistorialTemporada(
          connection,
          temporadaAnteriorId,
          cabecera.id,
          "DELETE",
          "tarifas",
          JSON.stringify(resumenHistorialBajaTarifas(baja, {
            adicionales: baja.adicionales,
            reemplazada_por: temporadaTarifaId,
          })),
          null
        );
      }
    }

    await connection.query(
      `UPDATE bloque_fecha
       SET sorteo_id = ?, servicio_id = ?, temporada_tarifa_id = ?, nombre = ?, modalidad = ?, fecha_inicio = ?, fecha_fin = ?
       WHERE id = ?`,
      [
        modalidadNormalizada === MODALIDAD_SORTEO ? normalizarIdPositivo(sorteo_id) : null,
        servicioId,
        temporadaTarifaId,
        nombre,
        modalidadNormalizada,
        fecha_inicio,
        fecha_fin,
        bloqueId
      ]
    );

    await connection.query("DELETE FROM bloque_fecha_recurso WHERE bloque_fecha_id = ?", [bloqueId]);
    for (const recursoId of recursosIds) {
      await connection.query(
        `INSERT INTO bloque_fecha_recurso (bloque_fecha_id, recurso_id, estado)
         VALUES (?, ?, ?)`,
        [bloqueId, recursoId, modalidadNormalizada === MODALIDAD_SORTEO ? "SORTEO" : "DISPONIBLE"]
      );
    }

    await connection.commit();
    res.status(200).json({ message: "Bloque actualizado correctamente" });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorNegocio(error));
    }
    res.status(500).json("Error al actualizar bloque");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.get("/admin/bloques", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const [rows] = await mysqlConnection.promise().query(
      `
        SELECT
          bf.id,
          bf.sorteo_id,
          bf.servicio_id,
          bf.temporada_tarifa_id,
          bf.nombre,
          bf.modalidad,
          bf.fecha_inicio,
          bf.fecha_fin,
          bf.estado,
          s.nombre AS servicio_nombre,
          s.lugar,
          COUNT(bfr.id) AS recursos
        FROM bloque_fecha bf
        INNER JOIN servicio s ON s.id = bf.servicio_id
        LEFT JOIN bloque_fecha_recurso bfr ON bfr.bloque_fecha_id = bf.id
        GROUP BY bf.id, s.id
        ORDER BY bf.fecha_inicio DESC, bf.id DESC
      `
    );

    const bloqueIds = rows.map((row) => Number(row.id));
    let recursosPorBloque = new Map();
    if (bloqueIds.length > 0) {
      const placeholders = bloqueIds.map(() => "?").join(",");
      const [recursosRows] = await mysqlConnection.promise().query(
        `
          SELECT
            bfr.bloque_fecha_id,
            bfr.recurso_id,
            bfr.estado,
            r.nombre
          FROM bloque_fecha_recurso bfr
          INNER JOIN recurso r ON r.id = bfr.recurso_id
          WHERE bfr.bloque_fecha_id IN (${placeholders})
          ORDER BY r.nombre ASC
        `,
        bloqueIds
      );

      recursosRows.forEach((recurso) => {
        const bloqueId = Number(recurso.bloque_fecha_id);
        if (!recursosPorBloque.has(bloqueId)) {
          recursosPorBloque.set(bloqueId, []);
        }
        recursosPorBloque.get(bloqueId).push({
          recurso_id: Number(recurso.recurso_id),
          nombre: recurso.nombre,
          estado: recurso.estado
        });
      });
    }

    res.status(200).json(rows.map((row) => ({
      ...row,
      fecha_inicio: formatearFechaSQL(row.fecha_inicio),
      fecha_fin: formatearFechaSQL(row.fecha_fin),
      temporada_tarifa_id: row.temporada_tarifa_id ? Number(row.temporada_tarifa_id) : null,
      recursos: Number(row.recursos || 0),
      recursos_detalle: recursosPorBloque.get(Number(row.id)) || []
    })));
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener bloques");
  }
});

router.get("/admin/sorteos/:id/inscripciones", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    if (!sorteoId) {
      return res.status(400).json("ID invalido");
    }

    const [rows] = await mysqlConnection.promise().query(
      `
        SELECT
          r.id,
          r.usuario_id,
          u.documento AS afiliado,
          CONCAT(COALESCE(u.nombre, ''), ' ', COALESCE(u.apellido, '')) AS afiliado_nombre,
          er.nombre AS estado,
          r.precio_total,
          r.monto_adicionales,
          r.fecha_inicio,
          r.fecha_fin,
          r.observaciones,
          r.recurso_id,
          rec.nombre AS recurso,
          bf.nombre AS bloque,
          bf.id AS bloque_fecha_id
        FROM reserva r
        INNER JOIN usuario u ON u.id = r.usuario_id
        LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
        LEFT JOIN recurso rec ON rec.id = r.recurso_id
        LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
        WHERE r.sorteo_id = ?
          AND r.modalidad = 'SORTEO'
          AND er.nombre <> 'Pendiente_Aprobacion_Titular'
        ORDER BY r.fecha_creacion ASC
      `,
      [sorteoId]
    );

    const inscripciones = [];
    for (const row of rows) {
      const [personasRows] = await mysqlConnection.promise().query(
        `
          SELECT
            rf.tipo_persona_id,
            tp.nombre AS tipo_persona,
            rf.parentesco_id,
            p.nombre AS parentesco,
            u.nombre,
            u.apellido,
            u.documento,
            u.fecha_nacimiento,
            u.telefono,
            rf.edad,
            rf.precio AS tarifa_individual
          FROM reserva_familiar rf
          INNER JOIN usuario u ON u.id = rf.usuario_id
          LEFT JOIN tipo_persona tp ON tp.id = rf.tipo_persona_id
          LEFT JOIN parentesco p ON p.id = rf.parentesco_id
          WHERE rf.reserva_id = ?
          ORDER BY rf.id ASC
        `,
        [row.id]
      );

      const [adicionalesRows] = await mysqlConnection.promise().query(
        `
          SELECT adicional_id, nombre_adicional, cantidad, dias, subtotal
          FROM reserva_adicional
          WHERE reserva_id = ?
          ORDER BY id ASC
        `,
        [row.id]
      );

      const [recursosRows] = await mysqlConnection.promise().query(
        `
          SELECT bfr.recurso_id, r.nombre, bfr.estado
          FROM bloque_fecha_recurso bfr
          INNER JOIN recurso r ON r.id = bfr.recurso_id
          WHERE bfr.bloque_fecha_id = ?
          ORDER BY r.nombre ASC
        `,
        [row.bloque_fecha_id]
      );

      inscripciones.push({
        ...row,
        fecha_inicio: formatearFechaSQL(row.fecha_inicio),
        fecha_fin: formatearFechaSQL(row.fecha_fin),
        precio_total: Number(row.precio_total || 0),
        monto_adicionales: Number(row.monto_adicionales || 0),
        personas: personasRows.map((persona) => ({
          ...persona,
          fecha_nacimiento: formatearFechaSQL(persona.fecha_nacimiento),
          tarifa_individual: Number(persona.tarifa_individual || 0)
        })),
        adicionales: adicionalesRows.map((adicional) => ({
          ...adicional,
          cantidad: Number(adicional.cantidad || 0),
          dias: Number(adicional.dias || 0),
          subtotal: Number(adicional.subtotal || 0)
        })),
        recursos_elegibles: recursosRows.map((recurso) => ({
          recurso_id: Number(recurso.recurso_id),
          nombre: recurso.nombre,
          estado: recurso.estado,
          disponible: ESTADOS_RECURSO_SORTEO_DISPONIBLES.has(recurso.estado)
        }))
      });
    }

    res.status(200).json(inscripciones);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener inscripciones");
  }
});

router.get("/admin/sorteos/:id/adjudicaciones/historial", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    if (!sorteoId) {
      return res.status(400).json("ID invalido");
    }

    const [rows] = await mysqlConnection.promise().query(
      `
        SELECT
          sar.id,
          sar.reserva_id,
          sar.estado,
          sar.fecha_adjudicacion,
          sar.fecha_respuesta,
          sar.observaciones,
          u.documento AS afiliado,
          CONCAT(COALESCE(u.nombre, ''), ' ', COALESCE(u.apellido, '')) AS afiliado_nombre,
          s.nombre AS sorteo_nombre,
          bf.nombre AS bloque_nombre,
          srv.nombre AS servicio_nombre,
          srv.lugar,
          rec.nombre AS recurso_nombre,
          n.leida AS notificacion_leida
        FROM sorteo_adjudicacion_respuesta sar
        INNER JOIN usuario u ON u.id = sar.usuario_id
        LEFT JOIN sorteo s ON s.id = sar.sorteo_id
        LEFT JOIN bloque_fecha bf ON bf.id = sar.bloque_fecha_id
        LEFT JOIN servicio srv ON srv.id = bf.servicio_id
        LEFT JOIN recurso rec ON rec.id = sar.recurso_id
        LEFT JOIN notificacion n ON n.id = sar.notificacion_id
        WHERE sar.sorteo_id = ?
        ORDER BY sar.fecha_adjudicacion DESC, sar.id DESC
      `,
      [sorteoId]
    );

    res.status(200).json(rows.map(row => ({
      ...row,
      id: Number(row.id),
      reserva_id: Number(row.reserva_id),
      fecha_adjudicacion: row.fecha_adjudicacion,
      fecha_respuesta: row.fecha_respuesta,
      notificacion_leida: row.notificacion_leida === 1 || row.notificacion_leida === true
    })));
  } catch (error) {
    registrarErrorRuta(error);
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return res.status(200).json([]);
    }
    res.status(500).json("Error al obtener historial de adjudicaciones");
  }
});

router.post("/sorteos/:id/cotizacion", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    const bloqueFechaId = normalizarIdPositivo(req.body.bloque_fecha_id);
    const regimenId = normalizarIdPositivo(req.body.regimen_id);
    if (!sorteoId || !bloqueFechaId || !regimenId) {
      return res.status(400).json("Faltan campos requeridos");
    }

    const db = mysqlConnection.promise();
    await ejecutarMantenimientoBloquesAlta(db);
    const bloque = await obtenerBloqueConRecursos(db, bloqueFechaId);
    if (Number(bloque.sorteo_id) !== sorteoId) {
      return res.status(404).json("Bloque no encontrado para el sorteo");
    }
    validarBloqueInscripcionAbierta(bloque);

    const personasAutorizadas = await resolverPersonasCotizacionAutorizadas(db, cabecera, {
      personas: req.body.personas,
      usuarioObjetivoId: req.body.usuario_id,
      fechaIngreso: bloque.fecha_inicio,
    });

    const cotizacion = await cotizarBloqueComun(db, {
      bloque,
      regimenId,
      personas: personasAutorizadas,
      adicionales: req.body.adicionales || []
    });

    res.status(200).json(cotizacion);
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al cotizar sorteo");
  }
});

router.post("/sorteos/:id/inscripciones", verifyToken, async (req, res) => {
  let connection;
  let firmaNuevaSubida = null;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    const bloqueFechaId = normalizarIdPositivo(req.body.bloque_fecha_id);
    const regimenId = normalizarIdPositivo(req.body.regimen_id);
    const personas = Array.isArray(req.body.personas) ? req.body.personas : [];
    if (!sorteoId || !bloqueFechaId || !regimenId || personas.length === 0) {
      return res.status(400).json("Faltan campos requeridos");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const { esRolCargaAdministrativa, usuarioReservaId, grupoReserva, requiereAprobacionTitular } = await resolverTitularReservaAlta(connection, cabecera, req.body.usuario_id);
    // «¿Quién firma?» si lo manda el staff (no hay pantalla del staff para sorteos): el
    // envío a firmar no está disponible para inscripciones.
    const cargaFirma = reservasFirma.resolverFirmaCarga({
      rol: cabecera.rol, body: req.body, permiteEnvio: false, canalObligatorio: false,
    });
    await ejecutarMantenimientoBloquesAlta(connection);

    const bloque = await obtenerBloqueConRecursos(connection, bloqueFechaId, { forUpdate: true });
    if (Number(bloque.sorteo_id) !== sorteoId) {
      await connection.rollback();
      return res.status(404).json("Bloque no encontrado para el sorteo");
    }
    validarBloqueInscripcionAbierta(bloque);

    const politicaAceptada = await validarAceptacionPolitica(connection, {
      servicioId: bloque.servicio_id,
      aceptada: req.body.politica_cancelacion_aceptada,
      politicaId: req.body.politica_cancelacion_id, version: req.body.politica_cancelacion_version,
    });

    const inscripcionExistente = await obtenerInscripcionSorteoActiva(connection, usuarioReservaId, { forUpdate: true });

    if (inscripcionExistente) {
      await connection.rollback();
      return res.status(409).json({
        message: "Ya tenés una inscripción activa a un sorteo y sólo podés tener una a la vez. Si querés cambiarla, date de baja desde Turismo.",
        codigo: "INSCRIPCION_SORTEO_ACTIVA",
        inscripcion: inscripcionExistente
      });
    }

    const { usuarioFamiliarPrincipalId, departamentalId } = await obtenerUsuarioPrincipalFamilia(connection, usuarioReservaId);
    const personasAutorizadas = await crearOBuscarUsuariosReserva(connection, personas, {
      usuarioFamiliarPrincipalId,
      departamentalId,
      usuarioModificadorId: cabecera.id,
      req,
      fechaIngreso: bloque.fecha_inicio,
    });
    const cotizacion = await cotizarBloqueComun(connection, {
      bloque,
      regimenId,
      personas: personasAutorizadas,
      adicionales: req.body.adicionales || []
    });

    let firmaArchivo = null;
    if (req.body.firma) {
      const firmaFileName = `firma_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.png`;
      await uploadBase64ToS3({
        key: firmaFileName,
        value: req.body.firma,
        defaultContentType: "image/png",
      });
      firmaArchivo = firmaFileName;
      firmaNuevaSubida = firmaFileName;
    }

    const estadoSolicitudId = await obtenerEstadoReservaId(connection, "Solicitud sorteo", ESTADO_RESERVA_INICIADA_ID);

    const [reservaResult] = await connection.query(
      `INSERT INTO reserva (
        estado_reserva_id, modalidad, sorteo_id, bloque_fecha_id, servicio_id,
        regimen_id, recurso_id, usuario_id, firma_archivo, precio_total,
        fecha_inicio, fecha_fin, observaciones, monto_adicionales, creado_por_usuario_id
      ) VALUES (?, 'SORTEO', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        estadoSolicitudId,
        sorteoId,
        bloqueFechaId,
        cotizacion.servicio_id,
        regimenId,
        usuarioReservaId,
        firmaArchivo,
        cotizacion.precio_total,
        cotizacion.fecha_inicio,
        cotizacion.fecha_fin,
        req.body.observaciones || null,
        cotizacion.monto_adicionales,
        cabecera.id
      ]
    );

    const reservaId = reservaResult.insertId;
    await guardarAceptacionPolitica(connection, {
      reservaId, usuarioId: cabecera.id, politica: politicaAceptada,
      modo: cargaFirma.modo, canal: cargaFirma.canal, firmaPor: cargaFirma.firmaPor, firmaArchivo,
    });
    if (cotizacion.adicionales.length > 0) {
      await guardarAdicionalesReserva(connection, reservaId, cotizacion.adicionales);
    }

    const usuariosIds = cotizacion.personas;
    const reservasFamiliaresIds = [];
    for (let index = 0; index < usuariosIds.length; index++) {
      const persona = usuariosIds[index];
      const [reservaFamiliarResult] = await connection.query(
        `INSERT INTO reserva_familiar
          (reserva_id, usuario_id, tipo_persona_id, parentesco_id, edad, precio)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          reservaId,
          persona.usuario_id,
          persona.tipo_persona_id,
          persona.parentesco_id,
          persona.edad,
          persona.tarifa_individual
        ]
      );

      reservasFamiliaresIds.push({
        reserva_familiar_id: reservaFamiliarResult.insertId,
        ...persona,
      });
    }

    await insertarTarifasFamiliaresCalculadas(connection, reservasFamiliaresIds);

    await registrarHistorialReserva(
      connection,
      reservaId,
      "CREATE",
      cabecera.id,
      req,
      null,
      `Inscripcion al sorteo ${sorteoId}, bloque ${bloqueFechaId}`
    );

    // Hasta ahora la persona no se enteraba de la inscripción que le cargaba el staff:
    // aviso obligatorio con las condiciones que se aplican si sale sorteada.
    if (esRolCargaAdministrativa) {
      await reservasFirma.avisarAfiliadoCargaStaff(connection, {
        reservaId,
        afiliadoId: usuarioReservaId,
        rolSolicitante: cabecera.rol,
        canal: cargaFirma.canal,
        estado: "Solicitud sorteo",
        politica: politicaAceptada,
        tipo: "RESERVA_SORTEO_CREADA_POR_TURISMO",
        titulo: `Te anotaron en un sorteo (T-${reservaId})`,
        tipoAlta: "SORTEO",
        sorteoNombre: bloque.sorteo_nombre,
      });
    }

    if (requiereAprobacionTitular) {
      await registrarSolicitudTitular(connection, { reservaId, solicitanteId: usuarioReservaId,
        titularId: grupoReserva.titular.id, estadoDestino: "Solicitud sorteo" });
    }
    await connection.commit();
    firmaNuevaSubida = null;
    res.status(201).json({
      id: reservaId,
      numero_reserva: `${reservaId}`,
      estado: requiereAprobacionTitular ? ESTADO_PENDIENTE_TITULAR : "Solicitud sorteo",
      requiere_aprobacion_titular: requiereAprobacionTitular,
      mensaje: "Inscripcion al sorteo creada correctamente",
      fecha_creacion: new Date().toISOString(),
      precio_total: cotizacion.precio_total,
      total_tarifa: cotizacion.total_tarifa,
      monto_adicionales: cotizacion.monto_adicionales
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    await borrarFirmaDeAltaRevertida(firmaNuevaSubida);
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al crear la inscripción al sorteo");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/admin/sorteos/inscripciones/:id/adjudicar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    const recursoId = normalizarIdPositivo(req.body.recurso_id);
    if (!reservaId || !recursoId) {
      return res.status(400).json("Faltan campos requeridos");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [reservas] = await connection.query(
      `SELECT r.*, er.nombre AS estado_nombre
       FROM reserva r
       LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
       WHERE r.id = ? AND r.modalidad = 'SORTEO'
       FOR UPDATE`,
      [reservaId]
    );
    if (reservas.length === 0) {
      await connection.rollback();
      return res.status(404).json("Inscripcion no encontrada");
    }

    const reserva = reservas[0];
    if (reserva.recurso_id || reserva.estado_nombre === ESTADO_PENDIENTE_TITULAR || esEstadoReservaTerminal(reserva.estado_nombre)) {
      throw crearErrorNegocio("La inscripción ya no puede ser adjudicada", 409);
    }
    const bloque = await obtenerBloqueConRecursos(connection, reserva.bloque_fecha_id, { forUpdate: true });
    const errorVigencia = validarAdjudicacionSorteo({
      estadoBloque: bloque.estado,
      estadoSorteo: bloque.sorteo_estado,
      fechaFinInscripcion: bloque.fecha_fin_inscripcion,
      fechaInicioBloque: bloque.fecha_inicio,
      hoy: obtenerFechaCivilHoyArgentina(),
    });
    if (errorVigencia) {
      throw crearErrorNegocio(errorVigencia.mensaje, 409, errorVigencia.codigo);
    }
    const recursoBloque = bloque.recursos.find((recurso) => Number(recurso.recurso_id) === recursoId);
    if (!recursoBloque || !ESTADOS_RECURSO_SORTEO_DISPONIBLES.has(recursoBloque.estado)) {
      await connection.rollback();
      return res.status(409).json("El recurso no esta disponible para adjudicar");
    }

    const [adjudicacionExistente] = await connection.query(
      "SELECT id, estado FROM sorteo_adjudicacion_respuesta WHERE reserva_id = ? LIMIT 1 FOR UPDATE",
      [reservaId]
    );
    if (adjudicacionExistente.length > 0) {
      await connection.rollback();
      return res.status(409).json("La inscripcion ya tiene una adjudicacion registrada");
    }

    const [conflictos] = await connection.query(
      `
        SELECT id
        FROM reserva
        WHERE id <> ?
          AND recurso_id = ?
          AND fecha_inicio < ?
          AND fecha_fin > ?
          AND COALESCE(estado_reserva_id, ?) NOT IN (?)
        LIMIT 1
        FOR UPDATE
      `,
      [reservaId, recursoId, reserva.fecha_fin, reserva.fecha_inicio, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
    );
    if (conflictos.length > 0 || (await ocupacionesSecundarias(connection, [recursoId], reserva.fecha_inicio, reserva.fecha_fin, reservaId, true)).length) {
      await connection.rollback();
      return res.status(409).json("El recurso ya esta ocupado en ese bloque");
    }

    const estadoAdjudicadaId = await obtenerEstadoReservaId(connection, "Adjudicada", ESTADO_RESERVA_INICIADA_ID);
    await connection.query(
      `UPDATE reserva
       SET recurso_id = ?, servicio_id = ?, estado_reserva_id = ?, observaciones = COALESCE(?, observaciones)
       WHERE id = ?`,
      [recursoId, bloque.servicio_id, estadoAdjudicadaId, req.body.observaciones || null, reservaId]
    );
    const [asignacionRecurso] = await connection.query(
      `UPDATE bloque_fecha_recurso
       SET estado = 'ASIGNADO', reserva_id = ?
       WHERE bloque_fecha_id = ? AND recurso_id = ? AND estado IN ('DISPONIBLE', 'SORTEO') AND reserva_id IS NULL`,
      [reservaId, bloque.id, recursoId]
    );
    if (asignacionRecurso.affectedRows !== 1) {
      throw crearErrorNegocio("El recurso acaba de ser adjudicado por otra operación", 409);
    }

    const detallePremioBase = await obtenerDetallePremioParaReserva(connection, reservaId, recursoId);
    const notificacionResult = await crearNotificacion(connection, {
      usuarioId: reserva.usuario_id,
      tipo: "SORTEO_ADJUDICADO",
      titulo: "Felicitaciones, fuiste adjudicado",
      mensaje: `Ganaste ${detallePremioBase.bloque_nombre || "un bloque"} del sorteo ${detallePremioBase.sorteo_nombre || ""}`.trim(),
    });

    const [adjudicacionResult] = await connection.query(
      `
        INSERT INTO sorteo_adjudicacion_respuesta
          (reserva_id, sorteo_id, bloque_fecha_id, recurso_id, usuario_id, notificacion_id, estado)
        VALUES (?, ?, ?, ?, ?, ?, 'PENDIENTE')
      `,
      [
        reservaId,
        reserva.sorteo_id,
        reserva.bloque_fecha_id,
        recursoId,
        reserva.usuario_id,
        notificacionResult.insertId
      ]
    );

    const detallePremio = await obtenerPremioSorteoPorAdjudicacion(connection, {
      adjudicacionId: adjudicacionResult.insertId
    });
    if (notificacionResult.insertId) {
      await connection.query(
        "UPDATE notificacion SET payload = ? WHERE id = ?",
        [JSON.stringify(detallePremio), notificacionResult.insertId]
      );
    }

    await registrarHistorialReserva(
      connection,
      reservaId,
      "UPDATE",
      cabecera.id,
      req,
      [
        { campo: "recurso_id", valorAnterior: null, valorNuevo: recursoId },
        { campo: "sorteo_adjudicacion_respuesta.estado", valorAnterior: null, valorNuevo: "PENDIENTE" }
      ],
      "Adjudicacion manual de sorteo"
    );

    await connection.commit();
    res.status(200).json({ message: "Inscripcion adjudicada correctamente" });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    res.status(500).json("Error al adjudicar inscripcion");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/admin/sorteos/inscripciones/:id/no-adjudicada", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    if (!reservaId) {
      return res.status(400).json("ID invalido");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [reservas] = await connection.query(
      "SELECT id, estado_reserva_id, recurso_id FROM reserva WHERE id = ? AND modalidad = 'SORTEO' AND estado_reserva_id NOT IN (SELECT id FROM estado_reserva WHERE nombre = 'Pendiente_Aprobacion_Titular') FOR UPDATE",
      [reservaId]
    );
    if (reservas.length === 0) throw crearErrorNegocio("Inscripción no encontrada", 404);
    if (reservas[0].recurso_id) throw crearErrorNegocio("Una inscripción adjudicada no puede marcarse como no adjudicada", 409);
    const [adjudicaciones] = await connection.query(
      "SELECT id FROM sorteo_adjudicacion_respuesta WHERE reserva_id = ? LIMIT 1 FOR UPDATE",
      [reservaId]
    );
    if (adjudicaciones.length > 0) throw crearErrorNegocio("La inscripción ya tiene una adjudicación", 409);

    const estadoNoAdjudicadaId = await obtenerEstadoReservaId(connection, "No adjudicada", ESTADO_RESERVA_RECHAZADA_ID);
    await connection.query(
      `UPDATE reserva SET estado_reserva_id = ?, observaciones = COALESCE(?, observaciones) WHERE id = ?`,
      [estadoNoAdjudicadaId, req.body.observaciones || null, reservaId]
    );
    await registrarHistorialReserva(
      connection,
      reservaId,
      "UPDATE",
      cabecera.id,
      req,
      [{ campo: "estado_reserva_id", valorAnterior: reservas[0].estado_reserva_id, valorNuevo: estadoNoAdjudicadaId }],
      "Inscripción marcada como no adjudicada"
    );
    await connection.commit();
    res.status(200).json({ message: "Inscripcion marcada como no adjudicada" });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    res.status(500).json("Error al marcar inscripcion");
  } finally {
    if (connection) connection.release();
  }
});

router.put("/admin/sorteos/:id/cerrar", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const sorteoId = normalizarIdPositivo(req.params.id);
    if (!sorteoId) {
      return res.status(400).json("ID invalido");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const [sorteos] = await connection.query("SELECT id, estado FROM sorteo WHERE id = ? FOR UPDATE", [sorteoId]);
    if (sorteos.length === 0) throw crearErrorNegocio("Sorteo no encontrado", 404);
    if (sorteos[0].estado === "CANCELADO") throw crearErrorNegocio("Un sorteo cancelado no puede cerrarse", 409);

    const [inscripcionesNoAdjudicadas] = await connection.query(
      `SELECT id, estado_reserva_id
       FROM reserva
       WHERE sorteo_id = ? AND modalidad = 'SORTEO' AND recurso_id IS NULL
         AND COALESCE(estado_reserva_id, ?) NOT IN (?)
       FOR UPDATE`,
      [sorteoId, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
    );
    const estadoNoAdjudicadaId = await obtenerEstadoReservaId(connection, "No adjudicada", ESTADO_RESERVA_RECHAZADA_ID);
    for (const inscripcion of inscripcionesNoAdjudicadas) {
      await registrarHistorialReserva(
        connection,
        inscripcion.id,
        "UPDATE",
        cabecera.id,
        req,
        [{ campo: "estado_reserva_id", valorAnterior: inscripcion.estado_reserva_id, valorNuevo: estadoNoAdjudicadaId }],
        `Cierre del sorteo ${sorteoId}`
      );
    }
    await connection.query(
      "UPDATE reserva SET estado_reserva_id = ? WHERE sorteo_id = ? AND modalidad = 'SORTEO' AND recurso_id IS NULL AND COALESCE(estado_reserva_id, ?) NOT IN (?)",
      [estadoNoAdjudicadaId, sorteoId, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
    );
    // Las que esperaban al titular quedaron «No adjudicada»: su solicitud no puede quedar
    // pendiente para siempre.
    await cerrarSolicitudesTitularDelSorteo(connection, {
      reservaIds: inscripcionesNoAdjudicadas.map((inscripcion) => inscripcion.id), cierre: "CERRADO",
    });

    await connection.query(
      `UPDATE bloque_fecha_recurso bfr
       INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
       SET bfr.estado = 'VENTA_DIRECTA'
       WHERE bf.sorteo_id = ?
         AND bf.modalidad = 'SORTEO'
         AND bf.estado = 'ACTIVO'
         AND bfr.estado IN ('DISPONIBLE', 'SORTEO')`,
      [sorteoId]
    );
    await connection.query("UPDATE sorteo SET estado = 'CERRADO' WHERE id = ?", [sorteoId]);

    await connection.commit();
    res.status(200).json({ message: "Sorteo cerrado. Excedentes publicados como venta por bloque." });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    res.status(500).json("Error al cerrar sorteo");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.post("/reserva/recursos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental"
      ) && tieneAreaTurismo(cabecera)
    ) {
      const {
        fecha_inicio,
        fecha_fin,
        servicio_id,
        regimen_id,
        usuario_id,
        personas,
        recurso_id,
        filtros,
        precio_minimo,
        precio_maximo,
        orden_id,
        modalidad,
        bloque_fecha_id,
        hold_token,
        solo_fecha_libre,
        soloFechaLibre
      } = req.body;

      const fechaInicioSolicitud = formatearFechaSQL(fecha_inicio);
      const fechaFinSolicitud = formatearFechaSQL(fecha_fin);
      const servicioIdSolicitud = normalizarIdPositivo(servicio_id);
      const regimenIdSolicitud = normalizarIdPositivo(regimen_id);
      const recursoIdFiltro = recurso_id === undefined || recurso_id === null
        ? null
        : normalizarIdPositivo(recurso_id);
      const db = mysqlConnection.promise();
      const servicioConfigurado = servicioIdSolicitud
        ? await servicioVisibleParaActor(db, cabecera, servicioIdSolicitud)
        : null;
      if (
        !fechaInicioSolicitud || !fechaFinSolicitud ||
        obtenerNochesReserva(fechaInicioSolicitud, fechaFinSolicitud, 366).length === 0 ||
        !servicioIdSolicitud || !servicioConfigurado || servicioConfigurado.tipo_codigo === "CONVENIO_HOTELERO" ||
        (servicioConfigurado.modelo_tarifa !== "PRECIO_UNICO" && !regimenIdSolicitud) ||
        !Array.isArray(personas) || personas.length === 0 ||
        ((recurso_id !== undefined && recurso_id !== null) && !recursoIdFiltro)
      ) {
        return res.status(400).json("Faltan campos requeridos");
      }
      if (
        (servicioConfigurado.modelo_tarifa === "PRECIO_UNICO" || Number(servicioConfigurado.permite_acompanantes) !== 1) &&
        personas.length !== 1
      ) {
        return res.status(422).json("Este servicio solo admite la reserva del titular");
      }

      if (!validarRangoReservaTemporal(fechaInicioSolicitud, fechaFinSolicitud).valido) {
        return res.status(422).json("La fecha de inicio no puede ser anterior a hoy");
      }

      const holdIdExcluir = await resolverHoldIdExcluir(db, cabecera, hold_token);
      const personasAutorizadas = await resolverPersonasCotizacionAutorizadas(db, cabecera, {
        personas,
        usuarioObjetivoId: usuario_id,
        fechaIngreso: fechaInicioSolicitud,
      });
      const precioMinimoCentavos = precio_minimo === undefined || precio_minimo === null
        ? null
        : decimalACentavos(precio_minimo);
      const precioMaximoCentavos = precio_maximo === undefined || precio_maximo === null
        ? null
        : decimalACentavos(precio_maximo);
      if (
        (precio_minimo !== undefined && precio_minimo !== null && precioMinimoCentavos === null) ||
        (precio_maximo !== undefined && precio_maximo !== null && precioMaximoCentavos === null) ||
        (precioMinimoCentavos !== null && precioMaximoCentavos !== null && precioMinimoCentavos > precioMaximoCentavos)
      ) {
        return res.status(400).json("El rango de precios no es valido");
      }
      const modalidadSolicitada = normalizarModalidad(modalidad);
      const bloqueFechaIdSolicitado = normalizarIdPositivo(bloque_fecha_id);
      const soloFechaLibreSolicitada = normalizarBoolean(solo_fecha_libre ?? soloFechaLibre);
      let temporadaTarifaIdFiltro = null;
      let recursosPermitidosBloqueSet = null;

      if (modalidadSolicitada === MODALIDAD_BLOQUE && bloqueFechaIdSolicitado) {
        const bloqueSeleccionado = await obtenerBloqueConRecursos(db, bloqueFechaIdSolicitado);
        const modalidadBloqueVisible = bloqueSeleccionado.modalidad === MODALIDAD_SORTEO
          ? MODALIDAD_BLOQUE
          : bloqueSeleccionado.modalidad;

        if (
          bloqueSeleccionado.estado !== "ACTIVO" ||
          Number(bloqueSeleccionado.servicio_id) !== Number(servicio_id) ||
          modalidadBloqueVisible !== MODALIDAD_BLOQUE ||
          !rangoCoincideConBloque(fecha_inicio, fecha_fin, bloqueSeleccionado)
        ) {
          return res.status(409).json("El bloque seleccionado no esta disponible para ese servicio y fechas");
        }

        const recursosDisponiblesBloque = (bloqueSeleccionado.recursos || []).filter((recurso) =>
          ESTADOS_RECURSO_BLOQUE_RESERVABLES.has(recurso.estado)
        );

        if (recursosDisponiblesBloque.length === 0) {
          return res.status(409).json("No hay recursos disponibles para este bloque");
        }

        recursosPermitidosBloqueSet = new Set(recursosDisponiblesBloque.map((recurso) => Number(recurso.recurso_id)));
        temporadaTarifaIdFiltro = bloqueSeleccionado.temporada_tarifa_id || null;
      }

      // Primero obtenemos solo los recursos que tienen tarifas válidas para el servicio y las personas
      const recursosConTarifas = [];

      // Para cada persona, buscamos qué recursos tienen tarifas válidas
      const recursosValidos = new Set();

      for (const persona of personasAutorizadas) {
        const filtroTemporada = temporadaTarifaIdFiltro ? "AND tarifa.temporada_tarifa_id = ?" : "";
        const [tarifasPersona] = await mysqlConnection
          .promise()
          .query(`
            SELECT DISTINCT recurso_id
            FROM tarifa 
            INNER JOIN recurso r ON tarifa.recurso_id = r.id
            WHERE r.servicio_id = ? AND r.activo = 1
              AND tarifa.tipo_persona_id = ? 
              AND tarifa.regimen_id = ?
              AND (tarifa.edad_minima IS NULL OR tarifa.edad_minima <= ?)
              AND (tarifa.edad_maxima IS NULL OR tarifa.edad_maxima >= ?)
              AND tarifa.fecha_inicio <= ?
              AND tarifa.fecha_fin >= ?
              AND tarifa.eliminado = 0
              ${filtroTemporada}
          `, [
            servicioIdSolicitud,
            persona.tipo_persona_id,
            // Si la persona no trae régimen propio se usa el elegido para la reserva.
            persona.regimen_id || regimenIdSolicitud,
            persona.edad,
            persona.edad,
            fechaFinSolicitud,
            fechaInicioSolicitud,
            ...(temporadaTarifaIdFiltro ? [temporadaTarifaIdFiltro] : [])
          ]);

        tarifasPersona.forEach(tarifa => {
          recursosValidos.add(tarifa.recurso_id);
        });
      }

      await agregarRecursosConReglasGestionadas(db, {
        recursosValidos,
        servicio: servicioConfigurado,
        usuarioTitularId: cabecera.rol === "afiliado" ? cabecera.id : usuario_id,
        fechaInicio: fechaInicioSolicitud,
        fechaFin: fechaFinSolicitud,
        temporadaTarifaId: temporadaTarifaIdFiltro,
      });

      if (recursosValidos.size === 0) {
        return res.status(404).json({
          message: "No se encontraron recursos con tarifas válidas para las personas especificadas",
          codigo: "SIN_RECURSOS",
          motivo: "SIN_TARIFAS",
        });
      }

      // Capacidad real de cada unidad (cupo del catálogo o característica
      // "Personas"): una cabaña para 2 no se ofrece a un grupo de 6.
      const cantidadPersonasSolicitud = personasAutorizadas.length;
      const capacidadesRecursos = await obtenerCapacidadRecursos(db, Array.from(recursosValidos));
      for (const recursoValido of Array.from(recursosValidos)) {
        if (!recursoAdmitePersonas(capacidadesRecursos, recursoValido, cantidadPersonasSolicitud)) {
          recursosValidos.delete(recursoValido);
        }
      }
      if (recursosValidos.size === 0) {
        return res.status(404).json({
          message: `Ninguna unidad de este servicio admite ${cantidadPersonasSolicitud} ${cantidadPersonasSolicitud === 1 ? "persona" : "personas"} para esas fechas`,
          codigo: "SIN_RECURSOS",
          motivo: "CAPACIDAD",
        });
      }

      // Si se especifica recurso_id, filtramos solo ese recurso (si está en los válidos)
      if (recursosPermitidosBloqueSet) {
        for (const recursoValido of Array.from(recursosValidos)) {
          if (!recursosPermitidosBloqueSet.has(Number(recursoValido))) {
            recursosValidos.delete(recursoValido);
          }
        }

        if (recursosValidos.size === 0) {
          return res.status(404).json({
            message: "No se encontraron recursos disponibles dentro del bloque seleccionado",
            codigo: "SIN_RECURSOS",
            motivo: "BLOQUE",
          });
        }
      }

      if (recursoIdFiltro) {
        if (recursosValidos.has(recursoIdFiltro)) {
          // Mantener solo el recurso especificado
          recursosValidos.clear();
          recursosValidos.add(recursoIdFiltro);
        } else {
          return res.status(404).json({
            message: "El recurso especificado no tiene tarifas válidas para las personas especificadas",
            codigo: "SIN_RECURSOS",
            motivo: "RECURSO",
          });
        }
      }

      // Aplicar filtros si se proporcionan
      if (filtros && typeof filtros === 'object' && Object.keys(filtros).length > 0) {
        const recursosQueCumplenFiltros = new Set();

        for (const recursoId of recursosValidos) {
          let cumpleTodosFiltros = true;

          for (const [filtroId, valorFiltro] of Object.entries(filtros)) {
            // Saltar filtros que son null, undefined o string vacío
            if (valorFiltro === null || valorFiltro === undefined || valorFiltro === '') {
              continue;
            }

            const filtroIdNormalizado = normalizarIdPositivo(filtroId);
            if (!filtroIdNormalizado || !['boolean', 'number', 'string', 'object'].includes(typeof valorFiltro)) {
              return res.status(400).json("Los filtros de recursos contienen valores invalidos");
            }

            // Obtener información del filtro para este recurso
            const [filtroRecurso] = await mysqlConnection
              .promise()
              .query(`
                      SELECT fr.cantidad, fr.habilitado, fr.valor_numero, fr.valor_booleano,
                             fr.valor_texto, f.codigo AS filtro_codigo, f.tipo_valor
                      FROM filtro_recurso fr
                      INNER JOIN filtro f ON f.id = fr.filtro_id
                      INNER JOIN servicio_filtro sf
                        ON sf.filtro_id = f.id AND sf.servicio_id = ? AND sf.mostrar_en_busqueda = 1
                      WHERE fr.recurso_id = ? AND fr.filtro_id = ? AND f.activo = 1
                    `, [servicioIdSolicitud, recursoId, filtroIdNormalizado]);

            if (filtroRecurso.length === 0) {
              // Si el recurso no tiene este filtro, no cumple con los criterios
              cumpleTodosFiltros = false;
              break;
            }

            const filtroData = filtroRecurso[0];

            if (!cumpleFiltroTipado(filtroData, valorFiltro)) {
              cumpleTodosFiltros = false;
              break;
            }
          }

          if (cumpleTodosFiltros) {
            recursosQueCumplenFiltros.add(recursoId);
          }
        }

        // Solo actualizar recursosValidos si se encontraron recursos que cumplen filtros
        if (recursosQueCumplenFiltros.size > 0) {
          recursosValidos.clear();
          recursosQueCumplenFiltros.forEach(id => recursosValidos.add(id));
        } else {
          // Si no hay recursos que cumplan filtros, retornar error específico
          return res.status(404).json({
            message: "No se encontraron recursos que cumplan con los filtros especificados",
            codigo: "SIN_RECURSOS",
            motivo: "FILTROS",
          });
        }
      }

      // Ahora obtenemos solo los recursos que pasaron todas las validaciones
      const recursosIds = Array.from(recursosValidos);
      const placeholders = recursosIds.map(() => '?').join(',');

      const [recursos] = await mysqlConnection
        .promise()
        .query(`SELECT id, servicio_id, grupo_recurso_id, nombre, codigo, categoria, descripcion, cupo_maximo
                  FROM recurso WHERE activo = 1 AND id IN (${placeholders})`, recursosIds);

      const bloquesPorRecurso = await obtenerBloquesActivosParaRecursos(mysqlConnection.promise(), {
        recursoIds: recursos.map((recurso) => Number(recurso.id)),
        fechaInicio: fecha_inicio,
        fechaFin: fecha_fin
      });

      const [reservasSolapadasRecursos] = await mysqlConnection.promise().query(
        `
          SELECT DISTINCT recurso_id
          FROM reserva
          WHERE recurso_id IN (${placeholders})
            AND fecha_inicio < ?
            AND fecha_fin > ?
            AND COALESCE(estado_reserva_id, ?) NOT IN (?)
        `,
        [...recursosIds, fecha_fin, fecha_inicio, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
      );
      const recursosOcupadosSet = new Set(reservasSolapadasRecursos.map((reserva) => Number(reserva.recurso_id)));
      for (const r of await ocupacionesSecundarias(mysqlConnection.promise(), recursosIds, fecha_inicio, fecha_fin)) recursosOcupadosSet.add(Number(r.recurso_id));
      const recursosRetenidosSet = await obtenerRecursosRetenidos(db, {
        recursoIds: recursos.map((recurso) => Number(recurso.id)),
        fechaInicio: fechaInicioSolicitud,
        fechaFin: fechaFinSolicitud,
        holdIdExcluir,
      });
      const esCupoNumerado = servicioConfigurado.tipo_codigo === "CUPO_NUMERADO";
      let campingSinDisponibilidad = false;
      if (esCupoNumerado) {
        const snapshotCamping = await obtenerSnapshotDisponibilidad(db, {
          servicioIds: [servicioIdSolicitud],
          fechaInicio: fechaInicioSolicitud,
          fechaFin: fechaFinSolicitud,
          adultos: 0,
          ninos: 0,
          bebes: 0,
          totalPersonas: personasAutorizadas.length,
          departamentalId: cabecera.departamental_id,
          holdIdExcluir,
        });
        campingSinDisponibilidad = Number(snapshotCamping[0]?.disponibles || 0) <= 0;
      }

      // Obtener imágenes solo para los recursos válidos
      const [imagenes] = await mysqlConnection
        .promise()
        .query(`
          SELECT ir.id, ir.recurso_id, ir.archivo 
          FROM imagen_recurso ir
          WHERE ir.recurso_id IN (${placeholders})
        `, recursosIds);

      // Obtener filtros solo para los recursos válidos
      const [filtrosData] = await mysqlConnection
        .promise()
        .query(`
          SELECT fr.recurso_id, f.id as filtro_id, f.codigo AS filtro_codigo,
                 f.nombre, f.icono, f.tipo_valor, f.categoria, f.unidad,
                 fr.cantidad, fr.habilitado, fr.valor_numero, fr.valor_booleano, fr.valor_texto
          FROM filtro_recurso fr
          INNER JOIN filtro f ON fr.filtro_id = f.id
          INNER JOIN servicio_filtro sf
            ON sf.filtro_id = f.id AND sf.servicio_id = ? AND sf.mostrar_en_busqueda = 1
          WHERE fr.recurso_id IN (${placeholders}) AND f.activo = 1
        `, [servicioIdSolicitud, ...recursosIds]);

      // Mapear imagenes por recurso_id
      const imagenesConUrlPorRecurso = await Promise.all(
        imagenes.map(async (img) => {
          try {
            return {
              ...img,
              archivo_url: await getSignedFileUrlFromS3(img.archivo),
            };
          } catch (error) {
            console.error("Error generando URL firmada para imagen de recurso:", error);
            return {
              ...img,
              archivo_url: null,
            };
          }
        })
      );

      const imagenesPorRecurso = {};
      imagenesConUrlPorRecurso.forEach((img) => {
        if (!imagenesPorRecurso[img.recurso_id]) {
          imagenesPorRecurso[img.recurso_id] = [];
        }
        imagenesPorRecurso[img.recurso_id].push({
          id: img.id,
          archivo: img.archivo_url,
        });
      });

      // Mapear filtros por recurso_id
      const filtrosPorRecurso = {};
      filtrosData.forEach(filtro => {
        if (!filtrosPorRecurso[filtro.recurso_id]) {
          filtrosPorRecurso[filtro.recurso_id] = [];
        }
        filtrosPorRecurso[filtro.recurso_id].push({
          id: filtro.filtro_id,
          codigo: filtro.filtro_codigo,
          nombre: filtro.nombre,
          icono: filtro.icono,
          tipo_valor: filtro.tipo_valor,
          categoria: filtro.categoria,
          unidad: filtro.unidad,
          cantidad: filtro.valor_numero ?? filtro.cantidad,
          habilitado: filtro.valor_booleano ?? filtro.habilitado,
          valor_numero: filtro.valor_numero,
          valor_booleano: filtro.valor_booleano,
          valor_texto: filtro.valor_texto,
        });
      });

      // Calcular tarifas para cada recurso y aplicar filtro de precio
      for (const recurso of recursos) {
        if (
          (esCupoNumerado && campingSinDisponibilidad) ||
          (!esCupoNumerado && (
            recursosOcupadosSet.has(Number(recurso.id)) || recursosRetenidosSet.has(Number(recurso.id))
          ))
        ) {
          continue;
        }

        const bloquesActivosRecurso = bloquesPorRecurso.get(Number(recurso.id)) || [];
        let modalidadRecurso = MODALIDAD_FECHA_LIBRE;
        let bloqueRecurso = null;

        if (bloquesActivosRecurso.length > 0) {
          const bloqueActivo = bloquesActivosRecurso[0];
          const ventaDirectaDesdeSorteo = bloqueActivo.modalidad === MODALIDAD_SORTEO && bloqueActivo.estado_recurso_bloque === "VENTA_DIRECTA";
          modalidadRecurso = ventaDirectaDesdeSorteo ? MODALIDAD_BLOQUE : bloqueActivo.modalidad;
          bloqueRecurso = {
            id: Number(bloqueActivo.bloque_fecha_id),
            nombre: bloqueActivo.bloque_nombre,
            modalidad: modalidadRecurso,
            fecha_inicio: formatearFechaSQL(bloqueActivo.fecha_inicio),
            fecha_fin: formatearFechaSQL(bloqueActivo.fecha_fin),
            sorteo_id: bloqueActivo.sorteo_id ? Number(bloqueActivo.sorteo_id) : null,
            sorteo_nombre: bloqueActivo.sorteo_nombre || null
          };

          if (modalidadRecurso === MODALIDAD_BLOQUE && !rangoCoincideConBloque(fecha_inicio, fecha_fin, bloqueActivo)) {
            continue;
          }
        }

        if (modalidadRecurso === MODALIDAD_SORTEO) {
          continue;
        }

        if (soloFechaLibreSolicitada && modalidadRecurso !== MODALIDAD_FECHA_LIBRE) {
          continue;
        }

        let cotizacionRecurso;
        try {
          cotizacionRecurso = await calcularTarifaBaseReserva(db, {
            recursoId: recurso.id,
            regimenId: regimenIdSolicitud,
            personas: personasAutorizadas,
            fechaInicio: fechaInicioSolicitud,
            fechaFin: fechaFinSolicitud,
            temporadaTarifaId: temporadaTarifaIdFiltro,
          });
        } catch (error) {
          if (["TARIFA_INCOMPLETA", "TARIFA_AMBIGUA"].includes(error?.codigo)) {
            continue;
          }
          throw error;
        }

        let tarifaTotal = cotizacionRecurso.total;
        let tarifaOriginalTotal = cotizacionRecurso.total_original;
        let usaPorcentajeEnAlgunaTarifa = cotizacionRecurso.personas.some((persona) =>
          (persona.tarifas_por_fecha || []).some((tarifa) => tarifa.usa_porcentaje)
        );

        // Aplicar filtro de precio si se especifica
        let cumpleFiltroPrecios = true;

        const tarifaTotalCentavos = decimalACentavos(tarifaTotal);
        if (tarifaTotalCentavos === null) {
          throw crearErrorNegocio("La tarifa calculada no es valida", 409, "TARIFA_INVALIDA");
        }
        if (precioMinimoCentavos !== null && tarifaTotalCentavos < precioMinimoCentavos) {
          cumpleFiltroPrecios = false;
        }

        if (precioMaximoCentavos !== null && tarifaTotalCentavos > precioMaximoCentavos) {
          cumpleFiltroPrecios = false;
        }

        if (cumpleFiltroPrecios) {
          // Calcular datos adicionales para ordenamiento
          let totalCamas = 0;
          let ambientes = 0;

          const filtrosRecurso = filtrosPorRecurso[recurso.id] || [];
          filtrosRecurso.forEach(filtro => {
            const codigo = String(filtro.codigo || "").toUpperCase();
            const cantidad = Number(filtro.valor_numero ?? filtro.cantidad ?? 0);
            if (["CAMAS_INDIVIDUALES", "CAMAS_MATRIMONIALES"].includes(codigo)) {
              totalCamas += Number.isFinite(cantidad) ? cantidad : 0;
            } else if (codigo === "AMBIENTES") {
              ambientes = Number.isFinite(cantidad) ? cantidad : 0;
            }
          });

          recursosConTarifas.push({
            id: recurso.id,
            servicio_id: recurso.servicio_id,
            grupo_recurso_id: recurso.grupo_recurso_id,
            nombre: recurso.nombre,
            tarifa: tarifaTotal,
            tarifa_original: usaPorcentajeEnAlgunaTarifa ? tarifaOriginalTotal : null,
            modalidad: modalidadRecurso,
            bloque_fecha: bloqueRecurso,
            bloque_fecha_id: bloqueRecurso?.id || null,
            sorteo_id: bloqueRecurso?.sorteo_id || null,
            imagenes: imagenesPorRecurso[recurso.id] || [],
            filtros: filtrosPorRecurso[recurso.id] || [],
            totalCamas: totalCamas,
            ambientes: ambientes
          });
        }
      }

      // Aplicar ordenamiento según orden_id
      if (orden_id) {
        switch (orden_id) {
          case 1: // Precio (más bajo primero)
            recursosConTarifas.sort((a, b) => a.tarifa - b.tarifa);
            break;
          case 2: // Precio (más alto primero)
            recursosConTarifas.sort((a, b) => b.tarifa - a.tarifa);
            break;
          case 3: // Más camas primero
            recursosConTarifas.sort((a, b) => b.totalCamas - a.totalCamas);
            break;
          case 4: // Menos camas primero
            recursosConTarifas.sort((a, b) => a.totalCamas - b.totalCamas);
            break;
          case 5: // Más ambientes primero
            recursosConTarifas.sort((a, b) => b.ambientes - a.ambientes);
            break;
          case 6: // Menos ambientes primero
            recursosConTarifas.sort((a, b) => a.ambientes - b.ambientes);
            break;
          default:
            // No aplicar ordenamiento adicional
            break;
        }
      }

      // Limpiar campos auxiliares antes de enviar la respuesta
      const recursosLimpios = recursosConTarifas.map(recurso => {
        const { totalCamas, ambientes, ...recursoLimpio } = recurso;
        return recursoLimpio;
      });

      if (recursosLimpios.length === 0) {
        // Hay unidades con tarifa pero todas están reservadas, retenidas o
        // dentro de un bloque: el front ofrece fechas alternativas.
        return res.status(404).json({
          message: "No quedan unidades libres para las fechas elegidas",
          codigo: "SIN_RECURSOS",
          motivo: "SIN_DISPONIBILIDAD",
        });
      }

      res.status(200).json(recursosLimpios);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al obtener los recursos con tarifas");
  }
});

router.post("/filtros/para-recursos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) {
      if (!tieneAreaTurismo(cabecera)) {
        return res.status(403).json("No autorizado");
      }

      const {
        fecha_inicio,
        fecha_fin,
        servicio_id,
        regimen_id,
        usuario_id,
        personas,
        recurso_id,
        filtros,
        modalidad,
        bloque_fecha_id,
      } = req.body;

      const fechaInicioSolicitud = formatearFechaSQL(fecha_inicio);
      const fechaFinSolicitud = formatearFechaSQL(fecha_fin);
      const servicioIdSolicitud = normalizarIdPositivo(servicio_id);
      const regimenIdSolicitud = normalizarIdPositivo(regimen_id);
      const recursoIdFiltro = recurso_id === undefined || recurso_id === null
        ? null
        : normalizarIdPositivo(recurso_id);
      const db = mysqlConnection.promise();
      const servicioConfigurado = servicioIdSolicitud
        ? await servicioVisibleParaActor(db, cabecera, servicioIdSolicitud)
        : null;
      if (
        !fechaInicioSolicitud || !fechaFinSolicitud ||
        obtenerNochesReserva(fechaInicioSolicitud, fechaFinSolicitud, 366).length === 0 ||
        !servicioIdSolicitud || !servicioConfigurado || servicioConfigurado.tipo_codigo === "CONVENIO_HOTELERO" ||
        (servicioConfigurado.modelo_tarifa !== "PRECIO_UNICO" && !regimenIdSolicitud) ||
        !Array.isArray(personas) || personas.length === 0 ||
        ((recurso_id !== undefined && recurso_id !== null) && !recursoIdFiltro)
      ) {
        return res.status(400).json("Faltan campos requeridos");
      }
      if (
        (servicioConfigurado.modelo_tarifa === "PRECIO_UNICO" || Number(servicioConfigurado.permite_acompanantes) !== 1) &&
        personas.length !== 1
      ) {
        return res.status(422).json("Este servicio solo admite la reserva del titular");
      }

      if (!validarRangoReservaTemporal(fechaInicioSolicitud, fechaFinSolicitud).valido) {
        return res.status(422).json("La fecha de inicio no puede ser anterior a hoy");
      }

      // Primero obtenemos solo los recursos que tienen tarifas válidas para el servicio y las personas
      const personasAutorizadas = await resolverPersonasCotizacionAutorizadas(db, cabecera, {
        personas,
        usuarioObjetivoId: usuario_id,
        fechaIngreso: fechaInicioSolicitud,
      });
      const modalidadSolicitada = normalizarModalidad(modalidad);
      const bloqueFechaIdSolicitado = normalizarIdPositivo(bloque_fecha_id);
      let temporadaTarifaIdFiltro = null;
      let recursosPermitidosBloqueSet = null;

      if (modalidadSolicitada === MODALIDAD_BLOQUE && bloqueFechaIdSolicitado) {
        const bloqueSeleccionado = await obtenerBloqueConRecursos(db, bloqueFechaIdSolicitado);
        const modalidadBloqueVisible = bloqueSeleccionado.modalidad === MODALIDAD_SORTEO
          ? MODALIDAD_BLOQUE
          : bloqueSeleccionado.modalidad;

        if (
          bloqueSeleccionado.estado !== "ACTIVO" ||
          Number(bloqueSeleccionado.servicio_id) !== Number(servicio_id) ||
          modalidadBloqueVisible !== MODALIDAD_BLOQUE ||
          !rangoCoincideConBloque(fecha_inicio, fecha_fin, bloqueSeleccionado)
        ) {
          return res.status(409).json("El bloque seleccionado no esta disponible para ese servicio y fechas");
        }

        const recursosDisponiblesBloque = (bloqueSeleccionado.recursos || []).filter((recurso) =>
          ESTADOS_RECURSO_BLOQUE_RESERVABLES.has(recurso.estado)
        );

        if (recursosDisponiblesBloque.length === 0) {
          return res.status(200).json([]);
        }

        recursosPermitidosBloqueSet = new Set(recursosDisponiblesBloque.map((recurso) => Number(recurso.recurso_id)));
        temporadaTarifaIdFiltro = bloqueSeleccionado.temporada_tarifa_id || null;
      }

      const recursosValidos = new Set();
      for (const persona of personasAutorizadas) {
        const filtroTemporada = temporadaTarifaIdFiltro ? "AND tarifa.temporada_tarifa_id = ?" : "";
        const [tarifasPersona] = await mysqlConnection
          .promise()
          .query(`
            SELECT DISTINCT recurso_id
            FROM tarifa 
            INNER JOIN recurso r ON tarifa.recurso_id = r.id
            WHERE r.servicio_id = ? AND r.activo = 1
              AND tarifa.tipo_persona_id = ? 
              AND tarifa.regimen_id = ?
              AND (tarifa.edad_minima IS NULL OR tarifa.edad_minima <= ?)
              AND (tarifa.edad_maxima IS NULL OR tarifa.edad_maxima >= ?)
              AND tarifa.fecha_inicio <= ?
              AND tarifa.fecha_fin >= ?
              AND tarifa.eliminado = 0
              ${filtroTemporada}
          `, [
            servicioIdSolicitud,
            persona.tipo_persona_id,
            persona.regimen_id,
            persona.edad,
            persona.edad,
            fechaFinSolicitud,
            fechaInicioSolicitud,
            ...(temporadaTarifaIdFiltro ? [temporadaTarifaIdFiltro] : [])
          ]);

        tarifasPersona.forEach(tarifa => {
          recursosValidos.add(tarifa.recurso_id);
        });
      }

      await agregarRecursosConReglasGestionadas(db, {
        recursosValidos,
        servicio: servicioConfigurado,
        usuarioTitularId: cabecera.rol === "afiliado" ? cabecera.id : usuario_id,
        fechaInicio: fechaInicioSolicitud,
        fechaFin: fechaFinSolicitud,
        temporadaTarifaId: temporadaTarifaIdFiltro,
      });

      if (recursosPermitidosBloqueSet) {
        for (const recursoValido of Array.from(recursosValidos)) {
          if (!recursosPermitidosBloqueSet.has(Number(recursoValido))) {
            recursosValidos.delete(recursoValido);
          }
        }
      }

      if (recursosValidos.size === 0) {
        return res.status(200).json([]); // No hay recursos válidos, retornamos array vacío
      }

      // Si se especifica recurso_id, filtramos solo ese recurso (si está en los válidos)
      let recursosAConsiderar = Array.from(recursosValidos);
      if (recursoIdFiltro) {
        if (recursosValidos.has(recursoIdFiltro)) {
          recursosAConsiderar = [recursoIdFiltro];
        } else {
          return res.status(200).json([]); // El recurso especificado no es válido
        }
      }

      const placeholders = recursosAConsiderar.map(() => '?').join(',');

      // Obtener todos los filtros asociados a los recursos válidos con sus cantidades
      const [filtrosRecursos] = await mysqlConnection
        .promise()
        .query(`
          SELECT 
            f.id,
            f.codigo,
            f.nombre,
            f.icono,
            f.tipo_valor,
            f.categoria,
            f.unidad,
            f.ayuda,
            f.opciones,
            sf.orden,
            fr.cantidad,
            fr.habilitado,
            fr.valor_numero,
            fr.valor_booleano,
            fr.valor_texto
          FROM servicio_filtro sf
          INNER JOIN filtro f ON f.id = sf.filtro_id
          LEFT JOIN filtro_recurso fr
            ON fr.filtro_id = f.id AND fr.recurso_id IN (${placeholders})
          WHERE sf.servicio_id = ? AND sf.mostrar_en_busqueda = 1 AND f.activo = 1
          ORDER BY sf.orden, f.orden, f.nombre
        `, [...recursosAConsiderar, servicioIdSolicitud]);

      // Calcular el rango de precios de todos los recursos válidos
      const [recursos] = await mysqlConnection
        .promise()
        .query(`SELECT id, servicio_id, grupo_recurso_id, nombre FROM recurso
                 WHERE activo = 1 AND id IN (${placeholders})`, recursosAConsiderar);

      let precioMinimo = null;
      let precioMaximo = null;
      const precios = [];

      // Calcular tarifas para cada recurso para obtener el rango de precios
      for (const recurso of recursos) {
        let cotizacionRecurso;
        try {
          cotizacionRecurso = await calcularTarifaBaseReserva(db, {
            recursoId: recurso.id,
            regimenId: regimenIdSolicitud,
            personas: personasAutorizadas,
            fechaInicio: fechaInicioSolicitud,
            fechaFin: fechaFinSolicitud,
            temporadaTarifaId: temporadaTarifaIdFiltro,
          });
        } catch (error) {
          if (["TARIFA_INCOMPLETA", "TARIFA_AMBIGUA"].includes(error?.codigo)) {
            continue;
          }
          throw error;
        }
        let tarifaTotal = cotizacionRecurso.total;
        precios.push(tarifaTotal);
      }

      // Calcular rango de precios
      if (precios.length > 0) {
        precioMinimo = Math.min(...precios);
        precioMaximo = Math.max(...precios);
      }

      // Agrupar por filtro y calcular valores tipados.
      const filtrosAgrupados = {};

      filtrosRecursos.forEach(filtroRecurso => {
        const filtroId = filtroRecurso.id;

        if (!filtrosAgrupados[filtroId]) {
          let opciones = filtroRecurso.opciones;
          if (typeof opciones === "string") {
            try { opciones = JSON.parse(opciones); } catch (_) { opciones = []; }
          }
          filtrosAgrupados[filtroId] = {
            id: filtroId,
            codigo: filtroRecurso.codigo,
            nombre: filtroRecurso.nombre,
            icono: filtroRecurso.icono,
            tipo_valor: filtroRecurso.tipo_valor,
            categoria: filtroRecurso.categoria,
            unidad: filtroRecurso.unidad,
            ayuda: filtroRecurso.ayuda,
            opciones: Array.isArray(opciones) ? opciones : [],
            orden: Number(filtroRecurso.orden || 0),
            valores: [],
          };
        }
        const tipo = String(filtroRecurso.tipo_valor || "").toUpperCase();
        const valor = tipo === "NUMERO"
          ? Number(filtroRecurso.valor_numero ?? filtroRecurso.cantidad)
          : tipo === "BOOLEANO"
            ? (filtroRecurso.valor_booleano ?? (filtroRecurso.habilitado === "Y" ? 1 : 0))
            : filtroRecurso.valor_texto;
        if (valor !== null && valor !== undefined && valor !== "" && !(tipo === "NUMERO" && !Number.isFinite(valor))) {
          filtrosAgrupados[filtroId].valores.push(valor);
        }
      });

      // Mantener aliases legacy para no romper el step actual mientras expone el contrato tipado.
      const filtrosConValores = Object.values(filtrosAgrupados).map(filtro => {
        const numericos = filtro.tipo_valor === "NUMERO" ? filtro.valores.map(Number).filter(Number.isFinite) : [];
        const valorMinimo = numericos.length ? Math.min(...numericos) : null;
        const valorMaximo = numericos.length ? Math.max(...numericos) : null;

        return {
          ...filtro,
          valores: [...new Set(filtro.valores)],
          valorMinimo: valorMinimo,
          valorMaximo: valorMaximo,
          habilitado: true
        };
      });

      // Agregar filtro de precio sintético al principio si hay precios válidos
      const filtrosFinales = [];
      if (precioMinimo !== null && precioMaximo !== null) {
        filtrosFinales.push({
          id: -1,
          nombre: 'Precio',
          icono: 'attach_money',
          valorMinimo: precioMinimo,
          valorMaximo: precioMaximo,
          habilitado: true,
          esPrecio: true,
          precioMinimo: precioMinimo,
          precioMaximo: precioMaximo
        });
      }

      // Agregar el resto de filtros ordenados por nombre
      filtrosConValores.sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre));
      filtrosFinales.push(...filtrosConValores);
      res.status(200).json(filtrosFinales);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al obtener los filtros para recursos");
  }
});

function construirFechasCotizacion(tarifaBase, adicionalesProcesados) {
  const porFecha = new Map();

  for (const persona of tarifaBase.personas || []) {
    for (const tarifa of persona.tarifas_por_fecha || []) {
      const actual = porFecha.get(tarifa.fecha) || {
        fecha: tarifa.fecha,
        precioCentavos: 0,
        precioOriginalCentavos: 0,
        porcentajeDescuento: 0,
        usaPorcentaje: false,
        adicionales: [],
      };
      actual.precioCentavos = sumarCentavos(actual.precioCentavos, decimalACentavos(tarifa.precio));
      actual.precioOriginalCentavos = sumarCentavos(
        actual.precioOriginalCentavos,
        decimalACentavos(tarifa.precio_original ?? tarifa.precio)
      );
      if (actual.precioCentavos === null || actual.precioOriginalCentavos === null) {
        throw crearErrorNegocio("El total diario excede el maximo permitido", 409, "TARIFA_INVALIDA");
      }
      actual.usaPorcentaje = actual.usaPorcentaje || Boolean(tarifa.usa_porcentaje);
      actual.porcentajeDescuento = Math.max(actual.porcentajeDescuento, Number(tarifa.porcentaje_descuento || 0));
      porFecha.set(tarifa.fecha, actual);
    }
  }

  for (const adicional of adicionalesProcesados.items || []) {
    for (const detalle of adicional.detalles || []) {
      const actual = porFecha.get(detalle.fecha);
      if (!actual) continue;
      actual.precioCentavos = sumarCentavos(actual.precioCentavos, decimalACentavos(detalle.subtotal));
      actual.precioOriginalCentavos = sumarCentavos(
        actual.precioOriginalCentavos,
        decimalACentavos(detalle.subtotal_original ?? detalle.subtotal)
      );
      if (actual.precioCentavos === null || actual.precioOriginalCentavos === null) {
        throw crearErrorNegocio("El total diario excede el maximo permitido", 409, "TARIFA_INVALIDA");
      }
      actual.usaPorcentaje = actual.usaPorcentaje || Number(detalle.porcentaje_descuento || 0) > 0;
      actual.porcentajeDescuento = Math.max(actual.porcentajeDescuento, Number(detalle.porcentaje_descuento || 0));
      actual.adicionales.push({
        adicional_id: adicional.adicional_id,
        nombre: adicional.nombre_adicional,
        cantidad: detalle.cantidad,
        precio_unitario: detalle.precio_unitario,
        subtotal: detalle.subtotal,
      });
    }
  }

  return Array.from(porFecha.values())
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .map((item) => ({
      fecha: item.fecha,
      precio: centavosANumero(item.precioCentavos),
      precio_base: centavosANumero(item.precioOriginalCentavos),
      usa_porcentaje: item.usaPorcentaje,
      porcentaje_descuento: item.usaPorcentaje ? item.porcentajeDescuento : 0,
      adicionales: item.adicionales,
    }));
}

router.post("/reserva/tarifa/fechas", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) {
      if (!tieneAreaTurismo(cabecera)) {
        return res.status(403).json("No autorizado");
      }
      const {
        fecha_inicio,
        fecha_fin,
        servicio_id,
        recurso_id,
         personas,
         regimen_id,
         usuario_id,
         adicionales,
        modalidad,
        bloque_fecha_id,
        modo,
        reserva_excluir_id,
        hold_token
      } = req.body;

      if (!fecha_inicio || !fecha_fin || !servicio_id || !recurso_id || !personas || personas.length === 0) {
        return res.status(400).json("Faltan campos requeridos");
      }
      // modo "CALENDARIO": una entrada por noche de la ventana con su estado
      // (precio, sin tarifa, ocupada, anticipación) en lugar de exigir que la
      // tarifa cubra el rango completo.
      const modoCalendario = String(modo || "").trim().toUpperCase() === "CALENDARIO";

      let fechaInicioSolicitud = formatearFechaSQL(fecha_inicio);
      const fechaFinSolicitud = formatearFechaSQL(fecha_fin);

      // En modo calendario el front pide meses completos: si la ventana empieza
      // antes de hoy se recorta a hoy (las noches pasadas no se cotizan) y una
      // ventana enteramente pasada devuelve vacío en vez de rechazarse.
      if (modoCalendario) {
        const hoyCalendario = obtenerFechaCivilArgentina();
        if (fechaInicioSolicitud && hoyCalendario && fechaInicioSolicitud < hoyCalendario) {
          fechaInicioSolicitud = hoyCalendario;
        }
        if (fechaFinSolicitud && hoyCalendario && fechaFinSolicitud <= hoyCalendario) {
          return res.status(200).json([]);
        }
      }

      // Calcular días correctamente: INCLUIR el día de salida (fecha_fin)
      const diasTotales = diferenciaDiasCivil(fechaInicioSolicitud, fechaFinSolicitud);

      if (!Number.isInteger(diasTotales) || diasTotales <= 0) {
        return res.status(400).json("El rango de fechas no es válido");
      }

      if (!validarRangoReservaTemporal(fechaInicioSolicitud, fechaFinSolicitud).valido) {
        return res.status(422).json("La fecha de inicio no puede ser anterior a hoy");
      }

      const pool = mysqlConnection.promise();
      const servicioIdSolicitud = normalizarIdPositivo(servicio_id);
      const recursoIdSolicitud = normalizarIdPositivo(recurso_id);
      if (!servicioIdSolicitud || !recursoIdSolicitud) {
        return res.status(400).json("El servicio o el recurso no es válido");
      }
      const personasAutorizadas = await resolverPersonasCotizacionAutorizadas(pool, cabecera, {
        personas,
        usuarioObjetivoId: usuario_id,
        fechaIngreso: fechaInicioSolicitud,
      });
      const titularId = cabecera.rol === "afiliado"
        ? normalizarIdPositivo(cabecera.id)
        : normalizarIdPositivo(usuario_id);
      const [titularesCotizacion] = await pool.query(
        "SELECT id, documento, departamental_id FROM usuario WHERE id = ? LIMIT 1",
        [titularId]
      );
      if (!titularesCotizacion.length) return res.status(404).json("Titular no encontrado");
      const titularCotizacion = titularesCotizacion[0];
      const servicioConfigurado = await servicioVisibleParaActor(
        pool,
        { rol: "afiliado", departamental_id: titularCotizacion.departamental_id },
        servicioIdSolicitud,
        { recursoId: recursoIdSolicitud }
      );
      if (!servicioConfigurado || servicioConfigurado.tipo_codigo === "CONVENIO_HOTELERO") {
        return res.status(404).json("El recurso no está disponible");
      }
      const regimenIdSolicitud = normalizarIdPositivo(regimen_id);
      if (servicioConfigurado.modelo_tarifa !== "PRECIO_UNICO" && !regimenIdSolicitud) {
        return res.status(400).json("El regimen es requerido");
      }
      const errorReglasServicio = validarReglasCampingReserva(
        servicioConfigurado,
        personasAutorizadas,
        titularCotizacion
      );
      if (errorReglasServicio) {
        throw crearErrorNegocio(errorReglasServicio, 422, "CAPACIDAD_SERVICIO_EXCEDIDA");
      }
      const modalidadSolicitada = normalizarModalidad(modalidad);
      const bloqueFechaIdSolicitado = normalizarIdPositivo(bloque_fecha_id);
      let temporadaTarifaIdFiltro = null;

      if (modalidadSolicitada === MODALIDAD_BLOQUE && bloqueFechaIdSolicitado) {
        const bloqueSeleccionado = await obtenerBloqueConRecursos(pool, bloqueFechaIdSolicitado);
        const recursoBloque = (bloqueSeleccionado.recursos || []).find((recurso) => Number(recurso.recurso_id) === recursoIdSolicitud);
        if (
          bloqueSeleccionado.estado !== "ACTIVO" ||
          Number(bloqueSeleccionado.servicio_id) !== servicioIdSolicitud ||
          !recursoBloque ||
          !ESTADOS_RECURSO_BLOQUE_RESERVABLES.has(recursoBloque.estado) ||
          !rangoCoincideConBloque(fecha_inicio, fecha_fin, bloqueSeleccionado)
        ) {
          return res.status(409).json("El bloque seleccionado no esta disponible para ese recurso y fechas");
        }
        temporadaTarifaIdFiltro = bloqueSeleccionado.temporada_tarifa_id || null;
      }

      const adicionalesSeleccionados = Array.isArray(adicionales) ? adicionales : [];

      if (adicionalesSeleccionados.length > 0 && !regimenIdSolicitud) {
        return res.status(400).json("Se requiere el régimen para calcular los adicionales");
      }

      // Verificar que el recurso pertenezca al servicio
      const [recursoValido] = await pool.query(
        `
          SELECT id FROM recurso 
          WHERE id = ? AND servicio_id = ?
        `,
        [recursoIdSolicitud, servicioIdSolicitud]
      );

      if (recursoValido.length === 0) {
        return res.status(404).json("El recurso no pertenece al servicio especificado");
      }

      const tarifaBase = await calcularTarifaBaseReserva(pool, {
        recursoId: recursoIdSolicitud,
        regimenId: regimenIdSolicitud,
        personas: personasAutorizadas,
        fechaInicio: fechaInicioSolicitud,
        fechaFin: fechaFinSolicitud,
        temporadaTarifaId: temporadaTarifaIdFiltro,
        departamentalId: titularCotizacion.departamental_id,
        tolerarHuecos: modoCalendario,
      });
      const adicionalesProcesados = await calcularAdicionalesReserva(
        pool,
        adicionalesSeleccionados,
        recursoIdSolicitud,
        regimenIdSolicitud,
        fechaInicioSolicitud,
        fechaFinSolicitud,
        tarifaBase.personas,
        temporadaTarifaIdFiltro,
        { tolerarHuecos: modoCalendario }
      );
      const fechasCotizadas = construirFechasCotizacion(tarifaBase, adicionalesProcesados);
      if (!modoCalendario) {
        return res.status(200).json(fechasCotizadas);
      }

      const holdIdExcluirCalendario = await resolverHoldIdExcluir(pool, cabecera, hold_token);
      let reservaExcluirCalendario = normalizarIdPositivo(reserva_excluir_id);
      if (reservaExcluirCalendario !== null && cabecera.rol === "afiliado") {
        const [reservaExcluir] = await pool.query(
          "SELECT usuario_id FROM reserva WHERE id = ?",
          [reservaExcluirCalendario]
        );
        const duenioReserva = normalizarIdPositivo(reservaExcluir?.[0]?.usuario_id);
        if (duenioReserva === null || duenioReserva !== normalizarIdPositivo(cabecera.id)) {
          reservaExcluirCalendario = null;
        }
      }
      const ocupacionNoches = await obtenerOcupacionNochesRecurso(pool, {
        servicio: { id: servicioIdSolicitud, tipo_codigo: servicioConfigurado.tipo_codigo },
        recursoId: recursoIdSolicitud,
        fechaDesde: fechaInicioSolicitud,
        fechaHasta: fechaFinSolicitud,
        reservaExcluirId: reservaExcluirCalendario,
        holdIdExcluir: holdIdExcluirCalendario,
      });
      const anticipacionServicio = Number(servicioConfigurado.anticipacion_minima_dias || 0);
      const fechaMinimaCalendario = anticipacionServicio > 0
        ? sumarDiasFechaSQL(obtenerFechaCivilHoyArgentina(), anticipacionServicio)
        : null;
      const cotizadasPorFecha = new Map(fechasCotizadas.map((item) => [item.fecha, item]));
      const nochesCalendario = obtenerNochesReserva(fechaInicioSolicitud, fechaFinSolicitud, 366);
      const calendario = nochesCalendario.map((fecha) => {
        const cotizada = cotizadasPorFecha.get(fecha) || null;
        const ocupacion = ocupacionNoches.get(fecha) || { ocupado: false, motivo: null };
        const sinTarifa = !cotizada;
        const requiereAnticipacion = Boolean(fechaMinimaCalendario && fecha < fechaMinimaCalendario);
        // La ocupación manda: una noche dentro de un bloque o ya reservada se
        // muestra como tal aunque además no tenga tarifa de fecha libre.
        let motivo = null;
        if (ocupacion.ocupado) motivo = ocupacion.motivo || "OCUPADO";
        else if (sinTarifa) motivo = "SIN_TARIFA";
        else if (requiereAnticipacion) motivo = "ANTICIPACION";
        return {
          fecha,
          precio: cotizada ? cotizada.precio : null,
          precio_base: cotizada ? cotizada.precio_base : null,
          usa_porcentaje: cotizada ? cotizada.usa_porcentaje : false,
          porcentaje_descuento: cotizada ? cotizada.porcentaje_descuento : 0,
          adicionales: cotizada ? cotizada.adicionales : [],
          sin_tarifa: sinTarifa,
          ocupado: Boolean(ocupacion.ocupado),
          motivo,
          disponible: !sinTarifa && !ocupacion.ocupado && !requiereAnticipacion,
          lugares: ocupacion.lugares ?? null,
          bloque: ocupacion.bloque || null,
        };
      });
      return res.status(200).json(calendario);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json(error.message);
    }
    res.status(500).json("Error al obtener las tarifas por fecha");
  }
});

router.post("/reserva/adicionales", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental"
      ) && tieneAreaTurismo(cabecera)
    ) {
      const { recurso_id, regimen_id, fecha_inicio, fecha_fin, modalidad, bloque_fecha_id, servicio_id } = req.body;

      if (!recurso_id || !regimen_id || !fecha_inicio || !fecha_fin) {
        return res.status(400).json("Faltan campos requeridos");
      }

      const fechaInicioSolicitud = formatearFechaSQL(fecha_inicio);
      const fechaFinSolicitud = formatearFechaSQL(fecha_fin);
      if (!validarRangoReservaTemporal(fechaInicioSolicitud, fechaFinSolicitud).valido) {
        return res.status(422).json("El rango debe ser válido y no puede comenzar antes de hoy");
      }

      // El recurso debe pertenecer al servicio indicado y ser visible para el actor.
      const recursoIdAdicionales = normalizarIdPositivo(recurso_id);
      const servicioIdAdicionales = normalizarIdPositivo(servicio_id);
      const dbAdicionales = mysqlConnection.promise();
      const [recursosAdicionales] = recursoIdAdicionales
        ? await dbAdicionales.query("SELECT servicio_id FROM recurso WHERE id = ? AND activo = 1 LIMIT 1", [recursoIdAdicionales])
        : [[]];
      if (
        !recursoIdAdicionales || recursosAdicionales.length === 0 ||
        (servicioIdAdicionales && Number(recursosAdicionales[0].servicio_id) !== servicioIdAdicionales)
      ) {
        return res.status(404).json("El recurso no pertenece al servicio indicado");
      }
      const servicioVisibleAdicionales = await servicioVisibleParaActor(
        dbAdicionales,
        cabecera,
        Number(recursosAdicionales[0].servicio_id),
        { recursoId: recursoIdAdicionales }
      );
      if (!servicioVisibleAdicionales) {
        return res.status(404).json("El recurso no está disponible");
      }

      const modalidadSolicitada = normalizarModalidad(modalidad);
      const bloqueFechaIdSolicitado = normalizarIdPositivo(bloque_fecha_id);
      let temporadaTarifaIdFiltro = null;
      if (modalidadSolicitada === MODALIDAD_BLOQUE && bloqueFechaIdSolicitado) {
        const bloqueSeleccionado = await obtenerBloqueConRecursos(mysqlConnection.promise(), bloqueFechaIdSolicitado);
        const recursoBloque = (bloqueSeleccionado.recursos || []).find((recurso) => Number(recurso.recurso_id) === Number(recurso_id));
        if (!recursoBloque || !rangoCoincideConBloque(fechaInicioSolicitud, fechaFinSolicitud, bloqueSeleccionado)) {
          return res.status(409).json("El bloque seleccionado no esta disponible para adicionales");
        }
        temporadaTarifaIdFiltro = bloqueSeleccionado.temporada_tarifa_id || null;
      }

      const filtroTemporada = temporadaTarifaIdFiltro ? "AND ta.temporada_tarifa_id = ?" : "";
      // Los de VENTA (p. ej. una bolsa de carbón) se cobran por unidad en el predio: no se ofrecen online.
      const [adicionales] = await consultarAdicionalesPorDia(
        mysqlConnection.promise(),
        (porDia) => `
            SELECT
              ta.id as tarifa_adicional_id,
              ta.adicional_id,
              a.nombre,
              ta.precio,
              ta.fecha_inicio,
              ta.fecha_fin
            FROM tarifa_adicional ta
            INNER JOIN adicional a ON a.id = ta.adicional_id
            WHERE ta.recurso_id = ?
              AND ta.regimen_id = ?
              AND ta.fecha_inicio <= ?
              AND ta.fecha_fin >= ?
              AND ta.activo = 1
              ${porDia}
              ${filtroTemporada}
            ORDER BY ta.fecha_inicio ASC
          `,
        [recurso_id, regimen_id, fechaFinSolicitud, fechaInicioSolicitud, ...(temporadaTarifaIdFiltro ? [temporadaTarifaIdFiltro] : [])]
      );

        res.status(200).json(adicionales);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los adicionales para la reserva");
  }
});

// Función auxiliar para registrar cambios en el historial
async function registrarHistorial(connection, usuarioId, tipoOperacion, tablaAfectada, usuarioModificadorId, req, campos = null, observaciones = null) {
  try {
    const ipAddress = req.ip || req.connection.remoteAddress || req.socket.remoteAddress ||
      (req.connection.socket ? req.connection.socket.remoteAddress : null);
    const userAgent = req.get('User-Agent') || null;

    if (campos && Array.isArray(campos)) {
      // Registrar cambio por cada campo modificado
      for (const campo of campos) {
        await connection.query(
          `INSERT INTO historial_usuario 
           (usuario_id, tipo_operacion, campo_modificado, valor_anterior, valor_nuevo, 
            tabla_afectada, usuario_modificador_id, ip_address, user_agent, observaciones)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            usuarioId,
            tipoOperacion,
            campo.campo,
            campo.valorAnterior,
            campo.valorNuevo,
            tablaAfectada,
            usuarioModificadorId,
            ipAddress,
            userAgent,
            observaciones
          ]
        );
      }
    } else {
      // Registrar operación general (CREATE, DELETE)
      await connection.query(
        `INSERT INTO historial_usuario 
         (usuario_id, tipo_operacion, tabla_afectada, usuario_modificador_id, 
          ip_address, user_agent, observaciones)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          usuarioId,
          tipoOperacion,
          tablaAfectada,
          usuarioModificadorId,
          ipAddress,
          userAgent,
          observaciones
        ]
      );
    }
  } catch (error) {
    console.error('Error al registrar historial:', error);
    // No lanzar error para no interrumpir la operación principal
  }
}

// Variante estricta para operaciones cuyo cambio de estado y auditoría deben
// confirmar o revertir juntos dentro de la misma transacción.
async function registrarHistorialReservaEstricto(connection, reservaId, tipoOperacion, usuarioModificadorId, req, campos = null, observaciones = null) {
  const ipAddress = req.ip || req.connection.remoteAddress || req.socket.remoteAddress ||
    (req.connection.socket ? req.connection.socket.remoteAddress : null);
  const userAgent = req.get('User-Agent') || null;

  if (campos && Array.isArray(campos)) {
    // Registrar cambio por cada campo modificado
    for (const campo of campos) {
      await connection.query(
        `INSERT INTO historial_reserva
         (reserva_id, tipo_operacion, campo_modificado, valor_anterior, valor_nuevo,
          usuario_modificador_id, ip_address, user_agent, observaciones)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          reservaId,
          tipoOperacion,
          campo.campo,
          campo.valorAnterior,
          campo.valorNuevo,
          usuarioModificadorId,
          ipAddress,
          userAgent,
          observaciones
        ]
      );
    }
  } else {
    // Registrar operación general
    await connection.query(
      `INSERT INTO historial_reserva
       (reserva_id, tipo_operacion, usuario_modificador_id,
        ip_address, user_agent, observaciones)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        reservaId,
        tipoOperacion,
        usuarioModificadorId,
        ipAddress,
        userAgent,
        observaciones
      ]
    );
  }
}

// Los flujos legacy conservan historial best-effort para no cambiar su
// contrato. Las operaciones atómicas llaman directamente a la variante
// estricta de arriba.
async function registrarHistorialReserva(connection, reservaId, tipoOperacion, usuarioModificadorId, req, campos = null, observaciones = null) {
  try {
    await registrarHistorialReservaEstricto(
      connection,
      reservaId,
      tipoOperacion,
      usuarioModificadorId,
      req,
      campos,
      observaciones
    );
  } catch (error) {
    console.error('Error al registrar historial de reserva:', error);
  }
}

// ---------------------------------------------------------------------------
// Notificaciones del chat de reservas de turismo
// (mismo patrón que coseguro/traslados/olimpiadas)
// ---------------------------------------------------------------------------
async function insertarNotificacion(connection, usuarioId, tipo, titulo, mensaje, payload) {
  return crearNotificacion(connection, { usuarioId, tipo, titulo, mensaje, payload });
}

// Staff de turismo involucrado en una reserva: admins globales + usuarios
// departamentales (con el área Turismo habilitada) de la departamental del afiliado.
async function notificarStaffTurismo(connection, departamentalId, tipo, titulo, mensaje, payload, excluirUsuarioId) {
  const [usuarios] = await connection.query(
    `SELECT u.id FROM usuario u INNER JOIN rol r ON r.id = u.rol_id
     WHERE u.habilitado = 'Y'
       AND (r.nombre = 'admin'
         OR (r.nombre = 'admin-central' AND (u.area_turismo IS NULL OR u.area_turismo = 1))
         OR (r.nombre = 'departamental' AND u.departamental_id = ?
             AND (u.area_turismo IS NULL OR u.area_turismo = 1)))`,
    [departamentalId || 0]
  );
  for (const u of usuarios) {
    if (excluirUsuarioId && Number(u.id) === Number(excluirUsuarioId)) continue;
    await insertarNotificacion(connection, u.id, tipo, titulo, mensaje, payload);
  }
}

async function notificarAdministradoresTurismo(connection, tipo, titulo, mensaje, payload, excluirUsuarioId) {
  const [usuarios] = await connection.query(
    `SELECT u.id
       FROM usuario u
       INNER JOIN rol r ON r.id = u.rol_id
      WHERE u.habilitado = 'Y' AND r.nombre = 'admin'`
  );
  for (const usuario of usuarios) {
    if (excluirUsuarioId && Number(usuario.id) === Number(excluirUsuarioId)) continue;
    await insertarNotificacion(connection, usuario.id, tipo, titulo, mensaje, payload);
  }
}

const ESTADO_RESERVA_INICIADA_ID = 1;
const ESTADO_RESERVA_RECHAZADA_ID = 4;
// Alta en el catálogo con id fijo por scripts/migrar-estado-reserva-cancelada.js
const ESTADO_RESERVA_CANCELADA_ID = 13;
// Bajas que liberan el recurso: las reservas en estos estados no ocupan lugar
const ESTADOS_RESERVA_BAJA_IDS = Object.freeze([ESTADO_RESERVA_RECHAZADA_ID, ESTADO_RESERVA_CANCELADA_ID]);
const MODALIDAD_FECHA_LIBRE = "FECHA_LIBRE";
const MODALIDAD_BLOQUE = "BLOQUE";
const MODALIDAD_SORTEO = "SORTEO";
const MODALIDAD_CONVENIO = "CONVENIO";
const TIPO_NOTIFICACION_CONVENIO_PROPUESTA = "CONVENIO_PROPUESTA";
const ESTADOS_RECURSO_BLOQUE_RESERVABLES = new Set(["DISPONIBLE", "VENTA_DIRECTA"]);
const ESTADOS_RECURSO_SORTEO_DISPONIBLES = new Set(["DISPONIBLE", "SORTEO"]);

function crearErrorNegocio(mensaje, statusCode = 400, codigo = null) {
  const error = new Error(mensaje);
  error.statusCode = statusCode;
  error.codigo = codigo;
  return error;
}

function esErrorTemporadaAltaNoMigrada(error) {
  return (
    error?.code === "ER_NO_SUCH_TABLE" ||
    error?.code === "ER_BAD_FIELD_ERROR" ||
    error?.errno === 1146 ||
    error?.errno === 1054
  );
}

function formatearFechaSQL(fecha) {
  if (!fecha) {
    return null;
  }
  if (typeof fecha === "string") {
    return normalizarFechaCivil(fecha.trim());
  }
  return normalizarFechaCivil(fecha);
}

function sumarDiasFechaSQL(fecha, dias) {
  return sumarDiasFechaCivil(formatearFechaSQL(fecha), dias);
}

function obtenerFechaCivilHoyArgentina() {
  return obtenerFechaCivilArgentina();
}

function normalizarBoolean(valor) {
  if (valor === true || valor === 1) {
    return true;
  }
  if (typeof valor === "string") {
    return ["true", "1", "y", "yes", "si"].includes(valor.trim().toLowerCase());
  }
  return false;
}

function fechasSonIguales(fechaA, fechaB) {
  const fechaNormalizadaA = formatearFechaSQL(fechaA);
  const fechaNormalizadaB = formatearFechaSQL(fechaB);
  return Boolean(fechaNormalizadaA && fechaNormalizadaB && fechaNormalizadaA === fechaNormalizadaB);
}

function rangosSolapan(fechaInicioA, fechaFinA, fechaInicioB, fechaFinB) {
  const inicioA = formatearFechaSQL(fechaInicioA);
  const finA = formatearFechaSQL(fechaFinA);
  const inicioB = formatearFechaSQL(fechaInicioB);
  const finB = formatearFechaSQL(fechaFinB);
  return Boolean(inicioA && finA && inicioB && finB && inicioA < finB && finA > inicioB);
}

function rangosSolapanInclusivo(fechaInicioA, fechaFinA, fechaInicioB, fechaFinB) {
  const inicioA = formatearFechaSQL(fechaInicioA);
  const finA = formatearFechaSQL(fechaFinA);
  const inicioB = formatearFechaSQL(fechaInicioB);
  const finB = formatearFechaSQL(fechaFinB);
  return Boolean(inicioA && finA && inicioB && finB && inicioA <= finB && finA >= inicioB);
}

function rangoCoincideConBloque(fechaInicio, fechaFin, bloque) {
  return fechasSonIguales(fechaInicio, bloque.fecha_inicio) && fechasSonIguales(fechaFin, bloque.fecha_fin);
}

function normalizarIdPositivo(valor) {
  if (typeof valor === "string" && !/^\d+$/.test(valor.trim())) return null;
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

async function resolverTitularReservaAlta(connection, cabecera, usuarioIdRaw, {
  requiereCoseguro = false,
  validarCbuObligatorio = true,
} = {}) {
  const esRolCargaAdministrativa = ["admin", "departamental"].includes(cabecera.rol);
  if (
    requiereCoseguro &&
    esRolCargaAdministrativa &&
    !puedeVerDatosSaludReserva(cabecera)
  ) {
    throw crearErrorNegocio(
      "Para registrar un viaje por salud, debes tener acceso al área Coseguro",
      403,
      "AREA_COSEGURO_REQUERIDA"
    );
  }
  const usuarioIdFueInformado = !(
    usuarioIdRaw === undefined ||
    usuarioIdRaw === null ||
    (typeof usuarioIdRaw === "string" && usuarioIdRaw.trim() === "")
  );
  const usuarioIdSolicitado = normalizarIdPositivo(usuarioIdRaw);
  if (esRolCargaAdministrativa && !usuarioIdFueInformado) {
    throw crearErrorNegocio(
      "Debes seleccionar al afiliado titular de la reserva",
      400,
      "TITULAR_REQUERIDO"
    );
  }
  if (esRolCargaAdministrativa && !usuarioIdSolicitado) {
    throw crearErrorNegocio("El usuario titular indicado no es válido", 400, "TITULAR_INVALIDO");
  }

  const usuarioReservaId = esRolCargaAdministrativa
    ? usuarioIdSolicitado
    : normalizarIdPositivo(cabecera.id);
  if (!usuarioReservaId) {
    throw crearErrorNegocio("El usuario titular indicado no es válido", 400, "TITULAR_INVALIDO");
  }

  const [usuariosTitulares] = await connection.query(
    `SELECT u.id, u.nombre, u.apellido, u.documento, u.usuario_familiar_id, u.departamental_id,
            u.habilitado, u.desafiliacion_en_proceso, u.cbu, u.email, u.es_familiar, u.parentesco_id, u.modulo_turismo, u.modulo_coseguro, r.nombre AS rol,
            u.bloqueo_tipo, u.bloqueo_modulos, u.bloqueo_mensaje
       FROM usuario u
       INNER JOIN rol r ON r.id = u.rol_id
      WHERE u.id = ?
      LIMIT 1
      FOR UPDATE`,
    [usuarioReservaId]
  );
  if (usuariosTitulares.length === 0) {
    throw crearErrorNegocio("El usuario titular indicado no existe", 404, "TITULAR_NO_ENCONTRADO");
  }

  const usuarioTitular = usuariosTitulares[0];
  if (cabecera.rol === "departamental") {
    const [editores] = await connection.query(
      "SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1",
      [cabecera.id]
    );
    const departamentalEditorId = normalizarIdPositivo(editores[0]?.departamental_id);
    const departamentalTitularId = normalizarIdPositivo(usuarioTitular.departamental_id);
    if (!departamentalEditorId || departamentalEditorId !== departamentalTitularId) {
      throw crearErrorNegocio(
        "No puedes crear reservas para afiliados de otra departamental",
        403,
        "TITULAR_OTRA_DEPARTAMENTAL"
      );
    }
  }
  if (usuarioTitular.habilitado !== "Y" || (usuarioTitular.rol !== "afiliado" && !(usuarioTitular.rol === "invitado" && esFamiliar(usuarioTitular)))) {
    throw crearErrorNegocio(
      "El titular debe ser un afiliado habilitado",
      422,
      "TITULAR_NO_AFILIADO"
    );
  }
  if (Number(usuarioTitular.modulo_turismo) !== 1 && !(usuarioTitular.rol === "invitado" && esFamiliar(usuarioTitular))) {
    throw crearErrorNegocio(
      "El afiliado titular no tiene habilitado el módulo Turismo",
      403,
      "MODULO_TURISMO_DESHABILITADO"
    );
  }
  if (requiereCoseguro && Number(usuarioTitular.modulo_coseguro) !== 1) {
    throw crearErrorNegocio(
      "Para registrar un viaje por salud, el afiliado titular debe tener habilitado el módulo Coseguro",
      403,
      "MODULO_COSEGURO_DESHABILITADO"
    );
  }

  const grupoReserva = await obtenerGrupoReserva(connection, usuarioTitular, { forUpdate: true });
  exigirAfiliacionVigente(usuarioTitular, grupoReserva.titular);
  exigirAltaParaUsuario(usuarioTitular, "turismo");
  exigirAltaParaUsuario(grupoReserva.titular, "turismo");
  if (requiereCoseguro) {
    exigirAltaParaUsuario(usuarioTitular, "coseguro");
    exigirAltaParaUsuario(grupoReserva.titular, "coseguro");
  }
  if (validarCbuObligatorio) {
    exigirCbu(grupoReserva);
    await asegurarSinSolicitudTitularPendiente(connection, usuarioReservaId);
  }
  return { esRolCargaAdministrativa, usuarioReservaId, usuarioTitular, grupoReserva,
    requiereAprobacionTitular: !esRolCargaAdministrativa && grupoReserva.requiereAprobacionTitular };

}

function normalizarEnteroNoNegativoOpcional(valor, maximo = Number.MAX_SAFE_INTEGER) {
  if (valor === undefined || valor === null || valor === "") return null;
  if (typeof valor === "string" && !/^\d+$/.test(valor.trim())) return undefined;
  if (typeof valor !== "string" && typeof valor !== "number") return undefined;
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero >= 0 && numero <= maximo ? numero : undefined;
}

function normalizarPaginacion(query, tamanioPorDefecto = 10) {
  const page = query?.page === undefined || query?.page === ""
    ? 1
    : normalizarIdPositivo(query.page);
  const pageSize = query?.pageSize === undefined || query?.pageSize === ""
    ? tamanioPorDefecto
    : normalizarIdPositivo(query.pageSize);
  if (page === null || pageSize === null || page > 1_000_000 || pageSize > 100) return null;
  return { page, pageSize, start: (page - 1) * pageSize };
}

function normalizarModalidad(valor) {
  if (valor === undefined || valor === null || String(valor).trim() === "") {
    return MODALIDAD_FECHA_LIBRE;
  }
  const modalidad = String(valor).trim().toUpperCase();
  if ([MODALIDAD_FECHA_LIBRE, MODALIDAD_BLOQUE, MODALIDAD_SORTEO, MODALIDAD_CONVENIO].includes(modalidad)) {
    return modalidad;
  }
  throw crearErrorNegocio("La modalidad indicada no es valida", 400, "MODALIDAD_INVALIDA");
}

function parseJsonSeguro(valor) {
  if (!valor) {
    return null;
  }
  if (typeof valor === "object") {
    return valor;
  }
  try {
    return JSON.parse(valor);
  } catch (error) {
    return null;
  }
}

function normalizarTexto(valor) {
  return typeof valor === "string" ? valor.trim() : "";
}

function normalizarBooleanActivo(valor, valorPorDefecto = true) {
  if (valor === undefined || valor === null || valor === "") {
    return valorPorDefecto ? 1 : 0;
  }
  if (typeof valor === "string") {
    const texto = valor.trim().toLowerCase();
    if (["1", "true", "y", "yes", "si", "s"].includes(texto)) {
      return 1;
    }
    if (["0", "false", "n", "no"].includes(texto)) {
      return 0;
    }
  }
  return normalizarBoolean(valor) ? 1 : 0;
}

function normalizarBooleanoBinarioEstricto(valor) {
  if ([true, 1, "1", "true"].includes(valor)) return 1;
  if ([false, 0, "0", "false"].includes(valor)) return 0;
  return null;
}

function normalizarSiNoEstricto(valor) {
  if ([true, 1, "1", "true", "Y"].includes(valor)) return "Y";
  if ([false, 0, "0", "false", "N"].includes(valor)) return "N";
  return null;
}

function normalizarNumeroNullable(valor) {
  if (valor === undefined || valor === null || valor === "") {
    return null;
  }
  if (typeof valor === "string" && !/^[+-]?\d+(?:\.\d+)?$/.test(valor.trim())) return null;
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : null;
}

function normalizarOrden(valor) {
  if (valor === undefined || valor === null || valor === "") return 0;
  if (typeof valor === "string" && !/^-?\d+$/.test(valor.trim())) return null;
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && Math.abs(numero) <= 1_000_000 ? numero : null;
}

function validarDatosImagenLogin(body = {}) {
  const orden = normalizarOrden(body.orden);
  const activo = body.activo === undefined ? 1 : normalizarBooleanoBinarioEstricto(body.activo);
  if (orden === null) return { error: "El orden debe ser un entero válido" };
  if (activo === null) return { error: "El estado activo es inválido" };

  return {
    activo,
    orden,
  };
}

async function subirImagenLogin(file) {
  const extension = EXTENSION_BY_MIME[file.mimetype] || getSafeFileExtension(file.originalname, file.mimetype);
  const key = `login/fondos/fondo_${Date.now()}_${crypto.randomBytes(8).toString("hex")}.${extension}`;
  await uploadBufferToS3({
    key,
    buffer: file.buffer,
    contentType: file.mimetype,
  });
  return key;
}

async function firmarImagenLogin(row) {
  let imagenUrl = null;
  try {
    imagenUrl = await getSignedFileUrlFromS3(row.archivo);
  } catch (error) {
    console.error("Error generando URL firmada para una imagen del login:", error);
  }

  return {
    id: Number(row.id),
    archivo: row.archivo,
    nombre_original: row.nombre_original,
    activo: Number(row.activo) === 1,
    orden: Number(row.orden || 0),
    imagen_url: imagenUrl,
    fecha_creacion: row.fecha_creacion,
    fecha_actualizacion: row.fecha_actualizacion,
  };
}

async function obtenerImagenesLogin(connection, { soloActivas = false, imagenId = null } = {}) {
  const filtros = [];
  const params = [];
  if (soloActivas) {
    filtros.push("activo = 1");
  }
  if (imagenId) {
    filtros.push("id = ?");
    params.push(imagenId);
  }

  const where = filtros.length > 0 ? `WHERE ${filtros.join(" AND ")}` : "";
  const [rows] = await connection.query(
    `
      SELECT id, archivo, nombre_original, activo, orden,
             fecha_creacion, fecha_actualizacion
      FROM login_imagen
      ${where}
      ORDER BY orden ASC, id ASC
    `,
    params
  );
  return Promise.all(rows.map((row) => firmarImagenLogin(row)));
}

function parseArrayDesdeFormulario(valor) {
  if (Array.isArray(valor)) {
    return valor;
  }
  if (typeof valor === "string" && valor.trim() !== "") {
    const parsed = parseJsonSeguro(valor);
    return Array.isArray(parsed) ? parsed : [];
  }
  return [];
}

async function subirArchivoConvenioHotel(file, prefijo) {
  const extension = EXTENSION_BY_MIME[file.mimetype] || getSafeFileExtension(file.originalname, file.mimetype);
  const key = `convenios_hoteleros/${prefijo}_${Date.now()}_${crypto.randomBytes(6).toString("hex")}.${extension}`;
  await uploadBufferToS3({
    key,
    buffer: file.buffer,
    contentType: file.mimetype,
  });
  return key;
}

async function subirImagenTurismoPropuesta(file) {
  const extension = EXTENSION_BY_MIME[file.mimetype] || getSafeFileExtension(file.originalname, file.mimetype);
  const key = `turismo_propuestas/propuesta_${Date.now()}_${crypto.randomBytes(6).toString("hex")}.${extension}`;
  await uploadBufferToS3({
    key,
    buffer: file.buffer,
    contentType: file.mimetype,
  });
  return key;
}

async function firmarTurismoPropuesta(row) {
  let imagenUrl = null;
  if (row?.imagen_archivo) {
    try {
      imagenUrl = await getSignedFileUrlFromS3(row.imagen_archivo);
    } catch (error) {
      console.error("Error generando URL firmada para propuesta de turismo:", error);
    }
  }

  return {
    id: Number(row.id),
    titulo: row.titulo,
    name: row.titulo,
    link: row.link,
    imagen_archivo: row.imagen_archivo,
    imagen_url: imagenUrl,
    image: imagenUrl,
    orden: Number(row.orden || 0),
    fecha_creacion: row.fecha_creacion,
    fecha_modificacion: row.fecha_modificacion,
  };
}

async function obtenerPropuestasTurismo(connection, propuestaId = null) {
  const params = [];
  let filtro = "";
  if (propuestaId) {
    filtro = "WHERE id = ?";
    params.push(propuestaId);
  }

  const [rows] = await connection.query(
    `
      SELECT
        id,
        titulo,
        imagen_archivo,
        link,
        orden,
        fecha_creacion,
        fecha_modificacion
      FROM turismo_propuesta
      ${filtro}
      ORDER BY orden ASC, id ASC
    `,
    params
  );

  return Promise.all(rows.map((row) => firmarTurismoPropuesta(row)));
}

function validarDatosTestimonioTurismo(body) {
  const nombre = normalizarTexto(body.nombre);
  const localidad = normalizarTexto(body.localidad);
  const comentario = normalizarTexto(body.comentario);
  const estrellas = normalizarIdPositivo(body.estrellas);

  if (!nombre || nombre.length > 80) {
    return { error: "El nombre es requerido (maximo 80 caracteres)" };
  }
  if (!localidad || localidad.length > 120) {
    return { error: "La localidad es requerida (maximo 120 caracteres)" };
  }
  if (!comentario || comentario.length > 500) {
    return { error: "El comentario es requerido (maximo 500 caracteres)" };
  }
  if (!Number.isInteger(estrellas) || estrellas < 1 || estrellas > 5) {
    return { error: "Las estrellas deben ser un entero entre 1 y 5" };
  }

  const orden = normalizarOrden(body.orden);
  const activo = body.activo === undefined ? 1 : normalizarBooleanoBinarioEstricto(body.activo);
  if (orden === null) return { error: "El orden debe ser un entero válido" };
  if (activo === null) return { error: "El estado activo es inválido" };

  return {
    nombre,
    localidad,
    comentario,
    estrellas,
    activo,
    orden,
  };
}

async function subirFotoTurismoTestimonio(file) {
  const extension = EXTENSION_BY_MIME[file.mimetype] || getSafeFileExtension(file.originalname, file.mimetype);
  const key = `turismo_testimonios/testimonio_${Date.now()}_${crypto.randomBytes(6).toString("hex")}.${extension}`;
  await uploadBufferToS3({
    key,
    buffer: file.buffer,
    contentType: file.mimetype,
  });
  return key;
}

async function firmarTurismoTestimonio(row) {
  let fotoUrl = null;
  if (row?.foto_archivo) {
    try {
      fotoUrl = await getSignedFileUrlFromS3(row.foto_archivo);
    } catch (error) {
      console.error("Error generando URL firmada para testimonio de turismo:", error);
    }
  }

  return {
    id: Number(row.id),
    nombre: row.nombre,
    localidad: row.localidad,
    estrellas: Number(row.estrellas),
    comentario: row.comentario,
    foto_archivo: row.foto_archivo,
    foto_url: fotoUrl,
    activo: row.activo === 1 || row.activo === true,
    orden: Number(row.orden || 0),
    fecha_creacion: row.fecha_creacion,
    fecha_modificacion: row.fecha_modificacion,
  };
}

async function obtenerTestimoniosTurismo(connection, { soloActivos = false, testimonioId = null } = {}) {
  const condiciones = [];
  const params = [];

  if (soloActivos) {
    condiciones.push("activo = 1");
  }
  if (testimonioId) {
    condiciones.push("id = ?");
    params.push(testimonioId);
  }

  const filtro = condiciones.length > 0 ? `WHERE ${condiciones.join(" AND ")}` : "";

  const [rows] = await connection.query(
    `
      SELECT
        id,
        nombre,
        localidad,
        estrellas,
        comentario,
        foto_archivo,
        activo,
        orden,
        fecha_creacion,
        fecha_modificacion
      FROM turismo_testimonio
      ${filtro}
      ORDER BY orden ASC, id ASC
    `,
    params
  );

  return Promise.all(rows.map((row) => firmarTurismoTestimonio(row)));
}

async function firmarImagenesConvenio(imagenes = []) {
  return Promise.all((imagenes || []).map(async (imagen) => {
    let archivoUrl = null;
    try {
      archivoUrl = await getSignedFileUrlFromS3(imagen.archivo);
    } catch (error) {
      console.error("Error generando URL firmada para imagen de convenio:", error);
    }

    return {
      id: Number(imagen.id),
      hotel_id: Number(imagen.hotel_id),
      archivo: archivoUrl,
      archivo_url: archivoUrl,
      orden: Number(imagen.orden || 0),
      origen: imagen.origen || "CONVENIO",
    };
  }));
}

async function firmarConvenioHotel(row, imagenes = []) {
  let tarifarioPdfUrl = row?.servicio_tarifario_pdf_url || row?.tarifario_pdf_url || null;
  if (row?.tarifario_pdf_archivo) {
    try {
      tarifarioPdfUrl = await getSignedFileUrlFromS3(row.tarifario_pdf_archivo);
    } catch (error) {
      console.error("Error generando URL firmada para PDF de convenio:", error);
    }
  }

  return {
    id: Number(row.id),
    servicio_id: row.servicio_id ? Number(row.servicio_id) : null,
    nombre: row.nombre,
    ciudad: row.ciudad,
    provincia: row.provincia,
    coordenadas_maps: row.coordenadas_maps,
    latitud: row.latitud !== null && row.latitud !== undefined ? Number(row.latitud) : null,
    longitud: row.longitud !== null && row.longitud !== undefined ? Number(row.longitud) : null,
    descripcion: row.descripcion || "",
    direccion: row.direccion || null,
    formulario_adhesion_url: row.formulario_adhesion_url || null,
    activo: row.activo === 1 || row.activo === true,
    tarifario_pdf_url: tarifarioPdfUrl,
    fecha_creacion: row.fecha_creacion,
    fecha_modificacion: row.fecha_modificacion,
    imagenes: await firmarImagenesConvenio(imagenes),
  };
}

async function obtenerImagenesConvenioPorHotel(connection, hotelIds, { incluirImagenesServicio = false } = {}) {
  const ids = (hotelIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) {
    return new Map();
  }

  const placeholders = ids.map(() => "?").join(",");
  const [rows] = await connection.query(
    `SELECT chi.id, chi.convenio_hotel_id AS hotel_id, chi.archivo, chi.orden
       FROM convenio_hotel_imagen chi
       INNER JOIN convenio_hotel ch ON ch.id = chi.convenio_hotel_id
      WHERE chi.convenio_hotel_id IN (${placeholders}) AND ch.servicio_id IS NULL
      ORDER BY chi.convenio_hotel_id ASC, chi.orden ASC, chi.id ASC`,
    ids
  );

  let todas = rows;
  if (incluirImagenesServicio) {
    const [imagenesServicio] = await connection.query(
      `SELECT i.id, ch.id AS hotel_id, i.archivo, i.id AS orden, 'SERVICIO' AS origen
         FROM convenio_hotel ch
         INNER JOIN imagen_servicio i ON i.servicio_id = ch.servicio_id
        WHERE ch.id IN (${placeholders})
        ORDER BY ch.id, i.id`,
      ids
    );
    todas = [...rows, ...imagenesServicio];
  }

  const mapa = new Map();
  todas.forEach((row) => {
    const hotelId = Number(row.hotel_id);
    if (!mapa.has(hotelId)) {
      mapa.set(hotelId, []);
    }
    mapa.get(hotelId).push(row);
  });
  return mapa;
}

// Vínculo por defecto de una persona creada durante una reserva: si el
// parentesco declarado es Pareja (2), Hijo (3) o Familiar (4) integra el grupo
// familiar; el resto queda como acompañante de viaje.
function esFamiliarPorParentesco(parentescoId) {
  return [2, 3, 4].includes(Number(parentescoId)) ? "S" : "N";
}

async function obtenerUsuarioPrincipalFamilia(connection, usuarioId) {
  const [usuarioCreador] = await connection.query(
    "SELECT id, usuario_familiar_id, departamental_id FROM usuario WHERE id = ?",
    [usuarioId]
  );

  let usuarioFamiliarPrincipalId = usuarioId;
  let departamentalId = usuarioCreador[0]?.departamental_id || null;

  if (usuarioCreador.length > 0) {
    let currentUserId = usuarioCreador[0].id;
    let currentUserFamiliarId = usuarioCreador[0].usuario_familiar_id;
    let currentDepartamentalId = usuarioCreador[0].departamental_id;
    const usuariosVisitados = new Set([Number(currentUserId)]);

    while (currentUserFamiliarId !== null) {
      const siguienteId = Number(currentUserFamiliarId);
      if (!Number.isInteger(siguienteId) || usuariosVisitados.has(siguienteId)) {
        throw crearErrorNegocio("La jerarquia familiar contiene un ciclo o una referencia invalida", 409, "JERARQUIA_FAMILIAR_INVALIDA");
      }
      usuariosVisitados.add(siguienteId);
      const [nextUser] = await connection.query(
        "SELECT id, usuario_familiar_id, departamental_id FROM usuario WHERE id = ?",
        [currentUserFamiliarId]
      );

      if (nextUser.length === 0) {
        break;
      }

      currentUserId = nextUser[0].id;
      currentUserFamiliarId = nextUser[0].usuario_familiar_id;
      currentDepartamentalId = nextUser[0].departamental_id;
    }

    usuarioFamiliarPrincipalId = currentUserId;
    departamentalId = currentDepartamentalId;
  }

  return { usuarioFamiliarPrincipalId, departamentalId };
}

async function puedeAccederUsuarioPorJurisdiccion(connection, cabecera, usuarioObjetivoId) {
  const objetivoId = normalizarIdPositivo(usuarioObjetivoId);
  const actorId = normalizarIdPositivo(cabecera?.id);
  if (!objetivoId || !actorId) return false;
  if (cabecera.rol !== "departamental") return false;

  const [usuarios] = await connection.query(
    "SELECT id, departamental_id FROM usuario WHERE id IN (?, ?)",
    [actorId, objetivoId]
  );
  if (usuarios.length !== (actorId === objetivoId ? 1 : 2)) return false;
  const porId = new Map(usuarios.map((usuario) => [Number(usuario.id), usuario.departamental_id]));
  const departamentalActor = normalizarIdPositivo(porId.get(actorId));
  const departamentalObjetivo = normalizarIdPositivo(porId.get(objetivoId));
  return Boolean(departamentalActor && departamentalObjetivo && departamentalActor === departamentalObjetivo);
}

async function puedeAccederUsuarioRelacionado(connection, cabecera, usuarioObjetivoId) {
  const objetivoId = normalizarIdPositivo(usuarioObjetivoId);
  const actorId = normalizarIdPositivo(cabecera?.id);
  if (!objetivoId || !actorId) return false;
  if (cabecera.rol === "admin") return true;

  if (cabecera.rol === "afiliado") {
    const familiaActor = await obtenerUsuarioPrincipalFamilia(connection, actorId);
    const familiaObjetivo = await obtenerUsuarioPrincipalFamilia(connection, objetivoId);
    return Number(familiaActor.usuarioFamiliarPrincipalId) === Number(familiaObjetivo.usuarioFamiliarPrincipalId);
  }

  if (cabecera.rol === "departamental" && tieneAreaTurismo(cabecera)) {
    return puedeAccederUsuarioPorJurisdiccion(connection, cabecera, objetivoId);
  }

  return false;
}

async function resolverPersonasCotizacionAutorizadas(connection, cabecera, {
  personas,
  usuarioObjetivoId,
  fechaIngreso,
}) {
  const actorId = normalizarIdPositivo(cabecera?.id);
  const solicitadoId = normalizarIdPositivo(usuarioObjetivoId);
  if (!actorId) {
    throw crearErrorNegocio("No se pudo identificar al usuario autenticado", 401);
  }

  let titularId = actorId;
  if (cabecera.rol === "afiliado") {
    if (usuarioObjetivoId !== undefined && usuarioObjetivoId !== null && solicitadoId !== actorId) {
      throw crearErrorNegocio("No puedes cotizar para otro afiliado", 403);
    }
  } else {
    if (!solicitadoId) {
      throw crearErrorNegocio("Debes indicar el afiliado titular de la cotizacion", 400);
    }
    titularId = solicitadoId;
    if (cabecera.rol === "departamental" && !(await puedeAccederUsuarioRelacionado(connection, cabecera, titularId))) {
      throw crearErrorNegocio("No puedes cotizar para afiliados de otra departamental", 403);
    }
  }

  const [titulares] = await connection.query(
    `SELECT u.id, u.habilitado, r.nombre AS rol, u.usuario_familiar_id, u.es_familiar, u.parentesco_id,
            u.desafiliacion_en_proceso
       FROM usuario u
       INNER JOIN rol r ON r.id = u.rol_id
      WHERE u.id = ?
      LIMIT 1`,
    [titularId]
  );
  if (titulares.length === 0 || (titulares[0].rol !== "afiliado" && !(cabecera.rol === "afiliado" && titulares[0].rol === "invitado" && esFamiliar(titulares[0]))) || titulares[0].habilitado !== "Y") {
    throw crearErrorNegocio("El titular debe ser un afiliado habilitado", 422);
  }

  const grupo = await obtenerGrupoReserva(connection, titulares[0]);
  exigirAfiliacionVigente(titulares[0], grupo.titular);
  const { usuarioFamiliarPrincipalId, departamentalId } = await obtenerUsuarioPrincipalFamilia(
    connection,
    titularId
  );
  return crearOBuscarUsuariosReserva(connection, personas, {
    usuarioFamiliarPrincipalId,
    departamentalId,
    usuarioModificadorId: actorId,
    req: null,
    crearSiNoExiste: false,
    fechaIngreso,
  });
}

// Esta marca viaja entre los cálculos del servidor y nunca se recibe del cliente.
const VINCULO_DIRECTO_VERIFICADO = Symbol("vinculoDirectoVerificado");

function tipoPersonaEnIngreso(persona) {
  if (persona.edad < 2) return 5;
  if (Number(persona.tipo_persona_id) === 5) return esFamiliarPorParentesco(persona.parentesco_id) === "S" ? 2 : 3;
  return Number(persona.tipo_persona_id);
}

async function crearOBuscarUsuariosReserva(connection, personas, {
  usuarioFamiliarPrincipalId,
  departamentalId,
  usuarioModificadorId,
  req,
  crearSiNoExiste = true,
  fechaIngreso,
}) {
  if (!Array.isArray(personas) || personas.length === 0 || personas.length > 100) {
    throw crearErrorNegocio("La reserva debe incluir entre 1 y 100 personas", 400);
  }
  const usuariosIds = [];
  const documentosIncluidos = new Set();
  const principalId = normalizarIdPositivo(usuarioFamiliarPrincipalId);
  const fechaIngresoNormalizada = formatearFechaSQL(fechaIngreso);
  if (!principalId) {
    throw crearErrorNegocio("No se pudo determinar el titular del grupo familiar", 409, "TITULAR_INVALIDO");
  }
  if (!fechaIngresoNormalizada) {
    throw crearErrorNegocio("La fecha de ingreso de la reserva no es valida", 400);
  }

  for (let indice = 0; indice < personas.length; indice++) {
    const persona = personas[indice];
    const dni = String(persona.dni ?? persona.documento ?? "").trim();
    if (!esDniValido(dni)) {
      throw crearErrorNegocio(`El documento de personas[${indice}] no es valido`, 400);
    }
    if (documentosIncluidos.has(dni)) {
      throw crearErrorNegocio("No se puede incluir dos veces a la misma persona", 400, "PERSONA_DUPLICADA");
    }
    documentosIncluidos.add(dni);

    const personaId = normalizarIdPositivo(persona.id ?? persona.usuario_id);
    const [existeUsuario] = await connection.query(
      personaId
        ? `SELECT id, documento, nombre, apellido, fecha_nacimiento, tipo_persona_id,
                  parentesco_id, telefono, email, es_familiar
           FROM usuario WHERE id = ? LIMIT 1`
        : `SELECT id, documento, nombre, apellido, fecha_nacimiento, tipo_persona_id,
                  parentesco_id, telefono, email, es_familiar
           FROM usuario WHERE documento = ? LIMIT 1`,
      [personaId || dni]
    );

    let usuarioId;
    let personaAutorizada;
    let vinculoDirectoVerificado = false;
    if (existeUsuario.length > 0) {
      const usuarioExistente = existeUsuario[0];
      if (personaId && String(usuarioExistente.documento ?? "").trim() !== dni) {
        throw crearErrorNegocio("El identificador de la persona no coincide con su documento", 409, "PERSONA_INCONSISTENTE");
      }
      const familiaExistente = await obtenerUsuarioPrincipalFamilia(connection, usuarioExistente.id);
      if (Number(familiaExistente.usuarioFamiliarPrincipalId) !== principalId) {
        throw crearErrorNegocio("La persona indicada pertenece a otro grupo familiar", 403, "PERSONA_FUERA_DEL_GRUPO");
      }
      usuarioId = usuarioExistente.id;
      personaAutorizada = {
        ...persona,
        nombre: usuarioExistente.nombre,
        apellido: usuarioExistente.apellido,
        fecha_nacimiento: formatearFechaSQL(usuarioExistente.fecha_nacimiento),
        tipo_persona_id: normalizarIdPositivo(usuarioExistente.tipo_persona_id),
        parentesco_id: normalizarIdPositivo(usuarioExistente.parentesco_id),
        telefono: usuarioExistente.telefono || null,
        email: usuarioExistente.email || null,
      };
      personaAutorizada.edad = calcularEdadEnFecha(
        personaAutorizada.fecha_nacimiento,
        fechaIngresoNormalizada
      );
      if (!Number.isInteger(personaAutorizada.edad) || personaAutorizada.edad < 0 || personaAutorizada.edad > 130) {
        throw crearErrorNegocio(`La fecha de nacimiento de personas[${indice}] no es valida`, 409);
      }
      personaAutorizada.tipo_persona_id = tipoPersonaEnIngreso(personaAutorizada);
      // Sólo se usa la relación que ya consta en el grupo autorizado, nunca la declarada en la consulta.
      vinculoDirectoVerificado = usuarioExistente.es_familiar === "S" && [2, 3].includes(personaAutorizada.parentesco_id);
    } else {
      if (personaId) {
        throw crearErrorNegocio("La persona indicada no existe", 404);
      }
      const tipoPersonaId = normalizarIdPositivo(persona.tipo_persona_id ?? persona.tipo);
      const fechaNacimiento = formatearFechaSQL(persona.fecha_nacimiento ?? persona.fechaNacimiento);
      const nombrePersona = normalizarTexto(persona.nombre);
      const apellidoPersona = normalizarTexto(persona.apellido);
      if (!tipoPersonaId || !fechaNacimiento || !nombrePersona || !apellidoPersona) {
        throw crearErrorNegocio(`Los datos de personas[${indice}] no son validos`, 400);
      }
      const [tiposPersona] = await connection.query("SELECT id FROM tipo_persona WHERE id = ? LIMIT 1", [tipoPersonaId]);
      if (tiposPersona.length === 0) {
        throw crearErrorNegocio(`El tipo de personas[${indice}] no existe`, 400);
      }
      const edadEnIngreso = calcularEdadEnFecha(fechaNacimiento, fechaIngresoNormalizada);
      if (!Number.isInteger(edadEnIngreso) || edadEnIngreso < 0 || edadEnIngreso > 130) {
        throw crearErrorNegocio(`La fecha de nacimiento de personas[${indice}] no es valida`, 400);
      }
      if (tipoPersonaId === 1) {
        throw crearErrorNegocio(
          "La categoria Afiliado solo puede usarse para una persona ya registrada",
          422,
          "TIPO_PERSONA_NO_VERIFICADO"
        );
      }
      if ((edadEnIngreso < 2 && tipoPersonaId !== 5) || (edadEnIngreso >= 2 && tipoPersonaId === 5)) {
        throw crearErrorNegocio(
          `El tipo de personas[${indice}] no coincide con su edad al ingreso`,
          422,
          "TIPO_PERSONA_EDAD_INCONSISTENTE"
        );
      }
      if (tipoPersonaId === 2 && esFamiliarPorParentesco(persona.parentesco_id) !== "S") {
        throw crearErrorNegocio(
          `El tipo familiar de personas[${indice}] requiere un parentesco familiar`,
          422,
          "TIPO_PERSONA_PARENTESCO_INCONSISTENTE"
        );
      }
      const rolId = tipoPersonaId === 1 ? 2 : 4;

      usuarioId = null;
      personaAutorizada = {
        ...persona,
        nombre: nombrePersona,
        apellido: apellidoPersona,
        fecha_nacimiento: fechaNacimiento,
        edad: edadEnIngreso,
        tipo_persona_id: tipoPersonaId,
        parentesco_id: normalizarIdPositivo(persona.parentesco_id),
      };

      if (crearSiNoExiste) {
        const [nuevoUsuario] = await connection.query(
          `INSERT INTO usuario (
            rol_id, parentesco_id, tipo_persona_id, nombre, apellido, fecha_nacimiento,
            documento, telefono, password, usuario_familiar_id, es_familiar, departamental_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
          [
            rolId,
            persona.parentesco_id || null,
            tipoPersonaId,
            nombrePersona,
            apellidoPersona,
            fechaNacimiento,
            dni,
            persona.telefono || null,
            principalId,
            esFamiliarPorParentesco(persona.parentesco_id),
            departamentalId,
          ]
        );
        usuarioId = nuevoUsuario.insertId;

        await registrarHistorial(
          connection,
          usuarioId,
          "CREATE",
          "usuario",
          usuarioModificadorId,
          req,
          null,
          `Usuario creado durante reserva. Datos: ${persona.nombre} ${persona.apellido}, DNI: ${dni}`
        );
      }
    }

    usuariosIds.push({
      ...personaAutorizada,
      [VINCULO_DIRECTO_VERIFICADO]: vinculoDirectoVerificado,
      dni,
      usuario_id: usuarioId,
    });
  }

  validarAdultoResponsable(usuariosIds, fechaIngresoNormalizada);
  return usuariosIds;
}

async function obtenerReservaConvenioParaAcceso(connection, reservaId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? " FOR UPDATE" : "";
  const [rows] = await connection.query(
    `
      SELECT
        r.*,
        er.nombre AS estado_nombre,
        u.departamental_id AS usuario_departamental_id,
        ch.nombre AS convenio_nombre,
        ch.ciudad AS convenio_ciudad,
        ch.provincia AS convenio_provincia
      FROM reserva r
      INNER JOIN usuario u ON u.id = r.usuario_id
      LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
      LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
      WHERE r.id = ?
        AND r.modalidad = ?
      LIMIT 1${lockSql}
    `,
    [reservaId, MODALIDAD_CONVENIO]
  );

  return rows.length > 0 ? rows[0] : null;
}

let columnaUsuarioDepartamentalPropuestaCache;
async function obtenerColumnaUsuarioDepartamentalPropuesta(connection) {
  if (columnaUsuarioDepartamentalPropuestaCache !== undefined) {
    return columnaUsuarioDepartamentalPropuestaCache;
  }

  const [rows] = await connection.query(
    `
      SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'reserva_convenio_propuesta'
        AND COLUMN_NAME IN ('departamental_usuario_id', 'usuario_departamental_id')
    `
  );

  const columnas = rows.map((row) => row.COLUMN_NAME);
  columnaUsuarioDepartamentalPropuestaCache = columnas.includes("departamental_usuario_id")
    ? "departamental_usuario_id"
    : (columnas.includes("usuario_departamental_id") ? "usuario_departamental_id" : null);

  return columnaUsuarioDepartamentalPropuestaCache;
}

function puedeGestionarReservaConvenio(cabecera, reserva) {
  if (!reserva) {
    return false;
  }
  if (cabecera.rol === "admin") {
    return true;
  }
  if (cabecera.rol === "afiliado") {
    return Number(reserva.usuario_id) === Number(cabecera.id);
  }
  if (cabecera.rol === "departamental") {
    return Number(reserva.usuario_departamental_id) === Number(cabecera.departamental_id);
  }
  return false;
}

function mapearPremioSorteo(row) {
  if (!row) {
    return null;
  }

  return {
    id: Number(row.id),
    notificacion_id: row.notificacion_id ? Number(row.notificacion_id) : null,
    reserva_id: Number(row.reserva_id),
    sorteo_nombre: row.sorteo_nombre || null,
    bloque_nombre: row.bloque_nombre || null,
    servicio_nombre: row.servicio_nombre || null,
    lugar: row.lugar || null,
    recurso_nombre: row.recurso_nombre || null,
    fecha_inicio: formatearFechaSQL(row.fecha_inicio),
    fecha_fin: formatearFechaSQL(row.fecha_fin),
    precio_total: Number(row.precio_total || 0),
    monto_adicionales: Number(row.monto_adicionales || 0),
    cantidad_personas: Number(row.cantidad_personas || 0),
    estado: row.estado || null,
    sorteo_id: row.sorteo_id ? Number(row.sorteo_id) : null,
    sorteo_estado: row.sorteo_estado || null,
    bloque_fecha_id: row.bloque_fecha_id ? Number(row.bloque_fecha_id) : null,
    bloque_estado: row.bloque_estado || null,
    bloque_fecha_inicio: formatearFechaSQL(row.bloque_fecha_inicio),
    recurso_id: row.recurso_id ? Number(row.recurso_id) : null,
    usuario_id: row.usuario_id ? Number(row.usuario_id) : null
  };
}

async function obtenerDetallePremioParaReserva(connection, reservaId, recursoId) {
  const [rows] = await connection.query(
    `
      SELECT
        r.id AS reserva_id,
        r.usuario_id,
        r.sorteo_id,
        r.bloque_fecha_id,
        ? AS recurso_id,
        r.precio_total,
        r.monto_adicionales,
        r.fecha_inicio,
        r.fecha_fin,
        s.nombre AS sorteo_nombre,
        s.estado AS sorteo_estado,
        bf.nombre AS bloque_nombre,
        bf.estado AS bloque_estado,
        bf.fecha_inicio AS bloque_fecha_inicio,
        srv.nombre AS servicio_nombre,
        srv.lugar,
        rec.nombre AS recurso_nombre,
        (SELECT COUNT(*) FROM reserva_familiar rf WHERE rf.reserva_id = r.id) AS cantidad_personas
      FROM reserva r
      LEFT JOIN sorteo s ON s.id = r.sorteo_id
      LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
      LEFT JOIN servicio srv ON srv.id = COALESCE(r.servicio_id, bf.servicio_id)
      LEFT JOIN recurso rec ON rec.id = ?
      WHERE r.id = ?
      LIMIT 1
    `,
    [recursoId, recursoId, reservaId]
  );

  return rows.length > 0 ? rows[0] : {};
}

async function obtenerPremioSorteoPorAdjudicacion(connection, {
  adjudicacionId,
  usuarioId = null,
  forUpdate = false
} = {}) {
  const idNormalizado = normalizarIdPositivo(adjudicacionId);
  if (!idNormalizado) {
    return null;
  }

  const params = [idNormalizado];
  let filtroUsuario = "";
  const usuarioNormalizado = normalizarIdPositivo(usuarioId);
  if (usuarioNormalizado) {
    filtroUsuario = "AND sar.usuario_id = ?";
    params.push(usuarioNormalizado);
  }

  const lockSql = forUpdate ? " FOR UPDATE" : "";
  const [rows] = await connection.query(
    `
      SELECT
        sar.id,
        sar.notificacion_id,
        sar.reserva_id,
        sar.usuario_id,
        sar.estado,
        r.sorteo_id,
        r.bloque_fecha_id,
        sar.recurso_id,
        r.precio_total,
        r.monto_adicionales,
        r.fecha_inicio,
        r.fecha_fin,
        s.nombre AS sorteo_nombre,
        s.estado AS sorteo_estado,
        bf.nombre AS bloque_nombre,
        bf.estado AS bloque_estado,
        bf.fecha_inicio AS bloque_fecha_inicio,
        srv.nombre AS servicio_nombre,
        srv.lugar,
        rec.nombre AS recurso_nombre,
        (SELECT COUNT(*) FROM reserva_familiar rf WHERE rf.reserva_id = r.id) AS cantidad_personas
      FROM sorteo_adjudicacion_respuesta sar
      INNER JOIN reserva r ON r.id = sar.reserva_id
      LEFT JOIN sorteo s ON s.id = sar.sorteo_id
      LEFT JOIN bloque_fecha bf ON bf.id = sar.bloque_fecha_id
      LEFT JOIN servicio srv ON srv.id = COALESCE(r.servicio_id, bf.servicio_id)
      LEFT JOIN recurso rec ON rec.id = sar.recurso_id
      WHERE sar.id = ?
        ${filtroUsuario}
      LIMIT 1${lockSql}
    `,
    params
  );

  return rows.length > 0 ? mapearPremioSorteo(rows[0]) : null;
}

async function obtenerPremioSorteoPendiente(connection, usuarioId) {
  const usuarioNormalizado = normalizarIdPositivo(usuarioId);
  if (!usuarioNormalizado) {
    return null;
  }

  const [rows] = await connection.query(
    `
      SELECT
        sar.id,
        sar.notificacion_id,
        sar.reserva_id,
        sar.usuario_id,
        sar.estado,
        r.sorteo_id,
        r.bloque_fecha_id,
        sar.recurso_id,
        r.precio_total,
        r.monto_adicionales,
        r.fecha_inicio,
        r.fecha_fin,
        s.nombre AS sorteo_nombre,
        s.estado AS sorteo_estado,
        bf.nombre AS bloque_nombre,
        bf.estado AS bloque_estado,
        bf.fecha_inicio AS bloque_fecha_inicio,
        srv.nombre AS servicio_nombre,
        srv.lugar,
        rec.nombre AS recurso_nombre,
        (SELECT COUNT(*) FROM reserva_familiar rf WHERE rf.reserva_id = r.id) AS cantidad_personas
      FROM sorteo_adjudicacion_respuesta sar
      INNER JOIN reserva r ON r.id = sar.reserva_id
      LEFT JOIN sorteo s ON s.id = sar.sorteo_id
      LEFT JOIN bloque_fecha bf ON bf.id = sar.bloque_fecha_id
      LEFT JOIN servicio srv ON srv.id = COALESCE(r.servicio_id, bf.servicio_id)
      LEFT JOIN recurso rec ON rec.id = sar.recurso_id
      WHERE sar.usuario_id = ?
        AND sar.estado = 'PENDIENTE'
      ORDER BY sar.fecha_adjudicacion DESC, sar.id DESC
      LIMIT 1
    `,
    [usuarioNormalizado]
  );

  return rows.length > 0 ? mapearPremioSorteo(rows[0]) : null;
}

function fechaSqlAIndice(fecha) {
  return fechaCivilAIndice(formatearFechaSQL(fecha));
}

function extraerSegmentosTarifasConfiguracion(configuracionServicios) {
  const segmentos = [];

  if (!Array.isArray(configuracionServicios)) {
    return segmentos;
  }

  for (const servicio of configuracionServicios) {
    if (!servicio || !Array.isArray(servicio.regimenes)) {
      continue;
    }

    for (const regimen of servicio.regimenes) {
      if (!regimen || !Array.isArray(regimen.recursos)) {
        continue;
      }

      for (const recurso of regimen.recursos) {
        if (!recurso || !Array.isArray(recurso.fechas)) {
          continue;
        }

        const recursoId = normalizarIdPositivo(recurso.id ?? recurso.recurso_id ?? recurso.recursoId);
        const servicioId = normalizarIdPositivo(servicio.id ?? servicio.servicio_id ?? servicio.servicioId);
        const regimenId = normalizarIdPositivo(regimen.id ?? regimen.regimen_id ?? regimen.regimenId);

        for (let indiceFecha = 0; indiceFecha < recurso.fechas.length; indiceFecha++) {
          const fecha = recurso.fechas[indiceFecha];
          segmentos.push({
            servicioId,
            regimenId,
            recursoId,
            fechaInicio: formatearFechaSQL(fecha?.fecha_inicio),
            fechaFin: formatearFechaSQL(fecha?.fecha_fin),
            indiceFecha: indiceFecha + 1,
          });
        }
      }
    }
  }

  return segmentos;
}

function validarCoberturaTarifasBloque(configuracionServicios, {
  fechaInicio,
  fechaFin,
  recursosIds,
}) {
  const bloqueInicio = fechaSqlAIndice(fechaInicio);
  const bloqueFin = fechaSqlAIndice(fechaFin);

  if (bloqueInicio === null || bloqueFin === null || bloqueInicio > bloqueFin) {
    return "El bloque debe tener fechas validas";
  }

  const recursosRequeridos = new Set((recursosIds || []).map(Number));
  const segmentos = extraerSegmentosTarifasConfiguracion(configuracionServicios);
  const segmentosPorRecurso = new Map();

  for (const segmento of segmentos) {
    if (!segmento.recursoId || !recursosRequeridos.has(Number(segmento.recursoId))) {
      return "Las tarifas del bloque deben corresponder solo a los recursos seleccionados";
    }

    const inicio = fechaSqlAIndice(segmento.fechaInicio);
    const fin = fechaSqlAIndice(segmento.fechaFin);

    if (inicio === null || fin === null || fin < inicio) {
      return `El recurso ${segmento.recursoId} tiene un rango de tarifa invalido`;
    }

    if (inicio < bloqueInicio || fin > bloqueFin) {
      return `El recurso ${segmento.recursoId} tiene tarifas fuera del rango del bloque`;
    }

    if (!segmentosPorRecurso.has(Number(segmento.recursoId))) {
      segmentosPorRecurso.set(Number(segmento.recursoId), []);
    }

    segmentosPorRecurso.get(Number(segmento.recursoId)).push({
      ...segmento,
      inicio,
      fin,
    });
  }

  for (const recursoId of recursosRequeridos) {
    const rangos = segmentosPorRecurso.get(Number(recursoId)) || [];
    if (rangos.length === 0) {
      return `Debe cargar tarifas para el recurso ${recursoId}`;
    }

    rangos.sort((a, b) => a.inicio - b.inicio);

    let cursor = bloqueInicio;
    let finAnterior = null;

    for (const rango of rangos) {
      if (finAnterior !== null && rango.inicio <= finAnterior) {
        return `El recurso ${recursoId} tiene rangos de tarifa solapados dentro del bloque`;
      }

      if (rango.inicio > cursor) {
        return `El recurso ${recursoId} no tiene tarifas para todo el rango del bloque`;
      }

      cursor = Math.max(cursor, rango.fin + 1);
      finAnterior = rango.fin;
    }

    if (cursor <= bloqueFin) {
      return `El recurso ${recursoId} no tiene tarifas para todo el rango del bloque`;
    }
  }

  return null;
}

async function validarSolapamientoTarifasExistentes(connection, {
  configuracionServicios,
  excludeTemporadaTarifaId = null,
  origenes = [],
}) {
  const segmentos = extraerSegmentosTarifasConfiguracion(configuracionServicios)
    .filter((segmento) => segmento.recursoId && segmento.fechaInicio && segmento.fechaFin);

  if (segmentos.length === 0) {
    return;
  }

  const recursoIds = Array.from(new Set(segmentos.map((segmento) => Number(segmento.recursoId))));
  const minFechaInicio = segmentos.reduce((min, segmento) =>
    !min || segmento.fechaInicio < min ? segmento.fechaInicio : min,
  null);
  const maxFechaFin = segmentos.reduce((max, segmento) =>
    !max || segmento.fechaFin > max ? segmento.fechaFin : max,
  null);

  const placeholdersRecursos = recursoIds.map(() => "?").join(",");
  const params = [...recursoIds, maxFechaFin, minFechaInicio];
  let filtroExclude = "";
  let filtroOrigen = "";

  if (excludeTemporadaTarifaId) {
    filtroExclude = "AND t.temporada_tarifa_id <> ?";
    params.push(excludeTemporadaTarifaId);
  }

  if (Array.isArray(origenes) && origenes.length > 0) {
    filtroOrigen = `AND COALESCE(tt.origen, 'GENERAL') IN (${origenes.map(() => "?").join(",")})`;
    params.push(...origenes);
  }

  const [tarifasExistentes] = await connection.query(
    `
      SELECT
        t.recurso_id,
        DATE_FORMAT(t.fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(t.fecha_fin, '%Y-%m-%d') AS fecha_fin,
        tt.id AS temporada_tarifa_id,
        tt.nombre AS temporada_nombre,
        COALESCE(tt.origen, 'GENERAL') AS origen,
        r.nombre AS recurso_nombre
      FROM tarifa t
      INNER JOIN temporada_tarifa tt ON tt.id = t.temporada_tarifa_id
      INNER JOIN recurso r ON r.id = t.recurso_id
      WHERE t.recurso_id IN (${placeholdersRecursos})
        AND t.fecha_inicio <= ?
        AND t.fecha_fin >= ?
        AND t.eliminado = 0
        AND (
          COALESCE(tt.origen, 'GENERAL') <> 'BLOQUE'
          OR EXISTS (
            SELECT 1
            FROM bloque_fecha bf_vigente
            WHERE bf_vigente.temporada_tarifa_id = tt.id
              AND bf_vigente.estado = 'ACTIVO'
          )
        )
        ${filtroExclude}
        ${filtroOrigen}
    `,
    params
  );

  for (const existente of tarifasExistentes) {
    const segmentoSolapado = segmentos.find((segmento) =>
      Number(segmento.recursoId) === Number(existente.recurso_id) &&
      rangosSolapanInclusivo(segmento.fechaInicio, segmento.fechaFin, existente.fecha_inicio, existente.fecha_fin)
    );

    if (!segmentoSolapado) {
      continue;
    }

    const tipoTemporada = existente.origen === "BLOQUE" ? "temporada alta" : "temporada baja";
    throw crearErrorNegocio(
      `El recurso "${existente.recurso_nombre}" ya tiene precios cargados para esas fechas en ${tipoTemporada} (${existente.temporada_nombre}).`,
      409,
      "TARIFA_RECURSO_SOLAPADA"
    );
  }
}

async function ejecutarMantenimientoBloquesAlta(connection) {
  try {
    await connection.query(
      `
        UPDATE bloque_fecha_recurso bfr
        INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
        SET bfr.estado = 'DISPONIBLE', bfr.reserva_id = NULL
        WHERE bf.estado = 'LIBERADO'
          AND bf.modalidad = 'BLOQUE'
          AND bf.fecha_inicio <= CURDATE()
          AND bf.fecha_fin > CURDATE()
          AND bfr.estado = 'LIBERADO'
          AND NOT EXISTS (
            SELECT 1
            FROM reserva r
            WHERE r.bloque_fecha_id = bf.id
              AND r.recurso_id = bfr.recurso_id
              AND COALESCE(r.estado_reserva_id, ?) NOT IN (?)
          )
      `,
      [ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
    );

    await connection.query(
      `
        UPDATE bloque_fecha bf
        SET bf.estado = 'ACTIVO'
        WHERE bf.estado = 'LIBERADO'
          AND bf.modalidad = 'BLOQUE'
          AND bf.fecha_inicio <= CURDATE()
          AND bf.fecha_fin > CURDATE()
          AND EXISTS (
            SELECT 1
            FROM bloque_fecha_recurso bfr
            WHERE bfr.bloque_fecha_id = bf.id
              AND bfr.estado IN ('DISPONIBLE', 'VENTA_DIRECTA')
          )
      `
    );

    await connection.query(
      `
        UPDATE bloque_fecha_recurso bfr
        INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
        SET bfr.estado = 'LIBERADO', bfr.reserva_id = NULL
        WHERE bf.estado = 'ACTIVO'
          AND bf.fecha_fin <= CURDATE()
          AND bfr.estado IN ('DISPONIBLE', 'SORTEO', 'VENTA_DIRECTA')
          AND NOT EXISTS (
            SELECT 1
            FROM reserva r
            WHERE r.bloque_fecha_id = bf.id
              AND r.recurso_id = bfr.recurso_id
              AND COALESCE(r.estado_reserva_id, ?) NOT IN (?)
          )
      `,
      [ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
    );

    await connection.query(
      `
        UPDATE bloque_fecha bf
        SET bf.estado = 'LIBERADO'
        WHERE bf.estado = 'ACTIVO'
          AND bf.fecha_fin <= CURDATE()
          AND NOT EXISTS (
            SELECT 1
            FROM bloque_fecha_recurso bfr
            WHERE bfr.bloque_fecha_id = bf.id
              AND bfr.estado IN ('DISPONIBLE', 'SORTEO', 'VENTA_DIRECTA')
          )
      `
    );
  } catch (error) {
    if (!esErrorTemporadaAltaNoMigrada(error)) {
      console.error("Error ejecutando mantenimiento de bloques:", error);
    }
  }
}

async function obtenerEstadoReservaId(connection, nombre, fallbackId = ESTADO_RESERVA_INICIADA_ID) {
  const [rows] = await connection.query(
    "SELECT id FROM estado_reserva WHERE nombre = ? LIMIT 1",
    [nombre]
  );

  return rows.length > 0 ? Number(rows[0].id) : fallbackId;
}

async function obtenerInscripcionSorteoActiva(connection, usuarioId, { forUpdate = false } = {}) {
  const usuarioIdNormalizado = normalizarIdPositivo(usuarioId);
  if (!usuarioIdNormalizado) {
    return null;
  }

  const lockSql = forUpdate ? " FOR UPDATE" : "";
  const [rows] = await connection.query(
    `
      SELECT
        r.id,
        r.sorteo_id,
        s.nombre AS sorteo_nombre,
        r.bloque_fecha_id,
        bf.nombre AS bloque_nombre,
        r.servicio_id,
        srv.nombre AS servicio_nombre,
        srv.lugar,
        r.fecha_inicio,
        r.fecha_fin,
        r.fecha_creacion,
        r.estado_reserva_id,
        er.nombre AS estado
      FROM reserva r
      LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
      LEFT JOIN sorteo s ON s.id = r.sorteo_id
      LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
      LEFT JOIN servicio srv ON srv.id = r.servicio_id
      WHERE r.usuario_id = ?
        AND r.modalidad = 'SORTEO'
        AND r.recurso_id IS NULL
        AND COALESCE(r.estado_reserva_id, ?) NOT IN (?)
        AND COALESCE(er.nombre, '') NOT IN ('Adjudicada', 'No adjudicada', 'Cancelada', 'Rechazada')
      ORDER BY r.fecha_creacion DESC, r.id DESC
      LIMIT 1${lockSql}
    `,
    [usuarioIdNormalizado, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
  );

  if (rows.length === 0) {
    return null;
  }

  const row = rows[0];
  return {
    id: Number(row.id),
    sorteo_id: row.sorteo_id ? Number(row.sorteo_id) : null,
    sorteo_nombre: row.sorteo_nombre || null,
    bloque_fecha_id: row.bloque_fecha_id ? Number(row.bloque_fecha_id) : null,
    bloque_nombre: row.bloque_nombre || null,
    servicio_id: row.servicio_id ? Number(row.servicio_id) : null,
    servicio_nombre: row.servicio_nombre || null,
    lugar: row.lugar || null,
    fecha_inicio: formatearFechaSQL(row.fecha_inicio),
    fecha_fin: formatearFechaSQL(row.fecha_fin),
    fecha_creacion: row.fecha_creacion,
    estado_reserva_id: row.estado_reserva_id ? Number(row.estado_reserva_id) : null,
    estado: row.estado || null
  };
}

function normalizarPersonasParaCotizacion(personas, regimenId, fechaInicio) {
  if (!Array.isArray(personas) || personas.length === 0) {
    throw crearErrorNegocio("Debe indicar al menos una persona", 400);
  }

  return personas.map((persona, indice) => {
    const tieneFechaNacimiento = persona?.fecha_nacimiento !== undefined || persona?.fechaNacimiento !== undefined;
    const fechaNacimiento = persona?.fecha_nacimiento ?? persona?.fechaNacimiento;
    const edad = tieneFechaNacimiento
      ? calcularEdadEnFecha(formatearFechaSQL(fechaNacimiento), fechaInicio)
      : Number(persona?.edad);

    if (!Number.isInteger(edad) || edad < 0 || edad > 130) {
      throw crearErrorNegocio(`La edad de personas[${indice}] no es valida para la fecha de ingreso`, 400);
    }

    return {
      ...persona,
      tipo_persona_id: normalizarIdPositivo(persona?.tipo_persona_id ?? persona?.tipo),
      // El regimen es una propiedad de la reserva; nunca se acepta uno distinto
      // por integrante porque produciria una reserva internamente contradictoria.
      regimen_id: normalizarIdPositivo(regimenId),
      edad,
    };
  });
}

async function agregarRecursosConReglasGestionadas(connection, {
  recursosValidos,
  servicio,
  usuarioTitularId,
  fechaInicio,
  fechaFin,
  temporadaTarifaId = null,
}) {
  if (temporadaTarifaId) return;
  const titularId = normalizarIdPositivo(usuarioTitularId);
  const [titulares] = titularId
    ? await connection.query("SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1", [titularId])
    : [[]];
  const depTitular = normalizarIdPositivo(titulares[0]?.departamental_id);
  const audiencia = depTitular && depTitular === normalizarIdPositivo(servicio.propietario_departamental_id)
    ? "PROPIA" : "OTRAS";
  const [reglasGestionadas] = await connection.query(
    `SELECT r.id AS recurso_id, tr.recurso_id AS regla_recurso_id,
            tr.fecha_inicio, tr.fecha_fin, tr.audiencia_departamental
       FROM recurso r INNER JOIN turismo_tarifa_regla tr
         ON tr.servicio_id = r.servicio_id
        AND (tr.recurso_id IS NULL OR tr.recurso_id = r.id)
      WHERE r.servicio_id = ? AND r.activo = 1 AND tr.activo = 1
        AND tr.audiencia_departamental IN ('TODAS', ?)
        AND tr.fecha_inicio < ? AND tr.fecha_fin >= ?`,
    [servicio.id, audiencia, fechaFin, fechaInicio]
  );
  if (servicio.modelo_tarifa === "PRECIO_UNICO") recursosValidos.clear();
  const noches = obtenerNochesReserva(fechaInicio, fechaFin);
  const porRecurso = new Map();
  for (const regla of reglasGestionadas) {
    const recursoId = Number(regla.recurso_id);
    if (!porRecurso.has(recursoId)) porRecurso.set(recursoId, []);
    porRecurso.get(recursoId).push(regla);
  }
  for (const [recursoId, reglas] of porRecurso) {
    const coberturaCompleta = noches.every((noche) => {
      let aplicables = reglas.filter((regla) => {
        const inicio = formatearFechaSQL(regla.fecha_inicio);
        const fin = formatearFechaSQL(regla.fecha_fin);
        return inicio && fin && inicio <= noche && fin >= noche;
      });
      const especificas = aplicables.filter((regla) => regla.audiencia_departamental === audiencia);
      if (especificas.length) aplicables = especificas;
      const especificasRecurso = aplicables.filter(
        (regla) => Number(regla.regla_recurso_id) === recursoId
      );
      if (especificasRecurso.length) aplicables = especificasRecurso;
      return aplicables.length === 1;
    });
    if (coberturaCompleta) recursosValidos.add(recursoId);
  }
}

async function calcularTarifaPrecioUnico(connection, {
  recurso,
  personas,
  noches,
  fechaInicio,
  fechaFin,
  departamentalId = null,
  tolerarHuecos = false,
}) {
  if (!Array.isArray(personas) || personas.length !== 1) {
    throw crearErrorNegocio("El precio único requiere reservar solo para el titular", 422, "PRECIO_UNICO_SOLO_TITULAR");
  }
  let dep = normalizarIdPositivo(departamentalId);
  if (!dep) {
    const personaId = normalizarIdPositivo(personas[0]?.usuario_id ?? personas[0]?.id);
    if (personaId) {
      const [usuarios] = await connection.query(
        "SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1",
        [personaId]
      );
      dep = normalizarIdPositivo(usuarios[0]?.departamental_id);
    }
  }
  const audiencia = dep && dep === normalizarIdPositivo(recurso.propietario_departamental_id)
    ? "PROPIA" : "OTRAS";
  const [reglas] = await connection.query(
    `SELECT tr.*, t.id AS tarifa_id
       FROM turismo_tarifa_regla tr
       LEFT JOIN tarifa t
         ON t.turismo_tarifa_regla_id = tr.id AND t.recurso_id = ?
      WHERE tr.servicio_id = ? AND tr.activo = 1
        AND (tr.recurso_id IS NULL OR tr.recurso_id = ?)
        AND tr.audiencia_departamental IN ('TODAS', ?)
        AND tr.fecha_inicio <= ? AND tr.fecha_fin >= ?
      ORDER BY CASE WHEN tr.audiencia_departamental = ? THEN 0 ELSE 1 END, tr.id`,
    [recurso.id, recurso.servicio_id, recurso.id, audiencia, fechaFin, fechaInicio, audiencia]
  );
  const detalles = [];
  for (const noche of noches) {
    let aplicables = reglas.filter((regla) => {
      const inicio = formatearFechaSQL(regla.fecha_inicio);
      const fin = formatearFechaSQL(regla.fecha_fin);
      return inicio && fin && inicio <= noche && fin >= noche;
    });
    const especificas = aplicables.filter((regla) => regla.audiencia_departamental === audiencia);
    if (especificas.length) aplicables = especificas;
    const especificasRecurso = aplicables.filter(
      (regla) => Number(regla.recurso_id) === Number(recurso.id)
    );
    if (especificasRecurso.length) aplicables = especificasRecurso;
    if (aplicables.length === 0) {
      // El tarifario administrable toma control solo cuando cubre el rango
      // completo. Mientras se carga una temporada por etapas, las tarifas
      // legacy siguen siendo la fuente canonica y no se corta la venta.
      if (tolerarHuecos) continue;
      return null;
    }
    if (aplicables.length > 1) {
      if (tolerarHuecos) continue;
      throw crearErrorNegocio(`Hay más de una tarifa aplicable para ${noche}`, 409, "TARIFA_AMBIGUA");
    }
    const regla = aplicables[0];
    const tarifaId = normalizarIdPositivo(regla.tarifa_id);
    if (!tarifaId) {
      if (tolerarHuecos) continue;
      throw crearErrorNegocio("La tarifa todavía no fue materializada", 409, "TARIFA_REGLA_INCOMPLETA");
    }
    const precioOriginalCentavos = decimalACentavos(regla.precio, { permiteCero: false });
    const descuento = decimalAPuntosBase(regla.porcentaje_descuento || 0);
    const precioCentavos = aplicarDescuentoEnPuntosBase(precioOriginalCentavos, descuento);
    if (precioOriginalCentavos === null || descuento === null || precioCentavos === null) {
      throw crearErrorNegocio("La tarifa tiene un importe o descuento inválido", 409, "TARIFA_INVALIDA");
    }
    detalles.push({
      fecha: noche,
      precio_centavos: precioCentavos,
      precio_original_centavos: precioOriginalCentavos,
      tarifa_id: tarifaId,
      tarifa_regla_id: Number(regla.id),
      usa_porcentaje: descuento > 0,
      porcentaje_descuento: descuento / 100,
    });
  }

  let cobrables = detalles;
  if (recurso.unidad_cobro === "POR_ESTADIA" && detalles.length > 0) {
    const reglasUsadas = new Set(detalles.map((detalle) => detalle.tarifa_regla_id));
    if (reglasUsadas.size !== 1 && !tolerarHuecos) {
      throw crearErrorNegocio("Una tarifa por estadía no puede cambiar dentro del rango", 409, "TARIFA_AMBIGUA");
    }
    cobrables = detalles.slice(0, 1);
  }
  const totalCentavos = sumarCentavos(...cobrables.map((detalle) => detalle.precio_centavos));
  const totalOriginalCentavos = sumarCentavos(...cobrables.map((detalle) => detalle.precio_original_centavos));
  if (totalCentavos === null || totalOriginalCentavos === null) {
    throw crearErrorNegocio("El total de la tarifa excede el máximo permitido", 409, "TARIFA_INVALIDA");
  }
  const tarifasPorFecha = cobrables.map((detalle) => ({
    fecha: detalle.fecha,
    precio: centavosANumero(detalle.precio_centavos),
    precio_original: centavosANumero(detalle.precio_original_centavos),
    tarifa_id: detalle.tarifa_id,
    tarifa_regla_id: detalle.tarifa_regla_id,
    usa_porcentaje: detalle.usa_porcentaje,
    porcentaje_descuento: detalle.porcentaje_descuento,
  }));
  return {
    total: centavosANumero(totalCentavos),
    total_original: centavosANumero(totalOriginalCentavos),
    personas: [{
      ...personas[0],
      regimen_id: normalizarIdPositivo(personas[0]?.regimen_id),
      tarifa_individual: centavosANumero(totalCentavos),
      tarifa_original_individual: centavosANumero(totalOriginalCentavos),
      tarifas_por_fecha: tarifasPorFecha,
    }],
  };
}

async function calcularTarifaTemporadasGestionadas(connection, {
  recepcion = false,
  recurso,
  personas,
  noches,
  fechaInicio,
  fechaFin,
  departamentalId = null,
  tolerarHuecos = false,
}) {
  let dep = normalizarIdPositivo(departamentalId);
  if (!dep) {
    const personaId = normalizarIdPositivo(personas[0]?.usuario_id ?? personas[0]?.id);
    if (personaId) {
      const [usuarios] = await connection.query(
        "SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1",
        [personaId]
      );
      dep = normalizarIdPositivo(usuarios[0]?.departamental_id);
    }
  }
  const audiencia = dep && dep === normalizarIdPositivo(recurso.propietario_departamental_id)
    ? "PROPIA" : "OTRAS";
  const [reglas] = await connection.query(
    `SELECT tr.*, t.id AS tarifa_id
       FROM turismo_tarifa_regla tr
       LEFT JOIN tarifa t
         ON t.turismo_tarifa_regla_id = tr.id AND t.recurso_id = ?
      WHERE tr.servicio_id = ? AND tr.activo = 1
        AND (tr.recurso_id IS NULL OR tr.recurso_id = ?)
        AND tr.audiencia_departamental IN ('TODAS', ?)
        AND tr.fecha_inicio <= ? AND tr.fecha_fin >= ?
      ORDER BY CASE WHEN tr.audiencia_departamental = ? THEN 0 ELSE 1 END, tr.id`,
    [recurso.id, recurso.servicio_id, recurso.id, audiencia, fechaFin, fechaInicio, audiencia]
  );
  if (reglas.length === 0) return null;

  const detalles = [];
  for (const noche of noches) {
    let aplicables = reglas.filter((regla) => {
      const inicio = formatearFechaSQL(regla.fecha_inicio);
      const fin = formatearFechaSQL(regla.fecha_fin);
      return inicio && fin && inicio <= noche && fin >= noche;
    });
    const especificas = aplicables.filter((regla) => regla.audiencia_departamental === audiencia);
    if (especificas.length) aplicables = especificas;
    const especificasRecurso = aplicables.filter(
      (regla) => Number(regla.recurso_id) === Number(recurso.id)
    );
    if (especificasRecurso.length) aplicables = especificasRecurso;
    if (aplicables.length === 0) {
      if (tolerarHuecos) continue;
      throw crearErrorNegocio("No hay una tarifa configurada para todas las fechas", 409, "TARIFA_INCOMPLETA");
    }
    if (aplicables.length > 1) {
      if (tolerarHuecos) continue;
      throw crearErrorNegocio(`Hay más de una tarifa aplicable para ${noche}`, 409, "TARIFA_AMBIGUA");
    }
    const regla = aplicables[0];
    const tarifaId = normalizarIdPositivo(regla.tarifa_id);
    if (!tarifaId) {
      if (tolerarHuecos) continue;
      throw crearErrorNegocio("La tarifa todavía no fue materializada", 409, "TARIFA_REGLA_INCOMPLETA");
    }
    const precioOriginalCentavos = decimalACentavos(regla.precio, { permiteCero: false });
    const descuento = decimalAPuntosBase(regla.porcentaje_descuento || 0);
    const precioCentavos = aplicarDescuentoEnPuntosBase(precioOriginalCentavos, descuento);
    if (precioOriginalCentavos === null || descuento === null || precioCentavos === null) {
      throw crearErrorNegocio("La tarifa tiene un importe o descuento inválido", 409, "TARIFA_INVALIDA");
    }
    detalles.push({
      fecha: noche,
      precio_centavos: precioCentavos,
      precio_original_centavos: precioOriginalCentavos,
      tarifa_id: tarifaId,
      tarifa_regla_id: Number(regla.id),
      precio_por_persona: Number(regla.precio_por_persona) === 1,
      usa_porcentaje: descuento > 0,
      porcentaje_descuento: descuento / 100,
    });
  }

  let cobrables = detalles;
  if (recurso.unidad_cobro === "POR_ESTADIA" && detalles.length > 0) {
    const reglasUsadas = new Set(detalles.map((detalle) => detalle.tarifa_regla_id));
    if (reglasUsadas.size !== 1 && !tolerarHuecos) {
      throw crearErrorNegocio("Una tarifa por estadía no puede cambiar dentro del rango", 409, "TARIFA_AMBIGUA");
    }
    cobrables = detalles.slice(0, 1);
  }

  let totalCentavos = 0;
  let totalOriginalCentavos = 0;
  const personasResultado = personas.map((persona, indice) => {
    let totalPersonaCentavos = 0;
    let totalOriginalPersonaCentavos = 0;
    const tarifasPorFecha = cobrables.map((detalle) => {
      const cobra = detalle.precio_por_persona || indice === 0;
      const precioCentavos = cobra ? detalle.precio_centavos : 0;
      const precioOriginalCentavos = cobra ? detalle.precio_original_centavos : 0;
      totalPersonaCentavos = sumarCentavos(totalPersonaCentavos, precioCentavos);
      totalOriginalPersonaCentavos = sumarCentavos(totalOriginalPersonaCentavos, precioOriginalCentavos);
      if (totalPersonaCentavos === null || totalOriginalPersonaCentavos === null) {
        throw crearErrorNegocio("El total de la tarifa excede el máximo permitido", 409, "TARIFA_INVALIDA");
      }
      return {
        fecha: detalle.fecha,
        precio: centavosANumero(precioCentavos),
        precio_original: centavosANumero(precioOriginalCentavos),
        tarifa_id: detalle.tarifa_id,
        tarifa_regla_id: detalle.tarifa_regla_id,
        ...(recepcion ? { por_persona: !!detalle.precio_por_persona } : {}),
        usa_porcentaje: cobra && detalle.usa_porcentaje,
        porcentaje_descuento: cobra ? detalle.porcentaje_descuento : 0,
      };
    });
    totalCentavos = sumarCentavos(totalCentavos, totalPersonaCentavos);
    totalOriginalCentavos = sumarCentavos(totalOriginalCentavos, totalOriginalPersonaCentavos);
    if (totalCentavos === null || totalOriginalCentavos === null) {
      throw crearErrorNegocio("El total de la reserva excede el máximo permitido", 409, "TARIFA_INVALIDA");
    }
    return {
      ...persona,
      tarifa_individual: centavosANumero(totalPersonaCentavos),
      tarifa_original_individual: centavosANumero(totalOriginalPersonaCentavos),
      tarifas_por_fecha: tarifasPorFecha,
    };
  });
  return {
    total: centavosANumero(totalCentavos),
    total_original: centavosANumero(totalOriginalCentavos),
    personas: personasResultado,
  };
}

/**
 * En modo tolerante (calendario) cada persona pudo quedar con noches
 * distintas cubiertas; la cotizacion solo vale para las noches que TODAS las
 * personas tienen tarifa. Se recortan las demas y se recalculan los totales.
 */
function recortarCotizacionANochesComunes(personasResultado) {
  let nochesComunes = null;
  for (const persona of personasResultado) {
    const fechas = new Set((persona.tarifas_por_fecha || []).map((tarifa) => tarifa.fecha));
    nochesComunes = nochesComunes === null
      ? fechas
      : new Set([...nochesComunes].filter((fecha) => fechas.has(fecha)));
  }
  const comunes = nochesComunes || new Set();
  let totalCentavos = 0;
  let totalOriginalCentavos = 0;
  const personas = personasResultado.map((persona) => {
    const tarifasPorFecha = (persona.tarifas_por_fecha || []).filter((tarifa) => comunes.has(tarifa.fecha));
    let totalPersonaCentavos = 0;
    let totalOriginalPersonaCentavos = 0;
    for (const tarifa of tarifasPorFecha) {
      totalPersonaCentavos = sumarCentavos(totalPersonaCentavos, decimalACentavos(tarifa.precio) ?? 0) ?? totalPersonaCentavos;
      totalOriginalPersonaCentavos = sumarCentavos(
        totalOriginalPersonaCentavos,
        decimalACentavos(tarifa.precio_original ?? tarifa.precio) ?? 0
      ) ?? totalOriginalPersonaCentavos;
    }
    totalCentavos = sumarCentavos(totalCentavos, totalPersonaCentavos) ?? totalCentavos;
    totalOriginalCentavos = sumarCentavos(totalOriginalCentavos, totalOriginalPersonaCentavos) ?? totalOriginalCentavos;
    return {
      ...persona,
      tarifa_individual: centavosANumero(totalPersonaCentavos),
      tarifa_original_individual: centavosANumero(totalOriginalPersonaCentavos),
      tarifas_por_fecha: tarifasPorFecha,
    };
  });
  return {
    total: centavosANumero(totalCentavos),
    total_original: centavosANumero(totalOriginalCentavos),
    personas,
  };
}

async function calcularTarifaBaseReserva(connection, {
  recursoId,
  regimenId,
  personas,
  fechaInicio,
  fechaFin,
  temporadaTarifaId = null,
  departamentalId = null,
  recepcion = false,
  // Calendario: no exige cobertura completa; las noches sin tarifa se omiten.
  tolerarHuecos = false,
}) {
  const fechaInicioNormalizada = formatearFechaSQL(fechaInicio);
  const fechaFinNormalizada = formatearFechaSQL(fechaFin);
  const noches = obtenerNochesReserva(fechaInicioNormalizada, fechaFinNormalizada);
  if (noches.length === 0) {
    throw crearErrorNegocio("El rango de fechas no es valido", 400);
  }

  const recursoIdNormalizado = normalizarIdPositivo(recursoId);
  const regimenIdNormalizado = normalizarIdPositivo(regimenId);
  if (!recursoIdNormalizado) {
    throw crearErrorNegocio("El recurso es requerido", 400);
  }
  const [recursosConfigurados] = await connection.query(
    `SELECT r.id, r.servicio_id, s.modelo_tarifa, s.unidad_cobro,
            s.propietario_departamental_id, s.permite_acompanantes
            , s.anticipacion_minima_dias, s.codigo AS codigo_servicio
       FROM recurso r INNER JOIN servicio s ON s.id = r.servicio_id
      WHERE r.id = ? AND r.activo = 1 AND s.activo = 1 AND s.estado_aprobacion = 'APROBADO'
      LIMIT 1`,
    [recursoIdNormalizado]
  );
  const recursoConfigurado = recursosConfigurados[0];
  if (!recursoConfigurado) throw crearErrorNegocio("El recurso no está disponible", 404, "RECURSO_NO_DISPONIBLE");
  const fechaMinima = sumarDiasFechaCivil(
    obtenerFechaCivilArgentina(),
    Number(recursoConfigurado.anticipacion_minima_dias || 0)
  );
  if (!recepcion && !tolerarHuecos && fechaMinima && fechaInicioNormalizada < fechaMinima) {
    throw crearErrorNegocio(
      `Este servicio requiere ${Number(recursoConfigurado.anticipacion_minima_dias || 0)} días de anticipación`,
      422,
      "ANTICIPACION_MINIMA"
    );
  }
  if (recursoConfigurado.modelo_tarifa === "PRECIO_UNICO") {
    const tarifaUnica = await calcularTarifaPrecioUnico(connection, {
      recurso: recursoConfigurado,
      personas,
      noches,
      fechaInicio: fechaInicioNormalizada,
      fechaFin: fechaFinNormalizada,
      departamentalId,
      tolerarHuecos,
    });
    if (tarifaUnica) return tarifaUnica;
    if (tolerarHuecos) {
      return {
        total: 0,
        total_original: 0,
        personas: [{
          ...personas[0],
          regimen_id: null,
          tarifa_individual: 0,
          tarifa_original_individual: 0,
          tarifas_por_fecha: [],
        }],
      };
    }
    // Sin reglas que cubran el rango no hay precio unico posible: el resto del
    // sistema (recursos, cotizacion, alta) ya trata TARIFA_INCOMPLETA.
    throw crearErrorNegocio("No hay una tarifa configurada para todas las fechas", 409, "TARIFA_INCOMPLETA");
  }
  if (!regimenIdNormalizado) {
    throw crearErrorNegocio("El recurso y el regimen son requeridos", 400);
  }

  const personasNormalizadas = normalizarPersonasParaCotizacion(
    personas,
    regimenIdNormalizado,
    fechaInicioNormalizada
  );
  // Recepción ya resolvió el perfil. En Mi AJB la tarifa del grupo directo se
  // aplica sólo al viaje a Miramar, sin convertir la ficha en cuenta de afiliado.
  if (!recepcion && ["MIRAMAR_CAMPING", "MIRAMAR_CABANAS"].includes(recursoConfigurado.codigo_servicio)) {
    for (const p of personasNormalizadas) {
      if (p.tipo_persona_id === 2 && p[VINCULO_DIRECTO_VERIFICADO]) p.tipo_persona_id = 1;
    }
  }
  if (!temporadaTarifaId) {
    const tarifaGestionada = await calcularTarifaTemporadasGestionadas(connection, {
      recepcion,
      recurso: recursoConfigurado,
      personas: personasNormalizadas,
      noches,
      fechaInicio: fechaInicioNormalizada,
      fechaFin: fechaFinNormalizada,
      departamentalId,
      tolerarHuecos,
    });
    if (tarifaGestionada) {
      // En modo calendario, si las reglas no cubren ninguna noche se sigue
      // con las temporadas legacy para no dejar el calendario vacio.
      const cubreAlgunaNoche = tarifaGestionada.personas.some((persona) => (persona.tarifas_por_fecha || []).length > 0);
      if (!tolerarHuecos || cubreAlgunaNoche) return tarifaGestionada;
    }
  }
  let totalCentavos = 0;
  let totalOriginalCentavos = 0;
  const personasResultado = [];
  const ultimaNoche = noches[noches.length - 1];

  for (const persona of personasNormalizadas) {
    if (!persona.tipo_persona_id || !persona.regimen_id) {
      throw crearErrorNegocio("Los datos de las personas no son validos", 400);
    }

    const filtroTemporada = temporadaTarifaId
      ? "AND temporada_tarifa_id = ?"
      : `AND (temporada_tarifa_id IS NULL OR temporada_tarifa_id IN (
           SELECT id FROM temporada_tarifa WHERE COALESCE(origen, 'GENERAL') = 'GENERAL'
         ))`;
    const [tarifasPersona] = await connection.query(
      `
        SELECT id, precio, fecha_inicio, fecha_fin, usa_porcentaje, porcentaje_descuento, precio_por_persona
        FROM tarifa
        WHERE recurso_id = ?
          AND tipo_persona_id = ?
          AND regimen_id = ?
          AND (edad_minima IS NULL OR edad_minima <= ?)
          AND (edad_maxima IS NULL OR edad_maxima >= ?)
          AND fecha_inicio <= ?
          AND fecha_fin >= ?
          AND eliminado = 0
          ${filtroTemporada}
        ORDER BY fecha_inicio ASC
      `,
      [
        recursoIdNormalizado,
        persona.tipo_persona_id,
        persona.regimen_id,
        persona.edad,
        persona.edad,
        ultimaNoche,
        fechaInicioNormalizada,
        ...(temporadaTarifaId ? [temporadaTarifaId] : [])
      ]
    );

    if (tarifasPersona.length === 0) {
      if (tolerarHuecos) {
        personasResultado.push({
          ...persona,
          tarifa_individual: 0,
          tarifa_original_individual: 0,
          tarifas_por_fecha: [],
        });
        continue;
      }
      throw crearErrorNegocio("No hay tarifas para todas las personas del bloque", 409, "TARIFA_INCOMPLETA");
    }

    const tarifasPorFecha = [];
    let totalPersonaCentavos = 0;
    let totalOriginalPersonaCentavos = 0;

    for (const noche of noches) {
      const tarifasAplicables = tarifasPersona.filter((tarifa) => {
        const inicioTarifa = formatearFechaSQL(tarifa.fecha_inicio);
        const finTarifa = formatearFechaSQL(tarifa.fecha_fin);
        return inicioTarifa && finTarifa && inicioTarifa <= noche && finTarifa >= noche;
      });

      if (tarifasAplicables.length === 0) {
        if (tolerarHuecos) continue;
        throw crearErrorNegocio("No hay tarifas para todas las noches del bloque", 409, "TARIFA_INCOMPLETA");
      }
      if (tarifasAplicables.length > 1) {
        if (tolerarHuecos) continue;
        throw crearErrorNegocio(
          `Hay mas de una tarifa aplicable para la fecha ${noche}`,
          409,
          "TARIFA_AMBIGUA"
        );
      }

      const tarifa = tarifasAplicables[0];
      const precioCentavos = decimalACentavos(tarifa.precio);
      if (precioCentavos === null) {
        throw crearErrorNegocio(`La tarifa de la fecha ${noche} tiene un importe invalido`, 409, "TARIFA_INVALIDA");
      }

      let precioOriginalCentavos = precioCentavos;
      const usaPorcentaje = tarifa.usa_porcentaje === 1 || tarifa.usa_porcentaje === true || tarifa.usa_porcentaje === "1";
      const porcentajePuntosBase = tarifa.porcentaje_descuento !== null && tarifa.porcentaje_descuento !== undefined
        ? decimalAPuntosBase(tarifa.porcentaje_descuento)
        : 0;

      if (usaPorcentaje) {
        if (porcentajePuntosBase === null || porcentajePuntosBase > 10000) {
          throw crearErrorNegocio(`La tarifa de la fecha ${noche} tiene un porcentaje invalido`, 409, "TARIFA_INVALIDA");
        }
        // Con bonificación total el precio de lista no puede reconstruirse por
        // división. El cobro canónico sí es inequívoco: cero centavos.
        precioOriginalCentavos = porcentajePuntosBase === 10000
          ? precioCentavos
          : revertirDescuentoEnPuntosBase(precioCentavos, porcentajePuntosBase);
      }

      totalPersonaCentavos = sumarCentavos(totalPersonaCentavos, precioCentavos);
      totalOriginalPersonaCentavos = sumarCentavos(totalOriginalPersonaCentavos, precioOriginalCentavos);
      if (totalPersonaCentavos === null || totalOriginalPersonaCentavos === null) {
        throw crearErrorNegocio("El total de la tarifa excede el maximo permitido", 409, "TARIFA_INVALIDA");
      }

      tarifasPorFecha.push({
        fecha: noche,
        precio: centavosANumero(precioCentavos),
        precio_original: centavosANumero(precioOriginalCentavos),
        tarifa_id: tarifa.id,
        ...(recepcion && ["Y", "N"].includes(tarifa.precio_por_persona)
          ? { por_persona: tarifa.precio_por_persona === "Y" } : {}),
        usa_porcentaje: usaPorcentaje,
        porcentaje_descuento: porcentajePuntosBase / 100,
      });
    }

    totalCentavos = sumarCentavos(totalCentavos, totalPersonaCentavos);
    totalOriginalCentavos = sumarCentavos(totalOriginalCentavos, totalOriginalPersonaCentavos);
    if (totalCentavos === null || totalOriginalCentavos === null) {
      throw crearErrorNegocio("El total de la reserva excede el maximo permitido", 409, "TARIFA_INVALIDA");
    }

    personasResultado.push({
      ...persona,
      tarifa_individual: centavosANumero(totalPersonaCentavos),
      tarifa_original_individual: centavosANumero(totalOriginalPersonaCentavos),
      tarifas_por_fecha: tarifasPorFecha.sort((a, b) => a.fecha.localeCompare(b.fecha))
    });
  }

  if (tolerarHuecos) {
    return recortarCotizacionANochesComunes(personasResultado);
  }

  return {
    total: centavosANumero(totalCentavos),
    total_original: centavosANumero(totalOriginalCentavos),
    personas: personasResultado
  };
}

async function insertarTarifasFamiliaresCalculadas(connection, reservasFamiliares) {
  for (const persona of reservasFamiliares) {
    const tarifas = Array.isArray(persona.tarifas_por_fecha) ? persona.tarifas_por_fecha : [];
    if (tarifas.length === 0) {
      throw crearErrorNegocio("No se pudo conservar el detalle de las tarifas aplicadas", 409, "TARIFA_INCOMPLETA");
    }
    for (const tarifa of tarifas) {
      const tarifaId = normalizarIdPositivo(tarifa.tarifa_id);
      const fecha = formatearFechaSQL(tarifa.fecha);
      if (!tarifaId || !fecha) {
        throw crearErrorNegocio("El detalle de tarifa calculado es invalido", 409, "TARIFA_INVALIDA");
      }
      await connection.query(
        `INSERT INTO reserva_familiar_tarifa (reserva_familiar_id, tarifa_id, fecha)
         VALUES (?, ?, ?)`,
        [persona.reserva_familiar_id, tarifaId, fecha]
      );
    }
  }
}

async function insertarTarifasFamiliaresReserva(connection, reservasFamiliaresIds, recursoId, regimenId, fechaInicio, fechaFin, temporadaTarifaId = null) {
  const noches = obtenerNochesReserva(formatearFechaSQL(fechaInicio), formatearFechaSQL(fechaFin));
  if (noches.length === 0) {
    throw crearErrorNegocio("El rango de la reserva no es valido", 400);
  }

  for (const reservaFamiliar of reservasFamiliaresIds) {
    for (const fechaString of noches) {

      const filtroTemporada = temporadaTarifaId ? "AND temporada_tarifa_id = ?" : "";
      const [tarifas] = await connection.query(
        `SELECT id
         FROM tarifa
         WHERE recurso_id = ?
           AND tipo_persona_id = ?
           AND regimen_id = ?
           AND (edad_minima IS NULL OR edad_minima <= ?)
           AND (edad_maxima IS NULL OR edad_maxima >= ?)
           AND fecha_inicio <= ?
           AND fecha_fin >= ?
           AND eliminado = 0
           ${filtroTemporada}
         ORDER BY fecha_inicio ASC`,
        [
          recursoId,
          reservaFamiliar.tipo_persona_id,
          regimenId,
          reservaFamiliar.edad,
          reservaFamiliar.edad,
          fechaString,
          fechaString,
          ...(temporadaTarifaId ? [temporadaTarifaId] : [])
        ]
      );

      if (tarifas.length !== 1) {
        throw crearErrorNegocio(
          tarifas.length === 0
            ? `No hay tarifa aplicable para la fecha ${fechaString}`
            : `Hay mas de una tarifa aplicable para la fecha ${fechaString}`,
          409,
          tarifas.length === 0 ? "TARIFA_INCOMPLETA" : "TARIFA_AMBIGUA"
        );
      }
      await connection.query(
        `INSERT INTO reserva_familiar_tarifa
          (reserva_familiar_id, tarifa_id, fecha)
         VALUES (?, ?, ?)`,
        [reservaFamiliar.reserva_familiar_id, tarifas[0].id, fechaString]
      );
    }
  }
}

async function obtenerDatosFamiliaUsuario(connection, usuarioId) {
  const [usuarioCreador] = await connection.query(
    "SELECT id, usuario_familiar_id, departamental_id FROM usuario WHERE id = ?",
    [usuarioId]
  );

  let usuarioFamiliarPrincipalId = usuarioId;
  let departamentalId = usuarioCreador[0]?.departamental_id || null;

  if (usuarioCreador.length > 0) {
    let currentUserId = usuarioCreador[0].id;
    let currentUserFamiliarId = usuarioCreador[0].usuario_familiar_id;
    let currentDepartamentalId = usuarioCreador[0].departamental_id;
    const usuariosVisitados = new Set([Number(currentUserId)]);

    while (currentUserFamiliarId !== null) {
      const siguienteId = Number(currentUserFamiliarId);
      if (!Number.isInteger(siguienteId) || usuariosVisitados.has(siguienteId)) {
        throw crearErrorNegocio("La jerarquia familiar contiene un ciclo o una referencia invalida", 409, "JERARQUIA_FAMILIAR_INVALIDA");
      }
      usuariosVisitados.add(siguienteId);
      const [nextUser] = await connection.query(
        "SELECT id, usuario_familiar_id, departamental_id FROM usuario WHERE id = ?",
        [currentUserFamiliarId]
      );

      if (nextUser.length === 0) {
        break;
      }

      currentUserId = nextUser[0].id;
      currentUserFamiliarId = nextUser[0].usuario_familiar_id;
      currentDepartamentalId = nextUser[0].departamental_id;
    }

    usuarioFamiliarPrincipalId = currentUserId;
    departamentalId = currentDepartamentalId;
  }

  return { usuarioFamiliarPrincipalId, departamentalId };
}

async function obtenerOCrearUsuariosPersonasReserva(connection, personas, cabecera, req) {
  const { usuarioFamiliarPrincipalId, departamentalId } = await obtenerDatosFamiliaUsuario(connection, cabecera.id);
  const usuariosIds = [];

  for (const persona of personas) {
    const documento = persona.dni ?? persona.documento;
    const [existeUsuario] = await connection.query(
      "SELECT id FROM usuario WHERE documento = ?",
      [documento]
    );

    let usuarioId;
    if (existeUsuario.length > 0) {
      usuarioId = existeUsuario[0].id;
    } else {
      const rolId = Number(persona.tipo_persona_id) === 1 ? 2 : 4;
      const [nuevoUsuario] = await connection.query(
        `INSERT INTO usuario (
          rol_id, parentesco_id, tipo_persona_id, nombre, apellido, fecha_nacimiento,
          documento, telefono, email, password, usuario_familiar_id, es_familiar, departamental_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        [
          rolId,
          persona.parentesco_id,
          persona.tipo_persona_id,
          persona.nombre,
          persona.apellido,
          persona.fecha_nacimiento,
          documento,
          persona.telefono || null,
          persona.email || null,
          usuarioFamiliarPrincipalId,
          esFamiliarPorParentesco(persona.parentesco_id),
          departamentalId
        ]
      );
      usuarioId = nuevoUsuario.insertId;

      await registrarHistorial(
        connection,
        usuarioId,
        "CREATE",
        "usuario",
        cabecera.id,
        req,
        null,
        `Usuario creado durante inscripcion/reserva. Datos: ${persona.nombre} ${persona.apellido}, DNI: ${documento}`
      );
    }

    usuariosIds.push({
      ...persona,
      dni: documento,
      usuario_id: usuarioId
    });
  }

  return usuariosIds;
}

async function obtenerBloqueConRecursos(connection, bloqueFechaId, { forUpdate = false } = {}) {
  const lock = forUpdate ? " FOR UPDATE" : "";
  const [bloqueRows] = await connection.query(
    `
      SELECT
        bf.id,
        bf.sorteo_id,
        bf.servicio_id,
        bf.temporada_tarifa_id,
        bf.nombre,
        bf.modalidad,
        bf.fecha_inicio,
        bf.fecha_fin,
        bf.estado,
        s.nombre AS sorteo_nombre,
        s.estado AS sorteo_estado,
        s.fecha_inicio_inscripcion,
        s.fecha_fin_inscripcion
      FROM bloque_fecha bf
      LEFT JOIN sorteo s ON s.id = bf.sorteo_id
      WHERE bf.id = ?
      ${lock}
    `,
    [bloqueFechaId]
  );

  if (bloqueRows.length === 0) {
    throw crearErrorNegocio("Bloque no encontrado", 404);
  }

  const bloque = bloqueRows[0];
  const [recursos] = await connection.query(
    `
      SELECT bfr.id, bfr.recurso_id, bfr.estado, bfr.reserva_id, r.nombre AS recurso_nombre
      FROM bloque_fecha_recurso bfr
      INNER JOIN recurso r ON r.id = bfr.recurso_id
      WHERE bfr.bloque_fecha_id = ?
      ORDER BY r.nombre ASC
      ${lock}
    `,
    [bloqueFechaId]
  );

  bloque.recursos = recursos;
  return bloque;
}

function validarBloqueInscripcionAbierta(bloque) {
  if (bloque.estado !== "ACTIVO") {
    throw crearErrorNegocio("El bloque no está activo", 409);
  }
  if (bloque.modalidad !== MODALIDAD_SORTEO) {
    throw crearErrorNegocio("El bloque indicado no corresponde a un sorteo", 400);
  }
  if (bloque.sorteo_estado !== "ACTIVO") {
    throw crearErrorNegocio("El sorteo no está activo", 409);
  }

  const hoy = obtenerFechaCivilHoyArgentina();
  const inicio = formatearFechaSQL(bloque.fecha_inicio_inscripcion);
  const fin = formatearFechaSQL(bloque.fecha_fin_inscripcion);

  if (!inicio || !fin || inicio > fin || hoy < inicio || hoy > fin) {
    throw crearErrorNegocio("El período de inscripción al sorteo no está vigente", 409);
  }
  if (!validarRangoReservaTemporal(bloque.fecha_inicio, bloque.fecha_fin, { hoy }).valido) {
    throw crearErrorNegocio("El bloque del sorteo ya no admite cotizaciones ni inscripciones", 409);
  }
}

async function cotizarBloqueComun(connection, { bloque, regimenId, personas, adicionales = [] }) {
  const recursosElegibles = (bloque.recursos || []).filter((recurso) => {
    if (bloque.modalidad === MODALIDAD_SORTEO) {
      return ESTADOS_RECURSO_SORTEO_DISPONIBLES.has(recurso.estado);
    }
    return ESTADOS_RECURSO_BLOQUE_RESERVABLES.has(recurso.estado);
  });

  if (recursosElegibles.length === 0) {
    throw crearErrorNegocio("No hay recursos disponibles para este bloque", 409);
  }

  const cotizaciones = [];
  for (const recurso of recursosElegibles) {
    const tarifaBase = await calcularTarifaBaseReserva(connection, {
      recursoId: recurso.recurso_id,
      regimenId,
      personas,
      fechaInicio: formatearFechaSQL(bloque.fecha_inicio),
      fechaFin: formatearFechaSQL(bloque.fecha_fin),
      temporadaTarifaId: bloque.temporada_tarifa_id || null
    });

    const adicionalesProcesados = await calcularAdicionalesReserva(
      connection,
      adicionales,
      recurso.recurso_id,
      regimenId,
      formatearFechaSQL(bloque.fecha_inicio),
      formatearFechaSQL(bloque.fecha_fin),
      tarifaBase.personas,
      bloque.temporada_tarifa_id || null
    );
    const totalCentavos = sumarCentavos(
      decimalACentavos(tarifaBase.total),
      decimalACentavos(adicionalesProcesados.total)
    );
    const totalRedondeadoCentavos = redondearCentavosAPesos(totalCentavos);
    if (totalRedondeadoCentavos === null) {
      throw crearErrorNegocio("El total calculado del bloque no es valido", 409, "TARIFA_INVALIDA");
    }

    cotizaciones.push({
      recurso,
      tarifaBase,
      adicionalesProcesados,
      totalSinRedondearCentavos: totalCentavos,
      total: centavosANumero(totalRedondeadoCentavos)
    });
  }

  const totalReferencia = cotizaciones[0].totalSinRedondearCentavos;
  const recursoConDiferencia = cotizaciones.find((cotizacion) => cotizacion.totalSinRedondearCentavos !== totalReferencia);

  if (recursoConDiferencia) {
    throw crearErrorNegocio(
      "Los recursos del sorteo/bloque no tienen una tarifa comun para las personas indicadas",
      409,
      "TARIFA_COMUN_REQUERIDA"
    );
  }

  const referencia = cotizaciones[0];
  return {
    bloque_fecha_id: bloque.id,
    sorteo_id: bloque.sorteo_id,
    servicio_id: bloque.servicio_id,
    temporada_tarifa_id: bloque.temporada_tarifa_id || null,
    modalidad: bloque.modalidad,
    nombre_bloque: bloque.nombre,
    fecha_inicio: formatearFechaSQL(bloque.fecha_inicio),
    fecha_fin: formatearFechaSQL(bloque.fecha_fin),
    recurso_referencia_id: referencia.recurso.recurso_id,
    total_tarifa: referencia.tarifaBase.total,
    total_tarifa_original: referencia.tarifaBase.total_original,
    monto_adicionales: referencia.adicionalesProcesados.total,
    precio_total: referencia.total,
    personas: referencia.tarifaBase.personas,
    adicionales: referencia.adicionalesProcesados.items,
    recursos_disponibles: cotizaciones.map((cotizacion) => ({
      id: cotizacion.recurso.recurso_id,
      nombre: cotizacion.recurso.recurso_nombre,
      estado: cotizacion.recurso.estado
    }))
  };
}

async function obtenerBloquesActivosParaRecursos(connection, { recursoIds, fechaInicio, fechaFin }) {
  if (!Array.isArray(recursoIds) || recursoIds.length === 0) {
    return new Map();
  }

  try {
    await ejecutarMantenimientoBloquesAlta(connection);
    const placeholders = recursoIds.map(() => "?").join(",");
    const [rows] = await connection.query(
      `
        SELECT
          bfr.recurso_id,
          bfr.estado AS estado_recurso_bloque,
          bf.id AS bloque_fecha_id,
          bf.sorteo_id,
          bf.servicio_id,
          bf.temporada_tarifa_id,
          bf.nombre AS bloque_nombre,
          bf.modalidad,
          bf.fecha_inicio,
          bf.fecha_fin,
          bf.estado AS estado_bloque,
          s.nombre AS sorteo_nombre,
          s.estado AS sorteo_estado
        FROM bloque_fecha_recurso bfr
        INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
        LEFT JOIN sorteo s ON s.id = bf.sorteo_id
        WHERE bfr.recurso_id IN (${placeholders})
          AND bf.estado = 'ACTIVO'
          AND bfr.estado IN ('DISPONIBLE', 'SORTEO', 'VENTA_DIRECTA')
          AND bf.fecha_inicio < ?
          AND bf.fecha_fin > ?
        ORDER BY bf.fecha_inicio ASC, bf.id ASC
      `,
      [...recursoIds, fechaFin, fechaInicio]
    );

    const mapa = new Map();
    rows.forEach((row) => {
      const recursoId = Number(row.recurso_id);
      if (!mapa.has(recursoId)) {
        mapa.set(recursoId, []);
      }
      mapa.get(recursoId).push(row);
    });
    return mapa;
  } catch (error) {
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return new Map();
    }
    throw error;
  }
}

async function obtenerBloquesDisponiblesPorServicio(connection, {
  servicioIds = [],
  servicioId = null,
  fechaInicio,
  fechaFin,
  holdIdExcluir = null,
}) {
  const ids = Number.isInteger(servicioId) && servicioId > 0
    ? [servicioId]
    : (Array.isArray(servicioIds) ? servicioIds.map(Number).filter((id) => Number.isInteger(id) && id > 0) : []);

  if (ids.length === 0 || !fechaInicio || !fechaFin) {
    return new Map();
  }

  try {
    await ejecutarMantenimientoBloquesAlta(connection);
    const placeholders = ids.map(() => "?").join(",");
    const [rows] = await connection.query(
      `
        SELECT
          bf.id,
          bf.servicio_id,
          bf.sorteo_id,
          bf.nombre,
          CASE
            WHEN bf.modalidad = 'SORTEO' AND bfr.estado = 'VENTA_DIRECTA' THEN 'BLOQUE'
            ELSE bf.modalidad
          END AS modalidad_visible,
          bf.modalidad AS modalidad_origen,
          bf.fecha_inicio,
          bf.fecha_fin,
          srv.nombre AS servicio_nombre,
          srv.lugar,
          s.nombre AS sorteo_nombre,
          s.estado AS sorteo_estado,
          COUNT(bfr.id) AS recursos_disponibles
        FROM bloque_fecha bf
        INNER JOIN bloque_fecha_recurso bfr ON bfr.bloque_fecha_id = bf.id
        INNER JOIN servicio srv ON srv.id = bf.servicio_id
        LEFT JOIN sorteo s ON s.id = bf.sorteo_id
        WHERE bf.servicio_id IN (${placeholders})
          AND bf.estado = 'ACTIVO'
          AND bfr.estado IN ('DISPONIBLE','SORTEO','VENTA_DIRECTA')
          AND bf.fecha_inicio < ?
          AND bf.fecha_fin > ?
          AND (
            bf.modalidad = 'BLOQUE'
            OR bfr.estado = 'VENTA_DIRECTA'
            OR (
              bf.modalidad = 'SORTEO'
              AND s.estado = 'ACTIVO'
              AND s.fecha_inicio_inscripcion <= CURDATE()
              AND s.fecha_fin_inscripcion >= CURDATE()
            )
          )
        GROUP BY bf.id, modalidad_visible, s.id
        HAVING recursos_disponibles > 0
        ORDER BY bf.fecha_inicio ASC, bf.id ASC
      `,
      [...ids, fechaFin, fechaInicio]
    );

    const holdsPorBloque = await contarHoldsActivosPorBloque(connection, {
      bloqueFechaIds: rows.map((row) => Number(row.id)),
      holdIdExcluir,
    });
    const mapa = new Map();
    rows.forEach((row) => {
      const recursosDisponibles = Math.max(
        Number(row.recursos_disponibles || 0) - Number(holdsPorBloque.get(Number(row.id)) || 0),
        0
      );
      if (recursosDisponibles <= 0) return;
      const servicioIdRow = Number(row.servicio_id);
      if (!mapa.has(servicioIdRow)) {
        mapa.set(servicioIdRow, []);
      }
      mapa.get(servicioIdRow).push({
        id: Number(row.id),
        nombre: row.nombre,
        modalidad: row.modalidad_visible,
        modalidad_origen: row.modalidad_origen,
        sorteo_id: row.sorteo_id ? Number(row.sorteo_id) : null,
        sorteo_nombre: row.sorteo_nombre || null,
        sorteo_estado: row.sorteo_estado || null,
        servicio_id: servicioIdRow,
        servicio_nombre: row.servicio_nombre || null,
        lugar: row.lugar || null,
        fecha_inicio: formatearFechaSQL(row.fecha_inicio),
        fecha_fin: formatearFechaSQL(row.fecha_fin),
        recursos_disponibles: recursosDisponibles
      });
    });
    return mapa;
  } catch (error) {
    if (esErrorTemporadaAltaNoMigrada(error)) {
      return new Map();
    }
    throw error;
  }
}

function crearErrorReservaCamping(mensaje, statusCode = 422) {
  const error = new Error(mensaje);
  error.statusCode = statusCode;
  return error;
}

async function obtenerConfiguracionServicioReserva(connection, servicioId, recursoId, { forUpdate = false } = {}) {
  const lock = forUpdate ? " FOR UPDATE" : "";
  const [rows] = await connection.query(
    `SELECT s.id AS servicio_id, s.modelo_tarifa, s.permite_acompanantes,
            s.max_personas_reserva, s.anticipacion_minima_dias,
            ts.codigo AS tipo_codigo, r.id AS recurso_id, r.cupo_maximo,
            r.es_recurso_principal
       FROM servicio s INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
       INNER JOIN recurso r ON r.servicio_id = s.id AND r.id = ? AND r.activo = 1
      WHERE s.id = ? AND s.activo = 1 AND s.estado_aprobacion = 'APROBADO' AND ts.activo = 1
      LIMIT 1${lock}`,
    [recursoId, servicioId]
  );
  return rows[0] || null;
}

function normalizarDocumentoReserva(valor) {
  return String(valor ?? "").replace(/\D/g, "");
}

function personaCorrespondeAlTitular(persona, titular) {
  const titularId = normalizarIdPositivo(titular?.id ?? titular?.usuario_id);
  const personaId = normalizarIdPositivo(persona?.usuario_id ?? persona?.id);
  if (personaId) return Boolean(titularId && personaId === titularId);
  const documentoTitular = normalizarDocumentoReserva(titular?.documento ?? titular?.dni);
  const documentoPersona = normalizarDocumentoReserva(persona?.documento ?? persona?.dni);
  return Boolean(
    documentoTitular && documentoPersona && documentoTitular === documentoPersona &&
    Number(persona?.parentesco_id ?? persona?.parentesco) === 1
  );
}

function validarReglasCampingReserva(configuracion, personas, titular = null) {
  if (!Array.isArray(personas) || personas.length === 0) return "Debe indicar al menos una persona";
  const soloTitular = configuracion?.modelo_tarifa === "PRECIO_UNICO" ||
    Number(configuracion?.permite_acompanantes) !== 1;
  if (soloTitular && (personas.length !== 1 || (titular && !personaCorrespondeAlTitular(personas[0], titular)))) {
    return "Este servicio sólo permite reservar para el titular";
  }
  const capacidades = [configuracion?.max_personas_reserva, configuracion?.recurso_cupo_maximo]
    .map(Number)
    .filter((valor) => Number.isInteger(valor) && valor > 0);
  const maxPersonas = capacidades.length ? Math.min(...capacidades) : null;
  if (maxPersonas && personas.length > maxPersonas) {
    return `Este servicio permite un máximo de ${maxPersonas} personas`;
  }
  return null;
}

async function bloquearYValidarDisponibilidadReserva(connection, {
  servicioId,
  recursoId,
  fechaInicio,
  fechaFin,
  reservaIdExcluir = null,
  holdIdExcluir = null,
  omitirValidacionHolds = false,
  ocupaciones = null,
}) {
  const servicioIdNormalizado = normalizarIdPositivo(servicioId);
  const recursoIdNormalizado = normalizarIdPositivo(recursoId);
  const inicio = formatearFechaSQL(fechaInicio);
  const fin = formatearFechaSQL(fechaFin);
  if (!servicioIdNormalizado || !recursoIdNormalizado || !inicio || !fin || diferenciaDiasCivil(inicio, fin) <= 0) {
    throw crearErrorNegocio("Los datos de disponibilidad no son validos", 400);
  }

  // La fila del recurso serializa altas y ediciones concurrentes, incluso cuando
  // todavia no existe ninguna reserva que pueda bloquearse con FOR UPDATE.
  const configuracion = await obtenerConfiguracionServicioReserva(
    connection, servicioIdNormalizado, recursoIdNormalizado, { forUpdate: true }
  );
  if (!configuracion) {
    throw crearErrorNegocio("El recurso no pertenece al servicio indicado", 422);
  }

  if (configuracion.tipo_codigo === "CUPO_NUMERADO") {
    return;
  }

  if (!omitirValidacionHolds) {
    await asegurarSinHoldAjenoEnTransaccion(connection, {
      recursoId: recursoIdNormalizado,
      fechaInicio: inicio,
      fechaFin: fin,
      holdIdExcluir,
    });
  }

  const params = [recursoIdNormalizado, fin, inicio];
  let filtroReserva = "";
  const reservaExcluirNormalizada = normalizarIdPositivo(reservaIdExcluir);
  if (reservaExcluirNormalizada) {
    filtroReserva = "AND r.id <> ?";
    params.push(reservaExcluirNormalizada);
  }

  const conflictos = ocupaciones ?? (await connection.query(
    `SELECT r.id
     FROM reserva r
     LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
     WHERE r.recurso_id = ?
       AND r.fecha_inicio < ?
       AND r.fecha_fin > ?
       ${filtroReserva}
       AND COALESCE(er.nombre, '') NOT IN ('Cancelada', 'Rechazada', 'No adjudicada')
       AND COALESCE(r.estado_reserva_id, ?) NOT IN (?)
     LIMIT 1
     FOR UPDATE`,
    [...params, ESTADO_RESERVA_INICIADA_ID, ESTADOS_RESERVA_BAJA_IDS]
  ))[0];
  if (conflictos.length > 0 || (ocupaciones === null && (await ocupacionesSecundarias(connection, [recursoIdNormalizado], inicio, fin, reservaExcluirNormalizada, true)).length)) {
    throw crearErrorNegocio(
      "El recurso ya tiene una reserva para parte del rango seleccionado",
      409,
      "RECURSO_NO_DISPONIBLE"
    );
  }
}

async function reclamarRecursoBloque(connection, { bloqueFechaId, recursoId, reservaId }) {
  const [resultado] = await connection.query(
    `UPDATE bloque_fecha_recurso
     SET estado = 'RESERVADO', reserva_id = ?
     WHERE bloque_fecha_id = ?
       AND recurso_id = ?
       AND estado IN ('DISPONIBLE', 'VENTA_DIRECTA')
       AND reserva_id IS NULL`,
    [reservaId, bloqueFechaId, recursoId]
  );
  if (resultado.affectedRows !== 1) {
    throw crearErrorNegocio("El recurso del bloque acaba de ser reservado por otra solicitud", 409, "BLOQUE_NO_DISPONIBLE");
  }
}

async function liberarRecursoBloqueReserva(connection, reservaId) {
  const [recursos] = await connection.query(
    `SELECT bfr.bloque_fecha_id,
            bfr.recurso_id,
            bf.modalidad,
            bf.estado AS bloque_estado,
            s.estado AS sorteo_estado
     FROM bloque_fecha_recurso bfr
     INNER JOIN bloque_fecha bf ON bf.id = bfr.bloque_fecha_id
     LEFT JOIN sorteo s ON s.id = bf.sorteo_id
     WHERE bfr.reserva_id = ?
     FOR UPDATE`,
    [reservaId]
  );

  for (const recurso of recursos) {
    const estado = obtenerEstadoRecursoTrasLiberacion({
      modalidad: recurso.modalidad,
      estadoBloque: recurso.bloque_estado,
      estadoSorteo: recurso.sorteo_estado,
    });
    await connection.query(
      `UPDATE bloque_fecha_recurso
       SET estado = ?, reserva_id = NULL
       WHERE bloque_fecha_id = ?
         AND recurso_id = ?
         AND reserva_id = ?`,
      [estado, recurso.bloque_fecha_id, recurso.recurso_id, reservaId]
    );
  }
}

async function bloquearRecursoCamping(connection, recursoId) {
  const [recursoRows] = await connection.query(
    `SELECT r.id, r.cupo_maximo
     FROM recurso r
     INNER JOIN servicio s ON s.id = r.servicio_id
     INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
     WHERE r.id = ? AND r.activo = 1 AND s.activo = 1
       AND s.estado_aprobacion = 'APROBADO' AND ts.codigo = 'CUPO_NUMERADO'
     FOR UPDATE`,
    [recursoId]
  );

  if (recursoRows.length === 0) {
    throw crearErrorReservaCamping("Recurso invalido para servicio Camping", 422);
  }
}

async function obtenerMinimoParcelasDisponiblesCamping(connection, recursoId, noches) {
  let minParcelasDisponibles = null;
  const [recursos] = await connection.query("SELECT cupo_maximo FROM recurso WHERE id = ? LIMIT 1", [recursoId]);
  const cupoFallback = Number(recursos[0]?.cupo_maximo);

  for (const fecha of noches) {
    const [cuposRows] = await connection.query(
      `SELECT MIN(cupo_total) AS cupo_total FROM recurso_cupo_periodo
        WHERE recurso_id = ? AND activo = 1 AND fecha_inicio <= ? AND fecha_fin >= ?`,
      [recursoId, fecha, fecha]
    );
    let parcelasDia = Number(cuposRows[0]?.cupo_total);
    const [parcelasDiaRows] = await connection.query(
      `SELECT MIN(t.parcelas_disponibles) AS parcelas_disponibles
       FROM tarifa t
       WHERE t.recurso_id = ?
         AND t.fecha_inicio <= ?
         AND t.fecha_fin >= ?
         AND t.parcelas_disponibles IS NOT NULL
         AND t.eliminado = 0`,
      [recursoId, fecha, fecha]
    );

    const parcelasDiaRaw = parcelasDiaRows?.[0]?.parcelas_disponibles;
    if (!Number.isInteger(parcelasDia) || parcelasDia <= 0) parcelasDia = Number(parcelasDiaRaw);
    if (!Number.isInteger(parcelasDia) || parcelasDia <= 0) parcelasDia = cupoFallback;
    if (!Number.isFinite(parcelasDia) || parcelasDia <= 0) {
      return null;
    }

    if (minParcelasDisponibles === null || parcelasDia < minParcelasDisponibles) {
      minParcelasDisponibles = parcelasDia;
    }
  }

  return minParcelasDisponibles;
}

async function asignarNumeroParcelaCamping(connection, {
  recursoId,
  fechaInicio,
  fechaFin,
  reservaIdExcluir = null,
  holdIdExcluir = null,
  ocupaciones = null,
}) {
  const noches = obtenerNochesReserva(fechaInicio, fechaFin);
  if (noches.length === 0) {
    throw crearErrorReservaCamping("El rango de fechas seleccionado no es valido", 422);
  }

  await bloquearRecursoCamping(connection, recursoId);

  const parcelasDisponibles = await obtenerMinimoParcelasDisponiblesCamping(connection, recursoId, noches);
  if (!Number.isInteger(parcelasDisponibles) || parcelasDisponibles <= 0) {
    throw crearErrorReservaCamping("No hay parcelas disponibles para el rango de fechas seleccionado", 409);
  }

  const params = [
    recursoId,
    fechaFin,
    fechaInicio,
    ESTADOS_RESERVA_BAJA_IDS
  ];

  let query = `
    SELECT id, numero_parcela
    FROM reserva
    WHERE recurso_id = ?
      AND numero_parcela IS NOT NULL
      AND fecha_inicio < ?
      AND fecha_fin > ?
      AND COALESCE(estado_reserva_id, 1) NOT IN (?)
  `;

  if (reservaIdExcluir !== null && reservaIdExcluir !== undefined) {
    query += " AND id <> ?";
    params.push(reservaIdExcluir);
  }

  query += " ORDER BY numero_parcela ASC FOR UPDATE";

  const reservasSolapadas = ocupaciones ?? (await connection.query(query, params))[0];

  const parcelasOcupadas = new Set();
  for (const reserva of reservasSolapadas) {
    const numeroParcela = Number(reserva.numero_parcela);
    if (Number.isInteger(numeroParcela) && numeroParcela > 0 && numeroParcela <= parcelasDisponibles) {
      parcelasOcupadas.add(numeroParcela);
    }
  }
  const parcelasRetenidas = await obtenerNumerosParcelasRetenidas(connection, {
    recursoId,
    fechaInicio,
    fechaFin,
    holdIdExcluir,
    forUpdate: true,
  });
  parcelasRetenidas.forEach((numeroParcela) => {
    if (numeroParcela <= parcelasDisponibles) parcelasOcupadas.add(numeroParcela);
  });

  for (let numeroParcela = 1; numeroParcela <= parcelasDisponibles; numeroParcela++) {
    if (!parcelasOcupadas.has(numeroParcela)) {
      return numeroParcela;
    }
  }

  throw crearErrorReservaCamping("No hay parcelas disponibles para el rango de fechas seleccionado", 409);
}

async function validarNumeroParcelaCampingExistente(connection, { reservaId, recursoId, fechaInicio, fechaFin, numeroParcela, ocupaciones = null }) {
  if (!Number.isInteger(Number(numeroParcela)) || Number(numeroParcela) <= 0) {
    throw crearErrorReservaCamping("No hay parcelas disponibles para el rango de fechas seleccionado", 409);
  }

  const noches = obtenerNochesReserva(fechaInicio, fechaFin);
  if (noches.length === 0) {
    throw crearErrorReservaCamping("El rango de fechas seleccionado no es valido", 422);
  }

  await bloquearRecursoCamping(connection, recursoId);

  const parcelasDisponibles = await obtenerMinimoParcelasDisponiblesCamping(connection, recursoId, noches);
  if (!Number.isInteger(parcelasDisponibles) || parcelasDisponibles <= 0 || Number(numeroParcela) > parcelasDisponibles) {
    throw crearErrorReservaCamping("No hay parcelas disponibles para el rango de fechas seleccionado", 409);
  }

  const conflictosParcela = ocupaciones ? ocupaciones.filter(o => Number(o.numero_parcela) === Number(numeroParcela)) : (await connection.query(
    `SELECT id
     FROM reserva
     WHERE id <> ?
       AND recurso_id = ?
       AND numero_parcela = ?
       AND fecha_inicio < ?
       AND fecha_fin > ?
       AND COALESCE(estado_reserva_id, 1) NOT IN (?)
     FOR UPDATE`,
    [
      reservaId,
      recursoId,
      Number(numeroParcela),
      fechaFin,
      fechaInicio,
      ESTADOS_RESERVA_BAJA_IDS
    ]
  ))[0];

  if (conflictosParcela.length > 0) {
    throw crearErrorReservaCamping("No hay parcelas disponibles para el rango de fechas seleccionado", 409);
  }
}

async function obtenerPrecioAdicional(db, cache, recursoId, regimenId, adicionalId, fecha, temporadaTarifaId = null) {
  const cacheKey = `${recursoId}-${regimenId}-${adicionalId}-${fecha}-${temporadaTarifaId || "any"}`;
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }

  const filtroTemporada = temporadaTarifaId
    ? "AND temporada_tarifa_id = ?"
    : `AND (temporada_tarifa_id IS NULL OR temporada_tarifa_id IN (
         SELECT id FROM temporada_tarifa WHERE COALESCE(origen, 'GENERAL') = 'GENERAL'
       ))`;
  const [rows] = await db.query(
    `
      SELECT id as tarifa_adicional_id, precio
      FROM tarifa_adicional
      WHERE recurso_id = ?
        AND regimen_id = ?
        AND adicional_id = ?
        AND fecha_inicio <= ?
        AND fecha_fin >= ?
        AND activo = 1
        ${filtroTemporada}
      ORDER BY fecha_inicio DESC
    `,
    [recursoId, regimenId, adicionalId, fecha, fecha, ...(temporadaTarifaId ? [temporadaTarifaId] : [])]
  );

  if (rows.length > 1) {
    throw crearErrorNegocio(`Hay mas de una tarifa de adicional aplicable para la fecha ${fecha}`, 409, "TARIFA_AMBIGUA");
  }
  const resultado = rows.length > 0 ? {
    precio: Number(rows[0].precio), 
    tarifa_adicional_id: rows[0].tarifa_adicional_id 
  } : null;
  
  cache.set(cacheKey, resultado);
  return resultado;
}

async function obtenerNombreAdicional(connection, cache, adicionalId) {
  if (cache.has(adicionalId)) {
    return cache.get(adicionalId);
  }

  const [rows] = await connection.query(
    "SELECT nombre FROM adicional WHERE id = ? LIMIT 1",
    [adicionalId]
  );

  const nombre = rows.length > 0 ? rows[0].nombre : "Adicional";
  cache.set(adicionalId, nombre);
  return nombre;
}

// Descuento de los adicionales para una noche: el mayor % entre las tarifas de
// las personas, SIN contar a los menores de 2 años (su 100% dejaría gratis
// todos los adicionales). La regla vive en services/descuento-adicionales.js.
function obtenerMejorDescuentoDia(connection, recursoId, regimenId, personas, fecha, temporadaTarifaId = null) {
  return obtenerMejorDescuentoAdicionalesDia(connection, {
    recursoId,
    regimenId,
    personas,
    fecha,
    temporadaTarifaId,
  });
}

async function calcularAdicionalesReserva(connection, adicionales, recursoId, regimenId, fechaInicio, fechaFin, personas, temporadaTarifaId = null, opciones = {}) {
  const tolerarHuecos = Boolean(opciones?.tolerarHuecos);
  if (!Array.isArray(adicionales) || adicionales.length === 0) {
    return { total: 0, items: [] };
  }

  const fechaInicioNormalizada = formatearFechaSQL(fechaInicio);
  const fechaFinNormalizada = formatearFechaSQL(fechaFin);
  const noches = obtenerNochesReserva(fechaInicioNormalizada, fechaFinNormalizada);
  if (noches.length === 0) {
    throw crearErrorNegocio("El rango de fechas no es valido", 400);
  }

  const personasNormalizadas = normalizarPersonasParaCotizacion(personas, regimenId, fechaInicioNormalizada);
  const cachePrecios = new Map();
  const cacheNombres = new Map();
  const descuentosPorDia = new Map();
  const items = [];
  let totalCentavos = 0;

  for (const noche of noches) {
    try {
      descuentosPorDia.set(
        noche,
        await obtenerMejorDescuentoDia(
          connection,
          recursoId,
          regimenId,
          opciones.recepcion
            ? personasNormalizadas.filter(p => (!p.entrada || p.entrada <= noche) && (!p.salida || p.salida > noche))
            : personasNormalizadas,
          noche,
          temporadaTarifaId
        )
      );
    } catch (error) {
      if (!tolerarHuecos || !["TARIFA_AMBIGUA", "TARIFA_INVALIDA"].includes(error?.codigo)) {
        throw error;
      }
      descuentosPorDia.set(noche, { porcentaje_descuento: 0, porcentaje_puntos_base: 0, tarifa_id: null });
    }
  }

  for (let indice = 0; indice < adicionales.length; indice++) {
    const adicional = adicionales[indice];
    const adicionalId = normalizarIdPositivo(adicional?.adicional_id ?? adicional?.adicionalId);
    const cantidad = normalizarEnteroNoNegativoOpcional(adicional?.cantidad, 10_000);
    if (!adicionalId || !cantidad) {
      throw crearErrorNegocio(`adicionales[${indice}] debe tener id y cantidad entera positiva`, 400);
    }

    const detalles = [];
    let subtotalCentavos = 0;
    let subtotalOriginalCentavos = 0;

    for (const noche of noches) {
      let resultadoAdicional = null;
      try {
        resultadoAdicional = await obtenerPrecioAdicional(
          connection,
          cachePrecios,
          recursoId,
          regimenId,
          adicionalId,
          noche,
          temporadaTarifaId
        );
      } catch (error) {
        if (!tolerarHuecos || error?.codigo !== "TARIFA_AMBIGUA") throw error;
        resultadoAdicional = null;
      }
      if (resultadoAdicional === null) {
        if (tolerarHuecos) continue;
        throw crearErrorNegocio(
          `No hay una tarifa de adicional vigente para la fecha ${noche}`,
          409,
          "TARIFA_ADICIONAL_INCOMPLETA"
        );
      }

      const precioOriginalCentavos = decimalACentavos(resultadoAdicional.precio);
      if (precioOriginalCentavos === null) {
        throw crearErrorNegocio(
          `La tarifa adicional de la fecha ${noche} tiene un importe invalido`,
          409,
          "TARIFA_ADICIONAL_INVALIDA"
        );
      }

      const descuentoInfo = descuentosPorDia.get(noche) || {
        porcentaje_descuento: 0,
        porcentaje_puntos_base: 0,
        tarifa_id: null,
      };
      const precioUnitarioCentavos = aplicarDescuentoEnPuntosBase(
        precioOriginalCentavos,
        descuentoInfo.porcentaje_puntos_base || 0
      );
      const subtotalDiaCentavos = precioUnitarioCentavos * cantidad;
      const subtotalOriginalDiaCentavos = precioOriginalCentavos * cantidad;
      if (!Number.isSafeInteger(subtotalDiaCentavos) || !Number.isSafeInteger(subtotalOriginalDiaCentavos)) {
        throw crearErrorNegocio("El subtotal del adicional excede el maximo permitido", 409, "TARIFA_ADICIONAL_INVALIDA");
      }

      subtotalCentavos = sumarCentavos(subtotalCentavos, subtotalDiaCentavos);
      subtotalOriginalCentavos = sumarCentavos(subtotalOriginalCentavos, subtotalOriginalDiaCentavos);
      if (subtotalCentavos === null || subtotalOriginalCentavos === null) {
        throw crearErrorNegocio("El total del adicional excede el maximo permitido", 409, "TARIFA_ADICIONAL_INVALIDA");
      }

      detalles.push({
        fecha: noche,
        cantidad,
        precio_unitario: centavosANumero(precioUnitarioCentavos),
        precio_unitario_original: centavosANumero(precioOriginalCentavos),
        subtotal: centavosANumero(subtotalDiaCentavos),
        subtotal_original: centavosANumero(subtotalOriginalDiaCentavos),
        tarifa_adicional_id: resultadoAdicional.tarifa_adicional_id,
        porcentaje_descuento: descuentoInfo.porcentaje_descuento,
        tarifa_id: descuentoInfo.tarifa_id,
      });
    }

    if (tolerarHuecos && detalles.length === 0) continue;

    items.push({
      adicional_id: adicionalId,
      nombre_adicional: await obtenerNombreAdicional(connection, cacheNombres, adicionalId),
      cantidad,
      dias: detalles.length,
      precio_referencia: detalles[0]?.precio_unitario || 0,
      subtotal: centavosANumero(subtotalCentavos),
      subtotal_original: centavosANumero(subtotalOriginalCentavos),
      detalles,
    });

    totalCentavos = sumarCentavos(totalCentavos, subtotalCentavos);
    if (totalCentavos === null) {
      throw crearErrorNegocio("El total de adicionales excede el maximo permitido", 409, "TARIFA_ADICIONAL_INVALIDA");
    }
  }

  return { total: centavosANumero(totalCentavos), items };
}

async function guardarAdicionalesReserva(connection, reservaId, adicionalesProcesados) {
  if (!Array.isArray(adicionalesProcesados) || adicionalesProcesados.length === 0) {
    return;
  }

  for (const adicional of adicionalesProcesados) {
    const [resultado] = await connection.query(
      `INSERT INTO reserva_adicional
        (reserva_id, adicional_id, nombre_adicional, cantidad, dias, subtotal)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        reservaId,
        adicional.adicional_id,
        adicional.nombre_adicional,
        adicional.cantidad,
        adicional.dias,
        adicional.subtotal
      ]
    );

    const reservaAdicionalId = resultado.insertId;
    for (const detalle of adicional.detalles) {
      await connection.query(
        `INSERT INTO reserva_adicional_detalle
          (reserva_adicional_id, fecha, cantidad, precio_unitario, subtotal, tarifa_adicional_id, porcentaje_descuento, tarifa_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          reservaAdicionalId,
          detalle.fecha,
          detalle.cantidad,
          detalle.precio_unitario,
          detalle.subtotal,
          detalle.tarifa_adicional_id,
          detalle.porcentaje_descuento || 0,
          detalle.tarifa_id || null
        ]
      );
    }
  }
}

async function obtenerAdicionalesReserva(connection, reservaId) {
  const [adicionales] = await connection.query(
    `SELECT id, adicional_id, nombre_adicional, cantidad, dias, subtotal
     FROM reserva_adicional
     WHERE reserva_id = ?`,
    [reservaId]
  );

  if (adicionales.length === 0) {
    return [];
  }

  const ids = adicionales.map(a => a.id);
  const [detalles] = await connection.query(
    `SELECT reserva_adicional_id, fecha, cantidad, precio_unitario, subtotal, tarifa_adicional_id, porcentaje_descuento, tarifa_id
     FROM reserva_adicional_detalle
     WHERE reserva_adicional_id IN (?)
     ORDER BY fecha ASC`,
    [ids]
  );

  const detallesMap = new Map();
  for (const detalle of detalles) {
    if (!detallesMap.has(detalle.reserva_adicional_id)) {
      detallesMap.set(detalle.reserva_adicional_id, []);
    }
    detallesMap.get(detalle.reserva_adicional_id).push({
      fecha: detalle.fecha,
      cantidad: detalle.cantidad,
      precio_unitario: Number(detalle.precio_unitario),
      subtotal: Number(detalle.subtotal),
      tarifa_adicional_id: detalle.tarifa_adicional_id,
      porcentaje_descuento: detalle.porcentaje_descuento,
      tarifa_id: detalle.tarifa_id
    });
  }

  return adicionales.map(adicional => ({
    id: adicional.id,
    adicional_id: adicional.adicional_id,
    nombre: adicional.nombre_adicional,
    cantidad: adicional.cantidad,
    dias: adicional.dias,
    subtotal: Number(adicional.subtotal),
    fechas: detallesMap.get(adicional.id) || []
  }));
}

// ---------------------------------------------------------------------------
// Reserva por motivos de salud (cruce Turismo ↔ Servicios Sociales).
// Marca la reserva y crea el trámite de subsidio (reserva_salud) que valida
// el área de coseguro en dos pasos (departamental → admin-central) desde
// /coseguro/subsidios-salud. El afiliado queda obligado a cargar certificados
// médicos; hasta la aprobación final la reserva mantiene su tarifa normal.
// ---------------------------------------------------------------------------
function normalizarPorSalud(body) {
  const marcado = String(body.por_salud) === "1" || body.por_salud === true || body.por_salud === "true";
  if (!marcado) return null;
  const motivo = String(body.salud_motivo || "").trim();
  const centroMedico = String(body.salud_centro_medico || "").trim() || null;
  if (!motivo) {
    const error = new Error("Indicá el motivo médico del viaje para solicitar el subsidio por salud");
    error.statusCode = 400;
    throw error;
  }
  return { motivo, centro_medico: centroMedico };
}

async function crearReservaSalud(connection, {
  reservaId,
  usuarioId,
  salud,
  usuarioNombre,
  usuarioModificadorId = usuarioId,
}) {
  await connection.query("UPDATE reserva SET es_por_salud = 1 WHERE id = ?", [reservaId]);
  const [resultado] = await connection.query(
    "INSERT INTO reserva_salud (reserva_id, usuario_id, motivo, centro_medico) VALUES (?, ?, ?, ?)",
    [reservaId, usuarioId, salud.motivo, salud.centro_medico]
  );
  const reservaSaludId = resultado.insertId;

  await connection.query(
    `INSERT INTO historial_reserva (reserva_id, tipo_operacion, campo_modificado, valor_anterior, valor_nuevo, usuario_modificador_id, observaciones)
     VALUES (?, 'UPDATE', 'Subsidio por salud', NULL, 'PENDIENTE', ?, ?)`,
    [reservaId, usuarioModificadorId, `Reserva marcada como viaje por motivos de salud. Motivo: ${salud.motivo}`]
  );

  // Avisar al staff de Servicios Sociales (área coseguro) de la departamental del afiliado
  const [staff] = await connection.query(
    `SELECT u.id FROM usuario u
     INNER JOIN rol r ON r.id = u.rol_id
     INNER JOIN usuario afiliado ON afiliado.id = ?
     WHERE u.habilitado = 'Y' AND u.area_coseguro = 1
       AND ((r.nombre = 'departamental' AND u.departamental_id = afiliado.departamental_id) OR r.nombre = 'admin-central')`,
    [usuarioId]
  );
  for (const u of staff) {
    await crearNotificacion(connection, {
      usuarioId: u.id,
      tipo: "RESERVA_SALUD_NUEVA",
      titulo: `Nueva reserva por salud T-${reservaId}`,
      mensaje: `${usuarioNombre} pidió el subsidio de alojamiento por salud. Sus certificados médicos están por validar en Coseguro médico › Subsidios por salud.`,
      payload: { reserva_id: reservaId, reserva_salud_id: reservaSaludId, estado: "PENDIENTE" },
    });
  }
  return reservaSaludId;
}

// ---------------------------------------------------------------------------
// Descuentos de turismo (cupones con hashtag y tipos de viaje). El cálculo vive
// en services/descuentos-reserva.js y es el mismo que usa la previsualización.
// ---------------------------------------------------------------------------
function normalizarDescuentosSolicitados(body) {
  const descuentos = body?.descuentos;
  if (!descuentos || typeof descuentos !== "object" || Array.isArray(descuentos)) {
    return { cupon_codigo: null, tipo_viaje_id: null, informado: false };
  }
  const cupon = descuentos.cupon_codigo ?? descuentos.cupon ?? null;
  const tipoViaje = descuentos.tipo_viaje_id ?? null;
  return {
    cupon_codigo: cupon === "" ? null : cupon,
    tipo_viaje_id: tipoViaje === "" ? null : tipoViaje,
    informado: true,
  };
}

// El subsidio por salud (100%) sólo se ofrece en los servicios donde el área
// lo habilitó explícitamente (servicio.descuento_salud_estado = 'HABILITADO').
async function asegurarDescuentoSaludHabilitado(connection, servicioId) {
  const [rows] = await connection.query(
    "SELECT descuento_salud_estado FROM servicio WHERE id = ? LIMIT 1",
    [servicioId]
  );
  if (!rows.length || rows[0].descuento_salud_estado !== "HABILITADO") {
    throw crearErrorNegocio(
      "El subsidio de alojamiento por salud no está habilitado para este servicio",
      422,
      "DESCUENTO_SALUD_NO_HABILITADO"
    );
  }
}

/**
 * Resuelve y calcula los descuentos de una reserva a partir de la cotización
 * recién calculada por el backend. En una edición sin datos nuevos de descuento
 * se conservan los que la reserva ya tenía.
 */
async function aplicarDescuentosReserva(connection, {
  cabecera,
  descuentos,
  cuponCodigo,
  servicioId,
  usuarioTitular,
  tarifaBase,
  adicionalesTotal,
  reservaId = null,
}) {
  const existentes = reservaId ? await obtenerDescuentosReservaCrudos(connection, reservaId) : [];
  let solicitados = descuentos;
  if (!descuentos?.informado && existentes.length > 0) {
    solicitados = {
      cupon_codigo: existentes.find((item) => item.tipo === "CUPON")?.codigo || null,
      tipo_viaje_id: existentes.find((item) => item.tipo === "TIPO_VIAJE")?.regla_id || null,
      informado: true,
    };
  }
  const { reglas } = await resolverDescuentosSolicitados(connection, {
    cuponCodigo: cuponCodigo === undefined ? solicitados?.cupon_codigo || null : cuponCodigo,
    tipoViajeId: solicitados?.tipo_viaje_id || null,
    departamentalId: normalizarIdPositivo(usuarioTitular?.departamental_id),
    servicioId,
    usuarioId: normalizarIdPositivo(usuarioTitular?.id),
    excluirReservaId: reservaId,
    esStaff: cabecera.rol !== "afiliado",
    existentes,
    estricto: true,
    // Estamos dentro de la transacción del alta/edición: bloquea la regla para
    // que dos reservas simultáneas no superen usos_maximos / usos_por_afiliado.
    bloquearReglas: true,
  });
  const adicionalesCentavos = decimalACentavos(adicionalesTotal ?? 0) ?? 0;
  return calcularDescuentos({
    personas: construirPersonasParaDescuento(tarifaBase.personas),
    adicionalesCentavos,
    reglas,
  });
}

router.post("/reserva", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (cabecera.rol === "admin" ||
        cabecera.rol === "departamental" ||
        cabecera.rol === "afiliado") &&
      tieneAreaTurismo(cabecera)
    ) {
      const {
        nombre,
        observaciones,
        fecha_inicio,
        fecha_fin,
        servicio_id,
        recurso_id,
        regimen_id,
        personas,
        viaja_titular,
        adultos,
        ninos,
        bebes,
        total_tarifa,
        firma,
        adicionales,
        modalidad,
        bloque_fecha_id,
        hold_id,
        hold_token
      } = req.body;

      // Validar campos requeridos
      if (!nombre || !fecha_inicio || !fecha_fin || !servicio_id || !recurso_id ||
        !Array.isArray(personas) || personas.length === 0) {
        return res.status(400).json("Faltan campos requeridos");
      }

      const servicioIdReserva = normalizarIdPositivo(servicio_id);
      const recursoIdReserva = recursoUnico(req.body);
      const regimenIdReserva = normalizarIdPositivo(regimen_id);
      const fechaInicioReserva = formatearFechaSQL(fecha_inicio);
      const fechaFinReserva = formatearFechaSQL(fecha_fin);
      if (
        !servicioIdReserva || !recursoIdReserva ||
        !fechaInicioReserva || !fechaFinReserva ||
        diferenciaDiasCivil(fechaInicioReserva, fechaFinReserva) <= 0
      ) {
        return res.status(400).json("Los identificadores o el rango de fechas no son válidos");
      }
      if (!validarRangoReservaTemporal(fechaInicioReserva, fechaFinReserva).valido) {
        return res.status(422).json("La fecha de inicio no puede ser anterior a hoy");
      }

      const porSalud = normalizarPorSalud(req.body);
      const descuentosSolicitados = normalizarDescuentosSolicitados(req.body);

      const modalidadSolicitada = normalizarModalidad(modalidad);
      const bloqueFechaIdSolicitado = normalizarIdPositivo(bloque_fecha_id);
      let modalidadReserva = MODALIDAD_FECHA_LIBRE;
      let bloqueFechaIdReserva = null;
      let temporadaTarifaIdReserva = null;
      let holdReservaValidado = null;

      let connection;
      let firmaNuevaSubida = null;
      try {
        // Iniciar transacción
        connection = await mysqlConnection.promise().getConnection();
        await connection.beginTransaction();

        // Admin y departamental pueden cargar una reserva para un afiliado. La
        // departamental queda limitada a afiliados de su propia jurisdiccion.
        const {
          esRolCargaAdministrativa,
          usuarioReservaId,
          usuarioTitular, grupoReserva, requiereAprobacionTitular,
        } = await resolverTitularReservaAlta(connection, cabecera, req.body.usuario_id, {
          requiereCoseguro: Boolean(porSalud),
        });

        const servicioVisibleTitular = await servicioVisibleParaActor(
          connection,
          { rol: "afiliado", departamental_id: usuarioTitular.departamental_id },
          servicioIdReserva,
          { recursoId: recursoIdReserva }
        );
        if (!servicioVisibleTitular || servicioVisibleTitular.tipo_codigo === "CONVENIO_HOTELERO") {
          throw crearErrorNegocio("El servicio no está disponible para la departamental del afiliado", 403, "SERVICIO_NO_VISIBLE");
        }
        if (servicioVisibleTitular.modelo_tarifa !== "PRECIO_UNICO" && !regimenIdReserva) {
          throw crearErrorNegocio("El régimen es requerido para este servicio", 400, "REGIMEN_REQUERIDO");
        }
        if (porSalud) {
          await asegurarDescuentoSaludHabilitado(connection, servicioIdReserva);
        }
        const esReservaCamping = servicioVisibleTitular.tipo_codigo === "CUPO_NUMERADO";
        const errorReglasCamping = validarReglasCampingReserva(servicioVisibleTitular, personas, usuarioTitular);
        if (errorReglasCamping) {
          throw crearErrorNegocio(errorReglasCamping, 422, "CAPACIDAD_SERVICIO_EXCEDIDA");
        }

        // «¿Quién firma?» (sólo la carga del staff): la persona en la oficina, el
        // administrativo por teléfono o enviársela para que firme desde Mi AJB. Va
        // después del titular: el 422 de CBU sale primero.
        const cargaFirma = reservasFirma.resolverFirmaCarga({ rol: cabecera.rol, body: req.body });
        let venceFirma = null;
        if (cargaFirma.esEnvio) {
          venceFirma = reservasFirma.calcularVencimientoFirma({ fechaInicio: fechaInicioReserva });
          await reservasFirma.asegurarSinFirmaPendiente(connection, {
            usuarioId: usuarioReservaId,
            nombre: [usuarioTitular.nombre, usuarioTitular.apellido].filter(Boolean).join(" "),
          });
        }
        // Con el envío, el staff no acepta: fija la versión que se le presenta a la persona.
        const politicaAceptada = await validarAceptacionPolitica(connection, {
          servicioId: servicioIdReserva,
          aceptada: req.body.politica_cancelacion_aceptada,
          politicaId: req.body.politica_cancelacion_id, version: req.body.politica_cancelacion_version,
          exigirAceptacion: !cargaFirma.esEnvio,
        });
        // Se controla antes de consultar disponibilidad para que, si la unica
        // reserva iniciada ya vencio, quede rechazada y libere el recurso en
        // esta misma transaccion. Tambien cubre altas hechas por admin para un
        // afiliado, que igualmente deben respetar la unicidad. Una reserva que
        // espera la firma y al firmarse queda Iniciada cuenta como su Iniciada.
        const altaQuedaIniciada = obtenerEstadoAltaTurismo(cabecera.rol) === ESTADO_INICIADA;
        if (altaQuedaIniciada) {
          const reservaIniciada = await asegurarSinReservaIniciadaAfiliado(
            connection,
            usuarioReservaId
          );
          const firmaPendienteIniciada = reservaIniciada
            ? null
            : await reservasFirma.buscarFirmaPendienteIniciada(connection, usuarioReservaId);
          if (reservaIniciada || firmaPendienteIniciada) {
            const error = crearErrorNegocio(
              reservaIniciada
                ? "Ya tenes una reserva de turismo iniciada. Podes verla y continuarla antes de crear otra."
                : esRolCargaAdministrativa
                  ? `${[usuarioTitular.nombre, usuarioTitular.apellido].filter(Boolean).join(" ") || "La persona afiliada"} ya tiene la reserva T-${firmaPendienteIniciada.id} esperando su firma. Esperá que la firme o dala de baja antes de cargar otra.`
                  : `Ya tenés la reserva T-${firmaPendienteIniciada.id} esperando tu firma. Firmala o, si no la querés, presioná «No la quiero» en esa reserva antes de crear otra.`,
              409,
              "RESERVA_INICIADA_EXISTENTE"
            );
            error.detalles = { reserva: reservaIniciada || firmaPendienteIniciada };
            throw error;
          }
        }

        try {
          const bloquesPorRecurso = await obtenerBloquesActivosParaRecursos(connection, {
            recursoIds: [recursoIdReserva],
            fechaInicio: fechaInicioReserva,
            fechaFin: fechaFinReserva
          });
          const bloquesActivos = bloquesPorRecurso.get(recursoIdReserva) || [];
          const bloqueExacto = bloquesActivos.find((bloque) => rangoCoincideConBloque(fechaInicioReserva, fechaFinReserva, bloque));
          const bloqueAplicable = bloqueExacto || bloquesActivos[0] || null;

          if (bloqueAplicable) {
            const ventaDirectaDesdeSorteo = bloqueAplicable.modalidad === MODALIDAD_SORTEO && bloqueAplicable.estado_recurso_bloque === "VENTA_DIRECTA";
            const modalidadBloque = ventaDirectaDesdeSorteo ? MODALIDAD_BLOQUE : bloqueAplicable.modalidad;

            if (modalidadBloque === MODALIDAD_SORTEO) {
              await connection.rollback();
              return res.status(409).json({
                message: "Las fechas seleccionadas corresponden a un sorteo. Debe realizar la inscripcion al sorteo.",
                codigo: "FECHAS_CON_SORTEO",
                sorteo_id: bloqueAplicable.sorteo_id,
                bloque_fecha_id: bloqueAplicable.bloque_fecha_id
              });
            }

            if (modalidadBloque === MODALIDAD_BLOQUE) {
              if (!bloqueExacto) {
                await connection.rollback();
                return res.status(409).json({
                  message: "El recurso pertenece a un bloque de fechas y debe reservarse completo.",
                  codigo: "BLOQUE_COMPLETO_REQUERIDO",
                  bloque_fecha: {
                    id: bloqueAplicable.bloque_fecha_id,
                    nombre: bloqueAplicable.bloque_nombre,
                    fecha_inicio: formatearFechaSQL(bloqueAplicable.fecha_inicio),
                    fecha_fin: formatearFechaSQL(bloqueAplicable.fecha_fin)
                  }
                });
              }

              modalidadReserva = MODALIDAD_BLOQUE;
              bloqueFechaIdReserva = Number(bloqueExacto.bloque_fecha_id);
              temporadaTarifaIdReserva = normalizarIdPositivo(bloqueExacto.temporada_tarifa_id);
            }
          } else if (modalidadSolicitada === MODALIDAD_BLOQUE && bloqueFechaIdSolicitado) {
            const bloque = await obtenerBloqueConRecursos(connection, bloqueFechaIdSolicitado, { forUpdate: true });
            const recursoBloque = bloque.recursos.find((recurso) => Number(recurso.recurso_id) === recursoIdReserva);
            if (!recursoBloque || !ESTADOS_RECURSO_BLOQUE_RESERVABLES.has(recursoBloque.estado) || !rangoCoincideConBloque(fechaInicioReserva, fechaFinReserva, bloque)) {
              await connection.rollback();
              return res.status(409).json("El bloque seleccionado no esta disponible para ese recurso y fechas");
            }
            modalidadReserva = MODALIDAD_BLOQUE;
            bloqueFechaIdReserva = bloque.id;
            temporadaTarifaIdReserva = normalizarIdPositivo(bloque.temporada_tarifa_id);
          }
        } catch (bloqueError) {
          if (!esErrorTemporadaAltaNoMigrada(bloqueError)) {
            await connection.rollback();
            throw bloqueError;
          }
        }

        const requiereHold = cabecera.rol === "afiliado" || Boolean(hold_token);
        const holdIdExcluirPrevalidado = requiereHold
          ? await obtenerHoldIdActivoPorToken(connection, {
              actorUsuarioId: cabecera.id,
              holdToken: hold_token,
            })
          : null;

        await bloquearYValidarDisponibilidadReserva(connection, {
          servicioId: servicioIdReserva,
          recursoId: recursoIdReserva,
          fechaInicio: fechaInicioReserva,
          fechaFin: fechaFinReserva,
          holdIdExcluir: holdIdExcluirPrevalidado,
          omitirValidacionHolds: requiereHold,
        });

        if (requiereHold) {
          holdReservaValidado = await validarHoldParaReservaEnTransaccion(connection, {
            actorUsuarioId: cabecera.id,
            titularUsuarioId: usuarioReservaId,
            servicioId: servicioIdReserva,
            recursoId: recursoIdReserva,
            bloqueFechaId: bloqueFechaIdReserva,
            modalidad: modalidadReserva,
            fechaInicio: fechaInicioReserva,
            fechaFin: fechaFinReserva,
            holdId: hold_id,
            holdToken: hold_token,
          });
          if (!esReservaCamping) {
            await asegurarSinHoldAjenoEnTransaccion(connection, {
              recursoId: recursoIdReserva,
              fechaInicio: fechaInicioReserva,
              fechaFin: fechaFinReserva,
              holdIdExcluir: holdReservaValidado.id,
            });
          }
        }

        const { usuarioFamiliarPrincipalId, departamentalId } = await obtenerUsuarioPrincipalFamilia(
          connection,
          usuarioReservaId
        );

        const usuariosAutorizados = await crearOBuscarUsuariosReserva(connection, personas, {
          usuarioFamiliarPrincipalId,
          departamentalId,
          usuarioModificadorId: cabecera.id,
          req,
          fechaIngreso: fechaInicioReserva,
        });
        const tarifaBaseCalculada = await calcularTarifaBaseReserva(connection, {
          recursoId: recursoIdReserva,
          regimenId: regimenIdReserva,
          personas: usuariosAutorizados,
          fechaInicio: fechaInicioReserva,
          fechaFin: fechaFinReserva,
          temporadaTarifaId: temporadaTarifaIdReserva,
        });
        const resultadoAdicionales = await calcularAdicionalesReserva(
          connection,
          Array.isArray(adicionales) ? adicionales : [],
          recursoIdReserva,
          regimenIdReserva,
          fechaInicioReserva,
          fechaFinReserva,
          tarifaBaseCalculada.personas,
          temporadaTarifaIdReserva
        );
        const resultadoDescuentos = await aplicarDescuentosReserva(connection, {
          cabecera,
          descuentos: descuentosSolicitados,
          servicioId: servicioIdReserva,
          usuarioTitular,
          tarifaBase: tarifaBaseCalculada,
          adicionalesTotal: resultadoAdicionales.total,
        });
        const precioBrutoCentavos = sumarCentavos(
          decimalACentavos(tarifaBaseCalculada.total),
          decimalACentavos(resultadoAdicionales.total)
        );
        const precioTotalCentavos = precioBrutoCentavos === null
          ? null
          : redondearCentavosAPesos(precioBrutoCentavos - resultadoDescuentos.total_descuento_centavos);
        if (precioTotalCentavos === null || precioTotalCentavos < 0) {
          throw crearErrorNegocio("El total calculado de la reserva no es valido", 409, "TARIFA_INVALIDA");
        }
        const personasCalculadas = tarifaBaseCalculada.personas;
        const montoAdicionales = resultadoAdicionales.total;
        const montoDescuentos = resultadoDescuentos.total_descuento;
        const adicionalesProcesados = resultadoAdicionales.items;
        const precioTotalReserva = centavosANumero(precioTotalCentavos);

        // Procesar firma si existe. Con el envío a firmar nadie firma ahora: la
        // firma llega cuando la persona la firme desde Mi AJB.
        let firmaArchivo = null;
        if (firma && !cargaFirma.esEnvio) {
          const firmaFileName = `firma_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.png`;
          await uploadBase64ToS3({
            key: firmaFileName,
            value: firma,
            defaultContentType: "image/png",
          });
          firmaArchivo = firmaFileName;
          firmaNuevaSubida = firmaFileName;
        }

        const usuariosIds = personasCalculadas;

        const [reservaResult] = await connection.query(
          `INSERT INTO reserva (
            estado_reserva_id, modalidad, sorteo_id, bloque_fecha_id, servicio_id,
            regimen_id, recurso_id, usuario_id,
            firma_archivo, precio_total, fecha_inicio, fecha_fin, observaciones, monto_adicionales,
            monto_descuentos, creado_por_usuario_id
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ESTADO_RESERVA_INICIADA_ID,
            modalidadReserva,
            bloqueFechaIdReserva,
            servicioIdReserva,
            regimenIdReserva,
            recursoIdReserva,
            usuarioReservaId,
            firmaArchivo,
            precioTotalReserva,
            fechaInicioReserva,
            fechaFinReserva,
            observaciones || null,
            montoAdicionales,
            montoDescuentos,
            cabecera.id
          ]
        );

        const reservaId = reservaResult.insertId;
        // Cómo se aceptaron las condiciones y la copia de la firma tomada con ellas.
        // Con el envío a firmar no hay aceptación todavía: se guarda al firmar.
        if (!cargaFirma.esEnvio) {
          await guardarAceptacionPolitica(connection, {
            reservaId, usuarioId: cabecera.id, politica: politicaAceptada,
            modo: cargaFirma.modo, canal: cargaFirma.canal, firmaPor: cargaFirma.firmaPor, firmaArchivo,
          });
        }
        let estadoRespuesta = ESTADO_INICIADA;
        const esAltaDepartamental = obtenerEstadoAltaTurismo(cabecera.rol) === ESTADO_VERIFICADA;
        const registrarHitoAlta = esAltaDepartamental
          ? registrarHistorialReservaEstricto
          : registrarHistorialReserva;

        await registrarHitoAlta(
          connection,
          reservaId,
          "CREATE",
          cabecera.id,
          req,
          [{ campo: "estado_reserva_id", valorAnterior: null, valorNuevo: ESTADO_RESERVA_INICIADA_ID }],
          "Reserva creada en estado Iniciada"
        );

        // Una reserva cargada por la departamental ya fue revisada por ese
        // equipo. Se conserva el paso Iniciada en el historial y se avanza en
        // la misma transaccion a Verificada. Si se envía a firmar, el pase a
        // Verificada y el aviso a administración se hacen recién al firmar.
        if (esAltaDepartamental && !cargaFirma.esEnvio) {
          const estadoVerificadaId = await obtenerEstadoReservaId(connection, ESTADO_VERIFICADA, 2);
          await connection.query(
            "UPDATE reserva SET estado_reserva_id = ?, fecha_modificacion = NOW() WHERE id = ?",
            [estadoVerificadaId, reservaId]
          );
          await registrarHistorialReservaEstricto(
            connection,
            reservaId,
            "UPDATE",
            cabecera.id,
            req,
            [{
              campo: "estado_reserva_id",
              valorAnterior: ESTADO_RESERVA_INICIADA_ID,
              valorNuevo: estadoVerificadaId,
            }],
            "Verificacion automatica por alta departamental"
          );
          await notificarAdministradoresTurismo(
            connection,
            "RESERVA_PARA_APROBAR",
            `Reserva T-${reservaId} verificada`,
            "La departamental creó y verificó la reserva. Ya está disponible para aprobación administrativa.",
            { reserva_id: reservaId, estado: ESTADO_VERIFICADA },
            cabecera.id
          );
          estadoRespuesta = ESTADO_VERIFICADA;
        }
        // Aviso a la persona con las condiciones que se le leyeron o que firmó:
        // obligatorio (llega aunque haya silenciado avisos). Con el envío a firmar,
        // el aviso es el de la firma pendiente (registrarSolicitudFirma, más abajo).
        if (esRolCargaAdministrativa && !cargaFirma.esEnvio) {
          await reservasFirma.avisarAfiliadoCargaStaff(connection, {
            reservaId,
            afiliadoId: usuarioReservaId,
            rolSolicitante: cabecera.rol,
            canal: cargaFirma.canal,
            estado: estadoRespuesta,
            politica: politicaAceptada,
            tipo: "RESERVA_CREADA_POR_TURISMO",
            titulo: `Nueva reserva de turismo T-${reservaId}`,
          });
        }
        let numeroParcelaAsignada = null;

        if (modalidadReserva === MODALIDAD_BLOQUE && bloqueFechaIdReserva) {
          await reclamarRecursoBloque(connection, {
            bloqueFechaId: bloqueFechaIdReserva,
            recursoId: recursoIdReserva,
            reservaId,
          });
        }

        if (adicionalesProcesados.length > 0) {
          await guardarAdicionalesReserva(connection, reservaId, adicionalesProcesados);
        }

        // Insertar reserva_familiar para cada persona
        const reservasFamiliaresIds = [];
        for (const persona of usuariosIds) {
          const [reservaFamiliarResult] = await connection.query(
            `INSERT INTO reserva_familiar (
              reserva_id, usuario_id, tipo_persona_id, parentesco_id, edad, precio
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              reservaId,
              persona.usuario_id,
              persona.tipo_persona_id,
              persona.parentesco_id,
              persona.edad,
              persona.tarifa_individual
            ]
          );

          reservasFamiliaresIds.push({
            reserva_familiar_id: reservaFamiliarResult.insertId,
            ...persona
          });
        }

        await insertarTarifasFamiliaresCalculadas(connection, reservasFamiliaresIds);

        // Cupón / tipo de viaje aplicados: snapshot en reserva_descuento + auditoría
        const descuentosGuardados = await guardarReservaDescuentos(connection, {
          reservaId,
          usuarioId: usuarioReservaId,
          departamentalId: normalizarIdPositivo(usuarioTitular.departamental_id),
          servicioId: servicioIdReserva,
          resultado: resultadoDescuentos,
          actorId: cabecera.id,
          req,
          esAlta: true,
          registrarHistorialReserva: (campos, observacionesHistorial) =>
            registrarHistorialReserva(connection, reservaId, "UPDATE", cabecera.id, req, campos, observacionesHistorial),
        });

        // Viaje por motivos de salud: crea el trámite de subsidio para Servicios Sociales
        let reservaSaludId = null;
        if (porSalud) {
          reservaSaludId = await crearReservaSalud(connection, {
            reservaId,
            usuarioId: usuarioReservaId,
            salud: porSalud,
            usuarioNombre: `${usuarioTitular.apellido}, ${usuarioTitular.nombre}`,
            usuarioModificadorId: cabecera.id,
          });
        }

        // Confirmar transacción
        if (esReservaCamping) {
          if (holdReservaValidado?.numeroParcela) {
            numeroParcelaAsignada = holdReservaValidado.numeroParcela;
            await validarNumeroParcelaCampingExistente(connection, {
              reservaId,
              recursoId: recursoIdReserva,
              fechaInicio: fechaInicioReserva,
              fechaFin: fechaFinReserva,
              numeroParcela: numeroParcelaAsignada,
            });
          } else {
            numeroParcelaAsignada = await asignarNumeroParcelaCamping(connection, {
              recursoId: recursoIdReserva,
              fechaInicio: fechaInicioReserva,
              fechaFin: fechaFinReserva,
              holdIdExcluir: holdReservaValidado?.id || null,
            });
          }

          await connection.query(
            "UPDATE reserva SET numero_parcela = ? WHERE id = ?",
            [numeroParcelaAsignada, reservaId]
          );
        }

        if (holdReservaValidado) {
          await consumirHoldEnTransaccion(connection, {
            holdId: holdReservaValidado.id,
            reservaId,
          });
        }

        if (requiereAprobacionTitular) {
          await registrarSolicitudTitular(connection, { reservaId, solicitanteId: usuarioReservaId,
            titularId: grupoReserva.titular.id, estadoDestino: ESTADO_INICIADA });
          estadoRespuesta = ESTADO_PENDIENTE_TITULAR;
        }
        // Enviada a firmar: con el lugar ya tomado (hold consumido, bloque reclamado),
        // pasa a «Pendiente de firma» en esta misma transacción. Al firmar queda
        // Iniciada (carga de administración) o Verificada (carga departamental).
        let solicitudFirma = null;
        if (cargaFirma.esEnvio) {
          solicitudFirma = await reservasFirma.registrarSolicitudFirma(connection, {
            reservaId,
            afiliadoId: usuarioReservaId,
            solicitante: { id: cabecera.id, rol: cabecera.rol },
            estadoAnteriorId: ESTADO_RESERVA_INICIADA_ID,
            estadoDestino: obtenerEstadoAltaTurismo(cabecera.rol),
            politica: politicaAceptada,
            venceEn: venceFirma,
            contexto: { ip: req.ip, userAgent: req.get("User-Agent") },
          });
          estadoRespuesta = solicitudFirma.estado;
        }
        await connection.commit();
        firmaNuevaSubida = null;
        emitirInvalidacionDisponibilidad(
          req,
          holdReservaValidado?.hold || {
            servicio_id: servicioIdReserva,
            recurso_id: recursoIdReserva,
            bloque_fecha_id: bloqueFechaIdReserva,
            fecha_inicio: fechaInicioReserva,
            fecha_fin: fechaFinReserva,
          },
          holdReservaValidado ? "HOLD_CONSUMIDO" : "RESERVA_CREADA"
        );

        const numeroReserva = `${reservaId}`;

        res.status(201).json({
          id: reservaId,
          numero_reserva: numeroReserva,
          numero_parcela: numeroParcelaAsignada,
          estado: estadoRespuesta,
          requiere_aprobacion_titular: requiereAprobacionTitular,
          mensaje: "Reserva creada exitosamente",
          fecha_creacion: new Date().toISOString(),
          precio_total: precioTotalReserva,
          total_tarifa: tarifaBaseCalculada.total,
          monto_adicionales: montoAdicionales,
          monto_descuentos: montoDescuentos,
          descuentos: descuentosGuardados,
          reserva_salud_id: reservaSaludId,
          // Cómo se informaron las condiciones; con el envío, hasta cuándo puede firmar
          // y en qué estado queda cuando firme.
          canal: cargaFirma.canal,
          requiere_firma_afiliado: Boolean(solicitudFirma),
          firma_vence_en: solicitudFirma ? solicitudFirma.vence_en.toISOString() : null,
          firma_estado_destino: solicitudFirma ? solicitudFirma.estado_destino : null,
        });

      } catch (transactionError) {
        if (connection) {
          await connection.rollback();
        }
        await borrarFirmaDeAltaRevertida(firmaNuevaSubida);
        throw transactionError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      if (error.codigo) {
        return res.status(error.statusCode).json({
          message: error.message,
          codigo: error.codigo,
          ...(error.detalles || {}),
        });
      }
      return res.status(error.statusCode).json(error.message);
    }
    res.status(500).json("Error al procesar la reserva");
  }
});

router.post("/convenios-hoteleros/:id/reservas", verifyToken, async (req, res) => {
  let connection;
  let firmaNuevaSubida = null;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "departamental", "afiliado"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const hotelId = normalizarIdPositivo(req.params.id);
    const {
      fecha_inicio,
      fecha_fin,
      personas,
      firma,
      observaciones,
    } = req.body;

    if (!hotelId || !fecha_inicio || !fecha_fin || !Array.isArray(personas) || personas.length === 0) {
      return res.status(400).json("Faltan campos requeridos");
    }
    const fechaInicioReserva = formatearFechaSQL(fecha_inicio);
    const fechaFinReserva = formatearFechaSQL(fecha_fin);
    if (!validarRangoReservaTemporal(fechaInicioReserva, fechaFinReserva).valido) {
      return res.status(422).json("El rango debe ser válido y no puede comenzar antes de hoy");
    }

    const porSalud = normalizarPorSalud(req.body);

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const {
      esRolCargaAdministrativa,
      usuarioReservaId,
      usuarioTitular, grupoReserva, requiereAprobacionTitular,
    } = await resolverTitularReservaAlta(connection, cabecera, req.body.usuario_id, {
      requiereCoseguro: Boolean(porSalud),
    });

    // «¿Quién firma?» si lo manda el staff (no hay pantalla del staff para convenios),
    // después del titular como en las otras altas: el 422 de CBU sale primero. La firma
    // es obligatoria acá, así que el envío a firmar no está disponible.
    const cargaFirma = reservasFirma.resolverFirmaCarga({
      rol: cabecera.rol, body: req.body, permiteEnvio: false, canalObligatorio: false,
    });
    if (!firma) {
      await connection.rollback();
      return res.status(400).json("Faltan campos requeridos");
    }

    const [hoteles] = await connection.query(
      "SELECT id, nombre, servicio_id FROM convenio_hotel WHERE id = ? AND activo = 1 LIMIT 1",
      [hotelId]
    );
    if (hoteles.length === 0) {
      await connection.rollback();
      return res.status(404).json("Convenio hotelero no disponible");
    }
    const servicioConvenio = await servicioVisibleParaActor(
      connection,
      { rol: "afiliado", departamental_id: usuarioTitular.departamental_id },
      hoteles[0].servicio_id,
      { forUpdate: true }
    );
    if (!servicioConvenio || servicioConvenio.tipo_codigo !== "CONVENIO_HOTELERO") {
      await connection.rollback();
      return res.status(404).json("Convenio hotelero no disponible");
    }
    if (porSalud) {
      await asegurarDescuentoSaludHabilitado(connection, hoteles[0].servicio_id);
    }
    const errorReglasConvenio = validarReglasCampingReserva(servicioConvenio, personas, usuarioTitular);
    if (errorReglasConvenio) {
      throw crearErrorNegocio(errorReglasConvenio, 422, "CAPACIDAD_SERVICIO_EXCEDIDA");
    }

    const politicaAceptada = await validarAceptacionPolitica(connection, {
      servicioId: hoteles[0].servicio_id,
      aceptada: req.body.politica_cancelacion_aceptada,
      politicaId: req.body.politica_cancelacion_id, version: req.body.politica_cancelacion_version,
    });
    const firmaFileName = `firma_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.png`;
    await uploadBase64ToS3({
      key: firmaFileName,
      value: firma,
      defaultContentType: "image/png",
    });
    firmaNuevaSubida = firmaFileName;

    const { usuarioFamiliarPrincipalId, departamentalId } = await obtenerUsuarioPrincipalFamilia(
      connection,
      usuarioReservaId
    );
    const usuariosIds = await crearOBuscarUsuariosReserva(connection, personas, {
      usuarioFamiliarPrincipalId,
      departamentalId,
      usuarioModificadorId: cabecera.id,
      req,
      fechaIngreso: fechaInicioReserva,
    });

    const estadoSolicitudConvenioId = await obtenerEstadoReservaId(
      connection,
      "Solicitud convenio",
      ESTADO_RESERVA_INICIADA_ID
    );

    const [reservaResult] = await connection.query(
      `
        INSERT INTO reserva (
          estado_reserva_id,
          modalidad,
          sorteo_id,
          bloque_fecha_id,
          servicio_id,
          regimen_id,
          recurso_id,
          convenio_hotel_id,
          usuario_id,
          firma_archivo,
          precio_total,
          fecha_inicio,
          fecha_fin,
          observaciones,
          monto_adicionales,
          creado_por_usuario_id
        ) VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, ?, ?, ?, 0, ?)
      `,
      [
        estadoSolicitudConvenioId,
        MODALIDAD_CONVENIO,
        hotelId,
        usuarioReservaId,
        firmaFileName,
        fechaInicioReserva,
        fechaFinReserva,
        observaciones || null,
        cabecera.id,
      ]
    );

    const reservaId = reservaResult.insertId;
    await guardarAceptacionPolitica(connection, {
      reservaId, usuarioId: cabecera.id, politica: politicaAceptada,
      modo: cargaFirma.modo, canal: cargaFirma.canal, firmaPor: cargaFirma.firmaPor, firmaArchivo: firmaFileName,
    });
    for (const persona of usuariosIds) {
      await connection.query(
        `
          INSERT INTO reserva_familiar (
            reserva_id,
            usuario_id,
            tipo_persona_id,
            parentesco_id,
            edad,
            precio
          ) VALUES (?, ?, ?, ?, ?, 0)
        `,
        [
          reservaId,
          persona.usuario_id,
          persona.tipo_persona_id || null,
          persona.parentesco_id || null,
          persona.edad ?? null,
        ]
      );
    }

    await registrarHistorialReserva(
      connection,
      reservaId,
      "CREATE",
      cabecera.id,
      req,
      null,
      `Solicitud de convenio hotelero creada para ${hoteles[0].nombre}`
    );

    if (esRolCargaAdministrativa) {
      // Con las condiciones de cancelación y obligatorio, como en las demás cargas del staff.
      await reservasFirma.avisarAfiliadoCargaStaff(connection, {
        reservaId,
        afiliadoId: usuarioReservaId,
        rolSolicitante: cabecera.rol,
        canal: cargaFirma.canal,
        estado: "Solicitud convenio",
        politica: politicaAceptada,
        tipo: "CONVENIO_CREADO_POR_TURISMO",
        titulo: `Nueva solicitud de convenio T-${reservaId}`,
        tipoAlta: "CONVENIO",
      });
    }

    // Viaje por motivos de salud: crea el trámite de subsidio para Servicios Sociales
    let reservaSaludId = null;
    if (porSalud) {
      reservaSaludId = await crearReservaSalud(connection, {
        reservaId,
        usuarioId: usuarioReservaId,
        salud: porSalud,
        usuarioNombre: `${usuarioTitular.apellido}, ${usuarioTitular.nombre}`,
        usuarioModificadorId: cabecera.id,
      });
    }

    if (requiereAprobacionTitular) {
      await registrarSolicitudTitular(connection, { reservaId, solicitanteId: usuarioReservaId,
        titularId: grupoReserva.titular.id, estadoDestino: "Solicitud convenio" });
    }
    await connection.commit();
    firmaNuevaSubida = null;

    res.status(201).json({
      id: reservaId,
      numero_reserva: `${reservaId}`,
      estado: requiereAprobacionTitular ? ESTADO_PENDIENTE_TITULAR : "Solicitud convenio",
      requiere_aprobacion_titular: requiereAprobacionTitular,
      mensaje: "Solicitud de convenio hotelero creada exitosamente",
      fecha_creacion: new Date().toISOString(),
      reserva_salud_id: reservaSaludId,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    await borrarFirmaDeAltaRevertida(firmaNuevaSubida);
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        message: error.message,
        codigo: error.codigo || null,
      });
    }
    res.status(500).json("Error al crear la solicitud de convenio hotelero");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/reserva/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (cabecera.rol === "admin" || cabecera.rol === "departamental" || cabecera.rol === "afiliado") &&
      tieneAreaTurismo(cabecera)
    ) {
      const reservaId = normalizarIdPositivo(req.params.id);
      const {
        nombre,
        observaciones,
        fecha_inicio,
        fecha_fin,
        servicio_id,
        recurso_id,
        regimen_id,
        personas,
        viaja_titular,
        firma_base64,
        adicionales
      } = req.body;
      const descuentosSolicitados = normalizarDescuentosSolicitados(req.body);

      // Validar campos requeridos
      if (!reservaId || !nombre || !fecha_inicio || !fecha_fin || !servicio_id ||
        !recurso_id || !Array.isArray(personas) || personas.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Faltan campos requeridos"
        });
      }

      const servicioIdReserva = normalizarIdPositivo(servicio_id);
      const recursoIdReserva = recursoUnico(req.body);
      const regimenIdReserva = normalizarIdPositivo(regimen_id);
      const fechaInicioReserva = formatearFechaSQL(fecha_inicio);
      const fechaFinReserva = formatearFechaSQL(fecha_fin);
      if (
        !servicioIdReserva || !recursoIdReserva ||
        !fechaInicioReserva || !fechaFinReserva ||
        diferenciaDiasCivil(fechaInicioReserva, fechaFinReserva) <= 0
      ) {
        return res.status(400).json({ success: false, message: "Los identificadores o el rango de fechas no son válidos" });
      }

      let connection;
      let archivoReservaActivo = false;
      try {
        // Iniciar transacción
        connection = await mysqlConnection.promise().getConnection();
        await connection.beginTransaction();

        // Verificar que la reserva existe
        const [reservaExistente] = await connection.query(
          `SELECT r.*, er.nombre AS estado_nombre,
                  u.departamental_id AS usuario_departamental_id,
                  u.documento AS usuario_documento,
                  u.cbu AS usuario_cbu, u.usuario_familiar_id, u.es_familiar, u.parentesco_id, u.desafiliacion_en_proceso,
                  EXISTS(SELECT 1 FROM reserva_politica_cancelacion pc WHERE pc.reserva_id = r.id) AS tiene_politica_aceptada,
                  COALESCE(r.servicio_id, (SELECT rec.servicio_id FROM recurso rec WHERE rec.id = r.recurso_id)) AS servicio_original_id,
                  EXISTS(SELECT 1 FROM reserva_aprobacion_titular a WHERE a.reserva_id = r.id) AS tiene_aprobacion_titular,
                  EXISTS(SELECT 1 FROM recepcion_reserva_recurso rr WHERE rr.reserva_id=r.id) AS varios_recursos,
                  (SELECT JSON_LENGTH(e.actual, '$.alquileres') FROM recepcion_reserva_evento e
                   WHERE e.reserva_id=r.id ORDER BY e.id DESC LIMIT 1) AS cantidad_alquileres_predio
           FROM reserva r
           LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
           INNER JOIN usuario u ON u.id = r.usuario_id
           WHERE r.id = ?
           FOR UPDATE`,
          [reservaId]
        );

        if (reservaExistente.length === 0) {
          throw crearErrorNegocio("Reserva no encontrada", 404);
        }

        const reservaActual = reservaExistente[0];
        // Autorizar antes de exponer el estado o validar el contenido editable.
        if (cabecera.rol === "afiliado" && Number(reservaActual.usuario_id) !== Number(cabecera.id)) {
          throw crearErrorNegocio("No tienes permisos para editar esta reserva", 403);
        }
        if (cabecera.rol === "departamental") {
          const [editores] = await connection.query("SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1", [cabecera.id]);
          if (
            editores.length === 0 ||
            Number(editores[0].departamental_id) !== Number(reservaActual.usuario_departamental_id)
          ) {
            throw crearErrorNegocio("No tienes permisos para editar reservas de otra departamental", 403);
          }
        }
        if (reservaActual.estado_nombre !== ESTADO_INICIADA) {
          throw crearErrorNegocio(
            "Solo se pueden editar reservas en estado Iniciada",
            409,
            "RESERVA_NO_EDITABLE_POR_ESTADO"
          );
        }
        if (Number(reservaActual.varios_recursos)) {
          throw crearErrorNegocio("Esta reserva conserva varios recursos anteriores. Separá sus recursos en reservas individuales antes de modificarla.", 409);
        }
        if (Number(reservaActual.cantidad_alquileres_predio) > 0) {
          throw crearErrorNegocio("La reserva tiene artículos alquilados por día. Editala desde la recepción del predio para conservar los días de uso.", 409);
        }
        if (Number(reservaActual.tiene_aprobacion_titular) === 1) {
          throw crearErrorNegocio(
            "La reserva conserva los datos aprobados por el titular. Para modificarlos, cancelá esta reserva y enviá una nueva solicitud.",
            409, "RESERVA_APROBACION_TITULAR_NO_EDITABLE");
        }
        if ([MODALIDAD_SORTEO, MODALIDAD_CONVENIO].includes(reservaActual.modalidad)) {
          throw crearErrorNegocio("Esta modalidad no se puede editar desde la reserva general", 409);
        }
        if (Number(reservaActual.tiene_politica_aceptada) === 1
          && normalizarIdPositivo(reservaActual.servicio_original_id) !== servicioIdReserva) {
          throw crearErrorNegocio(
            "La reserva conserva la política aceptada para su servicio. Para cambiar de servicio, cancelá esta reserva y creá una nueva.",
            409, "RESERVA_SERVICIO_POLITICA_ACEPTADA");
        }
        const configuracionServicioReserva = await servicioVisibleParaActor(
          connection,
          { rol: "afiliado", departamental_id: reservaActual.usuario_departamental_id },
          servicioIdReserva,
          { recursoId: recursoIdReserva }
        );
        if (!configuracionServicioReserva || configuracionServicioReserva.tipo_codigo === "CONVENIO_HOTELERO") {
          throw crearErrorNegocio("El recurso no está disponible", 422, "SERVICIO_NO_VISIBLE");
        }
        if (configuracionServicioReserva.modelo_tarifa !== "PRECIO_UNICO" && !regimenIdReserva) {
          throw crearErrorNegocio("El régimen es requerido para este servicio", 400, "REGIMEN_REQUERIDO");
        }
        const esReservaCamping = configuracionServicioReserva.tipo_codigo === "CUPO_NUMERADO";
        const errorReglasCamping = validarReglasCampingReserva(
          configuracionServicioReserva,
          personas,
          { id: reservaActual.usuario_id, documento: reservaActual.usuario_documento }
        );
        if (errorReglasCamping) {
          throw crearErrorNegocio(errorReglasCamping, 422, "CAPACIDAD_SERVICIO_EXCEDIDA");
        }
        const validacionTemporalEdicion = validarRangoReservaTemporal(fechaInicioReserva, fechaFinReserva, {
          rangoExistente: {
            fecha_inicio: formatearFechaSQL(reservaActual.fecha_inicio),
            fecha_fin: formatearFechaSQL(reservaActual.fecha_fin),
          },
        });
        if (!validacionTemporalEdicion.valido) {
          throw crearErrorNegocio(
            "Una reserva histórica solo puede conservar exactamente su rango de fechas existente",
            422,
            "RANGO_HISTORICO_NO_EDITABLE"
          );
        }

        const grupoEdicion = await obtenerGrupoReserva(connection, {
          id: reservaActual.usuario_id, cbu: reservaActual.usuario_cbu,
          usuario_familiar_id: reservaActual.usuario_familiar_id,
          es_familiar: reservaActual.es_familiar, parentesco_id: reservaActual.parentesco_id,
        }, { forUpdate: true });
        exigirAfiliacionVigente(reservaActual, grupoEdicion.titular);
        exigirCbu(grupoEdicion);

        const numeroParcelaAnteriorRaw = reservaActual.numero_parcela;
        let numeroParcelaReserva = numeroParcelaAnteriorRaw !== null && numeroParcelaAnteriorRaw !== undefined
          ? Number(numeroParcelaAnteriorRaw)
          : null;

        // Procesar firma si existe. Sólo la persona dueña de la reserva puede volver a
        // firmar al editarla: la edición del staff no pide firma y, si un front viejo
        // la manda igual, se ignora para no pisar la firma de la persona afiliada.
        let firmaArchivo = null;
        const firmaDelDuenio = cabecera.rol === "afiliado" && Number(reservaActual.usuario_id) === Number(cabecera.id);
        if (firma_base64 && firmaDelDuenio) {
          const firmaFileName = `firma_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.png`;
          await uploadBase64ToS3({
            key: firmaFileName,
            value: firma_base64,
            defaultContentType: "image/png",
          });
          firmaArchivo = firmaFileName;
        }

        let temporadaTarifaIdReserva = null;
        if (reservaActual.modalidad === MODALIDAD_BLOQUE) {
          const bloque = await obtenerBloqueConRecursos(connection, reservaActual.bloque_fecha_id, { forUpdate: true });
          const recursoBloque = bloque.recursos.find((recurso) => Number(recurso.recurso_id) === recursoIdReserva);
          if (
            !recursoBloque || Number(recursoBloque.reserva_id) !== reservaId ||
            !rangoCoincideConBloque(fechaInicioReserva, fechaFinReserva, bloque)
          ) {
            throw crearErrorNegocio("Una reserva de bloque debe conservar su bloque, recurso y rango completos", 409);
          }
          temporadaTarifaIdReserva = normalizarIdPositivo(bloque.temporada_tarifa_id);
        } else {
          const bloquesPorRecurso = await obtenerBloquesActivosParaRecursos(connection, {
            recursoIds: [recursoIdReserva],
            fechaInicio: fechaInicioReserva,
            fechaFin: fechaFinReserva,
          });
          if ((bloquesPorRecurso.get(recursoIdReserva) || []).length > 0) {
            throw crearErrorNegocio("El nuevo rango corresponde a un bloque y no puede editarse como fecha libre", 409);
          }
        }

        await bloquearYValidarDisponibilidadReserva(connection, {
          servicioId: servicioIdReserva,
          recursoId: recursoIdReserva,
          fechaInicio: fechaInicioReserva,
          fechaFin: fechaFinReserva,
          reservaIdExcluir: reservaId,
        });

        const { usuarioFamiliarPrincipalId, departamentalId } = await obtenerUsuarioPrincipalFamilia(
          connection,
          reservaActual.usuario_id
        );
        const usuariosAutorizados = await crearOBuscarUsuariosReserva(connection, personas, {
          usuarioFamiliarPrincipalId,
          departamentalId,
          usuarioModificadorId: cabecera.id,
          req,
          fechaIngreso: fechaInicioReserva,
        });
        const tarifaBaseCalculada = await calcularTarifaBaseReserva(connection, {
          recursoId: recursoIdReserva,
          regimenId: regimenIdReserva,
          personas: usuariosAutorizados,
          fechaInicio: fechaInicioReserva,
          fechaFin: fechaFinReserva,
          temporadaTarifaId: temporadaTarifaIdReserva,
        });
        const resultadoAdicionales = await calcularAdicionalesReserva(
          connection,
          Array.isArray(adicionales) ? adicionales : [],
          recursoIdReserva,
          regimenIdReserva,
          fechaInicioReserva,
          fechaFinReserva,
          tarifaBaseCalculada.personas,
          temporadaTarifaIdReserva
        );
        const resultadoDescuentos = await aplicarDescuentosReserva(connection, {
          cabecera,
          descuentos: descuentosSolicitados,
          servicioId: servicioIdReserva,
          usuarioTitular: {
            id: reservaActual.usuario_id,
            departamental_id: reservaActual.usuario_departamental_id,
          },
          tarifaBase: tarifaBaseCalculada,
          adicionalesTotal: resultadoAdicionales.total,
          reservaId,
        });
        const precioBrutoCentavos = sumarCentavos(
          decimalACentavos(tarifaBaseCalculada.total),
          decimalACentavos(resultadoAdicionales.total)
        );
        const precioTotalCentavos = precioBrutoCentavos === null
          ? null
          : redondearCentavosAPesos(precioBrutoCentavos - resultadoDescuentos.total_descuento_centavos);
        if (precioTotalCentavos === null || precioTotalCentavos < 0) {
          throw crearErrorNegocio("El total calculado de la reserva no es valido", 409, "TARIFA_INVALIDA");
        }
        const usuariosIds = tarifaBaseCalculada.personas;
        const montoAdicionales = resultadoAdicionales.total;
        const montoDescuentos = resultadoDescuentos.total_descuento;
        const adicionalesProcesados = resultadoAdicionales.items;
        const precioTotalReserva = centavosANumero(precioTotalCentavos);

        // Detectar cambios en la reserva
        const datosAnteriores = reservaExistente[0];
        const cambiosReserva = [];

        if (Number(datosAnteriores.regimen_id) !== regimenIdReserva) {
            cambiosReserva.push({ campo: 'regimen_id', valorAnterior: datosAnteriores.regimen_id, valorNuevo: regimenIdReserva });
        }
        if (Number(datosAnteriores.servicio_id) !== servicioIdReserva) {
            cambiosReserva.push({ campo: 'servicio_id', valorAnterior: datosAnteriores.servicio_id, valorNuevo: servicioIdReserva });
        }
        if (Number(datosAnteriores.recurso_id) !== recursoIdReserva) {
            cambiosReserva.push({ campo: 'recurso_id', valorAnterior: datosAnteriores.recurso_id, valorNuevo: recursoIdReserva });
        }
        if (formatearFechaSQL(datosAnteriores.fecha_inicio) !== fechaInicioReserva) {
            cambiosReserva.push({ campo: 'fecha_inicio', valorAnterior: formatearFechaSQL(datosAnteriores.fecha_inicio), valorNuevo: fechaInicioReserva });
        }
        if (formatearFechaSQL(datosAnteriores.fecha_fin) !== fechaFinReserva) {
            cambiosReserva.push({ campo: 'fecha_fin', valorAnterior: formatearFechaSQL(datosAnteriores.fecha_fin), valorNuevo: fechaFinReserva });
        }
        if (Number(datosAnteriores.precio_total) !== Number(precioTotalReserva)) {
            cambiosReserva.push({ campo: 'precio_total', valorAnterior: datosAnteriores.precio_total, valorNuevo: precioTotalReserva });
        }
        
        const obsAnt = datosAnteriores.observaciones || '';
        const obsNew = observaciones || '';
        if (obsAnt !== obsNew) {
            cambiosReserva.push({ campo: 'observaciones', valorAnterior: obsAnt, valorNuevo: obsNew });
        }
        
        if (Number(datosAnteriores.monto_adicionales) !== Number(montoAdicionales)) {
            cambiosReserva.push({ campo: 'monto_adicionales', valorAnterior: datosAnteriores.monto_adicionales, valorNuevo: montoAdicionales });
        }
        if (Number(datosAnteriores.monto_descuentos || 0) !== Number(montoDescuentos)) {
            cambiosReserva.push({ campo: 'monto_descuentos', valorAnterior: datosAnteriores.monto_descuentos || 0, valorNuevo: montoDescuentos });
        }
        if (firmaArchivo) {
             cambiosReserva.push({ campo: 'firma_archivo', valorAnterior: datosAnteriores.firma_archivo, valorNuevo: firmaArchivo });
        }

        await archivarVersionReservaAntesDeReemplazo(
          connection,
          reservaId,
          { id: cabecera.id, rol: cabecera.rol },
          "EDICION"
        );
        archivoReservaActivo = true;

        if (cambiosReserva.length > 0) {
            await registrarHistorialReserva(connection, reservaId, 'UPDATE', cabecera.id, req, cambiosReserva, 'Modificación de reserva');
        }

        // Actualizar reserva principal
        const updateReservaQuery = `
          UPDATE reserva SET 
            servicio_id = ?,
            regimen_id = ?, 
            recurso_id = ?, 
            ${firmaArchivo ? 'firma_archivo = ?,' : ''} 
            precio_total = ?, 
            fecha_inicio = ?, 
            fecha_fin = ?, 
            observaciones = ?,
            monto_adicionales = ?,
            monto_descuentos = ?
          WHERE id = ?
        `;

        const updateReservaParams = [
          servicioIdReserva,
          regimenIdReserva,
          recursoIdReserva,
          ...(firmaArchivo ? [firmaArchivo] : []),
          precioTotalReserva,
          fechaInicioReserva,
          fechaFinReserva,
          observaciones || null,
          montoAdicionales,
          montoDescuentos,
          reservaId
        ];

        await connection.query(updateReservaQuery, updateReservaParams);

        // Eliminar registros existentes de reserva_familiar y reserva_familiar_tarifa
        await connection.query(
          "DELETE rft FROM reserva_familiar_tarifa rft INNER JOIN reserva_familiar rf ON rft.reserva_familiar_id = rf.id WHERE rf.reserva_id = ?",
          [reservaId]
        );

        await connection.query(
          "DELETE FROM reserva_familiar WHERE reserva_id = ?",
          [reservaId]
        );

        await connection.query(
          "DELETE FROM reserva_adicional WHERE reserva_id = ?",
          [reservaId]
        );


        // Insertar nuevos registros de reserva_familiar
        const reservasFamiliaresIds = [];
        for (const persona of usuariosIds) {
          const [reservaFamiliarResult] = await connection.query(
            `INSERT INTO reserva_familiar (
              reserva_id, usuario_id, tipo_persona_id, parentesco_id, edad, precio
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              reservaId,
              persona.usuario_id,
              persona.tipo_persona_id,
              persona.parentesco_id,
              persona.edad,
              persona.tarifa_individual
            ]
          );

          reservasFamiliaresIds.push({
            reserva_familiar_id: reservaFamiliarResult.insertId,
            ...persona
          });
        }

        await insertarTarifasFamiliaresCalculadas(connection, reservasFamiliaresIds);

        if (adicionalesProcesados.length > 0) {
          await guardarAdicionalesReserva(connection, reservaId, adicionalesProcesados);
        }

        // Sincroniza cupón / tipo de viaje con el nuevo total (conserva comprobantes)
        const descuentosGuardados = await guardarReservaDescuentos(connection, {
          reservaId,
          usuarioId: reservaActual.usuario_id,
          departamentalId: normalizarIdPositivo(reservaActual.usuario_departamental_id),
          servicioId: servicioIdReserva,
          resultado: resultadoDescuentos,
          actorId: cabecera.id,
          req,
          eliminarArchivo: deleteFileFromS3,
          registrarHistorialReserva: (campos, observacionesHistorial) =>
            registrarHistorialReserva(connection, reservaId, "UPDATE", cabecera.id, req, campos, observacionesHistorial),
        });

        // Confirmar transacción
        if (esReservaCamping) {
          if (Number.isInteger(numeroParcelaReserva) && numeroParcelaReserva > 0) {
            await validarNumeroParcelaCampingExistente(connection, {
              reservaId,
              recursoId: recursoIdReserva,
              fechaInicio: fechaInicioReserva,
              fechaFin: fechaFinReserva,
              numeroParcela: numeroParcelaReserva
            });
          } else {
            numeroParcelaReserva = await asignarNumeroParcelaCamping(connection, {
              recursoId: recursoIdReserva,
              fechaInicio: fechaInicioReserva,
              fechaFin: fechaFinReserva,
              reservaIdExcluir: reservaId
            });

            await connection.query(
              "UPDATE reserva SET numero_parcela = ? WHERE id = ?",
              [numeroParcelaReserva, reservaId]
            );
          }
        } else if (numeroParcelaReserva !== null) {
          numeroParcelaReserva = null;
          await connection.query("UPDATE reserva SET numero_parcela = NULL WHERE id = ?", [reservaId]);
        }

        await cerrarGuardiaArchivoReserva(connection, reservaId);
        archivoReservaActivo = false;
        await connection.commit();

        const numeroReserva = `RES-${reservaId.toString().padStart(6, '0')}`;

        res.status(200).json({
          success: true,
          message: "Reserva actualizada correctamente",
          numero_reserva: numeroReserva,
          numero_parcela: numeroParcelaReserva,
          id: parseInt(reservaId),
          precio_total: precioTotalReserva,
          total_tarifa: tarifaBaseCalculada.total,
          monto_adicionales: montoAdicionales,
          monto_descuentos: montoDescuentos,
          descuentos: descuentosGuardados
        });

      } catch (transactionError) {
        if (connection) {
          await connection.rollback();
          if (archivoReservaActivo) {
            try {
              await limpiarTokenGuardiaArchivoReserva(connection);
            } catch (_) {
              // La guardia de tabla y el archivo ya fueron revertidos con la transacción.
            }
          }
        }
        throw transactionError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json({
        success: false,
        message: "No autorizado"
      });
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        codigo: error.codigo || null
      });
    }
    res.status(500).json({
      success: false,
      message: "Error al actualizar la reserva"
    });
  }
});

router.get("/reserva/:id/edicion", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (cabecera.rol === "admin" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental") &&
      tieneAreaTurismo(cabecera)
    ) {
      const reservaId = normalizarIdPositivo(req.params.id);

      if (!reservaId) {
        return res.status(400).json("ID de reserva requerido");
      }

      let connection;
      try {
        connection = await mysqlConnection.promise().getConnection();

        // Obtener información básica de la reserva
        const [reservaInfo] = await connection.query(`
          SELECT 
            r.id,
            r.usuario_id,
            r.numero_parcela,
            r.precio_total as total_tarifa,
            r.monto_adicionales,
            r.monto_descuentos,
            r.fecha_inicio,
            r.fecha_fin,
            r.observaciones,
            r.fecha_creacion,
            -- Las 72 horas corren desde la aprobación del titular o la firma de la persona afiliada, si las hubo.
            DATE_ADD(${reservasFirma.sqlInicioPlazoVerificacion("r")}, INTERVAL ${PLAZO_RESPUESTA_HORAS} HOUR) AS fecha_vencimiento_respuesta,
            COALESCE(r.modalidad, 'FECHA_LIBRE') as modalidad,
            r.sorteo_id,
            r.bloque_fecha_id,
            r.convenio_hotel_id,
            er.nombre as estado,
            s.id as servicio_id,
            s.nombre as servicio_nombre,
            ts.codigo as servicio_tipo_codigo,
            s.etiqueta_identificador,
            s.max_personas_reserva,
            s.modelo_tarifa,
            s.unidad_cobro,
            s.permite_acompanantes,
            (SELECT rp.id FROM recurso rp
              WHERE rp.servicio_id = s.id AND rp.activo = 1 AND rp.es_recurso_principal = 1
              ORDER BY rp.orden, rp.id LIMIT 1) as recurso_principal_id,
            s.direccion as servicio_direccion,
            s.tarifario_pdf_url as servicio_tarifario_pdf_url,
            s.formulario_adhesion_url,
            s.lugar,
            rec.id as recurso_id,
            rec.nombre as recurso_nombre,
            ch.nombre as convenio_nombre,
            ch.ciudad as convenio_ciudad,
            ch.provincia as convenio_provincia,
            ch.coordenadas_maps as convenio_coordenadas_maps,
            ch.latitud as convenio_latitud,
            ch.longitud as convenio_longitud,
            ch.descripcion as convenio_descripcion,
            ch.tarifario_pdf_archivo as convenio_tarifario_pdf_archivo,
            ur.departamental_id as usuario_departamental_id,
            bf.nombre as bloque_nombre,
            sorteo.nombre as sorteo_nombre,
            reg.id as regimen_id,
            reg.nombre as regimen_nombre
          FROM reserva r
          LEFT JOIN usuario ur ON ur.id = r.usuario_id
          LEFT JOIN estado_reserva er ON r.estado_reserva_id = er.id
          LEFT JOIN recurso rec ON r.recurso_id = rec.id
          LEFT JOIN servicio s ON s.id = COALESCE(r.servicio_id, rec.servicio_id)
          LEFT JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
          LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
          LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
          LEFT JOIN sorteo ON sorteo.id = r.sorteo_id
          LEFT JOIN regimen reg ON r.regimen_id = reg.id
          WHERE r.id = ?
        `, [reservaId]);

        if (reservaInfo.length === 0) {
          return res.status(404).json("Reserva no encontrada");
        }

        const reserva = reservaInfo[0];

        // Si el rol es afiliado, verificar que la reserva le pertenezca
        if (cabecera.rol === "afiliado") {
          if (Number(reserva.usuario_id) !== Number(cabecera.id)) {
            return res.status(403).json("No tienes permisos para editar esta reserva");
          }
        }
        if (
          cabecera.rol === "departamental" &&
          !(await puedeAccederUsuarioRelacionado(connection, cabecera, reserva.usuario_id))
        ) {
          return res.status(403).json("No tienes permisos para editar esta reserva");
        }

        // Obtener las personas de la reserva con información completa para edición
        const [personas] = await connection.query(`
          SELECT 
            u.id,
            u.nombre,
            u.apellido,
            u.documento as dni,
            u.fecha_nacimiento,
            u.telefono,
            u.email,
            rf.id as reserva_familiar_id,
            rf.edad,
            rf.precio as tarifa_individual,
            rf.tipo_persona_id,
            rf.parentesco_id,
            tp.nombre as tipo_persona_nombre,
            p.nombre as parentesco_nombre,
            (
              SELECT t.usa_porcentaje 
              FROM reserva_familiar_tarifa rft 
              JOIN tarifa t ON rft.tarifa_id = t.id 
              WHERE rft.reserva_familiar_id = rf.id 
              ORDER BY t.usa_porcentaje DESC 
              LIMIT 1
            ) as usa_porcentaje,
            (
              SELECT t.porcentaje_descuento 
              FROM reserva_familiar_tarifa rft 
              JOIN tarifa t ON rft.tarifa_id = t.id 
              WHERE rft.reserva_familiar_id = rf.id 
              ORDER BY t.usa_porcentaje DESC 
              LIMIT 1
            ) as porcentaje_descuento
          FROM reserva_familiar rf
          INNER JOIN usuario u ON rf.usuario_id = u.id
          INNER JOIN tipo_persona tp ON rf.tipo_persona_id = tp.id
          INNER JOIN parentesco p ON rf.parentesco_id = p.id
          WHERE rf.reserva_id = ?
          ORDER BY p.id ASC
        `, [reservaId]);

        // Verificar si viaja el titular y formatear personas
        let viaja_titular = false;
        const personasFormateadas = personas.map(persona => {
          const es_titular = persona.parentesco_id === 1;
          if (es_titular) {
            viaja_titular = true;
          }

          return {
            id: persona.id,
            nombre: persona.nombre,
            apellido: persona.apellido,
            dni: persona.dni,
            fecha_nacimiento: persona.fecha_nacimiento,
            telefono: persona.telefono,
            email: persona.email,
            tipo_persona_id: persona.tipo_persona_id,
            parentesco_id: persona.parentesco_id,
            regimen_id: reserva.regimen_id, // Todas las personas tienen el mismo régimen
            edad: persona.edad,
            es_titular: es_titular,
            usa_porcentaje: persona.usa_porcentaje === 1 || persona.usa_porcentaje === true,
            porcentaje_descuento: persona.porcentaje_descuento
          };
        });

        // Generar número de reserva
        const numeroReserva = `RES-${reserva.id.toString().padStart(6, '0')}`;

        // Construir respuesta para edición
        const respuesta = {
          id: reserva.id,
          // Titular: lo usa el staff para consultar descuentos en nombre del afiliado
          usuario_id: Number(reserva.usuario_id),
          numero_reserva: numeroReserva,
          numero_parcela: reserva.numero_parcela !== null && reserva.numero_parcela !== undefined
            ? Number(reserva.numero_parcela)
            : null,
          nombre: reserva.observaciones || `Reserva ${numeroReserva}`,
          fecha_inicio: reserva.fecha_inicio,
          fecha_fin: reserva.fecha_fin,
          modalidad: reserva.modalidad || MODALIDAD_FECHA_LIBRE,
          sorteo_id: reserva.sorteo_id,
          sorteo_nombre: reserva.sorteo_nombre,
          bloque_fecha_id: reserva.bloque_fecha_id,
          bloque_nombre: reserva.bloque_nombre,
          observaciones: reserva.observaciones,
          servicio: {
            id: reserva.servicio_id,
            nombre: reserva.servicio_nombre,
            tipo_codigo: reserva.servicio_tipo_codigo || null,
            etiqueta_identificador: reserva.etiqueta_identificador || null,
            recurso_principal_id: reserva.recurso_principal_id ? Number(reserva.recurso_principal_id) : null,
            max_personas_reserva: reserva.max_personas_reserva == null ? null : Number(reserva.max_personas_reserva),
            modelo_tarifa: reserva.modelo_tarifa || "TEMPORADAS",
            unidad_cobro: reserva.unidad_cobro || "POR_PERSONA_NOCHE",
            permite_acompanantes: Number(reserva.permite_acompanantes) === 1,
            captura_personas: Number(reserva.permite_acompanantes) === 1 ? "GRUPO" : "SOLO_TITULAR",
            direccion: reserva.servicio_direccion || null,
            tarifario_pdf_url: reserva.servicio_tarifario_pdf_url || null,
            formulario_adhesion_url: reserva.formulario_adhesion_url || null,
          },
          recurso: {
            id: reserva.recurso_id,
            nombre: reserva.recurso_nombre || "Pendiente de adjudicación",
            location: reserva.lugar
          },
          regimen: {
            id: reserva.regimen_id,
            nombre: reserva.regimen_nombre
          },
          lugar: reserva.lugar,
          personas: personasFormateadas,
          viaja_titular: viaja_titular
        };

        const adicionalesReserva = await obtenerAdicionalesReserva(connection, reservaId);
        const adicionalesFormateados = adicionalesReserva.map(adicional => ({
          id: adicional.id,
          adicional_id: adicional.adicional_id,
          nombre: adicional.nombre,
          cantidad: adicional.cantidad,
          dias: adicional.dias,
          subtotal: Number(adicional.subtotal),
          fechas: adicional.fechas.map(fecha => ({
            fecha: fecha.fecha,
            cantidad: fecha.cantidad,
            precio_unitario: Number(fecha.precio_unitario),
            subtotal: Number(fecha.subtotal),
            tarifa_adicional_id: fecha.tarifa_adicional_id,
            porcentaje_descuento: fecha.porcentaje_descuento,
            tarifa_id: fecha.tarifa_id
          }))
        }));

        respuesta.adicionales = adicionalesFormateados;
        respuesta.monto_adicionales = reserva.monto_adicionales || 0;
        respuesta.monto_descuentos = Number(reserva.monto_descuentos || 0);
        respuesta.descuentos = await obtenerDescuentosReserva(connection, reservaId, {
          firmarArchivo: getSignedFileUrlFromS3,
        });

        res.status(200).json(respuesta);

      } catch (queryError) {
        throw queryError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener la información de la reserva para edición");
  }
});

router.get("/reserva/:id/resumen", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (
        cabecera.rol === "admin" ||
        cabecera.rol === "admin-central" ||
        cabecera.rol === "afiliado" ||
        cabecera.rol === "departamental"
      ) && tieneAreaTurismo(cabecera)
    ) {
      const reservaId = normalizarIdPositivo(req.params.id);

      if (!reservaId) {
        return res.status(400).json("ID de reserva requerido");
      }

      let connection;
      try {
        connection = await mysqlConnection.promise().getConnection();

        // Obtener información básica de la reserva
        const [reservaInfo] = await connection.query(`
          SELECT 
            r.id,
            r.numero_parcela,
            r.precio_total as total_tarifa,
            r.monto_adicionales,
            r.monto_descuentos,
            r.fecha_inicio,
            r.fecha_fin,
            r.observaciones,
            r.fecha_creacion,
            -- Las 72 horas corren desde la aprobación del titular o la firma de la persona afiliada, si las hubo.
            DATE_ADD(${reservasFirma.sqlInicioPlazoVerificacion("r")}, INTERVAL ${PLAZO_RESPUESTA_HORAS} HOUR) AS fecha_vencimiento_respuesta,
            r.firma_archivo,
            r.usuario_id,
            EXISTS(SELECT 1 FROM reserva_aprobacion_titular at WHERE at.reserva_id = r.id) AS tiene_aprobacion_titular,
            r.es_por_salud,
            COALESCE(r.modalidad, 'FECHA_LIBRE') as modalidad,
            r.sorteo_id,
            r.bloque_fecha_id,
            r.convenio_hotel_id,
            er.nombre as estado,
            s.id as servicio_id,
            s.nombre as servicio_nombre,
            ts.codigo as servicio_tipo_codigo,
            s.etiqueta_identificador,
            s.max_personas_reserva,
            s.modelo_tarifa,
            s.unidad_cobro,
            s.permite_acompanantes,
            (SELECT rp.id FROM recurso rp
              WHERE rp.servicio_id = s.id AND rp.activo = 1 AND rp.es_recurso_principal = 1
              ORDER BY rp.orden, rp.id LIMIT 1) as recurso_principal_id,
            s.direccion as servicio_direccion,
            s.tarifario_pdf_url as servicio_tarifario_pdf_url,
            s.formulario_adhesion_url,
            s.lugar,
            rec.id as recurso_id,
            rec.nombre as recurso_nombre,
            ch.nombre as convenio_nombre,
            ch.ciudad as convenio_ciudad,
            ch.provincia as convenio_provincia,
            ch.coordenadas_maps as convenio_coordenadas_maps,
            ch.latitud as convenio_latitud,
            ch.longitud as convenio_longitud,
            ch.descripcion as convenio_descripcion,
            ch.tarifario_pdf_archivo as convenio_tarifario_pdf_archivo,
            ur.departamental_id as usuario_departamental_id,
            bf.nombre as bloque_nombre,
            sorteo.nombre as sorteo_nombre,
            reg.id as regimen_id,
            reg.nombre as regimen_nombre
          FROM reserva r
          LEFT JOIN usuario ur ON ur.id = r.usuario_id
          LEFT JOIN estado_reserva er ON r.estado_reserva_id = er.id
          LEFT JOIN recurso rec ON r.recurso_id = rec.id
          LEFT JOIN servicio s ON s.id = COALESCE(r.servicio_id, rec.servicio_id)
          LEFT JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
          LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
          LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
          LEFT JOIN sorteo ON sorteo.id = r.sorteo_id
          LEFT JOIN regimen reg ON r.regimen_id = reg.id
          WHERE r.id = ?
        `, [reservaId]);

        if (reservaInfo.length === 0) {
          return res.status(404).json("Reserva no encontrada");
        }

        const reserva = reservaInfo[0];

        const [aprobacionesTitular] = cabecera.rol === "afiliado" && Number(reserva.usuario_id) !== Number(cabecera.id)
          ? await connection.query(
            "SELECT decision FROM reserva_aprobacion_titular WHERE reserva_id = ? AND titular_usuario_id = ?",
            [reservaId, cabecera.id]) : [[]];
        const esTitularAutorizado = aprobacionesTitular.length > 0;
        // Propietario y titular asociado pueden revisar el detalle completo.
        if (cabecera.rol === "afiliado") {
          if (Number(reserva.usuario_id) !== Number(cabecera.id) && !esTitularAutorizado) {
            return res.status(403).json("No tienes permisos para ver esta reserva");
          }
        }

        if (
          cabecera.rol === "departamental" &&
          !(await puedeAccederUsuarioRelacionado(connection, cabecera, reserva.usuario_id))
        ) {
          return res.status(403).json("No tienes permisos para ver esta reserva");
        }

        // Obtener las personas de la reserva
        const [personas] = await connection.query(`
          SELECT 
            u.id,
            u.nombre,
            u.apellido,
            u.documento as dni,
            u.fecha_nacimiento,
            u.telefono,
            rf.id as reserva_familiar_id,
            rf.edad,
            rf.precio as tarifa_individual,
            tp.id as tipo_persona_id,
            tp.nombre as tipo_persona_nombre,
            p.id as parentesco_id,
            p.nombre as parentesco_nombre,
            (
              SELECT t.usa_porcentaje 
              FROM reserva_familiar_tarifa rft 
              JOIN tarifa t ON rft.tarifa_id = t.id 
              WHERE rft.reserva_familiar_id = rf.id 
              ORDER BY t.usa_porcentaje DESC 
              LIMIT 1
            ) as usa_porcentaje,
            (
              SELECT t.porcentaje_descuento 
              FROM reserva_familiar_tarifa rft 
              JOIN tarifa t ON rft.tarifa_id = t.id 
              WHERE rft.reserva_familiar_id = rf.id 
              ORDER BY t.usa_porcentaje DESC 
              LIMIT 1
            ) as porcentaje_descuento
          FROM reserva_familiar rf
          INNER JOIN usuario u ON rf.usuario_id = u.id
          INNER JOIN tipo_persona tp ON rf.tipo_persona_id = tp.id
          INNER JOIN parentesco p ON rf.parentesco_id = p.id
          WHERE rf.reserva_id = ?
          ORDER BY p.id ASC
        `, [reservaId]);

        // Contar tipos de personas
        let adultos = 0;
        let ninos = 0;
        let bebes = 0;
        let viaja_titular = false;

        personas.forEach(persona => {
          if (persona.edad >= 18) {
            adultos++;
          } else if (persona.edad >= 2) {
            ninos++;
          } else {
            bebes++;
          }

          // Verificar si viaja el titular (parentesco_id = 1 generalmente indica titular)
          if (persona.parentesco_id === 1) {
            viaja_titular = true;
          }
        });

        // Formatear personas para la respuesta
        const personasFormateadas = personas.map(persona => ({
          id: persona.id,
          tipo_persona: {
            id: persona.tipo_persona_id,
            nombre: persona.tipo_persona_nombre
          },
          parentesco: {
            id: persona.parentesco_id,
            nombre: persona.parentesco_nombre
          },
          nombre: persona.nombre,
          apellido: persona.apellido,
          dni: persona.dni,
          fecha_nacimiento: persona.fecha_nacimiento,
          telefono: persona.telefono,
          edad: persona.edad,
          reserva_familiar_id: persona.reserva_familiar_id,
          tarifa_individual: persona.tarifa_individual,
          usa_porcentaje: persona.usa_porcentaje === 1 || persona.usa_porcentaje === true,
          porcentaje_descuento: persona.porcentaje_descuento
        }));

        const adicionalesReserva = await obtenerAdicionalesReserva(connection, reservaId);
        const adicionalesFormateados = adicionalesReserva.map(adicional => ({
          id: adicional.id,
          adicional_id: adicional.adicional_id,
          nombre: adicional.nombre,
          cantidad: adicional.cantidad,
          dias: adicional.dias,
          subtotal: Number(adicional.subtotal),
          fechas: adicional.fechas.map(fecha => ({
            fecha: fecha.fecha,
            cantidad: fecha.cantidad,
            precio_unitario: Number(fecha.precio_unitario),
            subtotal: Number(fecha.subtotal),
            tarifa_adicional_id: fecha.tarifa_adicional_id,
            porcentaje_descuento: fecha.porcentaje_descuento,
            tarifa_id: fecha.tarifa_id
          }))
        }));

        // Los datos médicos pertenecen al módulo Coseguro. Poder consultar la
        // reserva turística no habilita por sí solo a leerlos ni a firmar sus
        // certificados.
        const puedeVerSalud = puedeVerDatosSaludReserva(cabecera);
        let salud = null;
        if (puedeVerSalud && Number(reserva.es_por_salud) === 1) {
          const [saludRows] = await connection.query(
            `SELECT rs.id, rs.motivo, rs.centro_medico, rs.estado, rs.precio_cubierto, rs.observacion_resolucion,
                    rs.fecha_aprobacion_departamental, rs.fecha_resolucion, rs.fecha_creacion
             FROM reserva_salud rs WHERE rs.reserva_id = ?`,
            [reservaId]
          );
          if (saludRows.length > 0) {
            const [archivosSalud] = await connection.query(
              "SELECT id, archivo, nombre_original, mime, tamanio, fecha_creacion FROM reserva_salud_archivo WHERE reserva_salud_id = ? ORDER BY id",
              [saludRows[0].id]
            );
            const archivosFirmados = [];
            for (const archivo of archivosSalud) {
              let url = null;
              try {
                url = await getSignedFileUrlFromS3(archivo.archivo);
              } catch (error) {
                url = null;
              }
              archivosFirmados.push({ ...archivo, url });
            }
            salud = { ...saludRows[0], archivos: archivosFirmados };
          }
        }

        // Cupón / tipo de viaje aplicados a la reserva, con sus comprobantes
        const descuentos = await obtenerDescuentosReserva(connection, reservaId, {
          firmarArchivo: getSignedFileUrlFromS3,
        });

        // Hilo de mensajes de la reserva (chat afiliado ↔ departamental/admin)
        const [observacionesHilo] = await connection.query(
          `SELECT o.id, o.usuario_id, o.usuario_rol, o.mensaje, o.estado_reserva_id, o.fecha_creacion,
                  u.nombre AS usuario_nombre, u.apellido AS usuario_apellido, er.nombre AS estado_nombre
           FROM reserva_observacion o
           LEFT JOIN usuario u ON u.id = o.usuario_id
           LEFT JOIN estado_reserva er ON er.id = o.estado_reserva_id
           WHERE o.reserva_id = ?
           ORDER BY o.fecha_creacion ASC, o.id ASC`,
          [reservaId]
        );

        // Generar número de reserva
        const numeroReserva = `${reserva.id}`;

        // Generar URL de firma si existe
        let firmaUrl = null;
        if (reserva.firma_archivo) {
          try {
            firmaUrl = await getSignedFileUrlFromS3(reserva.firma_archivo);
          } catch (error) {
            console.error("Error generando URL firmada para firma de reserva:", error);
            firmaUrl = null;
          }
        }

        let convenioHotel = null;
        let convenioPropuesta = null;
        if (reserva.modalidad === MODALIDAD_CONVENIO && reserva.convenio_hotel_id) {
          const imagenesPorHotel = await obtenerImagenesConvenioPorHotel(
            connection,
            [reserva.convenio_hotel_id],
            { incluirImagenesServicio: true }
          );
          convenioHotel = await firmarConvenioHotel(
            {
              id: reserva.convenio_hotel_id,
              servicio_id: reserva.servicio_id,
              nombre: reserva.convenio_nombre,
              ciudad: reserva.convenio_ciudad,
              provincia: reserva.convenio_provincia,
              coordenadas_maps: reserva.convenio_coordenadas_maps,
              latitud: reserva.convenio_latitud,
              longitud: reserva.convenio_longitud,
              descripcion: reserva.convenio_descripcion,
              direccion: reserva.servicio_direccion,
              servicio_tarifario_pdf_url: reserva.servicio_tarifario_pdf_url,
              formulario_adhesion_url: reserva.formulario_adhesion_url,
              tarifario_pdf_archivo: reserva.convenio_tarifario_pdf_archivo,
              activo: 1,
            },
            imagenesPorHotel.get(Number(reserva.convenio_hotel_id)) || []
          );

          const columnaUsuarioDepartamentalPropuesta = await obtenerColumnaUsuarioDepartamentalPropuesta(connection);
          const selectUsuarioDepartamentalPropuesta = columnaUsuarioDepartamentalPropuesta
            ? `rcp.${columnaUsuarioDepartamentalPropuesta} AS departamental_usuario_id`
            : "NULL AS departamental_usuario_id";
          const [propuestas] = await connection.query(
            `
              SELECT
                rcp.id,
                rcp.mensaje,
                rcp.departamental_id,
                ${selectUsuarioDepartamentalPropuesta},
                rcp.respuesta,
                rcp.fecha_propuesta,
                DATE_ADD(rcp.fecha_propuesta, INTERVAL ${PLAZO_RESPUESTA_HORAS} HOUR) AS fecha_vencimiento,
                rcp.fecha_respuesta,
                d.nombre AS departamental_nombre
              FROM reserva_convenio_propuesta rcp
              LEFT JOIN departamental d ON d.id = rcp.departamental_id
              WHERE rcp.reserva_id = ?
              LIMIT 1
            `,
            [reservaId]
          );

          if (
            propuestas.length > 0 &&
            (propuestas[0].mensaje || propuestas[0].departamental_id || propuestas[0].departamental_usuario_id)
          ) {
            convenioPropuesta = {
              id: Number(propuestas[0].id),
              mensaje: propuestas[0].mensaje || "",
              departamental_id: propuestas[0].departamental_id ? Number(propuestas[0].departamental_id) : null,
              departamental_usuario_id: propuestas[0].departamental_usuario_id ? Number(propuestas[0].departamental_usuario_id) : null,
              departamental_nombre: propuestas[0].departamental_nombre || null,
              respuesta: propuestas[0].respuesta || "PENDIENTE",
              fecha_propuesta: propuestas[0].fecha_propuesta,
              fecha_vencimiento: propuestas[0].fecha_vencimiento,
              fecha_respuesta: propuestas[0].fecha_respuesta,
              plazo_respuesta_horas: PLAZO_RESPUESTA_HORAS,
            };
          }
        }

        // Construir respuesta
        const respuesta = {
          id: reserva.id,
          numero_reserva: numeroReserva,
          numero_parcela: reserva.numero_parcela !== null && reserva.numero_parcela !== undefined
            ? Number(reserva.numero_parcela)
            : null,
          nombre: reserva.observaciones || `Reserva ${numeroReserva}`,
          estado: reserva.estado || "Confirmada",
          fecha_creacion: reserva.fecha_creacion,
          fecha_vencimiento_respuesta: reserva.fecha_vencimiento_respuesta,
          plazo_respuesta_horas: PLAZO_RESPUESTA_HORAS,
          observaciones: reserva.observaciones,
          fecha_inicio: reserva.fecha_inicio,
          fecha_fin: reserva.fecha_fin,
          modalidad: reserva.modalidad || MODALIDAD_FECHA_LIBRE,
          sorteo_id: reserva.sorteo_id,
          sorteo_nombre: reserva.sorteo_nombre,
          bloque_fecha_id: reserva.bloque_fecha_id,
          bloque_nombre: reserva.bloque_nombre,
          servicio: {
            id: reserva.servicio_id,
            nombre: reserva.servicio_nombre || (convenioHotel ? "Convenio hotelero" : null),
            tipo_codigo: reserva.servicio_tipo_codigo || null,
            etiqueta_identificador: reserva.etiqueta_identificador || null,
            recurso_principal_id: reserva.recurso_principal_id ? Number(reserva.recurso_principal_id) : null,
            max_personas_reserva: reserva.max_personas_reserva == null ? null : Number(reserva.max_personas_reserva),
            modelo_tarifa: reserva.modelo_tarifa || "TEMPORADAS",
            unidad_cobro: reserva.unidad_cobro || "POR_PERSONA_NOCHE",
            permite_acompanantes: Number(reserva.permite_acompanantes) === 1,
            captura_personas: Number(reserva.permite_acompanantes) === 1 ? "GRUPO" : "SOLO_TITULAR",
            direccion: reserva.servicio_direccion || null,
            tarifario_pdf_url: reserva.servicio_tarifario_pdf_url || null,
            formulario_adhesion_url: reserva.formulario_adhesion_url || null,
          },
          lugar: reserva.lugar,
          recurso: {
            id: reserva.recurso_id || reserva.convenio_hotel_id || null,
            nombre: reserva.recurso_nombre || "Pendiente de adjudicación"
          },
          regimen: {
            id: reserva.regimen_id,
            nombre: reserva.regimen_nombre
          },
          personas: personasFormateadas,
          total_tarifa: reserva.total_tarifa,
          firma_url: firmaUrl,
          viaja_titular: viaja_titular,
          adultos: adultos,
          ninos: ninos,
          bebes: bebes,
          monto_adicionales: reserva.monto_adicionales || 0,
          adicionales: adicionalesFormateados,
          es_por_salud: puedeVerSalud && Number(reserva.es_por_salud) === 1,
          salud,
          monto_descuentos: Number(reserva.monto_descuentos || 0),
          descuentos,
          observaciones_hilo: observacionesHilo
        };

        respuesta.puede_editar = ["admin", "afiliado", "departamental"].includes(cabecera.rol)
          && Number(reserva.tiene_aprobacion_titular) !== 1
          && reserva.estado === ESTADO_INICIADA
          && [MODALIDAD_FECHA_LIBRE, MODALIDAD_BLOQUE].includes(reserva.modalidad)
          && (cabecera.rol !== "afiliado" || Number(reserva.usuario_id) === Number(cabecera.id));
        respuesta.puede_cancelar = Number(reserva.usuario_id) === Number(cabecera.id)
          && [ESTADO_INICIADA, ESTADO_VERIFICADA, ESTADO_APROBADA, ESTADO_PENDIENTE_TITULAR].includes(reserva.estado)
          && [MODALIDAD_FECHA_LIBRE, MODALIDAD_BLOQUE].includes(reserva.modalidad)
          && formatearFechaSQL(reserva.fecha_inicio) >= obtenerFechaCivilHoyArgentina();
        // Cancelación y condiciones: los nombres de quien cargó, aceptó o canceló sólo van al staff.
        const esStaffResumen = ["admin", "admin-central", "departamental"].includes(cabecera.rol);
        respuesta.cancelacion = await obtenerCancelacionRegistrada(connection, {
          reservaId: reserva.id, incluirAutor: esStaffResumen,
        });
        respuesta.es_propietario = Number(reserva.usuario_id) === Number(cabecera.id);
        const cargaReserva = await obtenerCargaReserva(connection, reserva.id);
        respuesta.condiciones_cancelacion = await obtenerCondicionesReserva(connection, {
          reserva,
          carga: cargaReserva,
          cancelacion: respuesta.cancelacion,
          rol: cabecera.rol,
          usuarioId: cabecera.id,
          firmarArchivo: getSignedFileUrlFromS3,
        });
        // «Cancelar a pedido de la persona afiliada» y «Rechazar» con la misma
        // regla que PUT /reserva/:id/estado (la jurisdicción ya se controló arriba).
        respuesta.puede_cancelar_a_pedido = ["admin", "departamental"].includes(cabecera.rol)
          && puedeCancelarAPedido({
            rol: cabecera.rol,
            estado: reserva.estado,
            modalidad: reserva.modalidad,
            fechaInicio: reserva.fecha_inicio,
            hoy: obtenerFechaCivilHoyArgentina(),
          });
        respuesta.puede_rechazar = ["admin", "departamental"].includes(cabecera.rol)
          && validarTransicionTurismo({
            rol: cabecera.rol,
            estadoActual: reserva.estado,
            estadoSolicitado: ESTADO_RECHAZADA,
            modalidad: reserva.modalidad,
            cargaPropiaDepartamental: cabecera.rol === "departamental" && esCargaPropiaDepartamental({
              creador: cargaReserva,
              departamentalActorId: cabecera.departamental_id,
            }),
          }).valido;
        respuesta.puede_aprobar_titular = esTitularAutorizado && aprobacionesTitular[0].decision === "PENDIENTE" && reserva.estado === ESTADO_PENDIENTE_TITULAR;
        respuesta.convenio_hotel = convenioHotel;
        respuesta.convenio_propuesta = convenioPropuesta;
        if (convenioHotel) {
          respuesta.recurso.nombre = convenioHotel.nombre;
          respuesta.lugar = `${convenioHotel.ciudad}, ${convenioHotel.provincia}`;
        }

        res.status(200).json(respuesta);

      } catch (queryError) {
        throw queryError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el resumen de la reserva");
  }
});

// ---------------------------------------------------------------------------
// POST /reserva/:id/observaciones — hilo de chat de la reserva
// (mismo patrón que coseguro/traslados/olimpiadas)
// ---------------------------------------------------------------------------
router.post("/reserva/:id/observaciones", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "admin-central", "afiliado", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    const mensaje = normalizarTexto(req.body.mensaje);
    if (!reservaId || !mensaje) {
      return res.status(400).json("El mensaje es obligatorio");
    }

    const db = mysqlConnection.promise();
    const [rows] = await db.query(
      `SELECT r.id, r.usuario_id, r.estado_reserva_id, ur.departamental_id AS usuario_departamental_id
       FROM reserva r
       LEFT JOIN usuario ur ON ur.id = r.usuario_id
       WHERE r.id = ?`,
      [reservaId]
    );
    if (rows.length === 0) return res.status(404).json("Reserva no encontrada");
    const reserva = rows[0];

    if (cabecera.rol === "afiliado" && Number(reserva.usuario_id) !== Number(cabecera.id)) {
      return res.status(403).json("No tienes permisos sobre esta reserva");
    }
    if (
      cabecera.rol === "departamental" &&
      Number(reserva.usuario_departamental_id) !== Number(cabecera.departamental_id)
    ) {
      return res.status(403).json("No tienes permisos sobre esta reserva");
    }

    connection = await db.getConnection();
    await connection.beginTransaction();

    await connection.query(
      "INSERT INTO reserva_observacion (reserva_id, usuario_id, usuario_rol, mensaje, estado_reserva_id) VALUES (?, ?, ?, ?, ?)",
      [reservaId, cabecera.id, cabecera.rol, mensaje, reserva.estado_reserva_id]
    );

    await registrarHistorialReserva(connection, reservaId, "OBSERVACION", cabecera.id, req, null, mensaje);

    const autorEsAfiliado = cabecera.rol === "afiliado";
    const resumenMensaje = `${autorEsAfiliado ? "El afiliado" : "El equipo de la AJB"} escribió: ${mensaje}`;
    const payload = { reserva_id: reservaId, estado_reserva_id: reserva.estado_reserva_id };

    if (Number(reserva.usuario_id) !== Number(cabecera.id)) {
      await insertarNotificacion(
        connection,
        reserva.usuario_id,
        "RESERVA_OBSERVACION",
        `Nuevo mensaje en tu reserva T-${reservaId}`,
        resumenMensaje,
        payload
      );
    }
    await notificarStaffTurismo(
      connection,
      reserva.usuario_departamental_id,
      "RESERVA_OBSERVACION",
      `Nuevo mensaje en la reserva T-${reservaId}`,
      resumenMensaje,
      payload,
      cabecera.id
    );

    await connection.commit();
    res.status(201).json({ success: true, message: "Mensaje enviado" });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    res.status(500).json("Error al enviar el mensaje");
  } finally {
    if (connection) connection.release();
  }
});

router.put("/reserva/:id/convenio/propuesta", verifyToken, async (req, res) => {
  let connection;
  let archivoReservaActivo = false;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "departamental"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    const mensaje = normalizarTexto(req.body.mensaje);
    const costos = parseArrayDesdeFormulario(req.body.costos);

    if (!reservaId || !mensaje || !Array.isArray(costos) || costos.length === 0) {
      return res.status(400).json("Mensaje y costos por persona son requeridos");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const reserva = await obtenerReservaConvenioParaAcceso(connection, reservaId, { forUpdate: true });
    if (!reserva) {
      await connection.rollback();
      return res.status(404).json("Reserva de convenio no encontrada");
    }
    if (!puedeGestionarReservaConvenio(cabecera, reserva) || cabecera.rol === "afiliado") {
      await connection.rollback();
      return res.status(403).json("No tienes permisos para gestionar esta reserva");
    }
    if (reserva.estado_nombre !== "Solicitud convenio") {
      throw crearErrorNegocio(
        "La solicitud ya no admite una nueva cotización",
        409,
        "CONVENIO_NO_COTIZABLE"
      );
    }

    const [propuestasExistentes] = await connection.query(
      `SELECT id, respuesta, fecha_propuesta, fecha_respuesta
         FROM reserva_convenio_propuesta
        WHERE reserva_id = ?
        LIMIT 1
        FOR UPDATE`,
      [reservaId]
    );
    if (propuestasExistentes.length > 0) {
      throw crearErrorNegocio(
        "La solicitud ya tiene una cotización registrada",
        409,
        "CONVENIO_PROPUESTA_EXISTENTE"
      );
    }

    const [familiares] = await connection.query(
      "SELECT id FROM reserva_familiar WHERE reserva_id = ?",
      [reservaId]
    );
    const idsFamiliares = familiares.map((row) => Number(row.id));
    const costosPorFamiliar = new Map();

    for (const item of costos) {
      const reservaFamiliarId = normalizarIdPositivo(item.reserva_familiar_id || item.id);
      const precioCentavos = decimalACentavos(item.precio);
      if (
        !reservaFamiliarId ||
        !idsFamiliares.includes(reservaFamiliarId) ||
        precioCentavos === null ||
        costosPorFamiliar.has(reservaFamiliarId)
      ) {
        await connection.rollback();
        return res.status(400).json("Los costos enviados no son validos");
      }
      costosPorFamiliar.set(reservaFamiliarId, precioCentavos);
    }

    if (costosPorFamiliar.size !== idsFamiliares.length) {
      await connection.rollback();
      return res.status(400).json("Debe cargar un costo para cada persona de la reserva");
    }

    await archivarVersionReservaAntesDeReemplazo(
      connection,
      reservaId,
      { id: cabecera.id, rol: cabecera.rol },
      "EDICION"
    );
    archivoReservaActivo = true;

    let precioTotalCentavos = 0;
    for (const familiarId of idsFamiliares) {
      const precioCentavos = costosPorFamiliar.get(familiarId);
      precioTotalCentavos = sumarCentavos(precioTotalCentavos, precioCentavos);
      if (precioTotalCentavos === null) {
        throw crearErrorNegocio("El total de la propuesta excede el máximo permitido", 422);
      }
      await connection.query(
        "UPDATE reserva_familiar SET precio = ? WHERE id = ? AND reserva_id = ?",
        [centavosANumero(precioCentavos), familiarId, reservaId]
      );
    }
    const totalRedondeadoCentavos = redondearCentavosAPesos(precioTotalCentavos);
    if (totalRedondeadoCentavos === null) {
      throw crearErrorNegocio("El total de la propuesta excede el máximo permitido", 422);
    }
    const precioTotal = centavosANumero(totalRedondeadoCentavos);

    const estadoPropuestaId = await obtenerEstadoReservaId(
      connection,
      "Propuesta convenio",
      ESTADO_RESERVA_INICIADA_ID
    );

    const columnaUsuarioDepartamentalPropuesta = await obtenerColumnaUsuarioDepartamentalPropuesta(connection);
    const columnaUsuarioDepartamentalSql = columnaUsuarioDepartamentalPropuesta
      ? `, ${columnaUsuarioDepartamentalPropuesta}`
      : "";
    const valorUsuarioDepartamentalSql = columnaUsuarioDepartamentalPropuesta ? ", ?" : "";
    try {
      await connection.query(
        `
          INSERT INTO reserva_convenio_propuesta (
            reserva_id,
            mensaje,
            departamental_id
            ${columnaUsuarioDepartamentalSql},
            respuesta,
            fecha_propuesta,
            fecha_respuesta
          ) VALUES (?, ?, ?${valorUsuarioDepartamentalSql}, 'PENDIENTE', NOW(), NULL)
        `,
        [
          reservaId,
          mensaje,
          cabecera.departamental_id || null,
          ...(columnaUsuarioDepartamentalPropuesta ? [cabecera.id] : [])
        ]
      );
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY") {
        throw crearErrorNegocio(
          "La solicitud ya tiene una cotización registrada",
          409,
          "CONVENIO_PROPUESTA_EXISTENTE"
        );
      }
      throw error;
    }

    await connection.query(
      "UPDATE reserva SET precio_total = ?, estado_reserva_id = ?, fecha_modificacion = NOW() WHERE id = ?",
      [precioTotal, estadoPropuestaId, reservaId]
    );

    const [plazosPropuesta] = await connection.query(
      `SELECT fecha_propuesta,
              DATE_ADD(fecha_propuesta, INTERVAL ${PLAZO_RESPUESTA_HORAS} HOUR) AS fecha_vencimiento
         FROM reserva_convenio_propuesta
        WHERE reserva_id = ?
        LIMIT 1`,
      [reservaId]
    );

    const payload = {
      reserva_id: reservaId,
      hotel_id: reserva.convenio_hotel_id,
      hotel_nombre: reserva.convenio_nombre,
      total: precioTotal,
      fecha_vencimiento: plazosPropuesta[0]?.fecha_vencimiento || null,
      plazo_respuesta_horas: PLAZO_RESPUESTA_HORAS,
    };
    await crearNotificacion(connection, {
      usuarioId: reserva.usuario_id,
      tipo: TIPO_NOTIFICACION_CONVENIO_PROPUESTA,
      titulo: "Propuesta de cotización",
      mensaje: `Ya tenes una propuesta de cotización para ${reserva.convenio_nombre || "tu convenio hotelero"}. Recordá responderla dentro de las 72 horas.`,
      payload,
    });

    await registrarHistorialReserva(
      connection,
      reservaId,
      "UPDATE",
      cabecera.id,
      req,
      [
        { campo: "precio_total", valorAnterior: reserva.precio_total, valorNuevo: precioTotal },
        { campo: "estado_reserva_id", valorAnterior: reserva.estado_reserva_id, valorNuevo: estadoPropuestaId },
        { campo: "reserva_convenio_propuesta.mensaje", valorAnterior: null, valorNuevo: mensaje },
      ],
      "Propuesta de cotización cargada"
    );

    await cerrarGuardiaArchivoReserva(connection, reservaId);
    archivoReservaActivo = false;
    await connection.commit();

    res.status(200).json({
      message: "Propuesta enviada",
      reserva_id: reservaId,
      precio_total: precioTotal,
      respuesta: "PENDIENTE",
      fecha_propuesta: plazosPropuesta[0]?.fecha_propuesta || null,
      fecha_vencimiento: plazosPropuesta[0]?.fecha_vencimiento || null,
      plazo_respuesta_horas: PLAZO_RESPUESTA_HORAS,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
      if (archivoReservaActivo) {
        try {
          await limpiarTokenGuardiaArchivoReserva(connection);
        } catch (_) {
          // La transacción ya revirtió el archivo y su guardia.
        }
      }
    }
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message, codigo: error.codigo || null });
    }
    res.status(500).json("Error al enviar la propuesta de convenio");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/reserva/:id/convenio/respuesta", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado" || !tieneAreaTurismo(cabecera)) {
      return res.status(401).json("No autorizado");
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    const accion = String(req.body.accion || "").toUpperCase();
    if (!reservaId || !["ACEPTAR", "RECHAZAR"].includes(accion)) {
      return res.status(400).json("Accion invalida");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const reserva = await obtenerReservaConvenioParaAcceso(connection, reservaId, { forUpdate: true });
    if (!reserva) {
      await connection.rollback();
      return res.status(404).json("Reserva de convenio no encontrada");
    }
    if (Number(reserva.usuario_id) !== Number(cabecera.id)) {
      await connection.rollback();
      return res.status(403).json("No tienes permisos para responder esta reserva");
    }

    const [propuestas] = await connection.query(
      `SELECT *,
              DATE_ADD(fecha_propuesta, INTERVAL ${PLAZO_RESPUESTA_HORAS} HOUR) AS fecha_vencimiento,
              (fecha_propuesta <= DATE_SUB(NOW(), INTERVAL ${PLAZO_RESPUESTA_HORAS} HOUR)) AS vencida
         FROM reserva_convenio_propuesta
        WHERE reserva_id = ?
        LIMIT 1
        FOR UPDATE`,
      [reservaId]
    );
    if (propuestas.length === 0 || !propuestas[0].fecha_propuesta) {
      await connection.rollback();
      return res.status(409).json("La reserva no tiene una propuesta para responder");
    }
    if (propuestas[0].respuesta !== "PENDIENTE") {
      await connection.rollback();
      return res.status(409).json("La propuesta ya fue respondida");
    }

    if (Number(propuestas[0].vencida) === 1) {
      const estadoConvenioRechazadoId = await obtenerEstadoReservaId(
        connection,
        ESTADO_CONVENIO_RECHAZADO,
        ESTADO_RESERVA_RECHAZADA_ID
      );
      await expirarPropuestaConvenioEnTransaccion(
        connection,
        reserva,
        propuestas[0],
        estadoConvenioRechazadoId
      );
      await connection.commit();
      return res.status(409).json({
        message: "La propuesta vencio porque transcurrieron las 72 horas para responderla.",
        codigo: "PROPUESTA_CONVENIO_VENCIDA",
        reserva_id: reservaId,
        estado: ESTADO_CONVENIO_RECHAZADO,
        fecha_vencimiento: propuestas[0].fecha_vencimiento,
      });
    }

    const respuesta = accion === "ACEPTAR" ? "ACEPTADA" : "RECHAZADA";
    const estadoNombre = accion === "ACEPTAR" ? "Convenio aceptado" : "Convenio rechazado";
    const estadoId = await obtenerEstadoReservaId(
      connection,
      estadoNombre,
      accion === "ACEPTAR" ? ESTADO_RESERVA_INICIADA_ID : ESTADO_RESERVA_RECHAZADA_ID
    );

    await connection.query(
      `
        UPDATE reserva_convenio_propuesta
        SET respuesta = ?,
            fecha_respuesta = NOW()
        WHERE reserva_id = ?
      `,
      [respuesta, reservaId]
    );

    await connection.query(
      "UPDATE reserva SET estado_reserva_id = ?, fecha_modificacion = NOW() WHERE id = ?",
      [estadoId, reservaId]
    );

    await connection.query(
      `
        UPDATE notificacion
        SET leida = 1,
            fecha_lectura = COALESCE(fecha_lectura, NOW())
        WHERE usuario_id = ?
          AND tipo = ?
          AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.reserva_id')) = ?
      `,
      [cabecera.id, TIPO_NOTIFICACION_CONVENIO_PROPUESTA, String(reservaId)]
    );

    await registrarHistorialReserva(
      connection,
      reservaId,
      "UPDATE",
      cabecera.id,
      req,
      [
        { campo: "reserva_convenio_propuesta.respuesta", valorAnterior: "PENDIENTE", valorNuevo: respuesta },
        { campo: "estado_reserva_id", valorAnterior: reserva.estado_reserva_id, valorNuevo: estadoId },
      ],
      `Respuesta de propuesta de convenio: ${respuesta}`
    );

    await connection.commit();

    res.status(200).json({
      message: accion === "ACEPTAR" ? "Propuesta aceptada" : "Propuesta rechazada",
      reserva_id: reservaId,
      respuesta,
      estado: estadoNombre,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error al responder la propuesta de convenio");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.put("/reserva/:id/estado", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (!["admin", "departamental", "afiliado"].includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
      return res.status(403).json({ success: false, message: "No autorizado" });
    }

    const reservaId = normalizarIdPositivo(req.params.id);
    const estado = typeof req.body?.estado === "string" ? req.body.estado.trim() : "";
    const estadosValidos = ["Verificada", "Aprobada", "Rechazada", "Cancelada"];
    if (!reservaId || !estadosValidos.includes(estado)) {
      return res.status(400).json({
        success: false,
        message: "Estado no válido. Debe ser Verificada, Aprobada, Rechazada o Cancelada",
      });
    }

    const observaciones = req.body?.observaciones;
    if (observaciones !== undefined && observaciones !== null && typeof observaciones !== "string") {
      return res.status(400).json({ success: false, message: "Las observaciones deben ser texto" });
    }
    const observacionesNormalizadas = typeof observaciones === "string" && observaciones.trim()
      ? observaciones.trim()
      : null;
    if (observacionesNormalizadas && Buffer.byteLength(observacionesNormalizadas, "utf8") > 65535) {
      return res.status(400).json({ success: false, message: "Las observaciones son demasiado extensas" });
    }

    // «Cancelar a pedido de la persona afiliada»: el staff sólo cancela a su
    // pedido y dice cómo se lo pidió. La persona afiliada cancela desde la app
    // (si manda un canal, se ignora: queda APP).
    const esCancelacionAPedido = estado === ESTADO_CANCELADA && cabecera.rol !== "afiliado";
    let canalPedidoCancelacion = null;
    if (esCancelacionAPedido) {
      const canal = typeof req.body?.cancelacion_canal === "string" ? req.body.cancelacion_canal.trim().toUpperCase() : "";
      if (!canal) {
        return res.status(400).json({
          success: false,
          codigo: "CANCELACION_CANAL_REQUERIDO",
          message: "Indicá cómo te pidió la cancelación la persona afiliada: en persona, por teléfono o por escrito.",
        });
      }
      if (!CANALES_PEDIDO_CANCELACION.includes(canal)) {
        return res.status(400).json({
          success: false,
          codigo: "CANCELACION_CANAL_INVALIDO",
          message: "Elegí cómo te pidió la cancelación: en persona, por teléfono o por escrito.",
        });
      }
      canalPedidoCancelacion = canal;
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [reservas] = await connection.query(
      `SELECT r.*, er.nombre AS estado_nombre,
              u.departamental_id AS usuario_departamental_id
         FROM reserva r
         LEFT JOIN estado_reserva er ON er.id = r.estado_reserva_id
         INNER JOIN usuario u ON u.id = r.usuario_id
        WHERE r.id = ?
        FOR UPDATE`,
      [reservaId]
    );
    if (reservas.length === 0) {
      throw crearErrorNegocio("Reserva no encontrada", 404, "RESERVA_NO_ENCONTRADA");
    }

    const reservaActual = reservas[0];
    let departamentalEditorId = null;
    if (cabecera.rol === "departamental") {
      const [editores] = await connection.query(
        "SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1",
        [cabecera.id]
      );
      departamentalEditorId = normalizarIdPositivo(editores[0]?.departamental_id);
      const departamentalReservaId = normalizarIdPositivo(reservaActual.usuario_departamental_id);
      if (!departamentalEditorId || departamentalEditorId !== departamentalReservaId) {
        throw crearErrorNegocio(
          "No puedes gestionar reservas de otra departamental",
          403,
          "RESERVA_OTRA_DEPARTAMENTAL"
        );
      }
    }

    // La departamental también rechaza sus propias cargas ya verificadas: un
    // error de carga se rechaza, no se cancela «a pedido».
    let cargaPropiaDepartamental = false;
    if (cabecera.rol === "departamental" && estado === ESTADO_RECHAZADA
      && reservaActual.estado_nombre === ESTADO_VERIFICADA
      && normalizarIdPositivo(reservaActual.creado_por_usuario_id)) {
      const [creadores] = await connection.query(
        `SELECT u.departamental_id, ro.nombre AS rol
           FROM usuario u INNER JOIN rol ro ON ro.id = u.rol_id
          WHERE u.id = ? LIMIT 1`,
        [reservaActual.creado_por_usuario_id]
      );
      cargaPropiaDepartamental = esCargaPropiaDepartamental({
        creador: creadores[0],
        departamentalActorId: departamentalEditorId,
      });
    }

    const transicion = validarTransicionTurismo({
      rol: cabecera.rol,
      usuarioId: cabecera.id,
      propietarioId: reservaActual.usuario_id,
      estadoActual: reservaActual.estado_nombre,
      estadoSolicitado: estado,
      modalidad: reservaActual.modalidad,
      aPedidoAfiliado: esCancelacionAPedido,
      cargaPropiaDepartamental,
    });
    if (!transicion.valido) {
      throw crearErrorNegocio(transicion.mensaje, transicion.statusCode, transicion.codigo);
    }

    let cancelacion = null;
    if (transicion.estadoDestino === ESTADO_CANCELADA) {
      // Sin firma no hay nada que cobrar: se da de baja aunque haya pasado el ingreso.
      if (transicion.regla !== REGLA_CANCELACION_SIN_FIRMA
        && formatearFechaSQL(reservaActual.fecha_inicio) < obtenerFechaCivilHoyArgentina()) {
        throw crearErrorNegocio("La fecha de ingreso ya pasó", 409, "RESERVA_FECHA_VENCIDA");
      }
      // Mismo cálculo que si la persona afiliada cancelara desde la app; se
      // guarda quién lo cargó, cómo lo pidió y el motivo.
      cancelacion = await confirmarCancelacionPolitica(connection, {
        reserva: reservaActual, usuarioId: cabecera.id,
        confirmada: req.body.cancelacion_confirmada, cotizacion: req.body.cancelacion_cotizacion,
        origen: transicion.origen, canal: canalPedidoCancelacion, rol: cabecera.rol, motivo: observacionesNormalizadas,
      });
    }
    const fallbackEstadoId = {
      [ESTADO_VERIFICADA]: 2,
      [ESTADO_APROBADA]: 3,
      [ESTADO_CANCELADA]: ESTADO_RESERVA_CANCELADA_ID,
    }[transicion.estadoDestino] || ESTADO_RESERVA_RECHAZADA_ID;
    const esBaja = [ESTADO_RECHAZADA, ESTADO_CANCELADA].includes(transicion.estadoDestino);
    const estadoId = await obtenerEstadoReservaId(
      connection,
      transicion.estadoDestino,
      fallbackEstadoId
    );

    // El motivo de una cancelación queda guardado con ella
    // (reserva_cancelacion_politica): no pisa las observaciones de la reserva.
    const observacionesReserva = transicion.estadoDestino === ESTADO_CANCELADA ? null : observacionesNormalizadas;
    const cambios = [{
      campo: "estado_reserva_id",
      valorAnterior: reservaActual.estado_reserva_id,
      valorNuevo: estadoId,
    }];
    if (
      observacionesReserva !== null &&
      String(reservaActual.observaciones || "") !== observacionesReserva
    ) {
      cambios.push({
        campo: "observaciones",
        valorAnterior: reservaActual.observaciones || "",
        valorNuevo: observacionesReserva,
      });
    }

    const [actualizacion] = await connection.query(
      `UPDATE reserva
          SET estado_reserva_id = ?,
              observaciones = COALESCE(?, observaciones),
              fecha_modificacion = NOW()
        WHERE id = ? AND estado_reserva_id = ?`,
      [estadoId, observacionesReserva, reservaId, reservaActual.estado_reserva_id]
    );
    if (actualizacion.affectedRows !== 1) {
      throw crearErrorNegocio("La reserva cambió de estado. Volvé a cargarla.", 409, "RESERVA_MODIFICADA");
    }

    await registrarHistorialReserva(
      connection,
      reservaId,
      "UPDATE",
      cabecera.id,
      req,
      cambios,
      `Cambio de estado: ${reservaActual.estado_nombre} → ${transicion.estadoDestino}`
    );

    if (esBaja) {
      await liberarRecursoBloqueReserva(connection, reservaId);
      await connection.query("UPDATE reserva_aprobacion_titular SET decision = 'CANCELADA', fecha_respuesta = NOW() WHERE reserva_id = ? AND decision = 'PENDIENTE'", [reservaId]);
      await connection.query(
        `UPDATE sorteo_adjudicacion_respuesta
            SET estado = 'RECHAZADA', fecha_respuesta = COALESCE(fecha_respuesta, NOW())
          WHERE reserva_id = ? AND estado = 'PENDIENTE'`,
        [reservaId]
      );
      if (reservaActual.estado_nombre === ESTADO_PENDIENTE_TITULAR) {
        // El titular ya no tiene nada que aprobar.
        await connection.query(
          `UPDATE notificacion SET leida = 1, fecha_lectura = COALESCE(fecha_lectura, NOW())
            WHERE tipo = 'RESERVA_APROBACION_TITULAR'
              AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.reserva_id')) = ?`,
          [String(reservaId)]
        );
      }
      if (transicion.regla === REGLA_CANCELACION_SIN_FIRMA) {
        // Ya no espera la firma: la solicitud queda cancelada y su aviso, leído.
        await connection.query(
          `UPDATE reserva_firma_afiliado
              SET decision = 'CANCELADA', fecha_respuesta = NOW(), respondida_por_usuario_id = ?
            WHERE reserva_id = ? AND decision = 'PENDIENTE'`,
          [cabecera.id, reservaId]
        );
        await connection.query(
          `UPDATE notificacion SET leida = 1, fecha_lectura = COALESCE(fecha_lectura, NOW())
            WHERE tipo = 'RESERVA_FIRMA_PENDIENTE' AND usuario_id = ?
              AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.reserva_id')) = ?`,
          [reservaActual.usuario_id, String(reservaId)]
        );
      }
    }

    const mensajes = {
      [ESTADO_VERIFICADA]: "Tu reserva fue verificada por Turismo y ahora espera la aprobación de un administrador.",
      [ESTADO_APROBADA]: "Tu reserva fue aprobada.",
      [ESTADO_RECHAZADA]: observacionesNormalizadas
        ? `Tu reserva fue rechazada. Motivo: ${observacionesNormalizadas}`
        : "Tu reserva fue rechazada.",
    };
    if (transicion.origen === ORIGEN_CANCELACION_STAFF_A_PEDIDO) {
      // A la persona afiliada (y a su titular) con el reintegro, y a Turismo sin el autor.
      await avisarCancelacionAPedido(connection, {
        reservaId,
        actorId: cabecera.id,
        rolActor: cabecera.rol,
        canal: canalPedidoCancelacion,
        cancelacion,
        notificarStaff: (tipo, titulo, mensaje, payload) => notificarStaffTurismo(
          connection, reservaActual.usuario_departamental_id, tipo, titulo, mensaje, payload, cabecera.id
        ),
      });
    } else if (Number(reservaActual.usuario_id) !== Number(cabecera.id)) {
      // Los cambios de estado van en «estados» aunque el tipo use un infinitivo.
      await crearNotificacion(connection, {
        usuarioId: reservaActual.usuario_id,
        tipo: `RESERVA_${transicion.accion}`,
        titulo: `Reserva T-${reservaId}: ${transicion.estadoDestino}`,
        mensaje: mensajes[transicion.estadoDestino],
        payload: { reserva_id: reservaId, estado: transicion.estadoDestino },
        categoria: "estados",
      });
    } else if (cabecera.rol === "afiliado") {
      await notificarStaffTurismo(
        connection,
        reservaActual.usuario_departamental_id,
        "RESERVA_CANCELADA_AFILIADO",
        `Reserva T-${reservaId} cancelada por el afiliado`,
        textoAvisoCancelacionAfiliadoStaff(cancelacion),
        { reserva_id: reservaId, estado: transicion.estadoDestino },
        cabecera.id
      );
    }
    if (transicion.estadoDestino === ESTADO_VERIFICADA) {
      await notificarAdministradoresTurismo(
        connection,
        "RESERVA_PARA_APROBAR",
        `Reserva T-${reservaId} verificada`,
        "Turismo verificó la reserva. Ya está disponible para aprobación administrativa.",
        { reserva_id: reservaId, estado: ESTADO_VERIFICADA },
        cabecera.id
      );
    }

    await connection.commit();
    // El motivo interno de la política y su autor son de auditoría.
    const { motivo: _motivoPolitica, creada_por: _creadaPor, autor_nombre: _autorPolitica, ...politicaCancelacion } =
      cancelacion?.politica || {};
    return res.status(200).json({
      success: true,
      cancelacion: cancelacion ? { ...cancelacion, politica: politicaCancelacion } : null,
      message: `Reserva ${transicion.estadoDestino.toLowerCase()} exitosamente`,
      reserva: {
        id: reservaId,
        numero_reserva: `RES-${reservaId.toString().padStart(6, "0")}`,
        estado: transicion.estadoDestino,
        fecha_actualizacion: new Date().toISOString(),
      },
    });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
        codigo: error.codigo || null,
      });
    }
    // Esta ruta bloquea reserva → persona; la firma y el alta, persona → reserva. Si una
    // operación sobre la misma persona se cruza, InnoDB revierte una (deadlock) sin dejar
    // nada a medias: se pide volver a intentar en vez de un error genérico.
    if (error?.code === "ER_LOCK_DEADLOCK" || error?.errno === 1213) {
      return res.status(409).json({
        success: false,
        codigo: "RESERVA_MODIFICADA",
        message: "La reserva cambió mientras se guardaba. Volvé a cargarla e intentalo de nuevo.",
      });
    }
    return res.status(500).json({
      success: false,
      message: "Error interno del servidor al actualizar el estado de la reserva",
    });
  } finally {
    if (connection) connection.release();
  }
});

router.get(["/acompaniantes", "/acompaniantes/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      (cabecera.rol === "departamental" && tieneAreaTurismo(cabecera))
    ) {
      const db = mysqlConnection.promise();
      let usuario_id = normalizarIdPositivo(req.query.usuario_id);
      const specific_id = normalizarIdPositivo(req.params.id); // ID específico opcional

      if (req.params.id !== undefined && specific_id === null) {
        return res.status(400).json("ID de acompañante inválido");
      }

      // Si viene un ID específico, devolver directamente ese usuario
      if (specific_id) {
        if (!(await puedeAccederUsuarioRelacionado(db, cabecera, specific_id))) {
          return res.status(403).json("No autorizado para consultar esta persona");
        }
        const [usuario] = await db.query(
            `SELECT 
              u.id,
              u.nombre,
              u.apellido,
              u.documento,
              u.rol_id,
              u.fecha_nacimiento,
              u.telefono,
              u.parentesco_id,
              u.tipo_persona_id,
              TIMESTAMPDIFF(YEAR, u.fecha_nacimiento, CURDATE()) as edad
            FROM usuario u
            WHERE u.id = ?`,
            [specific_id]
          );

        if (usuario.length === 0) {
          return res.status(404).json("No se encontró el acompañante con el ID especificado");
        }

        // Pedido de cambio de datos en revisión (services/familiares-cambios.js):
        // el diálogo del afiliado lo precarga y ofrece retirarlo.
        const cambiosPendientes = await obtenerCambiosPendientesPorPersona(db, [specific_id]);
        const fechaConsulta = req.query.fecha_ingreso === undefined ? obtenerFechaCivilHoyArgentina() : normalizarFechaCivil(req.query.fecha_ingreso);
        if (!fechaConsulta) return res.status(400).json("La fecha de ingreso no es válida");
        usuario[0].edad = calcularEdadEnFecha(formatearFechaSQL(usuario[0].fecha_nacimiento), fechaConsulta);
        usuario[0].tipo_persona_id = tipoPersonaEnIngreso(usuario[0]);
        return res.status(200).json({ ...usuario[0], cambio_pendiente: cambiosPendientes.get(specific_id) || null });
      }

      // Lógica original cuando no viene ID específico
      const adultos = normalizarEnteroNoNegativoOpcional(req.query.adultos, 100);
      const ninos = normalizarEnteroNoNegativoOpcional(req.query.ninos, 100);
      const bebes = normalizarEnteroNoNegativoOpcional(req.query.bebes, 100);
      if ([adultos, ninos, bebes].some((cantidad) => cantidad === undefined)) {
        return res.status(400).json("Las cantidades de personas son inválidas");
      }

      if (!usuario_id) {
        return res.status(400).json("Falta el parámetro 'usuario_id'");
      }
      if (!(await puedeAccederUsuarioRelacionado(db, cabecera, usuario_id))) {
        return res.status(403).json("No autorizado para consultar este grupo familiar");
      }

      const familiaConsulta = await obtenerUsuarioPrincipalFamilia(db, usuario_id);
      const consultarTitular = Number(familiaConsulta.usuarioFamiliarPrincipalId) !== usuario_id;
      usuario_id = Number(familiaConsulta.usuarioFamiliarPrincipalId);
      const fechaIngreso = req.query.fecha_ingreso === undefined
        ? obtenerFechaCivilHoyArgentina() : normalizarFechaCivil(req.query.fecha_ingreso);
      if (!fechaIngreso) return res.status(400).json("La fecha de ingreso no es válida");
      const edadSql = `TIMESTAMPDIFF(YEAR, u.fecha_nacimiento, '${fechaIngreso}')`;
      // Construir filtros por la edad cumplida al check-in.
      let ageFilters = [];

      // Si adultos > 0, incluir personas de 18 años o más
      if (adultos && adultos > 0) {
        ageFilters.push(`${edadSql} >= 18`);
      }

      // Si niños > 0, incluir personas entre 2 y 17 años
      if (ninos && ninos > 0) {
        ageFilters.push(`(${edadSql} >= 2 AND ${edadSql} < 18)`);
      }

      // Si bebés > 0, incluir personas menores de 2 años
      if (bebes && bebes > 0) {
        ageFilters.push(`${edadSql} < 2`);
      }

      // Si no se especifica ningún filtro de edad, no aplicar filtros
      const ageFilterClause = ageFilters.length > 0 ? `AND (${ageFilters.join(' OR ')})` : '';

      // Obtener información del usuario principal
      const [usuarioPrincipal] = await mysqlConnection
        .promise()
        .query(
          "SELECT id, usuario_familiar_id FROM usuario WHERE id = ?",
          [usuario_id]
        );

      if (usuarioPrincipal.length === 0) {
        return res.status(404).json("Usuario no encontrado");
      }

      const acompaniantes = new Map(); // Usar Map para evitar duplicados por usuario_id

      // 1. Obtener familiares directos (que tienen usuario_familiar_id = usuario_id)
      const [familiares] = await mysqlConnection
        .promise()
        .query(
          `SELECT 
            u.id as usuario_id,
            u.nombre,
            u.apellido,
            u.documento,
            u.fecha_nacimiento,
            u.telefono,
            u.parentesco_id,
            u.tipo_persona_id,
            ${edadSql} as edad
          FROM usuario u
          WHERE u.usuario_familiar_id = ? ${ageFilterClause}`,
          [usuario_id]
        );

      familiares.forEach(familiar => {
        acompaniantes.set(familiar.usuario_id, familiar);
      });

      // 2. Obtener el usuario familiar principal (si el usuario actual tiene usuario_familiar_id)
      if (consultarTitular || usuarioPrincipal[0].usuario_familiar_id) {
        const [familiarPrincipal] = await mysqlConnection
          .promise()
          .query(
            `SELECT 
              u.id as usuario_id,
              u.nombre,
              u.apellido,
              u.documento,
              u.fecha_nacimiento,
              u.telefono,
              u.parentesco_id,
              u.tipo_persona_id,
              ${edadSql} as edad
            FROM usuario u
            WHERE u.id = ? ${ageFilterClause}`,
            [usuarioPrincipal[0].usuario_familiar_id || usuario_id]
          );

        if (familiarPrincipal.length > 0) {
          acompaniantes.set(familiarPrincipal[0].usuario_id, familiarPrincipal[0]);
        }
      }

      // 3. Obtener personas que han compartido reservas
      const [companierosReserva] = await mysqlConnection
        .promise()
        .query(
          `SELECT DISTINCT
            u.id as usuario_id,
            u.nombre,
            u.apellido,
            u.documento,
            u.fecha_nacimiento,
            u.telefono,
            u.parentesco_id,
            u.tipo_persona_id,
            ${edadSql} as edad
          FROM usuario u
          INNER JOIN reserva_familiar rf ON u.id = rf.usuario_id
          WHERE rf.reserva_id IN (
            SELECT reserva_id 
            FROM reserva_familiar 
            WHERE usuario_id = ?
          )
          AND u.id != ? ${ageFilterClause}`,
          [usuario_id, usuario_id]
        );

      companierosReserva.forEach(companiero => {
        // Si no existe ya en acompañantes, agregarlo
        if (!acompaniantes.has(companiero.usuario_id)) {
          acompaniantes.set(companiero.usuario_id, companiero);
        }
      });

      // Convertir Map a Array
      const resultado = Array.from(acompaniantes.values()).map((persona) => ({ ...persona, tipo_persona_id: tipoPersonaEnIngreso(persona) }));

      res.status(200).json(resultado);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los acompañantes");
  }
});

// PUT /acompaniantes/:id para el personal (admin, admin-central y departamental
// con área Turismo): edita la ficha completa de la persona, incluido el DNI, con
// las mismas reglas que /configuracion/usuario/:id (services/usuarios-datos.js:
// jurisdicción, lista blanca por rol, DNI único, historial y propagación). La
// rama del afiliado y el PUT masivo (sin id) siguen en la ruta de abajo.
const ROLES_STAFF_EDICION_PERSONAS = ["admin", "admin-central", "departamental"];
const CAMPOS_PERSONA_STAFF = [
  "nombre", "apellido", "documento", "fecha_nacimiento", "telefono", "email",
  "parentesco_id", "tipo_persona_id", "es_familiar", "password",
];

async function actualizarPersonaPorStaff(req, res, cabecera, personaId) {
  if (cabecera.rol !== "admin" && !tieneAreaTurismo(cabecera)) {
    return res.status(401).json({ success: false, message: "No autorizado" });
  }
  let persona = null;
  if (req.body && (req.body.nombre !== undefined || req.body.apellido !== undefined || req.body.documento !== undefined)) {
    persona = req.body;
  } else if (Array.isArray(req.body?.personas) && req.body.personas.length > 0) {
    persona = req.body.personas[0];
  }
  if (!persona || typeof persona !== "object") {
    return res.status(400).json({ success: false, message: "Faltan datos de la persona a actualizar" });
  }
  const cambios = {};
  for (const campo of CAMPOS_PERSONA_STAFF) {
    if (persona[campo] !== undefined) cambios[campo] = persona[campo];
  }
  if (cambios.documento === undefined && persona.dni !== undefined) cambios.documento = persona.dni;

  let connection;
  try {
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const resultado = await actualizarDatosUsuario(connection, {
      actor: cabecera,
      usuarioId: personaId,
      cambios,
      contexto: { origen: "acompaniantes", ...contextoDesdeRequest(req) },
    });
    if (resultado.cambios.length === 0) {
      await connection.rollback();
      return res.status(200).json({ success: true, message: "No hay cambios para actualizar", ...resumenResultado(resultado) });
    }
    await connection.commit();
    return res.status(200).json({ success: true, message: "Usuario actualizado correctamente", ...resumenResultado(resultado) });
  } catch (error) {
    if (connection) await connection.rollback();
    registrarErrorRuta(error);
    if (error?.statusCode) return res.status(error.statusCode).json(cuerpoErrorUsuario(error));
    return res.status(500).json({ success: false, message: "Error interno del servidor" });
  } finally {
    if (connection) connection.release();
  }
}

// PUT /acompaniantes/:id con rol afiliado: los cambios sobre un familiar o
// acompañante NO se aplican directo. Quedan en un pedido PENDIENTE (o
// reemplazan al que ya había) que aprueba la departamental del titular
// (services/familiares-cambios.js) y se responde 202 {pendiente:true}. El front
// usa POST /familiares/:id/cambios; esto cubre a los clientes viejos. Si la
// persona es el propio afiliado, sólo se aplican los datos de su perfil
// (nombre, apellido, teléfono y contraseña), como en Mi perfil.
async function actualizarPersonaPorAfiliado(req, res, cabecera, personaId) {
  let persona = null;
  const body = req.body || {};
  if (["nombre", "apellido", "documento", "dni", "telefono"].some((campo) => body[campo] !== undefined)) {
    persona = body;
  } else if (Array.isArray(body.personas) && body.personas.length > 0) {
    persona = body.personas[0];
  }
  if (!persona || typeof persona !== "object") {
    return res.status(400).json({ success: false, message: "Faltan datos de la persona a actualizar" });
  }

  let connection;
  try {
    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    if (personaId === normalizarIdPositivo(cabecera.id)) {
      const cambios = {};
      for (const campo of ["nombre", "apellido", "telefono", "password"]) {
        if (persona[campo] !== undefined) cambios[campo] = persona[campo];
      }
      const resultado = await actualizarDatosUsuario(connection, {
        actor: cabecera,
        usuarioId: personaId,
        cambios,
        contexto: {
          origen: "acompaniantes",
          observaciones: "Datos propios actualizados desde Familiares y acompañantes",
          ...contextoDesdeRequest(req),
        },
      });
      await connection.commit();
      return res.status(200).json({
        success: true,
        message: resultado.cambios.length > 0 ? "Datos actualizados correctamente" : "No hay cambios para actualizar",
        ...resumenResultado(resultado),
      });
    }

    const resultado = await solicitarCambioFamiliar(connection, {
      actor: cabecera,
      personaId,
      datos: extraerDatosSolicitados(persona),
    });
    await connection.commit();
    return res.status(202).json({
      success: true,
      pendiente: true,
      message: `${resultado.reemplazada ? "Actualizamos tu pedido de cambios." : "Enviamos los cambios a tu departamental."} ` +
        "Quedan en revisión hasta que los apruebe; mientras tanto se usan los datos actuales.",
      ...resultado,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error?.statusCode) return res.status(error.statusCode).json(cuerpoErrorCambio(error));
    registrarErrorRuta(error);
    return res.status(500).json({ success: false, message: "Error interno del servidor" });
  } finally {
    if (connection) connection.release();
  }
}

router.put(["/acompaniantes", "/acompaniantes/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    const personaIdStaff = normalizarIdPositivo(req.params.id);
    if (personaIdStaff && ROLES_STAFF_EDICION_PERSONAS.includes(cabecera.rol)) {
      return await actualizarPersonaPorStaff(req, res, cabecera, personaIdStaff);
    }
    if (personaIdStaff && cabecera.rol === "afiliado") {
      return await actualizarPersonaPorAfiliado(req, res, cabecera, personaIdStaff);
    }
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      (cabecera.rol === "departamental" && tieneAreaTurismo(cabecera))
    ) {
      const { usuarioId, personas } = req.body;
      const specific_id = normalizarIdPositivo(req.params.id);

      // Con ID: admin / admin-central / departamental van por actualizarPersonaPorStaff
      // y el afiliado por actualizarPersonaPorAfiliado (pedido con aprobación).
      if (specific_id) {
        return res.status(401).json({ success: false, message: "No autorizado" });
      }

      // Lógica original cuando no viene ID específico
      if (!usuarioId || !personas || !Array.isArray(personas) || personas.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Faltan datos requeridos o el array de personas está vacío"
        });
      }

      const usuarioObjetivoId = normalizarIdPositivo(usuarioId);
      if (!usuarioObjetivoId) {
        return res.status(400).json({ success: false, message: "El usuario indicado no es válido" });
      }
      if (cabecera.rol === "afiliado" && Number(cabecera.id) !== usuarioObjetivoId) {
        return res.status(403).json({
          success: false,
          message: "No tienes permisos para modificar los datos de este usuario"
        });
      }

      let connection;
      try {
        connection = await mysqlConnection.promise().getConnection();
        await connection.beginTransaction();
        if (!(await puedeAccederUsuarioRelacionado(connection, cabecera, usuarioObjetivoId))) {
          throw crearErrorNegocio("No tienes permisos para modificar este grupo familiar", 403);
        }

        let usuariosModificados = 0;
        const errores = [];
        // Personas ya cargadas cuyos datos el afiliado quiso cambiar desde la
        // reserva: no se tocan (se piden desde Familiares y acompañantes y los
        // aprueba la departamental). crearOBuscarUsuariosReserva usa los datos de
        // la base para las personas existentes, así que la reserva no cambia.
        const ignoradas = [];
        // Staff: lo que devolvió actualizarDatosUsuario para cada persona.
        const advertencias = [];
        const propagaciones = [];
        const reservasAfectadas = [];

        // Procesar cada persona
        for (const [indicePersona, persona] of personas.entries()) {
          try {
            if (!persona || typeof persona !== "object") {
              errores.push(`Persona ${indicePersona + 1}: datos inválidos`);
              continue;
            }
            if (!persona.dni) {
              errores.push(`Persona ${persona.nombre} ${persona.apellido}: DNI es requerido`);
              continue;
            }

            // Buscar usuario por documento y obtener todos sus datos para el historial
            const [usuarioExistente] = await connection.query(
              `SELECT * FROM usuario WHERE documento = ?`,
              [String(persona.dni).replace(/[\s.-]/g, "")]
            );

            if (usuarioExistente.length === 0) {
              continue;
            }

            const usuario = usuarioExistente[0];

            if (cabecera.rol !== "afiliado") {
              // Staff (admin / departamental con área Turismo): cada persona ya
              // cargada pasa por actualizarDatosUsuario (services/usuarios-datos.js),
              // igual que PUT /acompaniantes/:id: autoriza con puedeGestionarUsuario
              // (una departamental no edita a otro miembro del staff ni a personas
              // de otra sede), aplica las reglas de tipo / edad / parentesco, deja
              // historial estricto y propaga a los otros módulos. Cada persona va
              // en su propio SAVEPOINT: si una falla se revierte sólo lo suyo y
              // se informa en `errores`, como antes.
              const idOpcional = (valor) => (
                valor === undefined || valor === null || valor === "" || Number(valor) === 0 ? undefined : valor
              );
              const textoOpcional = (valor) => (
                valor === undefined || valor === null || String(valor).trim() === "" ? undefined : valor
              );
              const fechaStaff = textoOpcional(persona.fechaNacimiento);
              const cambiosPersona = {
                nombre: persona.nombre,
                apellido: persona.apellido,
                fecha_nacimiento: fechaStaff === undefined ? undefined : (formatearFechaSQL(fechaStaff) || fechaStaff),
                // Teléfono vacío = no se toca (el formulario lo manda vacío cuando
                // la persona no tenía uno cargado).
                telefono: textoOpcional(persona.telefono),
                tipo_persona_id: idOpcional(persona.tipoPersonaId),
                parentesco_id: idOpcional(persona.parentescoId),
              };
              // Elegir un parentesco al cargar un viaje no debe sumar ni sacar a
              // alguien del grupo familiar (afecta su coseguro como familiar a
              // cargo): si el cambio alteraría es_familiar, no se aplica acá.
              if (
                cambiosPersona.parentesco_id !== undefined &&
                usuario.usuario_familiar_id &&
                esFamiliarPorParentesco(normalizarIdPositivo(cambiosPersona.parentesco_id)) !== (usuario.es_familiar === "S" ? "S" : "N")
              ) {
                cambiosPersona.parentesco_id = undefined;
                advertencias.push({
                  codigo: "VINCULO_NO_CAMBIADO_DESDE_RESERVA",
                  mensaje: `El parentesco de ${usuario.nombre} ${usuario.apellido} no se cambió desde la reserva porque la sumaría o la sacaría del grupo familiar. Cambialo desde su ficha.`,
                  persona_id: Number(usuario.id),
                });
              }
              const savepoint = `acompaniante_${indicePersona}`;
              await connection.query(`SAVEPOINT ${savepoint}`);
              try {
                const resultadoPersona = await actualizarDatosUsuario(connection, {
                  actor: cabecera,
                  usuarioId: usuario.id,
                  cambios: cambiosPersona,
                  contexto: {
                    origen: "acompaniantes",
                    observaciones: "Datos actualizados por el personal al cargar una reserva",
                    ...contextoDesdeRequest(req),
                  },
                });
                await connection.query(`RELEASE SAVEPOINT ${savepoint}`);
                if (resultadoPersona.cambios.length > 0) usuariosModificados++;
                const personaId = Number(usuario.id);
                advertencias.push(...resultadoPersona.advertencias.map((aviso) => ({ ...aviso, persona_id: personaId })));
                propagaciones.push(...resultadoPersona.propagaciones);
                reservasAfectadas.push(...resultadoPersona.reservasAfectadas.map((reserva) => ({ ...reserva, persona_id: personaId })));
              } catch (errorPersona) {
                // Un deadlock revierte la transacción entera (y con ella el
                // SAVEPOINT): seguir el loop escribiría en autocommit. Se aborta
                // todo el pedido y el catch de la transacción hace rollback.
                if (!errorPersona?.statusCode && (errorPersona?.errno === 1213 || errorPersona?.code === "ER_LOCK_DEADLOCK")) {
                  errorPersona.abortarMasivo = true;
                  throw errorPersona;
                }
                try {
                  await connection.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
                } catch (errorRollback) {
                  errorRollback.abortarMasivo = true;
                  throw errorRollback;
                }
                if (!errorPersona?.statusCode) registrarErrorRuta(errorPersona);
                errores.push(
                  `Persona ${persona.nombre} ${persona.apellido}: ` +
                    (errorPersona?.statusCode ? errorPersona.message : "no se pudo actualizar")
                );
              }
              continue;
            }

            // Afiliado: verificar permisos
            const tienePermisos = await puedeAccederUsuarioRelacionado(connection, cabecera, usuario.id);

            if (!tienePermisos) {
              errores.push(`Persona ${persona.nombre} ${persona.apellido}: No tienes permisos para modificar este usuario`);
              continue;
            }

            // Función auxiliar para normalizar fechas
            const normalizarFecha = (fecha) => formatearFechaSQL(fecha);
            let fechaNacimiento = normalizarFecha(persona.fechaNacimiento);
            let parentescoId = persona.parentescoId ? normalizarIdPositivo(persona.parentescoId) : null;
            let tipoPersonaId = normalizarIdPositivo(persona.tipoPersonaId);
            if (!fechaNacimiento || !tipoPersonaId || (persona.parentescoId && !parentescoId)) {
              errores.push(`Persona ${persona.nombre} ${persona.apellido}: fecha, parentesco o tipo inválido`);
              continue;
            }
            fechaNacimiento = normalizarFecha(usuario.fecha_nacimiento);
            parentescoId = normalizarIdPositivo(usuario.parentesco_id);
            tipoPersonaId = normalizarIdPositivo(usuario.tipo_persona_id);

            // Función auxiliar para normalizar teléfonos
            const normalizarTelefono = (telefono) => {
              return String(telefono || '').trim();
            };

            // Preparar campos para comparar cambios
            const cambios = [];

            if (usuario.nombre !== persona.nombre) {
              cambios.push({
                campo: 'nombre',
                valorAnterior: usuario.nombre,
                valorNuevo: persona.nombre
              });
            }

            if (usuario.apellido !== persona.apellido) {
              cambios.push({
                campo: 'apellido',
                valorAnterior: usuario.apellido,
                valorNuevo: persona.apellido
              });
            }

            if (normalizarFecha(usuario.fecha_nacimiento) !== fechaNacimiento) {
              cambios.push({
                campo: 'fecha_nacimiento',
                valorAnterior: normalizarFecha(usuario.fecha_nacimiento),
                valorNuevo: fechaNacimiento
              });
            }

            if (normalizarTelefono(usuario.telefono) !== normalizarTelefono(persona.telefono)) {
              cambios.push({
                campo: 'telefono',
                valorAnterior: usuario.telefono,
                valorNuevo: persona.telefono || null
              });
            }

            if (Number(usuario.parentesco_id || 0) !== Number(parentescoId || 0)) {
              cambios.push({
                campo: 'parentesco_id',
                valorAnterior: usuario.parentesco_id,
                valorNuevo: parentescoId
              });
            }

            if (Number(usuario.tipo_persona_id) !== tipoPersonaId) {
              cambios.push({
                campo: 'tipo_persona_id',
                valorAnterior: usuario.tipo_persona_id,
                valorNuevo: tipoPersonaId
              });
            }

            // El afiliado nunca actualiza personas existentes desde la reserva.
            if (cambios.length > 0) {
              ignoradas.push({
                persona_id: usuario.id,
                dni: String(persona.dni),
                nombre: usuario.nombre,
                apellido: usuario.apellido,
                campos: cambios.map(({ campo }) => campo),
              });
            }
          } catch (personaError) {
            if (personaError?.abortarMasivo) throw personaError;
            errores.push(`Error procesando ${persona.nombre} ${persona.apellido}: ${personaError.message}`);
          }
        }

        await connection.commit();

        const success = usuariosModificados > 0;
        let message = "";

        if (cabecera.rol === "afiliado") {
          message = ignoradas.length > 0
            ? "Los datos de las personas ya cargadas no se cambian desde la reserva: si algo cambió, pedilo desde Familiares y acompañantes y tu departamental lo revisa."
            : "No hay datos para actualizar";
          if (errores.length > 0) message += `. Errores: ${errores.join('; ')}`;
        } else if (success) {
          message = `Se actualizaron ${usuariosModificados} usuario(s) correctamente`;
          if (errores.length > 0) {
            message += `. Errores: ${errores.join('; ')}`;
          }
        } else {
          if (errores.length > 0) {
            message = `No se pudo actualizar ningún usuario. Errores: ${errores.join('; ')}`;
          } else {
            message = "No se encontraron usuarios para actualizar o no había cambios";
          }
        }

        // crear-reserva sólo mira `success` (y sigue igual si falla): el resto
        // es informativo. errores/advertencias/propagaciones/reservasAfectadas
        // sólo traen datos para el staff.
        res.status(200).json({
          success,
          message,
          actualizadas: usuariosModificados,
          ignoradas,
          errores,
          advertencias,
          propagaciones,
          reservasAfectadas,
        });

      } catch (transactionError) {
        if (connection) {
          await connection.rollback();
        }
        throw transactionError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json({
        success: false,
        message: "No autorizado"
      });
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    res.status(500).json({
      success: false,
      message: "Error interno del servidor"
    });
  }
});

router.get("/regimen", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);
  if (
    (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) && tieneAreaTurismo(cabecera)
  ) {
    try {
      const servicioId = req.query.servicio;
      if (!servicioId) {
        return res.status(400).json("Falta el parámetro 'servicio'");
      }
      const [rows] = await mysqlConnection
        .promise()
        .query(
          `SELECT r.id, r.nombre
           FROM regimen r
           INNER JOIN servicio_regimen sr ON r.id = sr.regimen_id
           WHERE sr.servicio_id = ?
           ORDER BY r.nombre ASC`,
          [servicioId]
        );
      res.status(200).json(rows);
    } catch (error) {
      registrarErrorRuta(error);
      res.status(500).json("Error al obtener los regimenes");
    }
  } else {
    res.status(401).json("No autorizado");
  }
});

router.get("/tipo_persona", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "admin-central" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) {
      const [rows] = await mysqlConnection
        .promise()
        .query("SELECT id, nombre FROM tipo_persona order by nombre asc");
      res.status(200).json(rows);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los tipos de persona");
  }
});

router.get("/parentesco", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "admin-central" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) {
      const [rows] = await mysqlConnection
        .promise()
        .query("SELECT id, nombre FROM parentesco order by nombre asc");
      res.status(200).json(rows);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los parentescos");
  }
});

router.get("/departamental", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    // Los roles centrales la necesitan para filtrar e importar afiliados.
    if (!["admin", "admin-central", "auditor"].includes(cabecera.rol)) {
      return res.status(401).json("No autorizado");
    }

    const query = `
      SELECT 
        id,
        nombre,
        direccion,
        localidad,
        provincia,
        ST_Y(coordenadas) AS latitud,
        ST_X(coordenadas) AS longitud,
        habilitado,
        DATE_FORMAT(fecha_creacion, '%d/%m/%Y %T') AS fecha_creacion,
        DATE_FORMAT(fecha_modificacion, '%d/%m/%Y %T') AS fecha_modificacion
      FROM departamental
    `;

    const [rows] = await mysqlConnection.promise().query(query);

    res.status(200).json(rows);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

router.post("/tabla/departamentales", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);

    // Solo admin puede consultar la tabla completa
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    let buscar = req.query.search;
    const paginacion = normalizarPaginacion(req.query, 10);
    if (!paginacion) return res.status(400).json("La paginación es inválida");
    const { page, pageSize: resultsPerPage, start } = paginacion;

    const columnasOrdenDepartamentales = {
      id: "d.id",
      nombre: "d.nombre",
      direccion: "d.direccion",
      localidad: "d.localidad",
      provincia: "d.provincia",
      habilitado: "d.habilitado",
      fecha_creacion: "d.fecha_creacion",
      fecha_modificacion: "d.fecha_modificacion",
    };
    const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenDepartamentales, req.query.orderBy)
      ? req.query.orderBy
      : "fecha_creacion";
    const orderBy = columnasOrdenDepartamentales[orderByKey];
    const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

    // Obtener filtros del body
    const filters = req.body || {};
    const { habilitado, fecha_creacion_minima, fecha_creacion_maxima } = filters;

    const queryOrderBy = `${orderBy} ${orderType}`;

    // Filtro de búsqueda general
    let queryBuscar = "";
    const queryBuscarParams = [];
    if (buscar) {
      const like = `%${buscar}%`;
      queryBuscar = `AND (CAST(d.id AS CHAR) LIKE ? OR d.nombre LIKE ? OR d.direccion LIKE ? OR d.localidad LIKE ? OR d.provincia LIKE ?)`;
      queryBuscarParams.push(...Array(5).fill(like));
    }

    // Construcción de filtros específicos
    let whereConditions = [];
    let queryParams = [];

    // Filtro por habilitado
    if (habilitado === 'Y' || habilitado === 'N') {
      whereConditions.push(`d.habilitado = ?`);
      queryParams.push(habilitado);
    }

    // Filtro por fecha de creación mínima
    if (fecha_creacion_minima) {
      whereConditions.push(`DATE(d.fecha_creacion) >= ?`);
      queryParams.push(fecha_creacion_minima);
    }

    // Filtro por fecha de creación máxima
    if (fecha_creacion_maxima) {
      whereConditions.push(`DATE(d.fecha_creacion) <= ?`);
      queryParams.push(fecha_creacion_maxima);
    }

    // Construcción de la cláusula WHERE
    let whereClause = "";
    if (whereConditions.length > 0) {
      whereClause = "AND " + whereConditions.join(" AND ");
    }

    let query = `
      SELECT
        d.id,
        d.nombre,
        d.direccion,
        d.localidad,
        d.provincia,
        d.habilitado,
        DATE_FORMAT(d.fecha_creacion, '%d/%m/%Y %T') AS fecha_creacion
      FROM departamental d
      WHERE 1=1
        ${queryBuscar}
        ${whereClause}
      ORDER BY ${queryOrderBy}, d.id DESC
      LIMIT ${start}, ${resultsPerPage}
    `;

    const [rows] = await mysqlConnection.promise().execute(query, [...queryBuscarParams, ...queryParams]);

    // Query para contar el total de registros
    let countQuery = `
      SELECT COUNT(*) AS count
      FROM departamental d
      WHERE 1=1
        ${queryBuscar}
        ${whereClause}
    `;

    const [countRows] = await mysqlConnection.promise().execute(countQuery, [...queryBuscarParams, ...queryParams]);

    const numOfResults = countRows[0].count;
    const numOfPages = Math.ceil(numOfResults / resultsPerPage);

    res.json({
      results: rows,
      numOfPages,
      totalItems: numOfResults,
      page: page - 1,
      orderBy: orderByKey,
      orderType,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

// GET /departamental/:id - Obtiene una departamental por ID
router.get("/departamental/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const { id } = req.params;

    const query = `
      SELECT
        id,
        nombre,
        direccion,
        localidad,
        provincia,
        ST_Y(coordenadas) AS latitud,
        ST_X(coordenadas) AS longitud,
        habilitado,
        DATE_FORMAT(fecha_creacion, '%d/%m/%Y %T') AS fecha_creacion,
        DATE_FORMAT(fecha_modificacion, '%d/%m/%Y %T') AS fecha_modificacion
      FROM departamental
      WHERE id = ?
    `;

    const [rows] = await mysqlConnection.promise().execute(query, [id]);

    if (rows.length === 0) {
      return res.status(404).json("Departamental no encontrada");
    }

    res.status(200).json(rows[0]);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

// Función auxiliar para guardar historial de cambios en departamentales
async function guardarHistorialDepartamental(connection, departamentalId, usuarioId, operacion, campoAfectado, valorAnterior, valorNuevo) {
  try {
    await connection.query(
      `INSERT INTO historial_departamental
       (departamental_id, usuario_id, operacion, campo_afectado, valor_anterior, valor_nuevo, fecha_cambio)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [departamentalId, usuarioId, operacion, campoAfectado, valorAnterior, valorNuevo]
    );
  } catch (error) {
    console.error("Error al guardar historial departamental:", error);
    // No lanzamos el error para que no afecte la operación principal
  }
}

// POST /departamental - Crea una nueva departamental
router.post("/departamental", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const { nombre, direccion, localidad, provincia, latitud, longitud, habilitado } = req.body;

    // Validaciones
    if (!nombre || !direccion || !localidad || !provincia || latitud === undefined || longitud === undefined || !habilitado) {
      return res.status(400).json("Faltan campos obligatorios");
    }

    if (habilitado !== 'Y' && habilitado !== 'N') {
      return res.status(400).json("El campo habilitado debe ser 'Y' o 'N'");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    try {
      const query = `
        INSERT INTO departamental (nombre, direccion, localidad, provincia, coordenadas, habilitado, fecha_creacion, fecha_modificacion)
        VALUES (?, ?, ?, ?, POINT(?, ?), ?, NOW(), NOW())
      `;

      const [result] = await connection.query(query, [
        nombre,
        direccion,
        localidad,
        provincia,
        longitud,
        latitud,
        habilitado
      ]);

      const departamentalId = result.insertId;

      // Guardar historial de creación
      await guardarHistorialDepartamental(
        connection,
        departamentalId,
        cabecera.id,
        'CREATE',
        'departamental',
        null,
        JSON.stringify({
          nombre,
          direccion,
          localidad,
          provincia,
          latitud,
          longitud,
          habilitado
        })
      );

      // Obtener la departamental recién creada
      const selectQuery = `
        SELECT
          id,
          nombre,
          direccion,
          localidad,
          provincia,
          ST_Y(coordenadas) AS latitud,
          ST_X(coordenadas) AS longitud,
          habilitado,
          DATE_FORMAT(fecha_creacion, '%d/%m/%Y %T') AS fecha_creacion,
          DATE_FORMAT(fecha_modificacion, '%d/%m/%Y %T') AS fecha_modificacion
        FROM departamental
        WHERE id = ?
      `;

      const [rows] = await connection.query(selectQuery, [departamentalId]);

      await connection.commit();
      connection.release();

      res.status(201).json(rows[0]);
    } catch (error) {
      await connection.rollback();
      connection.release();
      throw error;
    }
  } catch (error) {
    if (connection) {
      connection.release();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

// PUT /departamental/:id - Actualiza una departamental existente
router.put("/departamental/:id", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const { id } = req.params;
    const { nombre, direccion, localidad, provincia, latitud, longitud, habilitado } = req.body;

    // Validaciones
    if (!nombre || !direccion || !localidad || !provincia || latitud === undefined || longitud === undefined || !habilitado) {
      return res.status(400).json("Faltan campos obligatorios");
    }

    if (habilitado !== 'Y' && habilitado !== 'N') {
      return res.status(400).json("El campo habilitado debe ser 'Y' o 'N'");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    try {
      // Verificar que la departamental existe y obtener datos anteriores
      const checkQuery = `
        SELECT
          nombre,
          direccion,
          localidad,
          provincia,
          ST_Y(coordenadas) AS latitud,
          ST_X(coordenadas) AS longitud,
          habilitado
        FROM departamental
        WHERE id = ?
      `;
      const [existing] = await connection.query(checkQuery, [id]);

      if (existing.length === 0) {
        connection.release();
        return res.status(404).json("Departamental no encontrada");
      }

      const datosAnteriores = existing[0];

      // Actualizar la departamental
      const query = `
        UPDATE departamental
        SET nombre = ?,
            direccion = ?,
            localidad = ?,
            provincia = ?,
            coordenadas = POINT(?, ?),
            habilitado = ?,
            fecha_modificacion = NOW()
        WHERE id = ?
      `;

      await connection.query(query, [
        nombre,
        direccion,
        localidad,
        provincia,
        longitud,
        latitud,
        habilitado,
        id
      ]);

      // Registrar cambios individuales en el historial
      if (datosAnteriores.nombre !== nombre) {
        await guardarHistorialDepartamental(
          connection,
          id,
          cabecera.id,
          'UPDATE',
          'nombre',
          datosAnteriores.nombre,
          nombre
        );
      }

      if (datosAnteriores.direccion !== direccion) {
        await guardarHistorialDepartamental(
          connection,
          id,
          cabecera.id,
          'UPDATE',
          'direccion',
          datosAnteriores.direccion,
          direccion
        );
      }

      if (datosAnteriores.localidad !== localidad) {
        await guardarHistorialDepartamental(
          connection,
          id,
          cabecera.id,
          'UPDATE',
          'localidad',
          datosAnteriores.localidad,
          localidad
        );
      }

      if (datosAnteriores.provincia !== provincia) {
        await guardarHistorialDepartamental(
          connection,
          id,
          cabecera.id,
          'UPDATE',
          'provincia',
          datosAnteriores.provincia,
          provincia
        );
      }

      if (parseFloat(datosAnteriores.latitud) !== parseFloat(latitud) ||
          parseFloat(datosAnteriores.longitud) !== parseFloat(longitud)) {
        await guardarHistorialDepartamental(
          connection,
          id,
          cabecera.id,
          'UPDATE',
          'coordenadas',
          JSON.stringify({
            latitud: datosAnteriores.latitud,
            longitud: datosAnteriores.longitud
          }),
          JSON.stringify({ latitud, longitud })
        );
      }

      if (datosAnteriores.habilitado !== habilitado) {
        await guardarHistorialDepartamental(
          connection,
          id,
          cabecera.id,
          'UPDATE',
          'habilitado',
          datosAnteriores.habilitado,
          habilitado
        );
      }

      // Obtener la departamental actualizada
      const selectQuery = `
        SELECT
          id,
          nombre,
          direccion,
          localidad,
          provincia,
          ST_Y(coordenadas) AS latitud,
          ST_X(coordenadas) AS longitud,
          habilitado,
          DATE_FORMAT(fecha_creacion, '%d/%m/%Y %T') AS fecha_creacion,
          DATE_FORMAT(fecha_modificacion, '%d/%m/%Y %T') AS fecha_modificacion
        FROM departamental
        WHERE id = ?
      `;

      const [rows] = await connection.query(selectQuery, [id]);

      await connection.commit();
      connection.release();

      res.status(200).json(rows[0]);
    } catch (error) {
      await connection.rollback();
      connection.release();
      throw error;
    }
  } catch (error) {
    if (connection) {
      connection.release();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

router.post("/tabla/temporadas", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);
  let buscar = req.query.search;
  const filters = req.body || {};
  const fecha_incio = filters.startDate || "2023-01-01";
  const fecha_fin = filters.endDate || "2070-12-31";
  const fromDate = normalizarFechaCivil(fecha_incio);
  const toDate = normalizarFechaCivil(fecha_fin);
  if (!fromDate || !toDate || fromDate > toDate) {
    return res.status(422).json("El rango de fechas no es valido");
  }

  let queryBuscar = "";
  if (
    cabecera.rol === "admin"
  ) {
    const paginacion = normalizarPaginacion(req.query, 10);
    if (!paginacion) return res.status(400).json("La paginación es inválida");
    const { page, pageSize: resultsPerPage, start } = paginacion;

    const columnasOrdenTemporadas = {
      id: "temporada_tarifa.id",
      nombre: "temporada_tarifa.nombre",
      fecha_inicio: "temporada_tarifa.fecha_inicio",
      fecha_fin: "temporada_tarifa.fecha_fin",
    };
    const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenTemporadas, req.query.orderBy)
      ? req.query.orderBy
      : "id";
    const orderBy = columnasOrdenTemporadas[orderByKey];
    const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

    const queryOrderBy = `${orderBy} ${orderType}`;
    
    const querySearchParams = [];
    if (buscar) {
      const like = `%${buscar}%`;
      queryBuscar = `AND (CAST(id AS CHAR) LIKE ? OR nombre LIKE ? OR DATE_FORMAT(fecha_inicio, '%d/%m/%Y') LIKE ?
        OR DATE_FORMAT(fecha_fin, '%d/%m/%Y') LIKE ?
        OR (CASE WHEN fecha_fin < CURDATE() THEN 'Finalizada' WHEN fecha_inicio > CURDATE() THEN 'Futura' ELSE 'Activa' END) LIKE ?)`;
      querySearchParams.push(...Array(5).fill(like));
    }

    const queryParams = [...querySearchParams];
    let query = `
      SELECT DATE_FORMAT(fecha_inicio, '%d/%m/%Y') AS fecha_inicio, 
             nombre AS nombre, 
             id AS id, 
             DATE_FORMAT(fecha_fin, '%d/%m/%Y') AS fecha_fin
      FROM temporada_tarifa
      WHERE 1=1 
        AND COALESCE(origen, 'GENERAL') = 'GENERAL'
        ${queryBuscar}
        ${fromDate ? "AND fecha_inicio >= ?" : ""}
        ${toDate ? "AND fecha_fin <= ?" : ""}
    `;

    if (fromDate) {
      queryParams.push(fromDate);
    }

    if (toDate) {
      queryParams.push(toDate);
    }

    query += ` ORDER BY ${queryOrderBy}, temporada_tarifa.id DESC LIMIT ${start}, ${resultsPerPage}`;

    try {
      const [rows] = await mysqlConnection.promise().execute(query, queryParams);

      const [countRows] = await mysqlConnection.promise().execute(
        `
        SELECT COUNT(*) AS count
        FROM temporada_tarifa
        WHERE 1=1 
          AND COALESCE(origen, 'GENERAL') = 'GENERAL'
          ${queryBuscar}
          ${fromDate ? "AND fecha_inicio >= ?" : ""}
          ${toDate ? "AND fecha_fin <= ?" : ""}
        `,
        queryParams
      );

      const numOfResults = countRows[0].count;
      const numOfPages = Math.ceil(numOfResults / resultsPerPage);

      res.json({
        results: rows,
        numOfPages,
        totalItems: numOfResults,
        page: page - 1,
        orderBy: orderByKey,
        orderType,
      });
    } catch (error) {
      registrarErrorRuta(error);
      res.status(500).json("Error interno");
    }
  } else {
    res.status(401).json("No autorizado");
  }
});

router.post("/tabla/reservas", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);
  const rolesPermitidos = ["admin", "admin-central", "departamental"];
  if (!rolesPermitidos.includes(cabecera.rol) || !tieneAreaTurismo(cabecera)) {
    return res.status(403).json("No autorizado");
  }

  const departamentalId =
    cabecera.rol === "departamental" ? normalizarIdPositivo(cabecera.departamental_id) : null;
  if (cabecera.rol === "departamental" && !departamentalId) {
    return res.status(403).json("No autorizado");
  }

  let buscar = req.query.search;
  const filters = req.body || {};
  // Filtro por estado de reserva (nombre en estado_reserva). "Todas" = sin filtro.
  const estadoFiltro =
    typeof filters.estado === "string" && filters.estado.trim() !== "" && filters.estado !== "Todas"
      ? filters.estado.trim()
      : null;
  // Selects rápidos del listado: departamental del afiliado (sólo admin; la
  // departamental ya ve únicamente la suya) y servicio reservado.
  const departamentalFiltro =
    ["admin", "admin-central"].includes(cabecera.rol) ? normalizarIdPositivo(filters.departamental_id) : null;
  const servicioFiltro = normalizarIdPositivo(filters.servicio_id);
  const fecha_incio = filters.startDate || "2023-01-01";
  const fecha_fin = filters.endDate || "2070-12-31";
  const fromDate = normalizarFechaCivil(fecha_incio);
  const toDate = normalizarFechaCivil(fecha_fin);
  if (!fromDate || !toDate || fromDate > toDate) {
    return res.status(422).json("El rango de fechas no es valido");
  }

  let queryBuscar = "";
  // La página es 1-based; se clampa para que un page=0 o inválido nunca
  // genere un LIMIT negativo (error de sintaxis SQL).
  const paginacion = normalizarPaginacion(req.query, 10);
  if (!paginacion) return res.status(400).json("La paginación es inválida");
  const { page, pageSize: resultsPerPage, start } = paginacion;

  const columnasOrdenReservas = {
    id: "r.id",
    estado: "er.nombre",
    modalidad: "COALESCE(r.modalidad, 'FECHA_LIBRE')",
    servicio: "COALESCE(s.nombre, 'Convenio hotelero')",
    recurso: "COALESCE(rec.nombre, ch.nombre, 'Pendiente de adjudicación')",
    afiliado: "CONCAT_WS(', ', u.apellido, u.nombre)",
    fecha_inicio: "r.fecha_inicio",
    fecha_fin: "r.fecha_fin",
    fecha_creacion: "r.fecha_creacion",
    observaciones: "COALESCE(r.observaciones, '')",
    importe: "COALESCE(r.precio_total, 0)",
  };
  const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenReservas, req.query.orderBy)
    ? req.query.orderBy
    : "fecha_inicio";
  const orderBy = columnasOrdenReservas[orderByKey];
  const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

  const queryOrderBy = `${orderBy} ${orderType}`;

  const querySearchParams = [];
  // El código de la reserva con o sin guion ("T-41", "T41") o el "#41" del staff
  // trae esa reserva y nada más; el número solo y el texto libre buscan amplio.
  const codigo = buscar ? leerCodigoBuscado(buscar, "T") : null;
  if (codigo) {
    queryBuscar = "AND r.id = ?";
    querySearchParams.push(codigo.id);
  } else if (buscar) {
    const like = `%${buscar}%`;
    queryBuscar = `AND (CAST(r.id AS CHAR) LIKE ? OR er.nombre LIKE ? OR r.modalidad LIKE ?
      OR s.nombre LIKE ? OR rec.nombre LIKE ? OR ch.nombre LIKE ? OR ch.ciudad LIKE ? OR ch.provincia LIKE ?
      OR bf.nombre LIKE ? OR CAST(u.documento AS CHAR) LIKE ? OR DATE_FORMAT(r.fecha_inicio, '%d/%m/%Y') LIKE ?
      OR DATE_FORMAT(r.fecha_fin, '%d/%m/%Y') LIKE ? OR DATE_FORMAT(r.fecha_creacion, '%d/%m/%Y') LIKE ?
      OR r.observaciones LIKE ?
      OR CAST((SELECT COUNT(*) FROM reserva_observacion ro_busqueda WHERE ro_busqueda.reserva_id = r.id) AS CHAR) LIKE ?
      OR u.apellido LIKE ? OR u.nombre LIKE ? OR CONCAT_WS(' ', u.nombre, u.apellido) LIKE ?
      OR CONCAT_WS(', ', u.apellido, u.nombre) LIKE ?)`;
    querySearchParams.push(...Array(19).fill(like));
  }

  const queryParams = [...querySearchParams];
  const soloAtipicas = filters.operacion_atipica === true ? "AND EXISTS (SELECT 1 FROM recepcion_reserva_evento e WHERE e.reserva_id = r.id)" : "";
  const fechaFinVisible = require("../services/recepcion").fechaFinVisibleSql("re");
  const joinRecepcion = "LEFT JOIN recepcion_reserva_evento re ON re.id=(SELECT MAX(ev.id) FROM recepcion_reserva_evento ev WHERE ev.reserva_id=r.id)";
  let query = `
    SELECT 
      r.id,
      COALESCE(er.nombre, 'Sin estado') AS estado,
      COALESCE(s.nombre, 'Convenio hotelero') AS servicio,
      COALESCE(rec.nombre, ch.nombre, IF(re.id IS NULL,'Pendiente de adjudicación','Sin recurso')) AS recurso,
      JSON_UNQUOTE(JSON_EXTRACT(re.actual,'$.tipo')) AS tipo_predio,
      COALESCE(r.modalidad, 'FECHA_LIBRE') AS modalidad,
      bf.nombre AS bloque,
      u.documento AS afiliado,
      u.nombre AS afiliado_nombre,
      u.apellido AS afiliado_apellido,
      DATE_FORMAT(r.fecha_inicio, '%d/%m/%Y') AS fecha_inicio,
      DATE_FORMAT(${fechaFinVisible}, '%d/%m/%Y') AS fecha_fin,
      COALESCE(r.observaciones, '') AS observaciones,
      DATE_FORMAT(r.fecha_creacion, '%d/%m/%Y') AS fecha_creacion,
      r.precio_total AS importe,
      (SELECT COUNT(*) FROM reserva_observacion ro WHERE ro.reserva_id = r.id) AS mensajes,
      -- «Pendiente de firma»: hasta cuándo puede firmar la persona afiliada (NULL en los demás).
      (SELECT f.vence_en FROM reserva_firma_afiliado f
        WHERE f.reserva_id = r.id AND f.decision = 'PENDIENTE') AS firma_vence_en
    FROM reserva r
    INNER JOIN estado_reserva er ON r.estado_reserva_id = er.id
    LEFT JOIN recurso rec ON r.recurso_id = rec.id
    LEFT JOIN servicio s ON s.id = COALESCE(r.servicio_id, rec.servicio_id)
    LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
    LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
    INNER JOIN usuario u ON r.usuario_id = u.id
    ${joinRecepcion}
    WHERE er.nombre <> 'Pendiente_Aprobacion_Titular' ${soloAtipicas}
      ${queryBuscar}
      ${fromDate ? "AND r.fecha_inicio >= ?" : ""}
      ${toDate ? `AND ${fechaFinVisible} <= ?` : ""}
      ${estadoFiltro ? "AND er.nombre = ?" : ""}
      ${departamentalFiltro ? "AND u.departamental_id = ?" : ""}
      ${servicioFiltro ? "AND s.id = ?" : ""}
  `;

  if (fromDate) {
    queryParams.push(fromDate);
  }
  if (toDate) {
    queryParams.push(toDate);
  }
  if (estadoFiltro) {
    queryParams.push(estadoFiltro);
  }
  if (departamentalFiltro) {
    queryParams.push(departamentalFiltro);
  }
  if (servicioFiltro) {
    queryParams.push(servicioFiltro);
  }

  if (cabecera.rol === "departamental") {
    query += " AND u.departamental_id = ?";
    queryParams.push(departamentalId);
  }

  query += ` ORDER BY ${queryOrderBy}, r.id DESC LIMIT ${start}, ${resultsPerPage}`;

  try {
    const [rows] = await mysqlConnection.promise().execute(query, queryParams);

    // Construye los parámetros para el countQuery de forma independiente
    const countParams = [...querySearchParams];
    if (fromDate) countParams.push(fromDate);
    if (toDate) countParams.push(toDate);
    if (estadoFiltro) countParams.push(estadoFiltro);
    if (departamentalFiltro) countParams.push(departamentalFiltro);
    if (servicioFiltro) countParams.push(servicioFiltro);
    if (cabecera.rol === "departamental") countParams.push(departamentalId);

    let countQuery = `
      SELECT COUNT(*) AS count
      FROM reserva r
      INNER JOIN estado_reserva er ON r.estado_reserva_id = er.id
      LEFT JOIN recurso rec ON r.recurso_id = rec.id
      LEFT JOIN servicio s ON s.id = COALESCE(r.servicio_id, rec.servicio_id)
      LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
      LEFT JOIN bloque_fecha bf ON bf.id = r.bloque_fecha_id
      INNER JOIN usuario u ON r.usuario_id = u.id
      ${joinRecepcion}
      WHERE er.nombre <> 'Pendiente_Aprobacion_Titular' ${soloAtipicas}
        ${queryBuscar}
        ${fromDate ? "AND r.fecha_inicio >= ?" : ""}
        ${toDate ? `AND ${fechaFinVisible} <= ?` : ""}
        ${estadoFiltro ? "AND er.nombre = ?" : ""}
        ${departamentalFiltro ? "AND u.departamental_id = ?" : ""}
        ${servicioFiltro ? "AND s.id = ?" : ""}
        ${cabecera.rol === "departamental" ? "AND u.departamental_id = ?" : ""}
    `;

    const [countRows] = await mysqlConnection.promise().execute(countQuery, countParams);

    const numOfResults = countRows[0].count;
    const numOfPages = Math.ceil(numOfResults / resultsPerPage);

    res.json({
      results: rows,
      numOfPages,
      totalItems: numOfResults,
      page: page - 1,
      orderBy: orderByKey,
      orderType,
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

// ---------------------------------------------------------------------------
// MIS GESTIONES (rol afiliado): vista unificada de las reservas de turismo y
// las solicitudes de coseguro médico del usuario logueado.
// Los códigos se devuelven con prefijo por módulo: T-<id> (turismo) y C-<id> (coseguro).
// ---------------------------------------------------------------------------

// Colores pastel para los estados de reserva (misma estética que coseguro_estado)
const COLORES_ESTADO_RESERVA = {
  "Pendiente_Aprobacion_Titular": { color: "#FEF3C7", color_texto: "#92400E" },
  // Pide una acción de la persona afiliada (como la propuesta de convenio).
  "Pendiente de firma": { color: "#FFF1DB", color_texto: "#B45309" },
  "Iniciada": { color: "#E3F2FD", color_texto: "#1565C0" },
  "Verificada": { color: "#FEF9C3", color_texto: "#A16207" },
  "Aprobada": { color: "#D1FAE5", color_texto: "#047857" },
  "Rechazada": { color: "#FEE2E2", color_texto: "#B91C1C" },
  "Cancelada": { color: "#F1F5F9", color_texto: "#475569" },
  // Rechazada porque no se firmó a tiempo: no la rechazó nadie, se dio de baja sola.
  "Vencida": { color: "#F1F5F9", color_texto: "#475569" },
  "Utilizada": { color: "#E5E7EB", color_texto: "#374151" },
  "Solicitud sorteo": { color: "#EDE9FE", color_texto: "#6D28D9" },
  "Adjudicada": { color: "#DCFCE7", color_texto: "#15803D" },
  "No adjudicada": { color: "#FFE4E6", color_texto: "#BE123C" },
  "Solicitud convenio": { color: "#E0E7FF", color_texto: "#4338CA" },
  "Propuesta convenio": { color: "#FFF1DB", color_texto: "#B45309" },
  "Convenio aceptado": { color: "#D1FAE5", color_texto: "#047857" },
  "Convenio rechazado": { color: "#FEE2E2", color_texto: "#B91C1C" },
};
const COLOR_ESTADO_GESTION_DEFECTO = { color: "#F3F4F6", color_texto: "#4B5563" };

// El afiliado ve el estado interno de coseguro "Exportado para liquidar" (8)
// como "Pendiente de acreditación" (9)
const COSEGURO_ESTADO_EXPORTADO = 8;
const COSEGURO_ESTADO_PENDIENTE_ACREDITACION = 9;

// Estados presentes en el historial completo del afiliado. Independientes de
// la página, la búsqueda y las fechas que esté consultando en el listado.
router.get("/mis-gestiones/catalogos", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);
  if (cabecera.rol !== "afiliado") return res.status(401).json("No autorizado");
  try {
    const db = mysqlConnection.promise();
    const [[estadosTurismo], [estadosCoseguro], [estadosBeneficios]] = await Promise.all([
      tieneModuloTurismo(cabecera) ? db.query(
        `SELECT er.id, er.nombre FROM estado_reserva er
         WHERE EXISTS (SELECT 1 FROM reserva r
           WHERE r.usuario_id = ? AND r.estado_reserva_id = er.id)
         ORDER BY er.id`,
        [cabecera.id]
      ) : [[]],
      tieneModuloCoseguro(cabecera) ? db.query(
        `SELECT e.id, COALESCE(e.nombre_afiliado, e.nombre) AS nombre, e.color, e.color_texto
         FROM coseguro_estado e
         WHERE e.id <> ? AND EXISTS (SELECT 1 FROM coseguro_solicitud cs
           WHERE cs.usuario_id = ? AND cs.eliminado = 0
             AND CASE WHEN cs.estado_id = ? THEN ? ELSE cs.estado_id END = e.id)
         ORDER BY e.id`,
        [COSEGURO_ESTADO_EXPORTADO, cabecera.id, COSEGURO_ESTADO_EXPORTADO, COSEGURO_ESTADO_PENDIENTE_ACREDITACION]
      ) : [[]],
      db.query(
        `SELECT be.id, be.nombre, be.color, be.color_texto FROM beneficio_inscripcion_estado be
         WHERE EXISTS (SELECT 1 FROM beneficio_inscripcion bi
           INNER JOIN beneficio b ON b.id = bi.beneficio_id
           WHERE bi.usuario_id = ? AND bi.eliminado = 0 AND bi.estado_id = be.id)
         ORDER BY be.orden`,
        [cabecera.id]
      ),
    ]);
    res.json({
      estados_turismo: estadosTurismo.map((estado) => ({
        ...estado,
        ...(COLORES_ESTADO_RESERVA[estado.nombre] || COLOR_ESTADO_GESTION_DEFECTO),
      })),
      estados_coseguro: estadosCoseguro,
      estados_traslados: [],
      estados_beneficios: estadosBeneficios,
      estados_kits: require("../services/kits").ESTADOS.map(({ id, nombre, color, color_texto }) => ({ id, nombre, color, color_texto })),
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los catálogos de gestiones");
  }
});

// Listado unificado con búsqueda, filtros, orden y paginación
router.get("/mis-gestiones", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);
  if (cabecera.rol !== "afiliado") return res.status(401).json("No autorizado");

  try {
    const db = mysqlConnection.promise();
    const paginacion = normalizarPaginacion(req.query, 10);
    if (!paginacion) return res.status(400).json("La paginación es inválida");
    const { page, pageSize } = paginacion;
    const orderType = String(req.query.orderType).toLowerCase() === "asc" ? "ASC" : "DESC";
    const COLUMNAS_ORDEN_GESTIONES = {
      fecha_creacion: "g.fecha_creacion",
      tipo: "g.tipo",
      estado: "g.estado",
      importe: "g.importe",
    };
    // "codigo" ordena como se lee el ID en pantalla: primero el prefijo
    // (B-, C-, T-, TR-) y después el número, los dos en la dirección pedida.
    const columna = Object.hasOwn(COLUMNAS_ORDEN_GESTIONES, req.query.orderBy)
      ? COLUMNAS_ORDEN_GESTIONES[req.query.orderBy] : "g.fecha_creacion";
    const ordenGestionesSql =
      req.query.orderBy === "codigo"
        ? `SUBSTRING_INDEX(g.codigo, '-', 1) ${orderType}, g.id ${orderType}`
        : `${columna} ${orderType}`;

    const puedeVerSalud = puedeVerDatosSaludReserva(cabecera);
    const esPorSaludTurismoSql = puedeVerSalud ? "r.es_por_salud" : "0";
    const estadoSaludTurismoSql = puedeVerSalud ? "rs.estado" : "NULL";
    const joinSaludTurismoSql = puedeVerSalud
      ? "LEFT JOIN reserva_salud rs ON rs.reserva_id = r.id"
      : "";

    // Vista unificada: ambos módulos proyectados a las mismas columnas. Si
    // Coseguro está apagado, la rama Turismo ni siquiera une la tabla médica.
    const unionSql = `
      SELECT
        r.id,
        'turismo' AS tipo,
        CONCAT('T-', r.id) AS codigo,
        er.id AS estado_id,
        -- La firma que vence deja la reserva Rechazada (como si la rechazara la AJB):
        -- la persona afiliada la lee «Vencida», que es lo que pasó.
        CASE WHEN er.nombre = 'Rechazada' AND EXISTS (
          SELECT 1 FROM reserva_firma_afiliado rfa WHERE rfa.reserva_id = r.id AND rfa.decision = 'VENCIDA'
        ) THEN 'Vencida' ELSE er.nombre END AS estado,
        NULL AS estado_color,
        NULL AS estado_color_texto,
        COALESCE(s.nombre, ch.nombre, 'Convenio hotelero') AS titulo,
        COALESCE(rec.nombre, ch.nombre, 'Pendiente de adjudicación') AS subtitulo,
        COALESCE(r.modalidad, 'FECHA_LIBRE') AS modalidad,
        DATE_FORMAT(r.fecha_inicio, '%d/%m/%Y') AS fecha_inicio,
        DATE_FORMAT(r.fecha_fin, '%d/%m/%Y') AS fecha_fin,
        -- Total neto guardado: incluye adicionales y descuentos. NULL indica
        -- falta de cotización; 0 es una reserva bonificada (también por salud).
        r.precio_total AS importe,
        -- Sólo coseguro tiene importes estimados (columna del UNION en todas las ramas)
        0 AS importe_es_estimado,
        NULL AS comprobante,
        NULL AS beneficiario,
        NULL AS proveedor,
        NULL AS tipo_icono,
        ${esPorSaludTurismoSql} AS es_por_salud,
        ${estadoSaludTurismoSql} AS salud_estado,
        r.fecha_creacion
      FROM reserva r
        INNER JOIN estado_reserva er ON er.id = r.estado_reserva_id
        LEFT JOIN recurso rec ON rec.id = r.recurso_id
        LEFT JOIN servicio s ON s.id = COALESCE(r.servicio_id, rec.servicio_id)
        LEFT JOIN convenio_hotel ch ON ch.id = r.convenio_hotel_id
        ${joinSaludTurismoSql}
      WHERE r.usuario_id = ? AND ? = 1
      UNION ALL
      SELECT
        cs.id,
        'coseguro' AS tipo,
        CONCAT('C-', cs.id) AS codigo,
        e.id AS estado_id,
        COALESCE(e.nombre_afiliado, e.nombre) AS estado,
        e.color AS estado_color,
        e.color_texto AS estado_color_texto,
        -- Cargado por categoría general: el afiliado lo sigue viendo con esa categoría,
        -- aunque el personal ya lo haya clasificado en una prestación técnica.
        COALESCE(${sqlNombreCategoria("cs.categoria_codigo")}, t.nombre, 'Reintegro') AS titulo,
        CASE WHEN ${sqlNombreCategoria("cs.categoria_codigo")} IS NOT NULL THEN cs.emisor_nombre
        ELSE COALESCE((SELECT GROUP_CONCAT(cc.nombre ORDER BY cc.nombre SEPARATOR ', ')
          FROM coseguro_solicitud_concepto sc INNER JOIN coseguro_concepto cc ON cc.id = sc.concepto_id
          WHERE sc.solicitud_id = cs.id), c.nombre, cs.emisor_nombre) END AS subtitulo,
        NULL AS modalidad,
        NULL AS fecha_inicio,
        NULL AS fecha_fin,
        COALESCE(${SQL_IMPORTE_AUTORIZADO}, cs.importe_estimado, ${SQL_IMPORTE_NETO}) AS importe,
        -- Sin importe autorizado, el que se muestra es el estimado (o el neto del comprobante):
        -- el front lo marca con «≈» para que no se lea como un monto firme.
        CASE WHEN (${SQL_IMPORTE_AUTORIZADO}) IS NULL THEN 1 ELSE 0 END AS importe_es_estimado,
        CONCAT(COALESCE(CONCAT(cs.comprobante_pto_venta, '-'), ''), cs.comprobante_numero) AS comprobante,
        CASE WHEN cs.familiar_usuario_id IS NOT NULL THEN CONCAT(fam.nombre, ' ', fam.apellido) ELSE NULL END AS beneficiario,
        cs.emisor_nombre AS proveedor,
        t.icono AS tipo_icono,
        0 AS es_por_salud,
        NULL AS salud_estado,
        cs.fecha_creacion
      FROM coseguro_solicitud cs
        INNER JOIN coseguro_estado e ON e.id = cs.estado_id
        LEFT JOIN usuario fam ON fam.id = cs.familiar_usuario_id
        LEFT JOIN coseguro_tipo_reintegro t ON t.id = cs.tipo_reintegro_id
        LEFT JOIN coseguro_concepto c ON c.id = cs.concepto_id
      WHERE cs.usuario_id = ? AND cs.eliminado = 0 AND ? = 1
      UNION ALL
      SELECT
        ts.id,
        'traslado' AS tipo,
        CONCAT('TR-', ts.id) AS codigo,
        te.id AS estado_id,
        te.nombre AS estado,
        te.color AS estado_color,
        te.color_texto AS estado_color_texto,
        CONCAT('Traslado a ', ddes.nombre) AS titulo,
        CONCAT('Desde ', dori.nombre) AS subtitulo,
        NULL AS modalidad,
        NULL AS fecha_inicio,
        NULL AS fecha_fin,
        NULL AS importe,
        0 AS importe_es_estimado,
        NULL AS comprobante,
        NULL AS beneficiario,
        NULL AS proveedor,
        NULL AS tipo_icono,
        0 AS es_por_salud,
        NULL AS salud_estado,
        ts.fecha_creacion
      FROM traslado_solicitud ts
        INNER JOIN traslado_estado te ON te.id = ts.estado_id
        INNER JOIN departamental dori ON dori.id = ts.departamental_origen_id
        INNER JOIN departamental ddes ON ddes.id = ts.departamental_destino_id
      WHERE ts.usuario_id = ? AND ts.eliminado = 0 AND 1 = 0
      UNION ALL
      SELECT
        bi.id,
        'beneficio' AS tipo,
        CONCAT('B-', bi.id) AS codigo,
        be.id AS estado_id,
        be.nombre AS estado,
        be.color AS estado_color,
        be.color_texto AS estado_color_texto,
        b.nombre AS titulo,
        br.nombre AS subtitulo,
        -- Beneficios: la gestión es la INSCRIPCIÓN (id y código B-<inscripción>), pero el
        -- front navega al detalle del BENEFICIO. La columna libre "modalidad" lleva el
        -- beneficio_id: el front lo lee en ['/beneficios/detalle', gestion.modalidad].
        -- Charset + collation explícitos: un CAST a secas toma la collation de la conexión
        -- (utf8mb4_unicode_ci) y rompe el UNION contra reserva.modalidad (utf8mb4_0900_ai_ci).
        CAST(bi.beneficio_id AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_ai_ci AS modalidad,
        DATE_FORMAT(b.fecha_vigencia_desde, '%d/%m/%Y') AS fecha_inicio,
        DATE_FORMAT(b.fecha_vigencia_hasta, '%d/%m/%Y') AS fecha_fin,
        NULL AS importe,
        0 AS importe_es_estimado,
        NULL AS comprobante,
        NULL AS beneficiario,
        NULL AS proveedor,
        NULL AS tipo_icono,
        0 AS es_por_salud,
        NULL AS salud_estado,
        bi.fecha_creacion
      FROM beneficio_inscripcion bi
        INNER JOIN beneficio b ON b.id = bi.beneficio_id
        INNER JOIN beneficio_inscripcion_estado be ON be.id = bi.estado_id
        LEFT JOIN beneficio_rubro br ON br.id = b.rubro_id
      WHERE bi.usuario_id = ? AND bi.eliminado = 0 AND ? = 1
      UNION ALL
      SELECT
        ki.id,
        'kit' AS tipo,
        CONCAT('K-', ki.id) AS codigo,
        CASE ki.estado WHEN 'PENDIENTE' THEN 1 WHEN 'APROBADA' THEN 2 WHEN 'LISTA_RETIRO' THEN 3 WHEN 'ENTREGADA' THEN 4 WHEN 'RECHAZADA' THEN 5 ELSE 6 END AS estado_id,
        CASE ki.estado WHEN 'PENDIENTE' THEN 'En revisión' WHEN 'APROBADA' THEN 'Aprobada' WHEN 'LISTA_RETIRO' THEN 'Lista para retirar' WHEN 'ENTREGADA' THEN 'Entregada' WHEN 'RECHAZADA' THEN 'Rechazada' ELSE 'Cancelada' END AS estado,
        CASE ki.estado WHEN 'RECHAZADA' THEN '#fde8e8' WHEN 'PENDIENTE' THEN '#fff4d6' WHEN 'APROBADA' THEN '#e2f1ff' WHEN 'CANCELADA' THEN '#edf0f4' ELSE '#e2f5ec' END AS estado_color,
        CASE ki.estado WHEN 'RECHAZADA' THEN '#a12727' WHEN 'PENDIENTE' THEN '#755500' WHEN 'APROBADA' THEN '#175c91' WHEN 'CANCELADA' THEN '#526075' ELSE '#176344' END AS estado_color_texto,
        kc.titulo AS titulo,
        ko.nombre AS subtitulo,
        CAST(kc.id AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_ai_ci AS modalidad,
        DATE_FORMAT(kc.entrega_desde, '%d/%m/%Y') AS fecha_inicio,
        DATE_FORMAT(kc.entrega_hasta, '%d/%m/%Y') AS fecha_fin,
        NULL AS importe,
        0 AS importe_es_estimado,
        NULL AS comprobante,
        ki.nombre_beneficiario AS beneficiario,
        kd.nombre AS proveedor,
        'school' AS tipo_icono,
        0 AS es_por_salud,
        NULL AS salud_estado,
        ki.fecha_creacion
      FROM kit_inscripcion ki
        INNER JOIN kit_campania kc ON kc.id = ki.campania_id
        INNER JOIN kit_opcion ko ON ko.id = ki.opcion_id
        INNER JOIN departamental kd ON kd.id = kc.departamental_id
      WHERE ki.usuario_id = ?
    `;
    const unionParams = [
      cabecera.id,
      tieneModuloTurismo(cabecera) ? 1 : 0,
      cabecera.id,
      tieneModuloCoseguro(cabecera) ? 1 : 0,
      cabecera.id,
      cabecera.id,
      1, // Beneficios no tiene flag de módulo por usuario: siempre visible
      cabecera.id,
    ];

    // Filtros comunes (el tipo se aplica aparte para poder devolver los
    // contadores de ambos módulos calculados con estos mismos filtros)
    const condiciones = [];
    const params = [];

    const search = String(req.query.search || "").trim();
    // El código como se ve en pantalla, con o sin guion ("T-120", "T120", "tr 12"),
    // trae esa gestión y nada más; "#120", las de ese número en cualquier módulo.
    const codigo = search ? leerCodigoBuscado(search, ["T", "C", "TR", "B", "K"]) : null;
    if (codigo?.prefijo) {
      condiciones.push("g.codigo = ?");
      params.push(`${codigo.prefijo}-${codigo.id}`);
    } else if (codigo) {
      condiciones.push("g.id = ?");
      params.push(codigo.id);
    } else if (search) {
      // Sin el estado del subsidio: es un código interno; su nombre lo pone el front
      condiciones.push(`(g.codigo LIKE ? OR g.tipo LIKE ? OR g.titulo LIKE ? OR g.subtitulo LIKE ? OR g.estado LIKE ?
        OR g.comprobante LIKE ? OR g.beneficiario LIKE ? OR g.fecha_inicio LIKE ? OR g.fecha_fin LIKE ?
        OR REPLACE(g.modalidad, '_', ' ') LIKE ? OR CAST(g.importe AS CHAR) LIKE ?
        OR DATE_FORMAT(g.fecha_creacion, '%d/%m/%Y %H:%i') LIKE ?
        OR (CASE WHEN g.es_por_salud = 1 THEN 'Por salud' ELSE '' END) LIKE ?
        OR g.proveedor LIKE ?)`);
      const like = `%${search}%`;
      params.push(...Array(14).fill(like));
    }

    // estados=T1,T3,C7 → cada token filtra dentro de su propio módulo
    const tokens = String(req.query.estados || "")
      .split(",")
      .map((token) => token.trim().toUpperCase())
      .filter(Boolean);
    const estadosTurismo = tokens.filter((t) => /^T\d+$/.test(t)).map((t) => Number(t.slice(1)));
    const estadosCoseguro = tokens.filter((t) => /^C\d+$/.test(t)).map((t) => Number(t.slice(1)));
    const estadosTraslados = tokens.filter((t) => /^R\d+$/.test(t)).map((t) => Number(t.slice(1)));
    const estadosBeneficios = tokens.filter((t) => /^B\d+$/.test(t)).map((t) => Number(t.slice(1)));
    const estadosKits = tokens.filter((t) => /^K\d+$/.test(t)).map((t) => Number(t.slice(1)));
    if (estadosCoseguro.includes(COSEGURO_ESTADO_PENDIENTE_ACREDITACION) && !estadosCoseguro.includes(COSEGURO_ESTADO_EXPORTADO)) {
      estadosCoseguro.push(COSEGURO_ESTADO_EXPORTADO);
    }
    if (estadosTurismo.length > 0 || estadosCoseguro.length > 0 || estadosTraslados.length > 0 || estadosBeneficios.length > 0 || estadosKits.length > 0) {
      const ramas = [];
      if (estadosTurismo.length > 0) {
        ramas.push(`(g.tipo = 'turismo' AND g.estado_id IN (${estadosTurismo.map(() => "?").join(",")}))`);
        params.push(...estadosTurismo);
      }
      if (estadosCoseguro.length > 0) {
        ramas.push(`(g.tipo = 'coseguro' AND g.estado_id IN (${estadosCoseguro.map(() => "?").join(",")}))`);
        params.push(...estadosCoseguro);
      }
      if (estadosTraslados.length > 0) {
        ramas.push(`(g.tipo = 'traslado' AND g.estado_id IN (${estadosTraslados.map(() => "?").join(",")}))`);
        params.push(...estadosTraslados);
      }
      if (estadosBeneficios.length > 0) {
        ramas.push(`(g.tipo = 'beneficio' AND g.estado_id IN (${estadosBeneficios.map(() => "?").join(",")}))`);
        params.push(...estadosBeneficios);
      }
      if (estadosKits.length > 0) {
        ramas.push(`(g.tipo = 'kit' AND g.estado_id IN (${estadosKits.map(() => "?").join(",")}))`);
        params.push(...estadosKits);
      }
      condiciones.push(`(${ramas.join(" OR ")})`);
    }

    const desde = normalizarFechaCivil(req.query.fecha_desde);
    const hasta = normalizarFechaCivil(req.query.fecha_hasta);
    if ((req.query.fecha_desde && !desde) || (req.query.fecha_hasta && !hasta) || (desde && hasta && desde > hasta)) {
      return res.status(400).json("El rango de fechas es inválido");
    }
    if (desde) {
      condiciones.push("g.fecha_creacion >= ?");
      params.push(desde);
    }
    if (hasta) {
      condiciones.push("g.fecha_creacion < DATE_ADD(?, INTERVAL 1 DAY)");
      params.push(hasta);
    }

    const whereComun = condiciones.length > 0 ? `WHERE ${condiciones.join(" AND ")}` : "";
    const tipos = ["turismo", "coseguro", "traslado", "beneficio", "kit"];
    const tipo = tipos.includes(req.query.tipo) ? req.query.tipo : null;
    const orden = `${ordenGestionesSql}, g.fecha_creacion DESC, g.tipo ASC, g.id DESC`;
    const totalesSql = tipos.map((modulo) =>
      `COUNT(CASE WHEN g.tipo = '${modulo}' THEN 1 END) AS total_${modulo}`).join(", ");

    // MySQL materializa el UNION ALL una sola vez. Los contadores usan los
    // filtros comunes y sólo la página lleva el filtro de la pestaña. El LEFT
    // JOIN conserva los totales aunque la página pedida no tenga filas.
    const [rows] = await db.query(
      `WITH gestiones AS (${unionSql}),
       filtradas AS (SELECT g.* FROM gestiones g ${whereComun}),
       conteos AS (SELECT ${totalesSql} FROM filtradas g),
       pagina AS (
         SELECT g.* FROM filtradas g ${tipo ? "WHERE g.tipo = ?" : ""}
         ORDER BY ${orden}
         LIMIT ? OFFSET ?
       )
       SELECT g.*, c.* FROM conteos c LEFT JOIN pagina g ON TRUE
       ORDER BY ${orden}`,
      [...unionParams, ...params, ...(tipo ? [tipo] : []), pageSize, (page - 1) * pageSize]
    );

    const conteos = Object.fromEntries(tipos.map((modulo) => [modulo, Number(rows[0]?.[`total_${modulo}`] || 0)]));
    const totalItems = tipo ? conteos[tipo] : Object.values(conteos).reduce((suma, n) => suma + n, 0);
    const results = rows.filter((fila) => fila.id != null).map((fila) => {
      const { total_turismo, total_coseguro, total_traslado, total_beneficio, total_kit, ...row } = fila;
      if (row.tipo === "turismo") {
        const colores = COLORES_ESTADO_RESERVA[row.estado] || COLOR_ESTADO_GESTION_DEFECTO;
        return { ...row, estado_color: colores.color, estado_color_texto: colores.color_texto };
      }
      return row;
    });

    res.json({ results, totalItems, page, pageSize, conteos });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener las gestiones");
  }
});

// POST /tabla/acompaniantes - Tabla unificada de "Familiares y acompañantes" del afiliado.
// Devuelve en una sola lista los familiares del grupo familiar (es_familiar = 'S',
// los que usa el coseguro médico) y los acompañantes de viaje sin cuenta propia
// (personas creadas en reservas o que compartieron reservas con el afiliado).
// Body (filtros): { vinculo: 'FAMILIAR'|'ACOMPANIANTE', parentesco_id, dni: 'con'|'sin' }
router.post("/tabla/acompaniantes", verifyToken, async (req, res) => {
  const cabecera = JSON.parse(req.data.data);

  if (cabecera.rol !== "afiliado") {
    return res.status(401).json("No autorizado");
  }

  const usuarioId = normalizarIdPositivo(cabecera.id);
  if (!usuarioId) return res.status(401).json("No autorizado");
  const paginacion = normalizarPaginacion(req.query, 10);
  if (!paginacion) return res.status(400).json("La paginación es inválida");
  const { page, pageSize: resultsPerPage, start } = paginacion;

  const ordenColumnas = {
    nombre: "base.nombre",
    apellido: "base.apellido",
    documento: "base.documento",
    parentesco: "base.parentesco",
    edad: "base.edad",
    vinculo: "base.vinculo",
    viajes_compartidos: "base.viajes_compartidos",
    fecha_creacion: "base.fecha_creacion_orden",
  };
  const orderBy = Object.hasOwn(ordenColumnas, req.query.orderBy) ? req.query.orderBy : "fecha_creacion";
  const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

  const filtros = req.body || {};
  const filtroVinculo = ["FAMILIAR", "ACOMPANIANTE"].includes(filtros.vinculo) ? filtros.vinculo : null;
  const filtroParentesco = filtros.parentesco_id === undefined || filtros.parentesco_id === null || filtros.parentesco_id === ""
    ? null
    : normalizarIdPositivo(filtros.parentesco_id);
  const filtroDni = ["con", "sin"].includes(filtros.dni) ? filtros.dni : null;
  if (filtros.vinculo !== undefined && filtros.vinculo !== null && filtros.vinculo !== "" && !filtroVinculo) {
    return res.status(400).json("El filtro de vínculo es inválido");
  }
  if (filtros.parentesco_id !== undefined && filtros.parentesco_id !== null
    && filtros.parentesco_id !== "" && !filtroParentesco) {
    return res.status(400).json("El filtro de parentesco es inválido");
  }
  if (filtros.dni !== undefined && filtros.dni !== null && filtros.dni !== "" && !filtroDni) {
    return res.status(400).json("El filtro de DNI es inválido");
  }

  // Universo del afiliado: familiares del grupo + acompañantes de viaje sin
  // cuenta propia (vinculados directamente o a través de reservas compartidas).
  // Es el mismo que personaEnUniversoAfiliado (services/familiares-cambios.js):
  // por reservas compartidas sólo entra quien no integra el grupo de OTRO
  // afiliado (usuario_familiar_id NULL o el propio). Si no coincidieran, la
  // tabla listaría personas que después dan 403 PERSONA_FUERA_DEL_GRUPO.
  // Partir de los dos índices de vínculo (usuario_familiar_id, rf.usuario_id),
  // sin recorrer el padrón por cada página ni buscar viajes por cada fila.
  // El grupo directo también incluye personas que nunca viajaron.
  const viajesSql = `
    SELECT grupo.persona_id, COUNT(DISTINCT grupo.reserva_id) AS viajes_compartidos,
           MAX(r.fecha_inicio) AS ultimo_viaje_fecha
      FROM (
        SELECT familiar.id AS persona_id, NULL AS reserva_id
          FROM usuario familiar WHERE familiar.usuario_familiar_id = ?
        UNION ALL
        SELECT rf.usuario_id, rf.reserva_id
          FROM reserva_familiar propia
          INNER JOIN reserva_familiar rf ON rf.reserva_id = propia.reserva_id
         WHERE propia.usuario_id = ?
      ) grupo
      LEFT JOIN reserva r ON r.id = grupo.reserva_id
     GROUP BY grupo.persona_id`;
  const baseQuery = `
    SELECT
      u.id,
      u.nombre,
      u.apellido,
      u.documento,
      u.fecha_nacimiento,
      TIMESTAMPDIFF(YEAR, u.fecha_nacimiento, CURDATE()) AS edad,
      u.telefono,
      u.parentesco_id,
      p.nombre AS parentesco,
      u.tipo_persona_id,
      tp.nombre AS tipo_persona,
      CASE WHEN u.usuario_familiar_id = ? AND u.es_familiar = 'S' THEN 'FAMILIAR' ELSE 'ACOMPANIANTE' END AS vinculo,
      (u.password IS NOT NULL OR (u.email IS NOT NULL AND u.email <> '')) AS tiene_usuario,
      v.viajes_compartidos,
      v.ultimo_viaje_fecha,
      DATE_FORMAT(u.fecha_creacion, '%d/%m/%Y') AS fecha_creacion,
      u.fecha_creacion AS fecha_creacion_orden
    FROM viajes v
    INNER JOIN usuario u ON u.id = v.persona_id
    LEFT JOIN parentesco p ON u.parentesco_id = p.id
    LEFT JOIN tipo_persona tp ON u.tipo_persona_id = tp.id
    WHERE u.id <> ?
      AND COALESCE(u.habilitado, 'Y') = 'Y'
      AND (
        (u.usuario_familiar_id = ? AND u.es_familiar = 'S')
        OR (
          u.password IS NULL AND (u.email IS NULL OR u.email = '')
          AND (
            (u.usuario_familiar_id = ? AND (u.es_familiar IS NULL OR u.es_familiar = 'N'))
            OR (
              (u.usuario_familiar_id IS NULL OR u.usuario_familiar_id = ?)
              AND v.viajes_compartidos > 0
            )
          )
        )
      )
  `;
  const baseParams = Array(7).fill(usuarioId);

  const condiciones = [];
  const paramsFiltro = [];
  if (req.query.search) {
    if (typeof req.query.search !== "string" || req.query.search.length > 200) {
      return res.status(400).json("La búsqueda es inválida");
    }
    const buscar = `%${req.query.search.trim()}%`;
    condiciones.push(`(
      base.nombre LIKE ? OR base.apellido LIKE ?
      OR CONCAT(base.nombre, ' ', base.apellido) LIKE ?
      OR CONCAT(base.apellido, ' ', base.nombre) LIKE ?
      OR CAST(base.documento AS CHAR) LIKE ?
      OR base.parentesco LIKE ?
      OR base.vinculo LIKE ?
      OR base.tipo_persona LIKE ?
      OR CAST(base.edad AS CHAR) LIKE ?
      OR CAST(base.viajes_compartidos AS CHAR) LIKE ?
      OR DATE_FORMAT(base.ultimo_viaje_fecha, '%d/%m/%Y') LIKE ?
      OR DATE_FORMAT(base.fecha_creacion_orden, '%d/%m/%Y') LIKE ?
    )`);
    paramsFiltro.push(...Array(12).fill(buscar));
  }
  if (filtroVinculo) {
    condiciones.push("base.vinculo = ?");
    paramsFiltro.push(filtroVinculo);
  }
  if (filtroParentesco) {
    condiciones.push("base.parentesco_id = ?");
    paramsFiltro.push(filtroParentesco);
  }
  if (filtroDni === "con") {
    condiciones.push("base.documento IS NOT NULL AND base.documento > 0");
  } else if (filtroDni === "sin") {
    condiciones.push("(base.documento IS NULL OR base.documento <= 0)");
  }
  const whereFiltros = condiciones.length > 0 ? `WHERE ${condiciones.join(" AND ")}` : "";

  try {
    const db = mysqlConnection.promise();

    const orden = `${ordenColumnas[orderBy]} ${orderType}, base.apellido ASC, base.nombre ASC, base.id DESC`;
    // viajes se agrupa una sola vez. El resumen abarca al grupo completo,
    // aunque no haya filas en la página o ninguna supere los filtros.
    // uq_fcs_pendiente_persona garantiza una sola solicitud por persona.
    const [filas] = await consultarConCambiosOpcionales((conCambios) => db.query(
      `WITH viajes AS (${viajesSql}),
       personas AS (${baseQuery}),
       filtradas AS (SELECT base.* FROM personas base ${whereFiltros}),
       resumen AS (
         SELECT COUNT(*) AS total,
                ${whereFiltros ? "(SELECT COUNT(*) FROM filtradas)" : "COUNT(*)"} AS total_filtrado,
                COALESCE(SUM(base.vinculo = 'FAMILIAR'), 0) AS familiares,
                COALESCE(SUM(base.vinculo = 'ACOMPANIANTE'), 0) AS acompaniantes,
                COALESCE(SUM(base.vinculo = 'FAMILIAR' AND base.documento IS NOT NULL AND base.documento > 0), 0) AS listos_coseguro,
                ${conCambios ? "COUNT(fcs.pendiente_persona)" : "0"} AS pendientes
           FROM personas base
           ${conCambios ? "LEFT JOIN familiar_cambio_solicitud fcs ON fcs.pendiente_persona = base.id" : ""}
       ),
       pagina AS (
         SELECT base.* FROM filtradas base
         ORDER BY ${orden}
         LIMIT ? OFFSET ?
       )
       SELECT base.*, resumen.* FROM resumen LEFT JOIN pagina base ON TRUE
       ORDER BY ${orden}`,
      [...baseParams, ...paramsFiltro, resultsPerPage, start]
    ));
    const stats = filas[0];
    const rows = filas.filter((fila) => fila.id != null);
    const cambiosPendientes = Number(stats.pendientes) > 0
      ? await obtenerCambiosPendientesPorPersona(db, rows.map((row) => row.id))
      : new Map();

    const formatearFecha = (fecha) => {
      if (!fecha) return null;
      const fechaCivil = formatearFechaSQL(fecha);
      if (!fechaCivil) return null;
      const [anio, mes, dia] = fechaCivil.split("-");
      return `${dia}/${mes}/${anio}`;
    };

    const numOfResults = Number(stats.total_filtrado);

    res.json({
      results: rows.map((row) => ({
        id: row.id,
        nombre: row.nombre,
        apellido: row.apellido,
        documento: row.documento,
        fecha_nacimiento: row.fecha_nacimiento,
        edad: row.edad,
        telefono: row.telefono,
        parentesco_id: row.parentesco_id,
        parentesco: row.parentesco,
        tipo_persona_id: row.tipo_persona_id,
        tipo_persona: row.tipo_persona,
        vinculo: row.vinculo,
        tiene_usuario: Boolean(row.tiene_usuario),
        viajes_compartidos: Number(row.viajes_compartidos) || 0,
        ultimo_viaje: formatearFecha(row.ultimo_viaje_fecha),
        fecha_creacion: row.fecha_creacion,
        cambio_pendiente: cambiosPendientes.get(Number(row.id)) || null,
      })),
      numOfPages: Math.ceil(numOfResults / resultsPerPage),
      totalItems: numOfResults,
      page: page - 1,
      orderBy,
      orderType,
      stats: {
        total: Number(stats.total) || 0,
        familiares: Number(stats.familiares) || 0,
        acompaniantes: Number(stats.acompaniantes) || 0,
        listos_coseguro: Number(stats.listos_coseguro) || 0,
        pendientes: Number(stats.pendientes) || 0,
      },
    });
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

// POST /familiares - Alta de un familiar del grupo familiar (rol afiliado).
// Una persona NUEVA se crea en el acto (201): queda vinculada con
// usuario_familiar_id + es_familiar = 'S' y por eso también disponible como
// "familiar a cargo" en el coseguro médico. Si el DNI ya es de un acompañante
// sin cuenta de su grupo, no se duplica: se pide sumarlo al grupo familiar y el
// pedido queda PENDIENTE de la departamental (202 {pendiente:true, solicitud_id}).
router.post("/familiares", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado") {
      return res.status(401).json({ success: false, message: "No autorizado" });
    }

    const { nombre, apellido, parentesco_id, fecha_nacimiento, documento, telefono } = req.body || {};
    const actorId = normalizarIdPositivo(cabecera.id);
    const nombreNormalizado = normalizarTexto(nombre);
    const apellidoNormalizado = normalizarTexto(apellido);
    const telefonoNormalizado = telefono === undefined || telefono === null || telefono === ""
      ? null
      : normalizarTexto(telefono);

    if (!actorId) return res.status(401).json({ success: false, message: "No autorizado" });
    if (!nombreNormalizado || nombreNormalizado.length > 45
      || !apellidoNormalizado || apellidoNormalizado.length > 45) {
      return res.status(400).json({ success: false, message: "Nombre y apellido son requeridos" });
    }
    if (telefonoNormalizado && telefonoNormalizado.length > 15) {
      return res.status(400).json({ success: false, message: "El teléfono es inválido" });
    }
    const parentescoId = normalizarIdPositivo(parentesco_id);
    if (![2, 3, 4].includes(parentescoId)) {
      return res.status(400).json({ success: false, message: "El parentesco debe ser Pareja, Hijo o Familiar" });
    }
    const fechaNacimiento = normalizarFechaCivil(fecha_nacimiento);
    const edad = calcularEdadEnFecha(fechaNacimiento, obtenerFechaCivilHoyArgentina());
    if (!fechaNacimiento || edad === null) {
      return res.status(400).json({ success: false, message: "La fecha de nacimiento es requerida" });
    }
    const documentoNormalizado = documento !== undefined && documento !== null && String(documento).trim() !== ""
      ? normalizarTexto(documento)
      : null;
    if (documentoNormalizado !== null && !esDniValido(documentoNormalizado)) {
      return res.status(400).json({ success: false, message: DNI_MENSAJE });
    }

    // Menores de 2 años (5); resto: invitados familiares AJB (2)
    const tipoPersonaId = edad < 2 ? 5 : 2;

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [titular] = await connection.query(
      "SELECT id, departamental_id FROM usuario WHERE id = ? AND habilitado = 'Y' FOR UPDATE",
      [actorId]
    );
    if (titular.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Usuario no encontrado" });
    }
    const titularDepartamentalId = normalizarIdPositivo(titular[0].departamental_id);
    if (!titularDepartamentalId) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message: "El titular no tiene una departamental valida asignada",
      });
    }

    if (documentoNormalizado !== null) {
      const [existente] = await connection.query(
        `SELECT id, usuario_familiar_id, es_familiar, parentesco_id, departamental_id, password, email
         FROM usuario WHERE documento = ? FOR UPDATE`,
        [Number(documentoNormalizado)]
      );

      if (existente.length > 0) {
        const persona = existente[0];
        const esDelGrupo = normalizarIdPositivo(persona.usuario_familiar_id) === actorId;
        const sinCuenta = persona.password === null && (persona.email === null || persona.email === "");

        if (esDelGrupo && persona.es_familiar === "S") {
          await connection.rollback();
          return res.status(409).json({ success: false, message: "Esa persona ya está cargada como familiar" });
        }

        // Si ya viajó con el afiliado (o quedó vinculada como acompañante) y no
        // tiene cuenta propia, no se la duplica: se pide sumarla al grupo
        // familiar. Como todo cambio del afiliado sobre su grupo, queda
        // PENDIENTE hasta que la departamental lo apruebe (services/familiares-cambios.js).
        if (esDelGrupo && sinCuenta) {
          const pedido = await solicitarCambioVinculo(connection, {
            actor: cabecera,
            personaId: persona.id,
            esFamiliar: "S",
            parentescoId,
          });
          await connection.commit();
          return res.status(202).json({
            success: true,
            pendiente: true,
            promovido: false,
            id: persona.id,
            solicitud_id: pedido.solicitud_id,
            codigo: pedido.codigo,
            reemplazada: pedido.reemplazada,
            cambio_vinculo: pedido.cambio_vinculo,
            message: "Esa persona ya te acompañó en viajes, así que no la cargamos de nuevo: le pedimos a tu departamental que la sume a tu grupo familiar. Queda en revisión hasta que lo apruebe.",
          });
        }

        await connection.rollback();
        return res.status(409).json({ success: false, message: "Ya existe otra persona registrada con ese DNI" });
      }
    }

    const [nuevoFamiliar] = await connection.query(
      `INSERT INTO usuario (
        rol_id, parentesco_id, tipo_persona_id, nombre, apellido, fecha_nacimiento,
        documento, telefono, password, usuario_familiar_id, es_familiar, departamental_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'S', ?)`,
      [
        4, // rol invitado: familiar sin cuenta propia
        parentescoId,
        tipoPersonaId,
        nombreNormalizado,
        apellidoNormalizado,
        fechaNacimiento,
        documentoNormalizado !== null ? Number(documentoNormalizado) : null,
        telefonoNormalizado,
        actorId,
        titularDepartamentalId,
      ]
    );

    await registrarHistorial(
      connection,
      nuevoFamiliar.insertId,
      "CREATE",
      "usuario",
      actorId,
      req,
      null,
      `Familiar cargado por el afiliado. Datos: ${nombreNormalizado} ${apellidoNormalizado}${documentoNormalizado ? `, DNI: ${documentoNormalizado}` : ""}`
    );

    await connection.commit();
    res.status(201).json({ success: true, id: nuevoFamiliar.insertId, message: "Familiar agregado a tu grupo familiar" });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    // Errores del pedido de vínculo (409 CAMBIO_PENDIENTE_DE_OTRO, 403, 422…).
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorCambio(error));
    }
    if (error && error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ success: false, message: "Ya existe otra persona registrada con ese DNI" });
    }
    registrarErrorRuta(error);
    res.status(500).json({ success: false, message: "Error al agregar el familiar" });
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// PUT /familiares/:id/vinculo - El afiliado pide cambiar el vínculo de una persona.
// Body: { es_familiar: 'S' | 'N', parentesco_id? } — 'S' pide sumarla al grupo
// familiar (coseguro) con parentesco Pareja / Hijo / Familiar; 'N' pide dejarla
// sólo como acompañante de viaje. NO se aplica acá: queda como pedido PENDIENTE
// (services/familiares-cambios.js → solicitarCambioVinculo) que aprueba la
// departamental desde Cambios de familiares; al aprobarse, la persona queda en
// el grupo del afiliado (usuario_familiar_id) con la departamental del titular.
// Sumar a alguien sin grupo (usuario_familiar_id NULL) sólo si no tiene cuenta y
// compartió una reserva con el afiliado; nunca a quien integra el grupo de otro.
// 202 {success, pendiente:true, message, solicitud_id, codigo, reemplazada,
//      campos, datos_propuestos, cambios, cambio_vinculo, version}
router.put("/familiares/:id/vinculo", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "afiliado") {
      return res.status(401).json({ success: false, message: "No autorizado" });
    }

    const actorId = normalizarIdPositivo(cabecera.id);
    const personaId = normalizarIdPositivo(req.params.id);
    const esFamiliar = req.body?.es_familiar;
    const parentescoId = normalizarIdPositivo(req.body?.parentesco_id);

    if (!actorId || !personaId || personaId === actorId) {
      return res.status(400).json({ success: false, message: "ID inválido" });
    }
    if (!["S", "N"].includes(esFamiliar)) {
      return res.status(400).json({ success: false, message: "El tipo de vínculo es inválido" });
    }
    if (esFamiliar === "S" && ![2, 3, 4].includes(parentescoId)) {
      return res.status(400).json({ success: false, message: "El parentesco es inválido" });
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();
    const pedido = await solicitarCambioVinculo(connection, {
      actor: cabecera,
      personaId,
      esFamiliar,
      parentescoId: esFamiliar === "S" ? parentescoId : null,
    });
    await connection.commit();

    const base = esFamiliar === "S"
      ? "Le pedimos a tu departamental que sume a esta persona a tu grupo familiar."
      : "Le pedimos a tu departamental que quite a esta persona de tu grupo familiar.";
    res.status(202).json({
      success: true,
      pendiente: true,
      message: pedido.reemplazada
        ? `${base} Lo sumamos a tu pedido en revisión; mientras tanto sigue como está.`
        : `${base} Queda en revisión hasta que lo apruebe; mientras tanto sigue como está.`,
      ...pedido,
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        registrarErrorRuta(rollbackError);
      }
    }
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorCambio(error));
    }
    registrarErrorRuta(error);
    res.status(500).json({ success: false, message: "Error al pedir el cambio de vínculo" });
  } finally {
    if (connection) connection.release();
  }
});

// GET /tabla/historial-usuario/:id? - Obtiene el historial de cambios de usuarios
router.get(["/tabla/historial-usuario", "/tabla/historial-usuario/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "admin-central" ||
      cabecera.rol === "departamental"
    ) {
      const userId = req.params.id === undefined ? null : normalizarIdPositivo(req.params.id);
      if (req.params.id !== undefined && !userId) {
        return res.status(400).json("ID de usuario invalido");
      }

      // admin-central: sólo el historial de una persona que puede gestionar
      // (afiliados e invitados de cualquier departamental, o el propio).
      if (cabecera.rol === "admin-central") {
        if (!userId) {
          return res.status(400).json("El ID de usuario es requerido");
        }
        const [objetivos] = await mysqlConnection.promise().execute(
          `SELECT u.id, u.rol_id, u.departamental_id, u.usuario_familiar_id, r.nombre AS rol_nombre
             FROM usuario u
             LEFT JOIN rol r ON r.id = u.rol_id
            WHERE u.id = ?
            LIMIT 1`,
          [userId]
        );
        if (objetivos.length === 0 || !puedeGestionarUsuario(cabecera, objetivos[0])) {
          return res.status(403).json("No autorizado");
        }
      }

      const esDepartamental = cabecera.rol === "departamental";
      const departamentalId = esDepartamental
        ? normalizarIdPositivo(cabecera.departamental_id)
        : null;

      if (esDepartamental) {
        if (!userId) {
          return res.status(400).json("El ID de usuario es requerido");
        }
        if (!departamentalId) {
          return res.status(403).json("No autorizado");
        }

        const [usuariosPermitidos] = await mysqlConnection.promise().execute(
          `SELECT id
           FROM usuario
           WHERE id = ?
             AND departamental_id = ?
           LIMIT 1`,
          [userId, departamentalId]
        );
        if (usuariosPermitidos.length === 0) {
          return res.status(403).json("No autorizado");
        }
      }

      const paginacion = normalizarPaginacion(req.query, 20);
      if (!paginacion) return res.status(400).json("La paginación es inválida");
      const { page, pageSize: resultsPerPage, start } = paginacion;

      const columnasOrdenHistorialUsuario = {
        fecha_modificacion: "h.fecha_modificacion",
        tipo_operacion: "h.tipo_operacion",
        campo_modificado: "h.campo_modificado",
        valor_anterior: "h.valor_anterior",
        valor_nuevo: "h.valor_nuevo",
        tabla_afectada: "h.tabla_afectada",
        modificador_nombre: "CONCAT_WS(' ', um.nombre, um.apellido)",
        usuario_nombre: "CONCAT_WS(' ', u.nombre, u.apellido)",
        observaciones: "h.observaciones",
      };
      const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenHistorialUsuario, req.query.orderBy)
        ? req.query.orderBy
        : "fecha_modificacion";
      const orderBy = columnasOrdenHistorialUsuario[orderByKey];
      const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

      const tipoOperacion = req.query.tipo_operacion;
      const fechaDesde = req.query.fecha_desde;
      const fechaHasta = req.query.fecha_hasta;

      let whereClause = "";
      let params = [];

      if (userId) {
        whereClause += " WHERE h.usuario_id = ?";
        params.push(userId);
      }

      if (esDepartamental) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " u.departamental_id = ?";
        params.push(departamentalId);
      }

      if (tipoOperacion) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " h.tipo_operacion = ?";
        params.push(tipoOperacion);
      }

      if (fechaDesde) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " h.fecha_modificacion >= ?";
        params.push(fechaDesde);
      }

      if (fechaHasta) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " h.fecha_modificacion <= ?";
        params.push(fechaHasta + ' 23:59:59');
      }

      const search = String(req.query.search || "").trim();
      if (search) {
        const like = `%${search}%`;
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += ` (DATE_FORMAT(h.fecha_modificacion, '%d/%m/%Y %H:%i:%s') LIKE ?
          OR h.tipo_operacion LIKE ? OR h.campo_modificado LIKE ? OR h.valor_anterior LIKE ?
          OR h.valor_nuevo LIKE ? OR h.tabla_afectada LIKE ?
          OR CONCAT(um.nombre, ' ', um.apellido) LIKE ? OR h.observaciones LIKE ?
          OR ${HISTORIAL_USUARIO_LEGIBLE.valorAnteriorSql} LIKE ?
          OR ${HISTORIAL_USUARIO_LEGIBLE.valorNuevoSql} LIKE ?)`;
        params.push(...Array(10).fill(like));
      }

      const query = `
        SELECT
          h.id,
          h.usuario_id,
          CONCAT(u.nombre, ' ', u.apellido) as usuario_nombre,
          u.documento as usuario_documento,
          h.tipo_operacion,
          h.campo_modificado,
          h.valor_anterior,
          h.valor_nuevo,
          ${HISTORIAL_USUARIO_LEGIBLE.valorAnteriorSql} as valor_anterior_legible,
          ${HISTORIAL_USUARIO_LEGIBLE.valorNuevoSql} as valor_nuevo_legible,
          h.tabla_afectada,
          h.usuario_modificador_id,
          CONCAT(um.nombre, ' ', um.apellido) as modificador_nombre,
          DATE_FORMAT(h.fecha_modificacion, '%d/%m/%Y %H:%i:%s') as fecha_modificacion,
          h.observaciones
        FROM historial_usuario h
        INNER JOIN usuario u ON h.usuario_id = u.id
        LEFT JOIN usuario um ON h.usuario_modificador_id = um.id
        ${HISTORIAL_USUARIO_LEGIBLE.joins}
        ${whereClause}
        ORDER BY ${orderBy} ${orderType}, h.id DESC
        LIMIT ${start}, ${resultsPerPage}
      `;

      const [rows] = await mysqlConnection.promise().execute(query, params);

      // Consulta para el total de registros
      const countQuery = `
        SELECT COUNT(*) as total
        FROM historial_usuario h
        INNER JOIN usuario u ON h.usuario_id = u.id
        LEFT JOIN usuario um ON h.usuario_modificador_id = um.id
        ${search ? HISTORIAL_USUARIO_LEGIBLE.joins : ""}
        ${whereClause}
      `;

      const [countRows] = await mysqlConnection.promise().execute(countQuery, params);
      const total = countRows[0].total;
      const numOfPages = Math.ceil(total / resultsPerPage);

      res.status(200).json({
        results: rows,
        numOfPages,
        totalItems: total,
        page: page - 1,
        pageSize: resultsPerPage,
        orderBy: orderByKey,
        orderType
      });

    } else {
      res.status(403).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el historial de usuarios");
  }
});

// GET /tabla/historial-departamental/:id? - Obtiene el historial de cambios de departamentales
router.get(["/tabla/historial-departamental", "/tabla/historial-departamental/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const departamentalId = req.params.id;
    const paginacion = normalizarPaginacion(req.query, 20);
    if (!paginacion) return res.status(400).json("La paginación es inválida");
    const { page, pageSize: resultsPerPage, start } = paginacion;

    const columnasOrdenHistorialDepartamental = {
      fecha_cambio: "h.fecha_cambio",
      operacion: "h.operacion",
      campo_afectado: "h.campo_afectado",
      valor_anterior: "h.valor_anterior",
      valor_nuevo: "h.valor_nuevo",
      usuario_nombre: "CONCAT_WS(' ', u.nombre, u.apellido)",
      departamental_nombre: "d.nombre",
    };
    const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenHistorialDepartamental, req.query.orderBy)
      ? req.query.orderBy
      : "fecha_cambio";
    const orderBy = columnasOrdenHistorialDepartamental[orderByKey];
    const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

    const operacion = req.query.operacion;
    const campoAfectado = req.query.campo_afectado;
    const fechaDesde = req.query.fecha_desde;
    const fechaHasta = req.query.fecha_hasta;

    let whereClause = "";
    let params = [];

    if (departamentalId) {
      whereClause += " WHERE h.departamental_id = ?";
      params.push(departamentalId);
    }

    if (operacion) {
      whereClause += whereClause ? " AND" : " WHERE";
      whereClause += " h.operacion = ?";
      params.push(operacion);
    }

    if (campoAfectado) {
      whereClause += whereClause ? " AND" : " WHERE";
      whereClause += " h.campo_afectado = ?";
      params.push(campoAfectado);
    }

    if (fechaDesde) {
      whereClause += whereClause ? " AND" : " WHERE";
      whereClause += " h.fecha_cambio >= ?";
      params.push(fechaDesde);
    }

    if (fechaHasta) {
      whereClause += whereClause ? " AND" : " WHERE";
      whereClause += " h.fecha_cambio <= ?";
      params.push(fechaHasta + ' 23:59:59');
    }

    const search = String(req.query.search || "").trim();
    if (search) {
      const like = `%${search}%`;
      whereClause += whereClause ? " AND" : " WHERE";
      whereClause += ` (DATE_FORMAT(h.fecha_cambio, '%d/%m/%Y %H:%i:%s') LIKE ? OR h.operacion LIKE ?
        OR h.campo_afectado LIKE ? OR h.valor_anterior LIKE ? OR h.valor_nuevo LIKE ?
        OR CONCAT(u.nombre, ' ', u.apellido) LIKE ?)`;
      params.push(...Array(6).fill(like));
    }

    const query = `
      SELECT
        h.id,
        h.departamental_id,
        d.nombre as departamental_nombre,
        d.direccion as departamental_direccion,
        d.localidad as departamental_localidad,
        h.operacion,
        h.campo_afectado,
        h.valor_anterior,
        h.valor_nuevo,
        h.usuario_id,
        CONCAT(u.nombre, ' ', u.apellido) as usuario_nombre,
        DATE_FORMAT(h.fecha_cambio, '%d/%m/%Y %H:%i:%s') as fecha_cambio
      FROM historial_departamental h
      INNER JOIN departamental d ON h.departamental_id = d.id
      LEFT JOIN usuario u ON h.usuario_id = u.id
      ${whereClause}
      ORDER BY ${orderBy} ${orderType}, h.id DESC
      LIMIT ${start}, ${resultsPerPage}
    `;

    const [rows] = await mysqlConnection.promise().execute(query, params);

    // Consulta para el total de registros
    const countQuery = `
      SELECT COUNT(*) as total
      FROM historial_departamental h
      INNER JOIN departamental d ON h.departamental_id = d.id
      LEFT JOIN usuario u ON h.usuario_id = u.id
      ${whereClause}
    `;

    const [countRows] = await mysqlConnection.promise().execute(countQuery, params);
    const total = countRows[0].total;
    const numOfPages = Math.ceil(total / resultsPerPage);

    res.status(200).json({
      results: rows,
      numOfPages,
      totalItems: total,
      page: page - 1,
      pageSize: resultsPerPage,
      orderBy: orderByKey,
      orderType
    });

  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el historial de departamentales");
  }
});

// GET /tabla/historial-reserva/:id? - Obtiene el historial de cambios de reservas
router.get(["/tabla/historial-reserva", "/tabla/historial-reserva/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      (cabecera.rol === "admin" || cabecera.rol === "admin-central" ||
        cabecera.rol === "departamental") &&
      tieneAreaTurismo(cabecera)
    ) {
      const reservaId = req.params.id === undefined ? null : normalizarIdPositivo(req.params.id);
      if (req.params.id !== undefined && !reservaId) {
        return res.status(400).json("ID de reserva invalido");
      }

      const esDepartamental = cabecera.rol === "departamental";
      const departamentalId = esDepartamental
        ? normalizarIdPositivo(cabecera.departamental_id)
        : null;

      if (esDepartamental) {
        if (!reservaId) {
          return res.status(400).json("El ID de reserva es requerido");
        }
        if (!departamentalId) {
          return res.status(403).json("No autorizado");
        }

        const [reservasPermitidas] = await mysqlConnection.promise().execute(
          `SELECT r.id
           FROM reserva r
           INNER JOIN usuario u ON u.id = r.usuario_id
           WHERE r.id = ?
             AND u.departamental_id = ?
           LIMIT 1`,
          [reservaId, departamentalId]
        );
        if (reservasPermitidas.length === 0) {
          return res.status(403).json("No autorizado");
        }
      }

      const paginacion = normalizarPaginacion(req.query, 20);
      if (!paginacion) return res.status(400).json("La paginación es inválida");
      const { page, pageSize: resultsPerPage, start } = paginacion;

      const columnasOrdenHistorialReserva = {
        fecha_modificacion: "h.fecha_modificacion",
        tipo_operacion: "h.tipo_operacion",
        campo_modificado: "h.campo_modificado",
        valor_anterior: "h.valor_anterior",
        valor_nuevo: "h.valor_nuevo",
        modificador_nombre: "COALESCE(h.empleado_predio, CONCAT_WS(' ', um.nombre, um.apellido))",
        observaciones: "h.observaciones",
      };
      const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenHistorialReserva, req.query.orderBy)
        ? req.query.orderBy
        : "fecha_modificacion";
      const orderBy = columnasOrdenHistorialReserva[orderByKey];
      const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

      const tipoOperacion = req.query.tipo_operacion;
      const fechaDesde = req.query.fecha_desde;
      const fechaHasta = req.query.fecha_hasta;

      let whereClause = "";
      let params = [];

      if (reservaId) {
        whereClause += " WHERE h.reserva_id = ?";
        params.push(reservaId);
      }

      if (esDepartamental) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " u.departamental_id = ?";
        params.push(departamentalId);
      }

      if (tipoOperacion) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " h.tipo_operacion = ?";
        params.push(tipoOperacion);
      }

      if (fechaDesde) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " h.fecha_modificacion >= ?";
        params.push(fechaDesde);
      }

      if (fechaHasta) {
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += " h.fecha_modificacion <= ?";
        params.push(fechaHasta + ' 23:59:59');
      }

      const search = String(req.query.search || "").trim();
      if (search) {
        const like = `%${search}%`;
        whereClause += whereClause ? " AND" : " WHERE";
        whereClause += ` (DATE_FORMAT(h.fecha_modificacion, '%d/%m/%Y %H:%i:%s') LIKE ?
          OR h.tipo_operacion LIKE ? OR h.campo_modificado LIKE ? OR h.valor_anterior LIKE ?
          OR h.valor_nuevo LIKE ? OR COALESCE(h.empleado_predio, CONCAT_WS(' ', um.nombre, um.apellido)) LIKE ? OR h.observaciones LIKE ?
          OR ${HISTORIAL_RESERVA_LEGIBLE.valorAnteriorSql} LIKE ?
          OR ${HISTORIAL_RESERVA_LEGIBLE.valorNuevoSql} LIKE ?)`;
        params.push(...Array(9).fill(like));
      }

      const joinsAlcanceDepartamental = esDepartamental
        ? `INNER JOIN reserva r ON r.id = h.reserva_id
           INNER JOIN usuario u ON u.id = r.usuario_id`
        : "";

      const query = `
        SELECT
          h.id, h.predio_id,
          h.reserva_id,
          h.tipo_operacion,
          h.campo_modificado,
          h.valor_anterior,
          h.valor_nuevo,
          ${HISTORIAL_RESERVA_LEGIBLE.valorAnteriorSql} as valor_anterior_legible,
          ${HISTORIAL_RESERVA_LEGIBLE.valorNuevoSql} as valor_nuevo_legible,
          h.usuario_modificador_id,
          COALESCE(h.empleado_predio, CONCAT_WS(' ', um.nombre, um.apellido)) as modificador_nombre,
          DATE_FORMAT(h.fecha_modificacion, '%d/%m/%Y %H:%i:%s') as fecha_modificacion,
          h.observaciones
        FROM ${fuenteHistorialReserva}
        ${joinsAlcanceDepartamental}
        LEFT JOIN usuario um ON h.usuario_modificador_id = um.id
        ${HISTORIAL_RESERVA_LEGIBLE.joins}
        ${whereClause}
        ORDER BY ${orderBy} ${orderType}, h.predio_id DESC, h.id DESC
        LIMIT ${start}, ${resultsPerPage}
      `;

      const [rows] = await mysqlConnection.promise().execute(query, params);

      // Consulta para el total de registros
      const countQuery = `
        SELECT COUNT(*) as total
        FROM ${fuenteHistorialReserva}
        ${joinsAlcanceDepartamental}
        LEFT JOIN usuario um ON h.usuario_modificador_id = um.id
        ${search ? HISTORIAL_RESERVA_LEGIBLE.joins : ""}
        ${whereClause}
      `;

      const [countRows] = await mysqlConnection.promise().execute(countQuery, params);
      const total = countRows[0].total;
      const numOfPages = Math.ceil(total / resultsPerPage);

      res.status(200).json({
        results: rows.map(({ predio_id, ...fila }) => predio_id == null ? fila : { ...fila, id: `P-${predio_id}-${fila.id}` }),
        numOfPages,
        totalItems: total,
        page: page - 1,
        pageSize: resultsPerPage,
        orderBy: orderByKey,
        orderType
      });

    } else {
      res.status(403).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el historial de reservas");
  }
});

router.post("/tabla/usuarios", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "admin-central" ||
      cabecera.rol === "auditor" ||
      cabecera.rol === "departamental"
    ) {
      let buscar = req.query.search;
      const filters = req.body;

      // Paginación (1-based, clampada: un page=0 o inválido no debe generar
      // un LIMIT negativo, que es error de sintaxis en MySQL)
      const paginacion = normalizarPaginacion(req.query, 10);
      if (!paginacion) return res.status(400).json("La paginación es inválida");
      const { page, pageSize: resultsPerPage, start } = paginacion;

      // Ordenamiento
      const columnasOrdenUsuarios = {
        id: "u.id",
        nombre: "u.nombre",
        apellido: "u.apellido",
        rol: "r.nombre",
        documento: "u.documento",
        legajo: "u.legajo",
        fecha_nacimiento: "u.fecha_nacimiento",
        habilitado: "u.habilitado",
        fecha_creacion: "u.fecha_creacion",
        primer_ingreso: "u.primer_ingreso",
        ultimo_ingreso: "u.ultimo_ingreso",
        estado_email: "COALESCE(cb.estado, 'no_enviado')",
      };
      const orderByKey = Object.prototype.hasOwnProperty.call(columnasOrdenUsuarios, req.query.orderBy)
        ? req.query.orderBy
        : "fecha_creacion";
      const orderBy = columnasOrdenUsuarios[orderByKey];
      const orderType = ["asc", "desc"].includes(req.query.orderType) ? req.query.orderType : "desc";

      const queryOrderBy = `${orderBy} ${orderType}`;

      // Filtro de búsqueda general
      let queryBuscar = "";
      const queryBuscarParams = [];
      if (buscar) {
        const like = `%${buscar}%`;
        // Incluir legajos históricos dentro del mismo ámbito departamental.
        const porLegajo = /^[1-9]\d{0,8}$/.test(buscar);
        const otrosLegajos = porLegajo ? `OR u.id IN
          (SELECT usuario_id FROM usuario_padron WHERE legajo = ? AND principal = 0 AND cod_sit <> '4')` : "";
        queryBuscar = `AND (CAST(u.id AS CHAR) LIKE ? OR u.nombre LIKE ? OR u.apellido LIKE ?
          OR CAST(u.documento AS CHAR) LIKE ? OR u.legajo LIKE ? OR r.nombre LIKE ?
          OR DATE_FORMAT(u.fecha_nacimiento, '%d/%m/%Y') LIKE ? OR DATE_FORMAT(u.fecha_creacion, '%d/%m/%Y') LIKE ?
          ${otrosLegajos})`;
        queryBuscarParams.push(...Array(8).fill(like));
        if (porLegajo) queryBuscarParams.push(String(buscar));
      }

      // Construcción de filtros específicos
      let whereConditions = [];
      let queryParams = [];

      if (filters.estado_ingreso) {
        if (!["nunca", "ingreso"].includes(filters.estado_ingreso)) {
          return res.status(400).json("El estado de ingreso es inválido");
        }
        whereConditions.push(filters.estado_ingreso === "nunca"
          ? "u.primer_ingreso IS NULL"
          : "u.primer_ingreso IS NOT NULL");
      }

      if (filters.estado_email) {
        if (!["no_enviado", "pendiente", "enviado", "entregado", "rebotado", "error", "queja"].includes(filters.estado_email)) {
          return res.status(400).json("El estado del email es inválido");
        }
        whereConditions.push("COALESCE(cb.estado, 'no_enviado') = ?");
        queryParams.push(filters.estado_email);
      }

      // Filtro por rol departamental
      if (cabecera.rol === "departamental") {
        whereConditions.push(`u.departamental_id = ?`);
        queryParams.push(cabecera.departamental_id);

        whereConditions.push(`u.rol_id IN (2, 4)`);
      }

      // Administración central puede gestionar el acceso de todos los roles.

      // Filtro por roles
      if (filters.roles && Array.isArray(filters.roles) && filters.roles.length > 0) {
        const placeholders = filters.roles.map(() => '?').join(',');
        whereConditions.push(`u.rol_id IN (${placeholders})`);
        queryParams.push(...filters.roles);
      }

      // Filtro por edad (calculada desde fecha_nacimiento)
      if (filters.edad_minima) {
        whereConditions.push(`TIMESTAMPDIFF(YEAR, u.fecha_nacimiento, CURDATE()) >= ?`);
        queryParams.push(filters.edad_minima);
      }

      if (filters.edad_maxima) {
        whereConditions.push(`TIMESTAMPDIFF(YEAR, u.fecha_nacimiento, CURDATE()) <= ?`);
        queryParams.push(filters.edad_maxima);
      }

      // Filtro por rango de fecha de nacimiento
      if (filters.fecha_nacimiento_minima) {
        whereConditions.push(`u.fecha_nacimiento >= ?`);
        queryParams.push(filters.fecha_nacimiento_minima);
      }

      if (filters.fecha_nacimiento_maxima) {
        whereConditions.push(`u.fecha_nacimiento <= ?`);
        queryParams.push(filters.fecha_nacimiento_maxima);
      }

      // Filtro por habilitado
      if (filters.habilitado && (filters.habilitado === 'Y' || filters.habilitado === 'N')) {
        whereConditions.push(`u.habilitado = ?`);
        queryParams.push(filters.habilitado);
      }

      // Filtro por rango de fecha de creación
      if (filters.fecha_creacion_minima) {
        whereConditions.push(`DATE(u.fecha_creacion) >= ?`);
        queryParams.push(filters.fecha_creacion_minima);
      }

      if (filters.fecha_creacion_maxima) {
        whereConditions.push(`DATE(u.fecha_creacion) <= ?`);
        queryParams.push(filters.fecha_creacion_maxima);
      }

      // Filtro departamentales_ids para los roles que ven todas.
      if (
        ["admin", "admin-central", "auditor"].includes(cabecera.rol) &&
        filters.departamentales_ids &&
        Array.isArray(filters.departamentales_ids) &&
        filters.departamentales_ids.length > 0
      ) {
        const placeholders = filters.departamentales_ids.map(() => '?').join(',');
        whereConditions.push(`u.departamental_id IN (${placeholders})`);
        queryParams.push(...filters.departamentales_ids);
      }

      // Construcción de la cláusula WHERE
      let whereClause = "";
      if (whereConditions.length > 0) {
        whereClause = "AND " + whereConditions.join(" AND ");
      }

      // Conservar la trazabilidad de las bajas sin incluirlas en el listado
      // operativo. Un legajo no vigente nunca reemplaza al principal vigente.
      const vigentes = `LEFT JOIN usuario_padron p ON p.usuario_id=u.id AND p.principal=1
        WHERE (p.cod_sit IS NULL OR p.cod_sit <> '4' OR p.creado=0 OR u.habilitado='Y')`;
      // Query principal
      let query = `
        SELECT 
          u.id,
          CASE 
            WHEN r.nombre = 'admin' THEN 'Administrador'
            WHEN r.nombre = 'admin-central' THEN 'Administrador central'
            WHEN r.nombre = 'afiliado' THEN 'Afiliado'
            WHEN r.nombre = 'departamental' THEN 'Departamental'
            WHEN r.nombre = 'invitado' THEN 'Invitado'
            WHEN r.nombre = 'auditor' THEN 'Auditor'
            WHEN r.nombre = 'prensa' THEN 'Prensa'
            WHEN r.nombre = 'educacion' THEN 'Capacitación y convenios educativos'
            ELSE r.nombre
          END AS rol,
          r.nombre AS rol_codigo,
          u.nombre,
          u.apellido,
          u.email,
          u.primer_ingreso,
          u.ultimo_ingreso,
          COALESCE(cb.estado, 'no_enviado') AS estado_email,
          cb.detalle AS email_estado_detalle,
          DATE_FORMAT(u.fecha_nacimiento, '%d/%m/%Y') AS fecha_nacimiento,
          u.documento,
          COALESCE(u.legajo, '') AS legajo,
          p.cod_sit, p.dtal, p.afiliado, u.desafiliacion_en_proceso,
          (u.usuario_familiar_id IS NULL AND (u.rol_id=2 OR u.desafiliacion_en_proceso=1 OR
             (p.afiliado=1 AND p.cod_sit <> '4'))) AS admite_desafiliacion,
          (u.usuario_familiar_id IS NULL AND u.rol_id=4 AND u.desafiliacion_en_proceso=0
            AND COALESCE(p.afiliado,0)=0) AS admite_convenios,
          u.habilitado,
          u.modulo_coseguro,
          u.departamental_id,
          u.bloqueo_tipo, u.bloqueo_modulos, u.bloqueo_mensaje, u.requiere_cambio_clave,
          DATE_FORMAT(u.fecha_creacion, '%d/%m/%Y') AS fecha_creacion
        FROM usuario u
        LEFT JOIN rol r ON u.rol_id = r.id
        LEFT JOIN correo_bienvenida cb ON cb.usuario_id = u.id
        ${vigentes}
          ${queryBuscar}
          ${whereClause}
        ORDER BY ${queryOrderBy}, u.id DESC
        LIMIT ${start}, ${resultsPerPage}
      `;

      const [rows] = await mysqlConnection.promise().execute(query, [...queryBuscarParams, ...queryParams]);

      // Query para contar el total de registros
      let countQuery = `
        SELECT COUNT(*) AS count
        FROM usuario u
        LEFT JOIN rol r ON u.rol_id = r.id
        LEFT JOIN correo_bienvenida cb ON cb.usuario_id = u.id
        ${vigentes}
          ${queryBuscar}
          ${whereClause}
      `;

      const [countRows] = await mysqlConnection.promise().execute(countQuery, [...queryBuscarParams, ...queryParams]);

      const numOfResults = countRows[0].count;
      const numOfPages = Math.ceil(numOfResults / resultsPerPage);

      res.json({
        results: rows.map(({ cod_sit, dtal, afiliado, ...u }) => {
          const p = datosPadron({ cod_sit, dtal, afiliado });
          return { ...datosPublicosAcceso(u), situacion_padron: p.situacion,
            desafiliacion_en_proceso: !!Number(u.desafiliacion_en_proceso),
            admite_desafiliacion: !!Number(u.admite_desafiliacion), admite_convenios: !!Number(u.admite_convenios),
            departamental_padron: p.departamental_padron, afiliado_padron: p.afiliado };
        }),
        numOfPages,
        totalItems: numOfResults,
        page: page - 1,
        orderBy: orderByKey,
        orderType,
      });

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error interno");
  }
});

// PUT /usuarios/:id/modulo-coseguro - Acceso rápido desde la tabla de usuarios:
// el admin habilita o deshabilita el módulo Coseguro de una cuenta afiliada.
// El cambio queda auditado en historial_usuario dentro de la misma transacción.
router.put("/usuarios/:id/modulo-coseguro", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const usuarioId = normalizarIdPositivo(req.params.id);
    if (!usuarioId) {
      return res.status(400).json("ID de usuario inválido");
    }

    const moduloCoseguro = normalizarBooleanoBinarioEstricto(req.body?.modulo_coseguro);
    if (moduloCoseguro === null) {
      return res.status(400).json("El valor de modulo_coseguro es inválido");
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [usuarios] = await connection.query(
      `SELECT u.id, u.modulo_coseguro, u.nombre, u.apellido, r.nombre AS rol
       FROM usuario u
       INNER JOIN rol r ON r.id = u.rol_id
       WHERE u.id = ?
       FOR UPDATE`,
      [usuarioId]
    );

    if (usuarios.length === 0) {
      throw crearErrorNegocio("Usuario no encontrado", 404);
    }

    const usuario = usuarios[0];
    if (usuario.rol !== "afiliado") {
      throw crearErrorNegocio("Solo se puede cambiar el módulo Coseguro a cuentas de afiliado", 422);
    }

    const valorAnterior = usuario.modulo_coseguro === null || usuario.modulo_coseguro === undefined
      ? null
      : Number(usuario.modulo_coseguro);

    if (valorAnterior === moduloCoseguro) {
      await connection.rollback();
      return res.status(200).json({ id: usuarioId, modulo_coseguro: moduloCoseguro });
    }

    await connection.query(
      "UPDATE usuario SET modulo_coseguro = ? WHERE id = ?",
      [moduloCoseguro, usuarioId]
    );

    await registrarHistorial(
      connection,
      usuarioId,
      "UPDATE",
      "usuario",
      cabecera.id,
      req,
      [{ campo: "modulo_coseguro", valorAnterior, valorNuevo: moduloCoseguro }],
      "Módulo Coseguro cambiado desde la tabla de usuarios"
    );

    await connection.commit();
    return res.status(200).json({ id: usuarioId, modulo_coseguro: moduloCoseguro });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("No se pudo revertir el cambio del módulo Coseguro", rollbackError?.code || rollbackError);
      }
    }
    if (error?.statusCode) {
      return res.status(error.statusCode).json(error.message);
    }
    registrarErrorRuta(error);
    return res.status(500).json("Error al actualizar el módulo Coseguro");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.get("/rol", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (["admin", "admin-central", "auditor"].includes(cabecera.rol)) {
      const [rows] = await mysqlConnection
        .promise()
        .query("SELECT id, nombre FROM rol ORDER BY id ASC");

      // nombre = etiqueta visible; codigo = rol.nombre crudo, para que el front
      // compare contra el código y no contra la etiqueta.
      const rolesMap = {
        admin: "Administrador",
        "admin-central": "Administrador central",
        afiliado: "Afiliado",
        departamental: "Departamental",
        invitado: "Invitado",
        auditor: "Auditor",
        prensa: "Prensa",
        educacion: "Capacitación y convenios educativos"
      };

      const roles = rows.map(r => ({
        id: r.id,
        nombre: rolesMap[r.nombre] || r.nombre,
        codigo: r.nombre
      }));

      res.status(200).json(roles);
    } else if (cabecera.rol === "departamental") {
      // Roles de las personas que gestionan (services/usuarios-datos.js).
      const [rows] = await mysqlConnection
        .promise()
        .query("SELECT id, nombre FROM rol WHERE nombre IN ('afiliado', 'invitado') ORDER BY id ASC");

      const rolesMap = {
        afiliado: "Afiliado",
        invitado: "Invitado"
      };

      const roles = rows.map(r => ({
        id: r.id,
        nombre: rolesMap[r.nombre] || r.nombre,
        codigo: r.nombre
      }));

      res.status(200).json(roles);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los roles");
  }
});

router.get("/usuario", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (
      cabecera.rol === "admin" ||
      cabecera.rol === "afiliado" ||
      cabecera.rol === "departamental"
    ) {
      const documento = req.query.documento;
      if (!documento) {
        return res.status(400).json("Falta el parámetro 'documento'");
      }
      const [rows] = await mysqlConnection
        .promise()
        .query(
          `SELECT 
            id, 
            nombre, 
            apellido, 
            documento, 
            parentesco_id, 
            fecha_nacimiento, 
            telefono, 
            email, 
            rol_id as rol,
            departamental_id
          FROM usuario
          WHERE documento = ? AND (habilitado = 'Y' OR ? = 'admin'
            OR (? = 'departamental' AND departamental_id = ?))
            AND NOT EXISTS (SELECT 1 FROM usuario_padron p WHERE p.usuario_id = usuario.id
              AND p.principal = 1 AND p.cod_sit = '4' AND p.creado = 1 AND usuario.habilitado = 'N')`,
          [documento, cabecera.rol, cabecera.rol, cabecera.departamental_id || null]
        );
      res.status(200).json(rows);
    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el usuario");
  }
});

// Función auxiliar para guardar historial de cambios
async function guardarHistorialTemporada(connection, temporadaId, usuarioId, operacion, campoAfectado, valorAnterior, valorNuevo) {
  try {
    await connection.query(
      `INSERT INTO historial_temporada
       (temporada_id, usuario_id, operacion, campo_afectado, valor_anterior, valor_nuevo, fecha_cambio)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [temporadaId, usuarioId, operacion, campoAfectado, valorAnterior, valorNuevo]
    );
  } catch (error) {
    console.error("Error al guardar historial:", error);
    // No lanzamos el error para que no afecte la operación principal
  }
}

// --- Baja lógica de tarifas de temporada ----------------------------------------
// Al guardar una temporada (PUT /temporada/:id) o reemplazar la de un bloque de
// temporada alta, sus tarifas y adicionales vigentes NO se borran: quedan con
// eliminado = 1 (tarifa) o activo = 0 (tarifa_adicional), fecha, usuario, motivo y
// un lote (UUID) por guardado. Toda consulta que cotiza, ofrece o edita lee sólo
// eliminado = 0 (lo controla test/tarifa-baja-logica-consultas.test.js). Lo dado de
// baja se audita o rehabilita con scripts/rehabilitar-tarifas-temporada.js.

const MENSAJE_TEMPORADA_CON_HISTORIAL =
  "La temporada ya se usó en reservas y sus precios no se pueden reemplazar. Para precios nuevos, creá otra temporada.";
// historial_temporada.valor_anterior es TEXT (64 KB): resumen por par, nunca filas completas.
const MAXIMO_PARES_HISTORIAL_TEMPORADA = 500;

// ¿Alguna reserva usó tarifas de la temporada (vigentes o dadas de baja)? Con
// reservas sus precios no se reemplazan (409 TEMPORADA_CON_HISTORIAL) y
// GET /temporada/:id lo avisa en tiene_reservas.
// reserva_familiar_tarifa no tiene índice por tarifa_id: MySQL la recorre entera
// (como ya lo hacía el PUT antes de la baja lógica). Con este volumen alcanza; si
// crece, el arreglo es ese índice en una migración NUEVA (la de baja lógica ya quedó
// registrada con su checksum).
async function temporadaUsadaEnReservas(connection, temporadaId) {
  const [rows] = await connection.query(
    `SELECT EXISTS (
       SELECT 1
         FROM reserva_familiar_tarifa rft
         INNER JOIN tarifa t ON t.id = rft.tarifa_id
        WHERE t.temporada_tarifa_id = ?
     ) AS usada`,
    [temporadaId]
  );
  return Number(rows[0]?.usada) === 1;
}

// Pares "recurso:régimen" que siguen en la configuración que mandó el editor.
function paresRecursoRegimenConfiguracion(configuracionServicios) {
  return Array.from(new Set(
    extraerSegmentosTarifasConfiguracion(configuracionServicios)
      .filter((segmento) => segmento.recursoId && segmento.regimenId)
      .map((segmento) => `${segmento.recursoId}:${segmento.regimenId}`)
  ));
}

// Filas dadas de baja agrupadas por servicio, régimen y recurso (para el historial).
function resumirTarifasPorPar(tarifas) {
  const pares = new Map();
  for (const tarifa of tarifas) {
    const clave = `${tarifa.recurso_id}:${tarifa.regimen_id}`;
    if (!pares.has(clave)) {
      pares.set(clave, {
        servicio_id: normalizarIdPositivo(tarifa.servicio_id),
        regimen_id: normalizarIdPositivo(tarifa.regimen_id),
        recurso_id: normalizarIdPositivo(tarifa.recurso_id),
        filas: 0,
      });
    }
    pares.get(clave).filas += 1;
  }
  return Array.from(pares.values());
}

/**
 * Da de baja (nunca borra) las tarifas y adicionales vigentes de una temporada.
 * paresConservados: pares "recurso:régimen" que siguen en la temporada; sus filas
 * se reemplazan por las que se insertan después (motivo REEMPLAZADO) y las del
 * resto quedan QUITADO. Sin pares (null) todo queda REEMPLAZADO: es la temporada
 * anterior de un bloque, reemplazada entera por otra.
 */
async function darDeBajaTarifasTemporada(connection, { temporadaId, usuarioId, paresConservados = null }) {
  const lote = crypto.randomUUID();
  const conservados = Array.isArray(paresConservados) ? new Set(paresConservados.map(String)) : null;
  let motivoSql = "'REEMPLAZADO'";
  const motivoParams = [];
  if (conservados && conservados.size > 0) {
    motivoSql = "IF(CONCAT(recurso_id, ':', regimen_id) IN (?), 'REEMPLAZADO', 'QUITADO')";
    motivoParams.push(Array.from(conservados));
  } else if (conservados) {
    motivoSql = "'QUITADO'";
  }

  const [tarifas] = await connection.query(
    `SELECT t.id, t.recurso_id, t.regimen_id, r.servicio_id
       FROM tarifa t
       LEFT JOIN recurso r ON r.id = t.recurso_id
      WHERE t.temporada_tarifa_id = ? AND t.eliminado = 0
      FOR UPDATE OF t`,
    [temporadaId]
  );
  if (tarifas.length > 0) {
    await connection.query(
      `UPDATE tarifa
          SET eliminado = 1, fecha_eliminacion = NOW(), eliminado_usuario_id = ?,
              eliminado_lote = ?, eliminado_motivo = ${motivoSql}
        WHERE temporada_tarifa_id = ? AND eliminado = 0`,
      [usuarioId, lote, ...motivoParams, temporadaId]
    );
  }
  const [resultadoAdicionales] = await connection.query(
    `UPDATE tarifa_adicional
        SET activo = 0, fecha_eliminacion = NOW(), eliminado_usuario_id = ?,
            eliminado_lote = ?, eliminado_motivo = ${motivoSql}
      WHERE temporada_tarifa_id = ? AND activo = 1`,
    [usuarioId, lote, ...motivoParams, temporadaId]
  );

  const quitadas = conservados
    ? tarifas.filter((tarifa) => !conservados.has(`${tarifa.recurso_id}:${tarifa.regimen_id}`))
    : [];
  return {
    lote,
    tarifas: tarifas.length,
    reemplazadas: tarifas.length - quitadas.length,
    quitadas: resumirTarifasPorPar(quitadas),
    adicionales: Number(resultadoAdicionales?.affectedRows || 0),
  };
}

// valor_anterior del historial para una baja: lote, cantidades y pares quitados.
function resumenHistorialBajaTarifas(baja, extra = {}) {
  const quitadas = baja.quitadas.slice(0, MAXIMO_PARES_HISTORIAL_TEMPORADA);
  return {
    baja_logica: true,
    lote: baja.lote,
    cantidad: baja.tarifas,
    reemplazadas: baja.reemplazadas,
    quitadas,
    ...(baja.quitadas.length > quitadas.length ? { pares_omitidos: baja.quitadas.length - quitadas.length } : {}),
    ...extra,
  };
}

// Los adicionales vuelven con un upsert sobre uniq_tarifa_adic (temporada, recurso,
// régimen, adicional y fechas): si la clave ya existía, dada de baja en este guardado
// o antes, la fila se reactiva con el precio nuevo. Como el precio anterior no queda en
// ninguna fila (a diferencia de las tarifas, que quedan REEMPLAZADO), va al historial.
// Cada cambio ocupa ~170 bytes: 250 entran holgados en el TEXT (64 KB) del historial.
const MAXIMO_ADICIONALES_HISTORIAL_TEMPORADA = 250;

function claveTarifaAdicional({ recursoId, regimenId, adicionalId, fechaInicio, fechaFin }) {
  return [
    normalizarIdPositivo(recursoId),
    normalizarIdPositivo(regimenId),
    normalizarIdPositivo(adicionalId),
    formatearFechaSQL(fechaInicio),
    formatearFechaSQL(fechaFin),
  ].join("|");
}

// Adicionales de la temporada (vigentes o no) por clave, con su precio actual.
async function adicionalesTemporadaPorClave(connection, temporadaId) {
  const [filas] = await connection.query(
    `SELECT id, recurso_id, regimen_id, adicional_id, fecha_inicio, fecha_fin, precio
       FROM tarifa_adicional
      WHERE temporada_tarifa_id = ?`,
    [temporadaId]
  );
  return new Map(filas.map((fila) => [claveTarifaAdicional({
    recursoId: fila.recurso_id,
    regimenId: fila.regimen_id,
    adicionalId: fila.adicional_id,
    fechaInicio: fila.fecha_inicio,
    fechaFin: fila.fecha_fin,
  }), fila]));
}

// valor_anterior del historial: los adicionales cuyo precio pisó el upsert.
function resumenHistorialPreciosAdicionales(lote, cambios) {
  const incluidos = cambios.slice(0, MAXIMO_ADICIONALES_HISTORIAL_TEMPORADA);
  return {
    lote,
    adicionales: incluidos,
    ...(cambios.length > incluidos.length ? { adicionales_omitidos: cambios.length - incluidos.length } : {}),
  };
}

// Precios que el upsert pisó: filas de la temporada (ya escritas) con la misma clave que una
// anterior y otro precio. anteriores: adicionalesTemporadaPorClave leído antes del upsert.
function adicionalesConPrecioPisado(anteriores, filas) {
  const cambios = [];
  for (const fila of filas) {
    const anterior = anteriores.get(claveTarifaAdicional({
      recursoId: fila.recurso_id,
      regimenId: fila.regimen_id,
      adicionalId: fila.adicional_id,
      fechaInicio: fila.fecha_inicio,
      fechaFin: fila.fecha_fin,
    }));
    // En centavos: precio es DECIMAL(12,2)
    if (anterior && Math.round(Number(anterior.precio) * 100) !== Math.round(Number(fila.precio) * 100)) {
      cambios.push({
        id: anterior.id,
        adicional_id: anterior.adicional_id,
        recurso_id: anterior.recurso_id,
        regimen_id: anterior.regimen_id,
        fecha_inicio: formatearFechaSQL(anterior.fecha_inicio),
        fecha_fin: formatearFechaSQL(anterior.fecha_fin),
        precio_anterior: Number(anterior.precio),
        precio_nuevo: Number(fila.precio),
      });
    }
  }
  return cambios;
}

// --- Precios de adicionales por reglas -------------------------------------------
// Los editores de temporadas (baja y bloques de alta) mandan adicionales_reglas: el precio por
// día de cada adicional con su alcance (todos los servicios, un servicio o un recurso; un
// régimen o todos) y sus fechas. Con reglas, los adicionales por tramo de
// configuracion_servicios se ignoran y, después de insertar las tarifas (en la misma
// transacción), el motor (services/adicionales-precios.js) da de baja lo anterior y genera las
// filas de tarifa_adicional que leen las cotizaciones. Sin adicionales_reglas (un cliente
// viejo) sigue valiendo lo cargado por tramo.

// historial_temporada.valor_nuevo es TEXT (64 KB): cada regla ocupa ~150 bytes.
const MAXIMO_REGLAS_HISTORIAL_TEMPORADA = 250;
const CAMPOS_REGLA_ADICIONAL = ["adicional_id", "servicio_id", "recurso_id", "regimen_id", "fecha_inicio", "fecha_fin", "precio"];

/**
 * adicionales_reglas de un cuerpo: null si no vino (cliente viejo: valen los adicionales por
 * tramo), la lista si vino (vacía = la temporada queda sin adicionales).
 */
function leerReglasAdicionalesPayload(cuerpo) {
  if (!cuerpo || typeof cuerpo !== "object") return null;
  const reglas = cuerpo.adicionales_reglas;
  if (reglas === undefined || reglas === null) return null;
  if (!Array.isArray(reglas)) {
    throw crearErrorNegocio("Revisá los precios de los adicionales: no llegaron como una lista.", 400, "ADICIONALES_REGLAS_INVALIDAS");
  }
  return reglas;
}

/** Con reglas, los adicionales por tramo no se validan ni se insertan. */
function quitarAdicionalesPorTramo(configuracionServicios) {
  const lista = (valor) => (Array.isArray(valor) ? valor : []);
  for (const servicio of lista(configuracionServicios)) {
    for (const regimen of lista(servicio?.regimenes)) {
      for (const recurso of lista(regimen?.recursos)) {
        for (const fecha of lista(recurso?.fechas)) {
          if (fecha && typeof fecha === "object") fecha.adicionales = [];
        }
      }
    }
  }
}

/** Los errores del motor (status 400/409 con mensaje para mostrar) pasan como errores de negocio. */
function errorNegocioPreciosAdicionales(error) {
  if (!error || error.statusCode || !Number.isInteger(error.status) || error.status < 400 || error.status >= 500) {
    return error;
  }
  const negocio = crearErrorNegocio(
    error.message,
    error.status,
    error.status === 409 ? "ADICIONALES_PRECIOS_CONFLICTO" : "ADICIONALES_PRECIOS_INVALIDOS"
  );
  if (Array.isArray(error.conflictos)) negocio.conflictos = error.conflictos.slice(0, 50);
  return negocio;
}

/** Cuerpo de un error de negocio: { message, codigo } y, si el motor los informó, los choques. */
function cuerpoErrorNegocio(error) {
  return {
    message: error.message,
    codigo: error.codigo || null,
    ...(Array.isArray(error.conflictos) ? { conflictos: error.conflictos } : {}),
  };
}

/** Los adicionales de las reglas existen y se alquilan por día (los de VENTA se cobran una vez, en el predio). */
async function validarAdicionalesDeReglas(connection, reglas) {
  const ids = Array.from(new Set(reglas.map((regla) => Number(regla.adicional_id))));
  if (ids.length === 0) return;
  const [filas] = await connection.query("SELECT id, nombre, modalidad FROM adicional WHERE id IN (?)", [ids]);
  if (filas.length !== ids.length) {
    throw crearErrorNegocio("Hay precios de un adicional que no existe. Recargá la pantalla y revisalos.", 400, "ADICIONALES_PRECIOS_INVALIDOS");
  }
  const deVenta = filas.find((fila) => String(fila.modalidad || "").toUpperCase() === "VENTA");
  if (deVenta) {
    throw crearErrorNegocio(
      `«${deVenta.nombre}» se vende por unidad en el predio: no lleva precio por día en una temporada. Quitalo de los adicionales.`,
      400,
      "ADICIONALES_PRECIOS_INVALIDOS"
    );
  }
}

/** valor_nuevo del historial: cuántas reglas y filas quedaron, y las reglas (hasta 250). */
function resumenHistorialReglasAdicionales({ reglas, filas }) {
  const incluidas = reglas.slice(0, MAXIMO_REGLAS_HISTORIAL_TEMPORADA)
    .map((regla) => Object.fromEntries(CAMPOS_REGLA_ADICIONAL.map((campo) => [campo, regla[campo] ?? null])));
  return {
    reglas: reglas.length,
    filas,
    detalle: incluidas,
    ...(reglas.length > incluidas.length ? { reglas_omitidas: reglas.length - incluidas.length } : {}),
  };
}

/**
 * Reemplaza los precios de adicionales de la temporada por las reglas (tarifas ya insertadas,
 * misma transacción). Devuelve { reglas, filas } para el historial.
 */
async function guardarReglasAdicionalesTemporada(connection, { temporadaId, reglas, usuarioId = null }) {
  const ambito = { temporada_tarifa_id: Number(temporadaId) };
  try {
    const destinos = await preciosAdicionales.destinosDeAmbito(connection, ambito, { bloquear: true });
    const normalizadas = preciosAdicionales.normalizarReglas(reglas, { destinos });
    await validarAdicionalesDeReglas(connection, normalizadas);
    const resultado = await preciosAdicionales.materializar(connection, ambito, null, normalizadas, {
      destinos,
      actorId: usuarioId || null,
    });
    return { reglas: normalizadas, filas: Number(resultado?.filas || 0) };
  } catch (error) {
    throw errorNegocioPreciosAdicionales(error);
  }
}

/**
 * Bloque de temporada alta: cada guardado crea su temporada (origen BLOQUE). Con reglas, se
 * materializan en esa temporada nueva y quedan en su historial. Sin reglas, nada (valen las por tramo).
 */
async function guardarReglasAdicionalesBloque(connection, { temporadaId, reglas, usuarioId }) {
  if (!reglas) return null;
  const guardado = await guardarReglasAdicionalesTemporada(connection, { temporadaId, reglas, usuarioId });
  if (usuarioId) {
    await guardarHistorialTemporada(
      connection,
      temporadaId,
      usuarioId,
      "CREATE",
      "adicionales_reglas",
      null,
      JSON.stringify(resumenHistorialReglasAdicionales(guardado))
    );
  }
  return guardado;
}

// Antes de la migración de precios por reglas no existen adicional_precio ni
// tarifa_adicional.adicional_precio_id: lo que sólo ordena las reglas no frena el guardado.
function esEsquemaReglasAusente(error) {
  return error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR";
}

/**
 * Guardado por tramo (cliente viejo): las reglas que hubiera quedan de baja y las filas vuelven a
 * ser sueltas (sin regla). Así GET /temporada/:id las vuelve a agrupar desde lo guardado.
 */
async function soltarReglasAdicionalesTemporada(connection, temporadaId) {
  try {
    await connection.query(
      "UPDATE adicional_precio SET activo = 0, fecha_baja = NOW() WHERE temporada_tarifa_id = ? AND activo = 1",
      [temporadaId]
    );
    await connection.query(
      "UPDATE tarifa_adicional SET adicional_precio_id = NULL WHERE temporada_tarifa_id = ? AND activo = 1 AND adicional_precio_id IS NOT NULL",
      [temporadaId]
    );
  } catch (error) {
    if (!esEsquemaReglasAusente(error)) throw error;
  }
}

/** La temporada anterior de un bloque, reemplazada entera: sus reglas también quedan de baja. */
async function darDeBajaReglasAdicionalesTemporada(connection, temporadaId) {
  try {
    await connection.query(
      "UPDATE adicional_precio SET activo = 0, fecha_baja = NOW() WHERE temporada_tarifa_id = ? AND activo = 1",
      [temporadaId]
    );
  } catch (error) {
    if (!esEsquemaReglasAusente(error)) throw error;
  }
}

/** Filas vigentes de tarifa_adicional de la temporada (para el historial de precios pisados). */
async function adicionalesVigentesTemporada(connection, temporadaId) {
  const [filas] = await connection.query(
    `SELECT id, recurso_id, regimen_id, adicional_id, fecha_inicio, fecha_fin, precio
       FROM tarifa_adicional
      WHERE temporada_tarifa_id = ? AND activo = 1`,
    [temporadaId]
  );
  return filas;
}

/** Reglas del editor (guardadas o inferidas de lo cargado por tramo); null antes de la migración. */
async function reglasAdicionalesParaEditor(connection, temporadaId) {
  try {
    return await preciosAdicionales.reglasDeAmbito(connection, { temporada_tarifa_id: Number(temporadaId) });
  } catch (error) {
    if (esEsquemaReglasAusente(error)) return null;
    throw error;
  }
}

/**
 * Listados de adicionales (editores de temporadas y reservas online): sin los de VENTA, que se
 * cobran por unidad en el predio. armarSql recibe la condición (sobre el alias «a» de adicional)
 * para sumarla con AND. Antes de la migración (sin adicional.modalidad) van todos.
 */
async function consultarAdicionalesPorDia(db, armarSql, params = []) {
  try {
    return await db.query(armarSql("AND COALESCE(a.modalidad, 'ALQUILER') <> 'VENTA'"), params);
  } catch (error) {
    if (error?.code !== "ER_BAD_FIELD_ERROR") throw error;
    return db.query(armarSql(""), params);
  }
}

function normalizarBanderaPorcentaje(valor) {
  if (valor === undefined || valor === null) {
    return false;
  }
  if (typeof valor === "string") {
    const normalizado = valor.trim().toLowerCase();
    return normalizado === "1" || normalizado === "true" || normalizado === "y" || normalizado === "yes";
  }
  return Boolean(valor);
}

function normalizarValorPorcentaje(valor) {
  if (valor === undefined || valor === null || valor === "") {
    return null;
  }
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return null;
  const puntosBase = decimalAPuntosBase(numero);
  return puntosBase !== null && puntosBase <= 10000 ? puntosBase / 100 : null;
}

function construirMapaPreciosDeLista(tiposPersona) {
  const mapa = new Map();
  const rangosPrecioLista = [];
  if (!Array.isArray(tiposPersona)) {
    return mapa;
  }

  for (const tipoPersona of tiposPersona) {
    const tipoPersonaId = tipoPersona?.tipoPersonaId ?? tipoPersona?.tipo_persona_id;
    if (Number(tipoPersonaId) !== 4 || !Array.isArray(tipoPersona?.rangosEdad)) {
      continue;
    }

    for (const rango of tipoPersona.rangosEdad) {
      const edadMin = rango?.edadMinima ?? rango?.edad_minima ?? "";
      const edadMax = rango?.edadMaxima ?? rango?.edad_maxima ?? "";
      const key = `${edadMin}-${edadMax}`;
      const precio = Number(rango?.precio ?? 0);
      if (!Number.isNaN(precio)) {
        mapa.set(key, precio);
        rangosPrecioLista.push({
          edad_minima: edadMin === "" ? null : Number(edadMin),
          edad_maxima: edadMax === "" || edadMax === null || edadMax === undefined ? null : Number(edadMax),
          precio,
        });
      }
    }
  }

  mapa.set("__rangos_precio_lista__", rangosPrecioLista);
  return mapa;
}

function buscarPrecioListaPorCobertura(mapaPreciosDeLista, edadMin, edadMax) {
  const rangos = mapaPreciosDeLista?.get
    ? mapaPreciosDeLista.get("__rangos_precio_lista__")
    : [];

  if (!Array.isArray(rangos) || rangos.length === 0) {
    return undefined;
  }

  const minObjetivo = edadMin === "" || edadMin === null || edadMin === undefined
    ? null
    : Number(edadMin);
  const maxObjetivo = edadMax === "" || edadMax === null || edadMax === undefined
    ? null
    : Number(edadMax);

  if (minObjetivo === null || Number.isNaN(minObjetivo)) {
    return undefined;
  }

  const rangoContenedor = rangos.find((rango) => {
    const minBase = Number(rango.edad_minima);
    const maxBase = rango.edad_maxima === null || rango.edad_maxima === undefined
      ? null
      : Number(rango.edad_maxima);

    if (!Number.isFinite(minBase) || minBase > minObjetivo) {
      return false;
    }

    if (maxObjetivo === null) {
      return maxBase === null;
    }

    return maxBase === null || maxBase >= maxObjetivo;
  });

  return rangoContenedor ? rangoContenedor.precio : undefined;
}

function calcularPrecioRangoConPorcentaje(rangoEdad, tipoPersonaId, mapaPreciosDeLista) {
  const usaPorcentaje = normalizarBanderaPorcentaje(rangoEdad?.usa_porcentaje ?? rangoEdad?.usaPorcentaje);
  
  let rawPorcentaje = rangoEdad?.porcentaje_descuento ??
      rangoEdad?.porcentaje ??
      rangoEdad?.porcentajeDescuento;

  // Si usa porcentaje y no viene el campo explicito, asumimos que el precio es el porcentaje
  if (usaPorcentaje && (rawPorcentaje === undefined || rawPorcentaje === null)) {
    rawPorcentaje = rangoEdad?.precio;
  }

  let porcentajeDescuento = normalizarValorPorcentaje(rawPorcentaje);

  // Si no usa porcentaje, forzamos 0 si es null
  if (!usaPorcentaje && porcentajeDescuento === null) {
    porcentajeDescuento = 0;
  }

  let precioTarifa = Number(rangoEdad?.precio ?? 0);
  if (Number.isNaN(precioTarifa)) {
    precioTarifa = 0;
  }

  if (usaPorcentaje && Number(tipoPersonaId) !== 4) {
    const edadMin = rangoEdad?.edadMinima ?? rangoEdad?.edad_minima ?? "";
    const edadMax = rangoEdad?.edadMaxima ?? rangoEdad?.edad_maxima ?? "";
    const key = `${edadMin}-${edadMax}`;
    let precioBase = mapaPreciosDeLista?.get
      ? mapaPreciosDeLista.get(key)
      : undefined;
    if (typeof precioBase !== "number" || Number.isNaN(precioBase)) {
      precioBase = buscarPrecioListaPorCobertura(mapaPreciosDeLista, edadMin, edadMax);
    }

    if (typeof precioBase === "number" && !Number.isNaN(precioBase)) {
      const precioBaseCentavos = decimalACentavos(precioBase);
      const descuentoPuntosBase = decimalAPuntosBase(porcentajeDescuento !== null ? porcentajeDescuento : 0);
      const precioFinalCentavos = precioBaseCentavos !== null && descuentoPuntosBase !== null
        ? aplicarDescuentoEnPuntosBase(precioBaseCentavos, descuentoPuntosBase)
        : null;
      if (precioFinalCentavos !== null) {
        precioTarifa = centavosANumero(precioFinalCentavos);
      }
    }
  }

  return {
    precioTarifa,
    usaPorcentaje,
    porcentajeDescuento,
  };
}

function normalizarParcelasDisponibles(valor, valorPorDefecto = 100) {
  if (valor === undefined || valor === null || valor === "") {
    return { value: valorPorDefecto };
  }

  const numero = Number(valor);
  if (!Number.isFinite(numero) || !Number.isInteger(numero) || numero < 0) {
    return { error: "parcelas_disponibles debe ser un numero entero mayor o igual a 0" };
  }

  return { value: numero };
}

function esPrecioPorPersonaConfiguracion(valor) {
  return valor === true || valor === 1 || ["1", "true", "y", "yes", "s", "si"].includes(String(valor || "").trim().toLowerCase());
}

function validarConfiguracionTemporada({
  nombreCampania,
  fechaInicio,
  fechaFin,
  configuracionServicios,
  porcentajesTipoPersona = [],
}) {
  const nombre = normalizarTexto(nombreCampania);
  const inicioTemporada = formatearFechaSQL(fechaInicio);
  const finTemporada = formatearFechaSQL(fechaFin);
  if (!nombre || nombre.length > 150) return "El nombre de campaña es requerido y admite hasta 150 caracteres";
  if (!inicioTemporada || !finTemporada || inicioTemporada > finTemporada) return "El rango de la temporada no es válido";
  if (!Array.isArray(configuracionServicios) || configuracionServicios.length === 0 || configuracionServicios.length > 100) {
    return "La temporada debe incluir entre 1 y 100 servicios";
  }

  let cantidadRangos = 0;
  const rangosPorRecursoRegimen = new Map();
  for (let indiceServicio = 0; indiceServicio < configuracionServicios.length; indiceServicio++) {
    const servicio = configuracionServicios[indiceServicio];
    const servicioId = normalizarIdPositivo(servicio?.id ?? servicio?.servicio_id);
    if (!servicioId || !Array.isArray(servicio?.regimenes) || servicio.regimenes.length === 0) {
      return `El servicio ${indiceServicio + 1} no tiene un identificador o regímenes válidos`;
    }

    for (let indiceRegimen = 0; indiceRegimen < servicio.regimenes.length; indiceRegimen++) {
      const regimen = servicio.regimenes[indiceRegimen];
      const regimenId = normalizarIdPositivo(regimen?.id ?? regimen?.regimen_id);
      if (!regimenId || !Array.isArray(regimen?.recursos) || regimen.recursos.length === 0) {
        return `El régimen ${indiceRegimen + 1} del servicio ${servicioId} no es válido`;
      }

      for (let indiceRecurso = 0; indiceRecurso < regimen.recursos.length; indiceRecurso++) {
        const recurso = regimen.recursos[indiceRecurso];
        const recursoId = normalizarIdPositivo(recurso?.id ?? recurso?.recurso_id);
        if (!recursoId || !Array.isArray(recurso?.fechas) || recurso.fechas.length === 0) {
          return `El recurso ${indiceRecurso + 1} del servicio ${servicioId} no tiene rangos válidos`;
        }
        recurso.precio_por_persona = esPrecioPorPersonaConfiguracion(recurso.precio_por_persona);
        const claveRecurso = `${recursoId}:${regimenId}`;
        const rangosRecurso = rangosPorRecursoRegimen.get(claveRecurso) || [];

        for (let indiceFecha = 0; indiceFecha < recurso.fechas.length; indiceFecha++) {
          cantidadRangos += 1;
          if (cantidadRangos > 10000) return "La configuración supera el máximo de 10.000 rangos";
          const fecha = recurso.fechas[indiceFecha];
          const inicio = formatearFechaSQL(fecha?.fecha_inicio);
          const fin = formatearFechaSQL(fecha?.fecha_fin);
          if (!inicio || !fin || inicio > fin || inicio < inicioTemporada || fin > finTemporada) {
            return `El rango ${indiceFecha + 1} del recurso ${recursoId} es inválido o queda fuera de la temporada`;
          }
          fecha.fecha_inicio = inicio;
          fecha.fecha_fin = fin;
          if (rangosRecurso.some((rango) => inicio <= rango.fin && fin >= rango.inicio)) {
            return `El recurso ${recursoId} tiene rangos de fechas solapados para el mismo régimen`;
          }
          rangosRecurso.push({ inicio, fin });

          const adicionalesVistos = new Set();
          for (const adicional of Array.isArray(fecha.adicionales) ? fecha.adicionales : []) {
            const adicionalId = normalizarIdPositivo(adicional?.adicionalId ?? adicional?.adicional_id);
            const precioCentavos = decimalACentavos(adicional?.precio);
            if (!adicionalId || precioCentavos === null || adicionalesVistos.has(adicionalId)) {
              return `El rango ${indiceFecha + 1} del recurso ${recursoId} contiene un adicional inválido o repetido`;
            }
            adicionalesVistos.add(adicionalId);
            adicional.adicionalId = adicionalId;
            adicional.precio = centavosANumero(precioCentavos);
          }

          if (!recurso.precio_por_persona) {
            const precioCentavos = decimalACentavos(fecha?.precio);
            if (precioCentavos === null) return `El rango ${indiceFecha + 1} del recurso ${recursoId} tiene un precio inválido`;
            fecha.precio = centavosANumero(precioCentavos);
            continue;
          }

          if (!Array.isArray(fecha?.tiposPersona) || fecha.tiposPersona.length === 0) {
            return `El rango ${indiceFecha + 1} del recurso ${recursoId} no tiene tipos de persona`;
          }
          const tiposVistos = new Set();
          for (const tipoPersona of fecha.tiposPersona) {
            const tipoPersonaId = normalizarIdPositivo(tipoPersona?.tipoPersonaId ?? tipoPersona?.tipo_persona_id);
            if (!tipoPersonaId || tiposVistos.has(tipoPersonaId) || !Array.isArray(tipoPersona?.rangosEdad) || tipoPersona.rangosEdad.length === 0) {
              return `El rango ${indiceFecha + 1} del recurso ${recursoId} contiene un tipo de persona inválido o repetido`;
            }
            tiposVistos.add(tipoPersonaId);
            tipoPersona.tipoPersonaId = tipoPersonaId;
            const errorEdades = validarRangosEdadTemporada(tipoPersonaId, tipoPersona.rangosEdad);
            if (errorEdades) return `El recurso ${recursoId}: ${errorEdades}`;
            const edades = [];
            for (const rangoEdad of tipoPersona.rangosEdad) {
              const minimoRaw = rangoEdad?.edadMinima ?? rangoEdad?.edad_minima;
              const maximoRaw = rangoEdad?.edadMaxima ?? rangoEdad?.edad_maxima;
              const minimo = minimoRaw === "" || minimoRaw === null || minimoRaw === undefined ? 0 : Number(minimoRaw);
              const maximo = maximoRaw === "" || maximoRaw === null || maximoRaw === undefined ? null : Number(maximoRaw);
              if (!Number.isInteger(minimo) || minimo < 0 || minimo > 130 || (maximo !== null && (!Number.isInteger(maximo) || maximo < minimo || maximo > 130))) {
                return `El recurso ${recursoId} tiene un rango de edad inválido`;
              }
              const maximoComparacion = maximo === null ? 130 : maximo;
              if (edades.some((rango) => minimo <= rango.maximo && maximoComparacion >= rango.minimo)) {
                return `El recurso ${recursoId} tiene rangos de edad solapados para el tipo ${tipoPersonaId}`;
              }
              edades.push({ minimo, maximo: maximoComparacion });
              rangoEdad.edadMinima = minimo;
              rangoEdad.edadMaxima = maximo;

              const usaPorcentaje = normalizarBanderaPorcentaje(rangoEdad?.usa_porcentaje ?? rangoEdad?.usaPorcentaje);
              if (tipoPersonaId === 4 && usaPorcentaje) {
                return `La tarifa particular del recurso ${recursoId} no puede definirse como porcentaje`;
              }
              const porcentajeRaw = rangoEdad?.porcentaje_descuento ?? rangoEdad?.porcentaje ?? rangoEdad?.porcentajeDescuento ?? (usaPorcentaje ? rangoEdad?.precio : 0);
              const porcentajePuntosBase = decimalAPuntosBase(porcentajeRaw);
              if (porcentajePuntosBase === null || porcentajePuntosBase > 10000) {
                return `El recurso ${recursoId} tiene un porcentaje fuera del rango 0 a 100`;
              }
              rangoEdad.usa_porcentaje = usaPorcentaje;
              rangoEdad.porcentaje_descuento = usaPorcentaje ? porcentajePuntosBase / 100 : 0;
              if (!usaPorcentaje && decimalACentavos(rangoEdad?.precio) === null) {
                return `El recurso ${recursoId} tiene un precio por persona inválido`;
              }
              if (!usaPorcentaje) rangoEdad.precio = centavosANumero(decimalACentavos(rangoEdad.precio));
            }
          }

          const mapaPreciosLista = construirMapaPreciosDeLista(fecha.tiposPersona);
          for (const tipoPersona of fecha.tiposPersona) {
            if (Number(tipoPersona.tipoPersonaId) === 4) continue;
            for (const rangoEdad of tipoPersona.rangosEdad) {
              if (!rangoEdad.usa_porcentaje) continue;
              const base = buscarPrecioListaPorCobertura(mapaPreciosLista, rangoEdad.edadMinima, rangoEdad.edadMaxima);
              if (!Number.isFinite(base) || decimalACentavos(base) === null) {
                return `Falta una tarifa particular que cubra el rango porcentual del recurso ${recursoId}`;
              }
            }
          }
        }
        rangosPorRecursoRegimen.set(claveRecurso, rangosRecurso);
      }
    }
  }

  const porcentajesVistos = new Set();
  for (const porcentaje of Array.isArray(porcentajesTipoPersona) ? porcentajesTipoPersona : []) {
    const tipoPersonaId = normalizarIdPositivo(porcentaje?.tipo_persona_id ?? porcentaje?.tipoPersonaId);
    const valor = porcentaje?.porcentaje ?? porcentaje?.valor ?? porcentaje?.porcentaje_descuento ?? porcentaje?.porcentajeDescuento;
    const puntosBase = decimalAPuntosBase(valor);
    if (!tipoPersonaId || puntosBase === null || puntosBase > 10000 || porcentajesVistos.has(tipoPersonaId)) {
      return "Los porcentajes generales por tipo de persona son inválidos o están repetidos";
    }
    porcentajesVistos.add(tipoPersonaId);
  }

  return null;
}

async function validarReferenciasConfiguracionTemporada(connection, configuracionServicios) {
  const recursosEsperados = new Map();
  const paresServicioRegimen = new Set();
  const tiposPersona = new Set();
  const adicionales = new Set();

  for (const servicio of configuracionServicios) {
    const servicioId = normalizarIdPositivo(servicio.id ?? servicio.servicio_id);
    for (const regimen of servicio.regimenes) {
      const regimenId = normalizarIdPositivo(regimen.id ?? regimen.regimen_id);
      paresServicioRegimen.add(`${servicioId}:${regimenId}`);
      for (const recurso of regimen.recursos) {
        const recursoId = normalizarIdPositivo(recurso.id ?? recurso.recurso_id);
        const servicioAnterior = recursosEsperados.get(recursoId);
        if (servicioAnterior && servicioAnterior !== servicioId) {
          throw crearErrorNegocio(`El recurso ${recursoId} fue asociado a dos servicios distintos`, 400);
        }
        recursosEsperados.set(recursoId, servicioId);
        for (const fecha of recurso.fechas) {
          for (const adicional of Array.isArray(fecha.adicionales) ? fecha.adicionales : []) {
            adicionales.add(normalizarIdPositivo(adicional.adicionalId ?? adicional.adicional_id));
          }
          for (const tipo of Array.isArray(fecha.tiposPersona) ? fecha.tiposPersona : []) {
            tiposPersona.add(normalizarIdPositivo(tipo.tipoPersonaId ?? tipo.tipo_persona_id));
          }
        }
      }
    }
  }

  const recursoIds = Array.from(recursosEsperados.keys());
  const servicioIds = Array.from(new Set(Array.from(recursosEsperados.values())));
  const regimenIds = Array.from(new Set(Array.from(paresServicioRegimen).map((par) => Number(par.split(":")[1]))));
  const placeholders = (valores) => valores.map(() => "?").join(",");

  const [recursos] = await connection.query(
    `SELECT id, servicio_id FROM recurso WHERE id IN (${placeholders(recursoIds)})`,
    recursoIds
  );
  const recursosValidos = new Set(
    recursos
      .filter((recurso) => Number(recursosEsperados.get(Number(recurso.id))) === Number(recurso.servicio_id))
      .map((recurso) => Number(recurso.id))
  );
  if (recursosValidos.size !== recursoIds.length) {
    throw crearErrorNegocio("Hay recursos que no existen o no pertenecen al servicio indicado", 400);
  }

  const [regimenes] = await connection.query(
    `SELECT servicio_id, regimen_id
     FROM servicio_regimen
     WHERE servicio_id IN (${placeholders(servicioIds)})
       AND regimen_id IN (${placeholders(regimenIds)})`,
    [...servicioIds, ...regimenIds]
  );
  const paresValidos = new Set(regimenes.map((fila) => `${Number(fila.servicio_id)}:${Number(fila.regimen_id)}`));
  if (Array.from(paresServicioRegimen).some((par) => !paresValidos.has(par))) {
    throw crearErrorNegocio("Hay regímenes que no pertenecen al servicio indicado", 400);
  }

  if (tiposPersona.size > 0) {
    const ids = Array.from(tiposPersona);
    const [rows] = await connection.query(`SELECT id FROM tipo_persona WHERE id IN (${placeholders(ids)})`, ids);
    if (rows.length !== ids.length) throw crearErrorNegocio("Hay tipos de persona inexistentes", 400);
  }
  if (adicionales.size > 0) {
    const ids = Array.from(adicionales);
    const [rows] = await connection.query(`SELECT id FROM adicional WHERE id IN (${placeholders(ids)})`, ids);
    if (rows.length !== ids.length) throw crearErrorNegocio("Hay adicionales inexistentes", 400);
  }
}

async function enriquecerTiposConfiguracionTemporada(connection, configuracionServicios) {
  if (!Array.isArray(configuracionServicios) || configuracionServicios.length === 0) return;
  const servicioIds = [...new Set(
    configuracionServicios
      .map((servicio) => normalizarIdPositivo(servicio?.id ?? servicio?.servicio_id))
      .filter(Boolean)
  )];
  if (servicioIds.length === 0) return;
  const placeholders = servicioIds.map(() => "?").join(",");
  const [servicios] = await connection.query(
    `SELECT s.id, ts.codigo AS tipo_codigo
       FROM servicio s
       INNER JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
      WHERE s.id IN (${placeholders})`,
    servicioIds
  );
  const tipoPorServicio = new Map(
    servicios.map((servicio) => [Number(servicio.id), String(servicio.tipo_codigo || "").toUpperCase()])
  );
  for (const servicio of configuracionServicios) {
    const servicioId = normalizarIdPositivo(servicio?.id ?? servicio?.servicio_id);
    servicio.tipo_codigo = tipoPorServicio.get(servicioId) || null;
  }
}

function validarParcelasDisponiblesEnConfiguracion(configuracionServicios) {
  if (!Array.isArray(configuracionServicios)) {
    return null;
  }

  for (let i = 0; i < configuracionServicios.length; i++) {
    const servicio = configuracionServicios[i];
    if (servicio?.tipo_codigo !== "CUPO_NUMERADO" || !Array.isArray(servicio?.regimenes)) {
      continue;
    }

    for (let j = 0; j < servicio.regimenes.length; j++) {
      const regimen = servicio.regimenes[j];
      if (!Array.isArray(regimen?.recursos)) {
        continue;
      }

      for (let k = 0; k < regimen.recursos.length; k++) {
        const recurso = regimen.recursos[k];
        if (!Array.isArray(recurso?.fechas)) {
          continue;
        }

        for (let l = 0; l < recurso.fechas.length; l++) {
          const fecha = recurso.fechas[l];
          const normalizado = normalizarParcelasDisponibles(fecha?.parcelas_disponibles);
          if (normalizado.error) {
            return `Servicio de cupo numerado: recurso ${recurso?.id || "sin_id"}, rango ${l + 1}: ${normalizado.error}`;
          }
          fecha.parcelas_disponibles = normalizado.value;
        }
      }
    }
  }

  return null;
}

function obtenerParcelasDisponiblesPorFecha(servicio, fecha) {
  if (servicio?.tipo_codigo !== "CUPO_NUMERADO") {
    return null;
  }

  const normalizado = normalizarParcelasDisponibles(fecha?.parcelas_disponibles);
  if (normalizado.error) {
    return null;
  }

  return normalizado.value;
}

async function crearTemporadaTarifasDesdeConfiguracion(connection, {
  nombre_campania,
  fecha_inicio,
  fecha_fin,
  configuracion_servicios,
  porcentajes_tipo_persona = [],
  origen = "GENERAL",
  usuario_id = null
}) {
  if (!nombre_campania || !fecha_inicio || !fecha_fin || !Array.isArray(configuracion_servicios)) {
    throw crearErrorNegocio("Faltan campos requeridos para crear tarifas", 400);
  }

  const errorConfiguracion = validarConfiguracionTemporada({
    nombreCampania: nombre_campania,
    fechaInicio: fecha_inicio,
    fechaFin: fecha_fin,
    configuracionServicios: configuracion_servicios,
    porcentajesTipoPersona: porcentajes_tipo_persona,
  });
  if (errorConfiguracion) {
    throw crearErrorNegocio(errorConfiguracion, 400);
  }

  await enriquecerTiposConfiguracionTemporada(connection, configuracion_servicios);
  const errorParcelas = validarParcelasDisponiblesEnConfiguracion(configuracion_servicios);
  if (errorParcelas) {
    throw crearErrorNegocio(errorParcelas, 400);
  }

  await validarReferenciasConfiguracionTemporada(connection, configuracion_servicios);

  const [temporadaResult] = await connection.query(
    "INSERT INTO temporada_tarifa (nombre, fecha_inicio, fecha_fin, origen) VALUES (?, ?, ?, ?)",
    [nombre_campania, fecha_inicio, fecha_fin, origen]
  );

  const temporadaId = temporadaResult.insertId;
  const adicionalesPorTemporada = [];
  const porcentajesRegistrados = [];

  if (usuario_id) {
    await guardarHistorialTemporada(
      connection,
      temporadaId,
      usuario_id,
      "CREATE",
      "temporada",
      null,
      JSON.stringify({ nombre_campania, fecha_inicio, fecha_fin, origen })
    );
  }

  if (Array.isArray(porcentajes_tipo_persona) && porcentajes_tipo_persona.length > 0) {
    for (const porcentaje of porcentajes_tipo_persona) {
      const tipoPersonaId = porcentaje?.tipo_persona_id ?? porcentaje?.tipoPersonaId;
      const porcentajeValor = normalizarValorPorcentaje(
        porcentaje?.porcentaje ??
        porcentaje?.valor ??
        porcentaje?.porcentaje_descuento ??
        porcentaje?.porcentajeDescuento
      );

      if (!tipoPersonaId || porcentajeValor === null) {
        continue;
      }

      await connection.query(
        `INSERT INTO temporada_tipo_persona_porcentaje
          (temporada_tarifa_id, tipo_persona_id, porcentaje)
         VALUES (?, ?, ?)`,
        [temporadaId, tipoPersonaId, porcentajeValor]
      );

      porcentajesRegistrados.push({
        tipo_persona_id: Number(tipoPersonaId),
        porcentaje: porcentajeValor
      });
    }

    if (usuario_id && porcentajesRegistrados.length > 0) {
      await guardarHistorialTemporada(
        connection,
        temporadaId,
        usuario_id,
        "CREATE",
        "porcentajes_tipo_persona",
        null,
        JSON.stringify(porcentajesRegistrados)
      );
    }
  }

  for (const servicio of configuracion_servicios) {
    if (!servicio || !Array.isArray(servicio.regimenes)) {
      continue;
    }

    for (const regimen of servicio.regimenes) {
      if (!regimen || !Array.isArray(regimen.recursos)) {
        continue;
      }

      for (const recurso of regimen.recursos) {
        if (!recurso || !Array.isArray(recurso.fechas)) {
          continue;
        }

        for (const fecha of recurso.fechas) {
          const parcelasDisponibles = obtenerParcelasDisponiblesPorFecha(servicio, fecha);

          if (Array.isArray(fecha.adicionales) && fecha.adicionales.length > 0) {
            for (const adicional of fecha.adicionales) {
              if (!adicional || !adicional.adicionalId || adicional.precio === undefined || adicional.precio === null) {
                continue;
              }

              await connection.query(
                `
                  INSERT INTO tarifa_adicional
                    (temporada_tarifa_id, recurso_id, regimen_id, adicional_id, fecha_inicio, fecha_fin, precio)
                  VALUES (?, ?, ?, ?, ?, ?, ?)
                `,
                [
                  temporadaId,
                  recurso.id,
                  regimen.id,
                  adicional.adicionalId,
                  fecha.fecha_inicio,
                  fecha.fecha_fin,
                  adicional.precio
                ]
              );

              adicionalesPorTemporada.push({
                adicional_id: adicional.adicionalId,
                recurso_id: recurso.id,
                regimen_id: regimen.id,
                fecha_inicio: fecha.fecha_inicio,
                fecha_fin: fecha.fecha_fin
              });
            }
          }

          if (recurso.precio_por_persona !== false) {
            const mapaPreciosDeLista = construirMapaPreciosDeLista(fecha.tiposPersona);
            for (const tipoPersona of tiposConEdadAutomatica(fecha.tiposPersona)) {
              const tipoPersonaId = tipoPersona?.tipoPersonaId ?? tipoPersona?.tipo_persona_id;
              if (!tipoPersonaId || !Array.isArray(tipoPersona?.rangosEdad)) {
                continue;
              }

              for (const rangoEdad of tipoPersona.rangosEdad) {
                const { precioTarifa, usaPorcentaje, porcentajeDescuento } = calcularPrecioRangoConPorcentaje(
                  rangoEdad,
                  tipoPersonaId,
                  mapaPreciosDeLista
                );

                const [tarifaResult] = await connection.query(
                  `INSERT INTO tarifa
                   (recurso_id, tipo_persona_id, regimen_id, temporada_tarifa_id,
                    edad_minima, edad_maxima, precio, fecha_inicio, fecha_fin, precio_por_persona, usa_porcentaje, porcentaje_descuento, parcelas_disponibles)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  [
                    recurso.id,
                    tipoPersonaId,
                    regimen.id,
                    temporadaId,
                    rangoEdad.edadMinima ?? rangoEdad.edad_minima ?? null,
                    rangoEdad.edadMaxima ?? rangoEdad.edad_maxima ?? null,
                    precioTarifa,
                    fecha.fecha_inicio,
                    fecha.fecha_fin,
                    "Y",
                    usaPorcentaje ? 1 : 0,
                    porcentajeDescuento,
                    parcelasDisponibles
                  ]
                );

                if (usuario_id) {
                  await guardarHistorialTemporada(
                    connection,
                    temporadaId,
                    usuario_id,
                    "CREATE",
                    `tarifa_${tarifaResult.insertId}`,
                    null,
                    JSON.stringify({
                      recurso_id: recurso.id,
                      tipo_persona_id: tipoPersonaId,
                      regimen_id: regimen.id,
                      precio: precioTarifa,
                      usa_porcentaje: usaPorcentaje ? 1 : 0,
                      porcentaje_descuento: porcentajeDescuento,
                      parcelas_disponibles: parcelasDisponibles
                    })
                  );
                }
              }
            }
          } else {
            const [tarifaResult] = await connection.query(
              `INSERT INTO tarifa
               (recurso_id, tipo_persona_id, regimen_id, temporada_tarifa_id,
                edad_minima, edad_maxima, precio, fecha_inicio, fecha_fin, precio_por_persona, usa_porcentaje, porcentaje_descuento, parcelas_disponibles)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                recurso.id,
                null,
                regimen.id,
                temporadaId,
                null,
                null,
                fecha.precio,
                fecha.fecha_inicio,
                fecha.fecha_fin,
                "N",
                0,
                null,
                parcelasDisponibles
              ]
            );

            if (usuario_id) {
              await guardarHistorialTemporada(
                connection,
                temporadaId,
                usuario_id,
                "CREATE",
                `tarifa_${tarifaResult.insertId}`,
                null,
                JSON.stringify({
                  recurso_id: recurso.id,
                  regimen_id: regimen.id,
                  precio: fecha.precio,
                  usa_porcentaje: 0,
                  parcelas_disponibles: parcelasDisponibles
                })
              );
            }
          }
        }
      }
    }
  }

  return {
    temporadaId,
    adicionales: adicionalesPorTemporada,
    porcentajes: porcentajesRegistrados
  };
}

router.post("/temporada", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol === "admin") {
      const { nombre_campania, fecha_inicio, fecha_fin, configuracion_servicios, porcentajes_tipo_persona } = req.body;

      if (!nombre_campania || !fecha_inicio || !fecha_fin || !configuracion_servicios) {
        return res.status(400).json("Faltan campos requeridos");
      }

      // Con reglas, los precios de adicionales van a nivel temporada: los de cada tramo no cuentan.
      const reglasAdicionales = leerReglasAdicionalesPayload(req.body);
      if (reglasAdicionales) {
        quitarAdicionalesPorTramo(configuracion_servicios);
      }

      const errorConfiguracion = validarConfiguracionTemporada({
        nombreCampania: nombre_campania,
        fechaInicio: fecha_inicio,
        fechaFin: fecha_fin,
        configuracionServicios: configuracion_servicios,
        porcentajesTipoPersona: porcentajes_tipo_persona,
      });
      if (errorConfiguracion) {
        return res.status(400).json(errorConfiguracion);
      }

      await enriquecerTiposConfiguracionTemporada(mysqlConnection.promise(), configuracion_servicios);
      const errorParcelas = validarParcelasDisponiblesEnConfiguracion(configuracion_servicios);
      if (errorParcelas) {
        return res.status(400).json(errorParcelas);
      }

      // Iniciar transacción
      let connection;
      connection = await mysqlConnection.promise().getConnection();
      await connection.beginTransaction();

      try {
        await validarReferenciasConfiguracionTemporada(connection, configuracion_servicios);
        await validarSolapamientoTarifasExistentes(connection, {
          configuracionServicios: configuracion_servicios,
          origenes: ["GENERAL", "BLOQUE"]
        });

        // 1. Crear la temporada principal
        const [temporadaResult] = await connection.query(
          "INSERT INTO temporada_tarifa (nombre, fecha_inicio, fecha_fin) VALUES (?, ?, ?)",
          [nombre_campania, fecha_inicio, fecha_fin]
        );

        const temporadaId = temporadaResult.insertId;
        const adicionalesPorTemporada = [];
        const porcentajesRegistrados = [];

        // Guardar historial de creación
        await guardarHistorialTemporada(
          connection,
          temporadaId,
          cabecera.id,
          'CREATE',
          'temporada',
          null,
          JSON.stringify({ nombre_campania, fecha_inicio, fecha_fin })
        );

        if (Array.isArray(porcentajes_tipo_persona) && porcentajes_tipo_persona.length > 0) {
          for (const porcentaje of porcentajes_tipo_persona) {
            const tipoPersonaId = porcentaje?.tipo_persona_id ?? porcentaje?.tipoPersonaId;
            const porcentajeValor = normalizarValorPorcentaje(
              porcentaje?.porcentaje ??
              porcentaje?.valor ??
              porcentaje?.porcentaje_descuento ??
              porcentaje?.porcentajeDescuento
            );

            if (!tipoPersonaId || porcentajeValor === null) {
              continue;
            }

            await connection.query(
              `INSERT INTO temporada_tipo_persona_porcentaje
                (temporada_tarifa_id, tipo_persona_id, porcentaje)
               VALUES (?, ?, ?)`,
              [temporadaId, tipoPersonaId, porcentajeValor]
            );

            porcentajesRegistrados.push({
              tipo_persona_id: Number(tipoPersonaId),
              porcentaje: porcentajeValor
            });
          }

          if (porcentajesRegistrados.length > 0) {
            await guardarHistorialTemporada(
              connection,
              temporadaId,
              cabecera.id,
              'CREATE',
              'porcentajes_tipo_persona',
              null,
              JSON.stringify(porcentajesRegistrados)
            );
          }
        }

        // 2. Procesar cada servicio
        for (const servicio of configuracion_servicios) {
          // Procesar cada régimen del servicio
          for (const regimen of servicio.regimenes) {
            // Procesar cada recurso del régimen
            for (const recurso of regimen.recursos) {
              // Procesar cada fecha del recurso
              for (const fecha of recurso.fechas) {
                const parcelasDisponibles = obtenerParcelasDisponiblesPorFecha(servicio, fecha);

                if (Array.isArray(fecha.adicionales) && fecha.adicionales.length > 0) {
                  for (const adicional of fecha.adicionales) {
                    if (!adicional || !adicional.adicionalId || adicional.precio === undefined || adicional.precio === null) {
                      continue;
                    }

                    await connection.query(
                      `
                        INSERT INTO tarifa_adicional
                          (temporada_tarifa_id, recurso_id, regimen_id, adicional_id, fecha_inicio, fecha_fin, precio)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                      `,
                      [
                        temporadaId,
                        recurso.id,
                        regimen.id,
                        adicional.adicionalId,
                        fecha.fecha_inicio,
                        fecha.fecha_fin,
                        adicional.precio
                      ]
                    );

                    adicionalesPorTemporada.push({
                      adicional_id: adicional.adicionalId,
                      recurso_id: recurso.id,
                      regimen_id: regimen.id,
                      fecha_inicio: fecha.fecha_inicio,
                      fecha_fin: fecha.fecha_fin
                    });
                  }
                }


                // Verificar si el precio es por persona o por recurso
                if (recurso.precio_por_persona) {
                  const mapaPreciosDeLista = construirMapaPreciosDeLista(fecha.tiposPersona);
                  // Procesar cada tipo de persona de la fecha
                  for (const tipoPersona of tiposConEdadAutomatica(fecha.tiposPersona)) {
                    const tipoPersonaId = tipoPersona?.tipoPersonaId ?? tipoPersona?.tipo_persona_id;
                    if (!tipoPersonaId || !Array.isArray(tipoPersona?.rangosEdad)) {
                      continue;
                    }

                    // Procesar cada rango de edad del tipo de persona
                    for (const rangoEdad of tipoPersona.rangosEdad) {
                      const { precioTarifa, usaPorcentaje, porcentajeDescuento } = calcularPrecioRangoConPorcentaje(
                        rangoEdad,
                        tipoPersonaId,
                        mapaPreciosDeLista
                      );

                      // Insertar tarifa individual con tipos de persona
                      const [tarifaResult] = await connection.query(
                        `INSERT INTO tarifa
                         (recurso_id, tipo_persona_id, regimen_id, temporada_tarifa_id,
                          edad_minima, edad_maxima, precio, fecha_inicio, fecha_fin, precio_por_persona, usa_porcentaje, porcentaje_descuento, parcelas_disponibles)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                          recurso.id,
                          tipoPersonaId,
                          regimen.id,
                          temporadaId,
                          rangoEdad.edadMinima,
                          rangoEdad.edadMaxima,
                          precioTarifa,
                          fecha.fecha_inicio,
                          fecha.fecha_fin,
                          'Y', // precio_por_persona como 'Y'
                          usaPorcentaje ? 1 : 0,
                          porcentajeDescuento,
                          parcelasDisponibles
                        ]
                      );

                      // Guardar historial de creacion de tarifa
                      await guardarHistorialTemporada(
                        connection,
                        temporadaId,
                        cabecera.id,
                        'CREATE',
                        `tarifa_${tarifaResult.insertId}`,
                        null,
                        JSON.stringify({
                          recurso_id: recurso.id,
                          tipo_persona_id: tipoPersonaId,
                          regimen_id: regimen.id,
                          precio: precioTarifa,
                          usa_porcentaje: usaPorcentaje ? 1 : 0,
                          porcentaje_descuento: porcentajeDescuento,
                          parcelas_disponibles: parcelasDisponibles
                        })
                      );
                    }
                  }
                } else {
                  // Precio por recurso: insertar tarifa sin tipos de persona
                  const [tarifaResult] = await connection.query(
                    `INSERT INTO tarifa
                     (recurso_id, tipo_persona_id, regimen_id, temporada_tarifa_id,
                      edad_minima, edad_maxima, precio, fecha_inicio, fecha_fin, precio_por_persona, usa_porcentaje, porcentaje_descuento, parcelas_disponibles)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                      recurso.id,
                      null, // tipo_persona_id como null
                      regimen.id,
                      temporadaId,
                      null, // edad_minima como null
                      null, // edad_maxima como null
                      fecha.precio, // usar el precio del recurso desde FechaTemporada
                      fecha.fecha_inicio,
                      fecha.fecha_fin,
                      'N', // precio_por_persona como 'N'
                      0,
                      null,
                      parcelasDisponibles
                    ]
                  );

                  // Guardar historial de creacion de tarifa
                  await guardarHistorialTemporada(
                    connection,
                    temporadaId,
                    cabecera.id,
                    'CREATE',
                    `tarifa_${tarifaResult.insertId}`,
                    null,
                    JSON.stringify({
                      recurso_id: recurso.id,
                      regimen_id: regimen.id,
                      precio: fecha.precio,
                      usa_porcentaje: 0,
                      parcelas_disponibles: parcelasDisponibles
                    })
                  );
                }

              }
            }
          }
        }

        // 3. Precios de adicionales por reglas: con las tarifas ya insertadas (los recortan a sus días)
        if (reglasAdicionales) {
          const guardadoReglas = await guardarReglasAdicionalesTemporada(connection, {
            temporadaId,
            reglas: reglasAdicionales,
            usuarioId: cabecera.id,
          });
          await guardarHistorialTemporada(
            connection,
            temporadaId,
            cabecera.id,
            'CREATE',
            'adicionales_reglas',
            null,
            JSON.stringify(resumenHistorialReglasAdicionales(guardadoReglas))
          );
        }

        // Confirmar transacción
        await connection.commit();

        res.status(201).json({
          message: "Temporada creada correctamente",
          temporadaId: temporadaId
        });

      } catch (transactionError) {
        // Rollback en caso de error
        if (connection) {
          await connection.rollback();
        }
        throw transactionError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorNegocio(error));
    }
    res.status(500).json("Error al crear la temporada");
  }
});

router.get("/temporada/rangos", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const excludeTemporadaIdRaw = req.query.exclude_temporada_id;
    let excludeTemporadaId = null;

    if (excludeTemporadaIdRaw !== undefined) {
      const excludeTemporadaIdTexto = String(excludeTemporadaIdRaw).trim();
      if (!/^\d+$/.test(excludeTemporadaIdTexto) || Number(excludeTemporadaIdTexto) <= 0) {
        return res.status(400).json("exclude_temporada_id invalido");
      }
      excludeTemporadaId = Number(excludeTemporadaIdTexto);
    }

    const queryParams = [];
    let query = `
      SELECT
        id,
        nombre AS nombre_campania,
        DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
      FROM temporada_tarifa
      WHERE COALESCE(origen, 'GENERAL') = 'GENERAL'
    `;

    if (excludeTemporadaId !== null) {
      query += " AND id <> ?";
      queryParams.push(excludeTemporadaId);
    }

    query += " ORDER BY fecha_inicio ASC, fecha_fin ASC, id ASC";

    const [rows] = await mysqlConnection.promise().query(query, queryParams);
    res.status(200).json(rows);
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener los rangos de temporada");
  }
});

// GET /temporada/:id - Obtener una temporada con toda su configuración
router.get("/temporada/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol === "admin") {
      const { id } = req.params;

      let connection;
      connection = await mysqlConnection.promise().getConnection();

      try {
        // 1. Obtener datos de la temporada principal
        const [temporadaRows] = await connection.query(
          "SELECT id, nombre, fecha_inicio, fecha_fin FROM temporada_tarifa WHERE id = ?",
          [id]
        );

        if (temporadaRows.length === 0) {
          connection.release();
          return res.status(404).json("Temporada no encontrada");
        }

        const temporada = temporadaRows[0];

        // 2. Obtener todas las tarifas de la temporada con información relacionada
        const [tarifasRows] = await connection.query(
          `SELECT
            t.id as tarifa_id,
            t.recurso_id,
            t.tipo_persona_id,
            t.regimen_id,
            t.edad_minima,
            t.edad_maxima,
            t.precio,
            t.fecha_inicio,
            t.fecha_fin,
            t.precio_por_persona,
            t.usa_porcentaje,
            t.porcentaje_descuento,
            t.parcelas_disponibles,
            r.nombre as recurso_nombre,
            r.servicio_id,
            s.nombre as servicio_nombre,
            ts.codigo as tipo_codigo,
            reg.nombre as regimen_nombre
          FROM tarifa t
          JOIN recurso r ON t.recurso_id = r.id
          JOIN servicio s ON r.servicio_id = s.id
          JOIN tipo_servicio ts ON ts.id = s.tipo_servicio_id
          JOIN regimen reg ON t.regimen_id = reg.id
          WHERE t.temporada_tarifa_id = ?
            AND t.eliminado = 0
          ORDER BY s.id, reg.id, r.id, t.fecha_inicio`,
          [id]
        );

        // 3. Estructurar la respuesta según el formato requerido
        const serviciosMap = new Map();
        const recursoRegimenMap = new Map();

        for (const tarifa of tarifasRows) {
          // Crear o obtener servicio
          if (!serviciosMap.has(tarifa.servicio_id)) {
            serviciosMap.set(tarifa.servicio_id, {
              id: tarifa.servicio_id,
              nombre: tarifa.servicio_nombre,
              tipo_codigo: tarifa.tipo_codigo,
              regimenes: []
            });
          }
          const servicio = serviciosMap.get(tarifa.servicio_id);

          // Buscar o crear régimen en el servicio
          let regimen = servicio.regimenes.find(r => r.id === tarifa.regimen_id);
          if (!regimen) {
            regimen = {
              id: tarifa.regimen_id,
              nombre: tarifa.regimen_nombre,
              recursos: []
            };
            servicio.regimenes.push(regimen);
          }

          // Buscar o crear recurso en el régimen
          let recurso = regimen.recursos.find(r => r.id === tarifa.recurso_id);
          if (!recurso) {
            recurso = {
              id: tarifa.recurso_id,
              recurso: tarifa.recurso_nombre,
              id_servicio: tarifa.servicio_id,
              id_regimen: tarifa.regimen_id,
              precio_por_persona: tarifa.precio_por_persona === 'Y',
              fechas: []
            };
            regimen.recursos.push(recurso);
          }

          const recursoKey = `${tarifa.regimen_id}-${tarifa.recurso_id}`;
          recursoRegimenMap.set(recursoKey, recurso);

          const tarifaFechaInicio = formatearFechaSQL(tarifa.fecha_inicio);
          const tarifaFechaFin = formatearFechaSQL(tarifa.fecha_fin);
          if (!tarifaFechaInicio || !tarifaFechaFin || tarifaFechaInicio > tarifaFechaFin) {
            throw crearErrorNegocio("La temporada contiene un rango de tarifa invalido", 409, "TARIFA_INVALIDA");
          }

          // Buscar o crear fecha en el recurso
          let fecha = recurso.fechas.find(f => {
            return formatearFechaSQL(f.fecha_inicio) === tarifaFechaInicio &&
              formatearFechaSQL(f.fecha_fin) === tarifaFechaFin;
          });
          const esServicioParcelas = tarifa.tipo_codigo === "CUPO_NUMERADO";
          const parcelasDisponibles = tarifa.parcelas_disponibles !== null && tarifa.parcelas_disponibles !== undefined
            ? Number(tarifa.parcelas_disponibles)
            : null;
          if (!fecha) {
            fecha = {
              id: tarifa.tarifa_id,
              fecha_inicio: tarifa.fecha_inicio,
              fecha_fin: tarifa.fecha_fin,
              precio: tarifa.precio_por_persona === 'N' ? tarifa.precio : null,
              tiposPersona: [],
              adicionales: [] // Los adicionales se pueden agregar después si es necesario
            };
            if (esServicioParcelas) {
              fecha.parcelas_disponibles = parcelasDisponibles;
            }
            recurso.fechas.push(fecha);
          } else if (esServicioParcelas && (fecha.parcelas_disponibles === undefined || fecha.parcelas_disponibles === null)) {
            fecha.parcelas_disponibles = parcelasDisponibles;
          }

          // Si es precio por persona, agregar tipo de persona y rango de edad
          if (tarifa.precio_por_persona === 'Y' && tarifa.tipo_persona_id) {
            let tipoPersona = fecha.tiposPersona.find(
              tp => tp.tipoPersonaId === tarifa.tipo_persona_id
            );
            if (!tipoPersona) {
              tipoPersona = {
                id: tarifa.tarifa_id,
                tipoPersonaId: tarifa.tipo_persona_id,
                rangosEdad: []
              };
              fecha.tiposPersona.push(tipoPersona);
            }

            const usaPorcentaje = tarifa.usa_porcentaje === 1 || tarifa.usa_porcentaje === '1';
            const porcentajeDescuento = tarifa.porcentaje_descuento !== null && tarifa.porcentaje_descuento !== undefined
              ? Number(tarifa.porcentaje_descuento)
              : null;

            tipoPersona.rangosEdad.push({
              id: tarifa.tarifa_id,
              edadMinima: tarifa.edad_minima,
              edadMaxima: tarifa.edad_maxima,
              precio: tarifa.precio,
              usa_porcentaje: usaPorcentaje,
              porcentaje_descuento: porcentajeDescuento
            });
          }
        }

        const [adicionalRows] = await connection.query(
          `
            SELECT recurso_id, regimen_id, adicional_id, fecha_inicio, fecha_fin, precio
            FROM tarifa_adicional
            WHERE temporada_tarifa_id = ? AND activo = 1
          `,
          [id]
        );

        for (const adicional of adicionalRows) {
          const recursoKey = `${adicional.regimen_id}-${adicional.recurso_id}`;
          const recurso = recursoRegimenMap.get(recursoKey);
          if (!recurso) {
            continue;
          }

          const adicionalFechaInicio = formatearFechaSQL(adicional.fecha_inicio);
          const adicionalFechaFin = formatearFechaSQL(adicional.fecha_fin);
          if (!adicionalFechaInicio || !adicionalFechaFin || adicionalFechaInicio > adicionalFechaFin) {
            throw crearErrorNegocio("La temporada contiene un rango de adicional invalido", 409, "TARIFA_ADICIONAL_INVALIDA");
          }

          const fecha = recurso.fechas.find(f => {
            return formatearFechaSQL(f.fecha_inicio) === adicionalFechaInicio &&
              formatearFechaSQL(f.fecha_fin) === adicionalFechaFin;
          });

          if (!fecha) {
            continue;
          }

          if (!Array.isArray(fecha.adicionales)) {
            fecha.adicionales = [];
          }

          fecha.adicionales.push({
            adicionalId: adicional.adicional_id,
            precio: Number(adicional.precio)
          });
        }

        const [porcentajesTipoPersonaRows] = await connection.query(
          `
            SELECT tipo_persona_id, porcentaje
            FROM temporada_tipo_persona_porcentaje
            WHERE temporada_tarifa_id = ?
          `,
          [id]
        );

        const porcentajesTipoPersona = porcentajesTipoPersonaRows.map(row => {
          const porcentajeValor = row.porcentaje !== null && row.porcentaje !== undefined
            ? Number(row.porcentaje)
            : null;
          return {
            tipo_persona_id: row.tipo_persona_id,
            porcentaje: porcentajeValor
          };
        });

        // Con reservas sus precios no se pueden reemplazar: el editor lo avisa al abrirla.
        const tieneReservas = await temporadaUsadaEnReservas(connection, id);

        // Precios de adicionales como reglas (las guardadas y, agrupadas, las que se cargaron por
        // tramo). Los editores nuevos usan esto; los adicionales de cada fecha quedan para los viejos.
        const adicionalesReglas = await reglasAdicionalesParaEditor(connection, id);

        // 4. Construir respuesta final
        const response = {
          nombre_campania: temporada.nombre,
          fecha_inicio: temporada.fecha_inicio,
          fecha_fin: temporada.fecha_fin,
          configuracion_servicios: Array.from(serviciosMap.values()),
          porcentajes_tipo_persona: porcentajesTipoPersona,
          tiene_reservas: tieneReservas,
          ...(adicionalesReglas ? { adicionales_reglas: adicionalesReglas } : {})
        };

        connection.release();
        res.status(200).json(response);

      } catch (queryError) {
        if (connection) {
          connection.release();
        }
        throw queryError;
      }

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener la temporada");
  }
});

// PUT /temporada/:id - Actualizar una temporada
router.put("/temporada/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol === "admin") {
      const { id } = req.params;
      const { nombre_campania, fecha_inicio, fecha_fin, configuracion_servicios, porcentajes_tipo_persona } = req.body;

      if (!nombre_campania || !fecha_inicio || !fecha_fin || !configuracion_servicios) {
        return res.status(400).json("Faltan campos requeridos");
      }

      // Con reglas, los precios de adicionales van a nivel temporada: los de cada tramo no cuentan.
      const reglasAdicionales = leerReglasAdicionalesPayload(req.body);
      if (reglasAdicionales) {
        quitarAdicionalesPorTramo(configuracion_servicios);
      }

      const errorConfiguracion = validarConfiguracionTemporada({
        nombreCampania: nombre_campania,
        fechaInicio: fecha_inicio,
        fechaFin: fecha_fin,
        configuracionServicios: configuracion_servicios,
        porcentajesTipoPersona: porcentajes_tipo_persona,
      });
      if (errorConfiguracion) {
        return res.status(400).json(errorConfiguracion);
      }

      await enriquecerTiposConfiguracionTemporada(mysqlConnection.promise(), configuracion_servicios);
      const errorParcelas = validarParcelasDisponiblesEnConfiguracion(configuracion_servicios);
      if (errorParcelas) {
        return res.status(400).json(errorParcelas);
      }

      let connection;
      connection = await mysqlConnection.promise().getConnection();
      await connection.beginTransaction();

      try {
        await validarReferenciasConfiguracionTemporada(connection, configuracion_servicios);
        // 1. Verificar que la temporada existe y obtener datos anteriores
        const [temporadaAnterior] = await connection.query(
          "SELECT nombre, fecha_inicio, fecha_fin FROM temporada_tarifa WHERE id = ? FOR UPDATE",
          [id]
        );

        if (temporadaAnterior.length === 0) {
          throw crearErrorNegocio("Temporada no encontrada", 404);
        }

        const datosAnteriores = temporadaAnterior[0];

        await validarSolapamientoTarifasExistentes(connection, {
          configuracionServicios: configuracion_servicios,
          excludeTemporadaTarifaId: normalizarIdPositivo(id),
          origenes: ["GENERAL", "BLOQUE"]
        });

        // 2. Actualizar la temporada principal
        await connection.query(
          "UPDATE temporada_tarifa SET nombre = ?, fecha_inicio = ?, fecha_fin = ? WHERE id = ?",
          [nombre_campania, fecha_inicio, fecha_fin, id]
        );

        const adicionalesPorTemporada = [];

        // Guardar historial de actualización de temporada
        if (datosAnteriores.nombre !== nombre_campania ||
            datosAnteriores.fecha_inicio !== fecha_inicio ||
            datosAnteriores.fecha_fin !== fecha_fin) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'UPDATE',
            'temporada',
            JSON.stringify(datosAnteriores),
            JSON.stringify({ nombre_campania, fecha_inicio, fecha_fin })
          );
        }

        // 3. Dar de baja (no borrar) las tarifas y adicionales vigentes: abajo se insertan
        //    los nuevos. Lo que ya no viene (servicio, régimen o recurso quitado) queda
        //    QUITADO; lo que sigue, REEMPLAZADO. Todo con el mismo lote.
        if (await temporadaUsadaEnReservas(connection, id)) {
          throw crearErrorNegocio(MENSAJE_TEMPORADA_CON_HISTORIAL, 409, "TEMPORADA_CON_HISTORIAL");
        }
        const baja = await darDeBajaTarifasTemporada(connection, {
          temporadaId: id,
          usuarioId: cabecera.id,
          paresConservados: paresRecursoRegimenConfiguracion(configuracion_servicios),
        });

        if (baja.tarifas > 0) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'DELETE',
            'tarifas',
            JSON.stringify(resumenHistorialBajaTarifas(baja)),
            null
          );
        }

        if (baja.adicionales > 0) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'UPDATE',
            'tarifa_adicional',
            JSON.stringify({ baja_logica: true, lote: baja.lote, cantidad: baja.adicionales, accion: 'desactivar' }),
            null
          );
        }

        // El upsert de abajo pisa el precio de un adicional con la misma clave: el
        // anterior se lee ahora para dejarlo en el historial.
        const adicionalesAnteriores = await adicionalesTemporadaPorClave(connection, id);
        const adicionalesConOtroPrecio = [];

        const [porcentajesAnteriores] = await connection.query(
          "SELECT tipo_persona_id, porcentaje FROM temporada_tipo_persona_porcentaje WHERE temporada_tarifa_id = ?",
          [id]
        );

        if (porcentajesAnteriores.length > 0) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'DELETE',
            'porcentajes_tipo_persona',
            JSON.stringify(porcentajesAnteriores),
            null
          );
        }

        await connection.query(
          "DELETE FROM temporada_tipo_persona_porcentaje WHERE temporada_tarifa_id = ?",
          [id]
        );

        const porcentajesRegistrados = [];
        if (Array.isArray(porcentajes_tipo_persona) && porcentajes_tipo_persona.length > 0) {
          for (const porcentaje of porcentajes_tipo_persona) {
            const tipoPersonaId = porcentaje?.tipo_persona_id ?? porcentaje?.tipoPersonaId;
            const porcentajeValor = normalizarValorPorcentaje(
              porcentaje?.porcentaje ??
              porcentaje?.valor ??
              porcentaje?.porcentaje_descuento ??
              porcentaje?.porcentajeDescuento
            );

            if (!tipoPersonaId || porcentajeValor === null) {
              continue;
            }

            await connection.query(
              `INSERT INTO temporada_tipo_persona_porcentaje
                (temporada_tarifa_id, tipo_persona_id, porcentaje)
               VALUES (?, ?, ?)`,
              [id, tipoPersonaId, porcentajeValor]
            );

            porcentajesRegistrados.push({
              tipo_persona_id: Number(tipoPersonaId),
              porcentaje: porcentajeValor
            });
          }
        }

        if (porcentajesRegistrados.length > 0) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'CREATE',
            'porcentajes_tipo_persona',
            null,
            JSON.stringify(porcentajesRegistrados)
          );
        }

        // 4. Insertar las nuevas tarifas (mismo código que POST)
        for (const servicio of configuracion_servicios) {
          for (const regimen of servicio.regimenes) {
              for (const recurso of regimen.recursos) {
                for (const fecha of recurso.fechas) {
                  const parcelasDisponibles = obtenerParcelasDisponiblesPorFecha(servicio, fecha);

                  if (Array.isArray(fecha.adicionales) && fecha.adicionales.length > 0) {
                    for (const adicional of fecha.adicionales) {
                      if (!adicional || !adicional.adicionalId || adicional.precio === undefined || adicional.precio === null) {
                        continue;
                      }

                      await connection.query(
                        `
                          INSERT INTO tarifa_adicional
                            (temporada_tarifa_id, recurso_id, regimen_id, adicional_id, fecha_inicio, fecha_fin, precio, activo)
                          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
                          ON DUPLICATE KEY UPDATE precio = VALUES(precio), activo = 1,
                            fecha_eliminacion = NULL, eliminado_usuario_id = NULL,
                            eliminado_motivo = NULL, eliminado_lote = NULL
                        `,
                        [
                          id,
                          recurso.id,
                          regimen.id,
                          adicional.adicionalId,
                          fecha.fecha_inicio,
                          fecha.fecha_fin,
                          adicional.precio
                        ]
                      );

                      adicionalesPorTemporada.push({
                        adicional_id: adicional.adicionalId,
                        recurso_id: recurso.id,
                        regimen_id: regimen.id,
                        fecha_inicio: fecha.fecha_inicio,
                        fecha_fin: fecha.fecha_fin
                      });

                      const anterior = adicionalesAnteriores.get(claveTarifaAdicional({
                        recursoId: recurso.id,
                        regimenId: regimen.id,
                        adicionalId: adicional.adicionalId,
                        fechaInicio: fecha.fecha_inicio,
                        fechaFin: fecha.fecha_fin,
                      }));
                      // En centavos: precio es DECIMAL(12,2)
                      if (anterior && Math.round(Number(anterior.precio) * 100) !== Math.round(Number(adicional.precio) * 100)) {
                        adicionalesConOtroPrecio.push({
                          id: anterior.id,
                          adicional_id: anterior.adicional_id,
                          recurso_id: anterior.recurso_id,
                          regimen_id: anterior.regimen_id,
                          fecha_inicio: formatearFechaSQL(anterior.fecha_inicio),
                          fecha_fin: formatearFechaSQL(anterior.fecha_fin),
                          precio_anterior: Number(anterior.precio),
                          precio_nuevo: Number(adicional.precio),
                        });
                      }
                    }
                  }


                  if (recurso.precio_por_persona) {
                    const mapaPreciosDeLista = construirMapaPreciosDeLista(fecha.tiposPersona);
                    for (const tipoPersona of tiposConEdadAutomatica(fecha.tiposPersona)) {
                      const tipoPersonaId = tipoPersona?.tipoPersonaId ?? tipoPersona?.tipo_persona_id;
                      if (!tipoPersonaId || !Array.isArray(tipoPersona?.rangosEdad)) {
                        continue;
                      }

                      for (const rangoEdad of tipoPersona.rangosEdad) {
                        const { precioTarifa, usaPorcentaje, porcentajeDescuento } = calcularPrecioRangoConPorcentaje(
                          rangoEdad,
                          tipoPersonaId,
                          mapaPreciosDeLista
                        );

                        const [tarifaResult] = await connection.query(
                          `INSERT INTO tarifa
                           (recurso_id, tipo_persona_id, regimen_id, temporada_tarifa_id,
                            edad_minima, edad_maxima, precio, fecha_inicio, fecha_fin, precio_por_persona, usa_porcentaje, porcentaje_descuento, parcelas_disponibles)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                          [
                            recurso.id,
                            tipoPersonaId,
                            regimen.id,
                            id,
                            rangoEdad.edadMinima,
                            rangoEdad.edadMaxima,
                            precioTarifa,
                            fecha.fecha_inicio,
                            fecha.fecha_fin,
                            'Y',
                            usaPorcentaje ? 1 : 0,
                            porcentajeDescuento,
                            parcelasDisponibles
                          ]
                        );

                        // Guardar historial de creacion de nueva tarifa
                        await guardarHistorialTemporada(
                          connection,
                          id,
                          cabecera.id,
                          'CREATE',
                          `tarifa_${tarifaResult.insertId}`,
                          null,
                          JSON.stringify({
                            recurso_id: recurso.id,
                            tipo_persona_id: tipoPersonaId,
                            regimen_id: regimen.id,
                            precio: precioTarifa,
                            usa_porcentaje: usaPorcentaje ? 1 : 0,
                            porcentaje_descuento: porcentajeDescuento,
                            parcelas_disponibles: parcelasDisponibles
                          })
                        );
                      }
                    }
                  } else {
                    const [tarifaResult] = await connection.query(
                      `INSERT INTO tarifa
                       (recurso_id, tipo_persona_id, regimen_id, temporada_tarifa_id,
                        edad_minima, edad_maxima, precio, fecha_inicio, fecha_fin, precio_por_persona, usa_porcentaje, porcentaje_descuento, parcelas_disponibles)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                      [
                        recurso.id,
                        null,
                        regimen.id,
                        id,
                        null,
                        null,
                        fecha.precio,
                        fecha.fecha_inicio,
                        fecha.fecha_fin,
                        'N',
                        0,
                        null,
                        parcelasDisponibles
                      ]
                    );

                    // Guardar historial de creacion de nueva tarifa
                    await guardarHistorialTemporada(
                      connection,
                      id,
                      cabecera.id,
                      'CREATE',
                      `tarifa_${tarifaResult.insertId}`,
                      null,
                      JSON.stringify({
                        recurso_id: recurso.id,
                        regimen_id: regimen.id,
                        precio: fecha.precio,
                        usa_porcentaje: 0,
                        parcelas_disponibles: parcelasDisponibles
                      })
                    );
                  }

              }
            }
          }
        }

        if (reglasAdicionales) {
          // 5. Precios de adicionales por reglas, con las tarifas nuevas ya insertadas. Lo vigente
          //    ya quedó de baja arriba (mismo lote): el motor da de baja las reglas anteriores y,
          //    con el upsert de la clave única, reactiva las filas que vuelven con su precio nuevo.
          const guardadoReglas = await guardarReglasAdicionalesTemporada(connection, {
            temporadaId: id,
            reglas: reglasAdicionales,
            usuarioId: cabecera.id,
          });
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'UPDATE',
            'adicionales_reglas',
            null,
            JSON.stringify(resumenHistorialReglasAdicionales(guardadoReglas))
          );
          adicionalesConOtroPrecio.push(
            ...adicionalesConPrecioPisado(adicionalesAnteriores, await adicionalesVigentesTemporada(connection, id))
          );
        } else {
          // Guardado por tramo: si la temporada tenía reglas, dejan de valer (las filas son las de recién).
          await soltarReglasAdicionalesTemporada(connection, id);
        }

        if (adicionalesPorTemporada.length > 0) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'CREATE',
            'tarifa_adicional',
            null,
            JSON.stringify({ registros: adicionalesPorTemporada.length })
          );
        }

        if (adicionalesConOtroPrecio.length > 0) {
          await guardarHistorialTemporada(
            connection,
            id,
            cabecera.id,
            'UPDATE',
            'tarifa_adicional_precio',
            JSON.stringify(resumenHistorialPreciosAdicionales(baja.lote, adicionalesConOtroPrecio)),
            null
          );
        }

        // 5. Confirmar transacción
        await connection.commit();

        res.status(200).json({
          message: "Temporada actualizada correctamente",
          temporadaId: id
        });

      } catch (transactionError) {
        if (connection) {
          await connection.rollback();
        }
        throw transactionError;
      } finally {
        if (connection) {
          connection.release();
        }
      }

    } else {
      res.status(401).json("No autorizado");
    }
  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorNegocio(error));
    }
    res.status(500).json("Error al actualizar la temporada");
  }
});

const MODOS_SALTO_FLUJO_VALIDOS = new Set(["POR_RANGO", "POR_ANIO"]);
const SENTIDOS_CALCULO_FLUJO_VALIDOS = new Set(["ASCENDENTE", "DESCENDENTE"]);
const TIPOS_VALORES_PREDETERMINADOS_TEMPORADA = new Set(["BAJA", "ALTA"]);

function normalizarTipoValoresPredeterminados(valor) {
  const tipo = String(valor || "").trim().toUpperCase();
  if (!TIPOS_VALORES_PREDETERMINADOS_TEMPORADA.has(tipo)) {
    return { error: "tipo debe ser BAJA o ALTA" };
  }
  return { value: tipo };
}

function parsearEnteroNoNegativoFlujo(valor, nombreCampo, opciones = {}) {
  const permiteNull = Boolean(opciones.permiteNull);
  if (valor === undefined || valor === null || valor === "") {
    if (permiteNull) {
      return { value: null };
    }
    return { error: `${nombreCampo} es requerido` };
  }

  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < 0) {
    return { error: `${nombreCampo} debe ser un entero mayor o igual a 0` };
  }

  return { value: numero };
}

function parsearDecimalPositivoFlujo(valor, nombreCampo) {
  if (valor === undefined || valor === null || valor === "") {
    return { error: `${nombreCampo} es requerido` };
  }

  const numero = Number(valor);
  if (!Number.isFinite(numero) || numero <= 0) {
    return { error: `${nombreCampo} debe ser un numero decimal mayor a 0` };
  }

  return { value: numero };
}

function parsearBooleanFlujo(valor, nombreCampo) {
  if (typeof valor === "boolean") {
    return { value: valor };
  }

  if (typeof valor === "number" && (valor === 0 || valor === 1)) {
    return { value: valor === 1 };
  }

  if (typeof valor === "string") {
    const normalizado = valor.trim().toLowerCase();
    if (["true", "1", "y", "yes", "si", "s"].includes(normalizado)) {
      return { value: true };
    }
    if (["false", "0", "n", "no"].includes(normalizado)) {
      return { value: false };
    }
  }

  return { error: `${nombreCampo} debe ser booleano` };
}

function validarYNormalizarFlujoDescuentoEscalonado(body) {
  const reglas = body?.reglas;
  if (!Array.isArray(reglas) || reglas.length === 0) {
    return { error: "Debe enviar al menos 1 regla" };
  }

  const reglasNormalizadas = [];

  for (let i = 0; i < reglas.length; i++) {
    const regla = reglas[i] || {};
    const prefijoRegla = `reglas[${i}]`;

    const servicioIdResultado = parsearEnteroNoNegativoFlujo(
      regla.servicio_id ?? regla.servicioId,
      `${prefijoRegla}.servicio_id`
    );
    if (servicioIdResultado.error) {
      return servicioIdResultado;
    }

    const recursoIdResultado = parsearEnteroNoNegativoFlujo(
      regla.recurso_id ?? regla.recursoId,
      `${prefijoRegla}.recurso_id`
    );
    if (recursoIdResultado.error) {
      return recursoIdResultado;
    }

    const tipoPersonaIdResultado = parsearEnteroNoNegativoFlujo(
      regla.tipo_persona_id ?? regla.tipoPersonaId,
      `${prefijoRegla}.tipo_persona_id`
    );
    if (tipoPersonaIdResultado.error) {
      return tipoPersonaIdResultado;
    }

    const saltoResultado = parsearDecimalPositivoFlujo(
      regla.salto_porcentaje ?? regla.saltoPorcentaje,
      `${prefijoRegla}.salto_porcentaje`
    );
    if (saltoResultado.error) {
      return saltoResultado;
    }

    const modoSalto = String(regla.modo_salto ?? regla.modoSalto ?? "")
      .trim()
      .toUpperCase();
    if (!MODOS_SALTO_FLUJO_VALIDOS.has(modoSalto)) {
      return {
        error: `${prefijoRegla}.modo_salto debe ser POR_RANGO o POR_ANIO`,
      };
    }

    const sentidoCalculo = String(
      regla.sentido_calculo ?? regla.sentidoCalculo ?? ""
    )
      .trim()
      .toUpperCase();
    if (!SENTIDOS_CALCULO_FLUJO_VALIDOS.has(sentidoCalculo)) {
      return {
        error: `${prefijoRegla}.sentido_calculo debe ser ASCENDENTE o DESCENDENTE`,
      };
    }

    const rangoBaseOrdenResultado = parsearEnteroNoNegativoFlujo(
      regla.rango_base_orden ?? regla.rangoBaseOrden,
      `${prefijoRegla}.rango_base_orden`
    );
    if (rangoBaseOrdenResultado.error) {
      return rangoBaseOrdenResultado;
    }
    const rangoBaseOrden = rangoBaseOrdenResultado.value;

    const usarTopeResultado = parsearBooleanFlujo(
      regla.usar_tope ?? regla.usarTope,
      `${prefijoRegla}.usar_tope`
    );
    if (usarTopeResultado.error) {
      return usarTopeResultado;
    }
    const usarTope = usarTopeResultado.value;

    const rangosEdad = regla.rangos_edad ?? regla.rangosEdad;
    if (!Array.isArray(rangosEdad) || rangosEdad.length === 0) {
      return { error: `${prefijoRegla} debe tener al menos 1 rango de edad` };
    }

    const rangosNormalizados = [];
    const ordenesUsados = new Set();

    for (let j = 0; j < rangosEdad.length; j++) {
      const rango = rangosEdad[j] || {};
      const prefijoRango = `${prefijoRegla}.rangos_edad[${j}]`;

      const ordenResultado = parsearEnteroNoNegativoFlujo(
        rango.orden,
        `${prefijoRango}.orden`
      );
      if (ordenResultado.error) {
        return ordenResultado;
      }
      const orden = ordenResultado.value;

      if (ordenesUsados.has(orden)) {
        return { error: `${prefijoRegla}.rangos_edad contiene ordenes duplicados` };
      }
      ordenesUsados.add(orden);

      const edadMinimaResultado = parsearEnteroNoNegativoFlujo(
        rango.edad_minima ?? rango.edadMinima,
        `${prefijoRango}.edad_minima`
      );
      if (edadMinimaResultado.error) {
        return edadMinimaResultado;
      }
      const edadMinima = edadMinimaResultado.value;

      const edadMaximaRaw = rango.edad_maxima ?? rango.edadMaxima;
      let edadMaxima = null;
      if (
        edadMaximaRaw !== undefined &&
        edadMaximaRaw !== null &&
        edadMaximaRaw !== ""
      ) {
        const edadMaximaResultado = parsearEnteroNoNegativoFlujo(
          edadMaximaRaw,
          `${prefijoRango}.edad_maxima`
        );
        if (edadMaximaResultado.error) {
          return edadMaximaResultado;
        }
        edadMaxima = edadMaximaResultado.value;

        if (edadMaxima < edadMinima) {
          return {
            error: `${prefijoRango}.edad_maxima debe ser mayor o igual que edad_minima`,
          };
        }
      }

      rangosNormalizados.push({
        orden,
        edad_minima: edadMinima,
        edad_maxima: edadMaxima,
      });
    }

    rangosNormalizados.sort((a, b) => a.orden - b.orden);

    const errorEdades = validarRangosEdadTemporada(tipoPersonaIdResultado.value, rangosNormalizados);
    if (errorEdades) return { error: `${prefijoRegla}: ${errorEdades}` };

    for (let ordenEsperado = 0; ordenEsperado < rangosNormalizados.length; ordenEsperado++) {
      if (rangosNormalizados[ordenEsperado].orden !== ordenEsperado) {
        return {
          error: `${prefijoRegla}.rangos_edad debe ser secuencial desde 0`,
        };
      }
    }

    for (let j = 0; j < rangosNormalizados.length; j++) {
      const actual = rangosNormalizados[j];

      if (actual.edad_maxima === null && j !== rangosNormalizados.length - 1) {
        return {
          error: `${prefijoRegla}.solo el ultimo rango puede tener edad_maxima null`,
        };
      }

      if (j === 0) {
        continue;
      }

      const anterior = rangosNormalizados[j - 1];
      if (
        anterior.edad_maxima !== null &&
        actual.edad_minima <= anterior.edad_maxima
      ) {
        return { error: `${prefijoRegla}.rangos_edad tiene solapamientos` };
      }
    }

    const ordenesValidos = new Set(rangosNormalizados.map(rango => rango.orden));
    if (!ordenesValidos.has(rangoBaseOrden)) {
      return {
        error: `${prefijoRegla}.rango_base_orden debe existir en rangos_edad`,
      };
    }

    const rangoTopeRaw = regla.rango_tope_orden ?? regla.rangoTopeOrden;
    let rangoTopeOrden = null;

    if (usarTope) {
      const rangoTopeResultado = parsearEnteroNoNegativoFlujo(
        rangoTopeRaw,
        `${prefijoRegla}.rango_tope_orden`
      );
      if (rangoTopeResultado.error) {
        return rangoTopeResultado;
      }
      rangoTopeOrden = rangoTopeResultado.value;

      if (!ordenesValidos.has(rangoTopeOrden)) {
        return {
          error: `${prefijoRegla}.rango_tope_orden debe existir en rangos_edad`,
        };
      }
    } else if (
      rangoTopeRaw !== undefined &&
      rangoTopeRaw !== null &&
      rangoTopeRaw !== ""
    ) {
      return {
        error: `${prefijoRegla}.rango_tope_orden debe ser null cuando usar_tope es false`,
      };
    }

    reglasNormalizadas.push({
      servicio_id: servicioIdResultado.value,
      recurso_id: recursoIdResultado.value,
      tipo_persona_id: tipoPersonaIdResultado.value,
      salto_porcentaje: saltoResultado.value,
      modo_salto: modoSalto,
      sentido_calculo: sentidoCalculo,
      rango_base_orden: rangoBaseOrden,
      usar_tope: usarTope,
      rango_tope_orden: rangoTopeOrden,
      rangos_edad: rangosNormalizados,
    });
  }

  return { reglas: reglasNormalizadas };
}

function validarYNormalizarPorcentajesPredeterminados(body) {
  const porcentajesRaw = body?.porcentajes_tipo_persona ?? body?.porcentajesTipoPersona ?? [];
  if (!Array.isArray(porcentajesRaw)) {
    return { error: "porcentajes_tipo_persona debe ser un arreglo" };
  }

  const porcentajes = [];
  const tiposUsados = new Set();

  for (let i = 0; i < porcentajesRaw.length; i++) {
    const item = porcentajesRaw[i] || {};
    const tipoPersonaId = Number(item.tipo_persona_id ?? item.tipoPersonaId);
    const porcentaje = normalizarValorPorcentaje(
      item.porcentaje ??
      item.valor ??
      item.porcentaje_descuento ??
      item.porcentajeDescuento
    );

    if (!Number.isInteger(tipoPersonaId) || tipoPersonaId <= 0) {
      return { error: `porcentajes_tipo_persona[${i}].tipo_persona_id debe ser un entero positivo` };
    }

    if (Number(tipoPersonaId) === 4 || Number(tipoPersonaId) === 5) {
      continue;
    }

    if (porcentaje === null || porcentaje < 0 || porcentaje > 100) {
      return { error: `porcentajes_tipo_persona[${i}].porcentaje debe estar entre 0 y 100` };
    }

    if (tiposUsados.has(tipoPersonaId)) {
      return { error: `porcentajes_tipo_persona tiene tipo_persona_id duplicado: ${tipoPersonaId}` };
    }

    tiposUsados.add(tipoPersonaId);
    porcentajes.push({
      tipo_persona_id: tipoPersonaId,
      porcentaje,
    });
  }

  return { porcentajes };
}

function validarYNormalizarValoresPredeterminadosTemporada(body) {
  const flujo = validarYNormalizarFlujoDescuentoEscalonado(body);
  if (flujo.error) {
    return flujo;
  }

  const porcentajes = validarYNormalizarPorcentajesPredeterminados(body);
  if (porcentajes.error) {
    return porcentajes;
  }

  return {
    reglas: flujo.reglas,
    porcentajes: porcentajes.porcentajes,
  };
}

async function insertarReglasFlujoDescuentoEscalonado(connection, flujoId, reglas) {
  for (const regla of reglas) {
    const [reglaResult] = await connection.query(
      `INSERT INTO flujo_descuento_escalonado_regla
        (flujo_id, servicio_id, recurso_id, tipo_persona_id, salto_porcentaje, modo_salto, sentido_calculo, rango_base_orden, usar_tope, rango_tope_orden)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        flujoId,
        regla.servicio_id,
        regla.recurso_id,
        regla.tipo_persona_id,
        regla.salto_porcentaje,
        regla.modo_salto,
        regla.sentido_calculo,
        regla.rango_base_orden,
        regla.usar_tope ? 1 : 0,
        regla.rango_tope_orden,
      ]
    );

    for (const rango of regla.rangos_edad) {
      await connection.query(
        `INSERT INTO flujo_descuento_escalonado_rango_edad
          (regla_id, orden, edad_minima, edad_maxima)
         VALUES (?, ?, ?, ?)`,
        [reglaResult.insertId, rango.orden, rango.edad_minima, rango.edad_maxima]
      );
    }
  }
}

async function insertarPorcentajesPredeterminadosTemporada(connection, flujoId, porcentajes) {
  if (!Array.isArray(porcentajes) || porcentajes.length === 0) {
    return;
  }

  for (const porcentaje of porcentajes) {
    await connection.query(
      `INSERT INTO flujo_descuento_escalonado_tipo_persona_porcentaje
        (flujo_id, tipo_persona_id, porcentaje)
       VALUES (?, ?, ?)`,
      [flujoId, porcentaje.tipo_persona_id, porcentaje.porcentaje]
    );
  }
}

async function obtenerFlujoDescuentoEscalonado(connection, flujoId = null, tipoTemporada = "BAJA") {
  const params = [];
  let flujoQuery = `
    SELECT id, tipo_temporada, created_at, updated_at
    FROM flujo_descuento_escalonado
  `;

  if (flujoId !== null) {
    flujoQuery += " WHERE id = ?";
    params.push(flujoId);
  } else {
    flujoQuery += " WHERE tipo_temporada = ?";
    params.push(tipoTemporada);
  }

  flujoQuery += " ORDER BY id ASC LIMIT 1";

  const [flujoRows] = await connection.query(flujoQuery, params);
  if (flujoRows.length === 0) {
    return null;
  }

  const flujo = flujoRows[0];
  const [reglasRows] = await connection.query(
    `SELECT
      id,
      flujo_id,
      servicio_id,
      recurso_id,
      tipo_persona_id,
      salto_porcentaje,
      modo_salto,
      sentido_calculo,
      rango_base_orden,
      usar_tope,
      rango_tope_orden
    FROM flujo_descuento_escalonado_regla
    WHERE flujo_id = ?
    ORDER BY id ASC`,
    [flujo.id]
  );

  let rangosRows = [];
  if (reglasRows.length > 0) {
    const reglasIds = reglasRows.map(regla => regla.id);
    const [rangosResult] = await connection.query(
      `SELECT id, regla_id, orden, edad_minima, edad_maxima
       FROM flujo_descuento_escalonado_rango_edad
       WHERE regla_id IN (?)
       ORDER BY regla_id ASC, orden ASC`,
      [reglasIds]
    );
    rangosRows = rangosResult;
  }

  const rangosPorRegla = new Map();
  for (const rango of rangosRows) {
    if (!rangosPorRegla.has(rango.regla_id)) {
      rangosPorRegla.set(rango.regla_id, []);
    }
    rangosPorRegla.get(rango.regla_id).push({
      id: rango.id,
      orden: rango.orden,
      edad_minima: rango.edad_minima,
      edad_maxima: rango.edad_maxima,
    });
  }

  const [porcentajesRows] = await connection.query(
    `SELECT tipo_persona_id, porcentaje
     FROM flujo_descuento_escalonado_tipo_persona_porcentaje
     WHERE flujo_id = ?
     ORDER BY tipo_persona_id ASC`,
    [flujo.id]
  );

  return {
    id: flujo.id,
    tipo: flujo.tipo_temporada || tipoTemporada,
    tipo_temporada: flujo.tipo_temporada || tipoTemporada,
    porcentajes_tipo_persona: porcentajesRows.map(row => ({
      tipo_persona_id: row.tipo_persona_id,
      porcentaje: row.porcentaje !== null && row.porcentaje !== undefined ? Number(row.porcentaje) : null,
    })),
    reglas: reglasRows.map(regla => ({
      id: regla.id,
      servicio_id: regla.servicio_id,
      recurso_id: regla.recurso_id,
      tipo_persona_id: regla.tipo_persona_id,
      salto_porcentaje:
        regla.salto_porcentaje !== null ? Number(regla.salto_porcentaje) : null,
      modo_salto: regla.modo_salto,
      sentido_calculo: regla.sentido_calculo,
      rango_base_orden: regla.rango_base_orden,
      usar_tope: regla.usar_tope === 1 || regla.usar_tope === true,
      rango_tope_orden: regla.rango_tope_orden,
      rangos_edad: rangosPorRegla.get(regla.id) || [],
    })),
    created_at: flujo.created_at,
    updated_at: flujo.updated_at,
  };
}

router.get("/flujo-descuento-escalonado", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const connection = await mysqlConnection.promise().getConnection();
    try {
      const flujo = await obtenerFlujoDescuentoEscalonado(connection);
      // console.log(flujo);
      // if (!flujo) {
      //   return res.status(404).json("Flujo no encontrado");
      // }
      res.status(200).json(flujo);
    } finally {
      connection.release();
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener el flujo de descuento escalonado");
  }
});

router.get("/valores-predeterminados-temporada/:tipo", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const tipoResultado = normalizarTipoValoresPredeterminados(req.params.tipo);
    if (tipoResultado.error) {
      return res.status(400).json(tipoResultado.error);
    }

    const connection = await mysqlConnection.promise().getConnection();
    try {
      const valores = await obtenerFlujoDescuentoEscalonado(connection, null, tipoResultado.value);
      res.status(200).json(valores);
    } finally {
      connection.release();
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al obtener valores predeterminados de temporada");
  }
});

router.put("/valores-predeterminados-temporada/:tipo", verifyToken, async (req, res) => {
  let connection;
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const tipoResultado = normalizarTipoValoresPredeterminados(req.params.tipo);
    if (tipoResultado.error) {
      return res.status(400).json(tipoResultado.error);
    }

    const validacion = validarYNormalizarValoresPredeterminadosTemporada(req.body);
    if (validacion.error) {
      return res.status(400).json(validacion.error);
    }

    connection = await mysqlConnection.promise().getConnection();
    await connection.beginTransaction();

    const [flujoRows] = await connection.query(
      "SELECT id FROM flujo_descuento_escalonado WHERE tipo_temporada = ? FOR UPDATE",
      [tipoResultado.value]
    );

    let flujoId;
    if (flujoRows.length === 0) {
      const [flujoResult] = await connection.query(
        "INSERT INTO flujo_descuento_escalonado (tipo_temporada, created_at, updated_at) VALUES (?, NOW(), NOW())",
        [tipoResultado.value]
      );
      flujoId = flujoResult.insertId;
    } else {
      flujoId = flujoRows[0].id;
      await connection.query(
        `DELETE frango
         FROM flujo_descuento_escalonado_rango_edad frango
         INNER JOIN flujo_descuento_escalonado_regla fregla ON fregla.id = frango.regla_id
         WHERE fregla.flujo_id = ?`,
        [flujoId]
      );
      await connection.query(
        "DELETE FROM flujo_descuento_escalonado_regla WHERE flujo_id = ?",
        [flujoId]
      );
      await connection.query(
        "DELETE FROM flujo_descuento_escalonado_tipo_persona_porcentaje WHERE flujo_id = ?",
        [flujoId]
      );
    }

    await insertarReglasFlujoDescuentoEscalonado(connection, flujoId, validacion.reglas);
    await insertarPorcentajesPredeterminadosTemporada(connection, flujoId, validacion.porcentajes);
    await connection.query(
      "UPDATE flujo_descuento_escalonado SET updated_at = NOW() WHERE id = ?",
      [flujoId]
    );

    const valoresActualizados = await obtenerFlujoDescuentoEscalonado(
      connection,
      flujoId,
      tipoResultado.value
    );

    await connection.commit();
    res.status(200).json(valoresActualizados);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    registrarErrorRuta(error);
    res.status(500).json("Error al guardar valores predeterminados de temporada");
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

router.post("/flujo-descuento-escalonado", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const validacion = validarYNormalizarValoresPredeterminadosTemporada(req.body);
    if (validacion.error) {
      return res.status(400).json(validacion.error);
    }

    let connection;
    try {
      connection = await mysqlConnection.promise().getConnection();
      await connection.beginTransaction();

      const [flujoExistente] = await connection.query(
        "SELECT id FROM flujo_descuento_escalonado WHERE tipo_temporada = 'BAJA' LIMIT 1 FOR UPDATE"
      );
      if (flujoExistente.length > 0) {
        await connection.rollback();
        return res.status(409).json("Ya existe un flujo de descuento escalonado");
      }

      const [flujoResult] = await connection.query(
        "INSERT INTO flujo_descuento_escalonado (tipo_temporada, created_at, updated_at) VALUES ('BAJA', NOW(), NOW())"
      );

      await insertarReglasFlujoDescuentoEscalonado(
        connection,
        flujoResult.insertId,
        validacion.reglas
      );
      await insertarPorcentajesPredeterminadosTemporada(
        connection,
        flujoResult.insertId,
        validacion.porcentajes
      );

      const flujo = await obtenerFlujoDescuentoEscalonado(
        connection,
        flujoResult.insertId,
        "BAJA"
      );

      await connection.commit();
      res.status(201).json(flujo);
    } catch (transactionError) {
      if (connection) {
        await connection.rollback();
      }
      throw transactionError;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al crear el flujo de descuento escalonado");
  }
});

router.put("/flujo-descuento-escalonado/:id", verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    if (cabecera.rol !== "admin") {
      return res.status(401).json("No autorizado");
    }

    const idResultado = parsearEnteroNoNegativoFlujo(req.params.id, "id");
    if (idResultado.error || idResultado.value <= 0) {
      return res.status(400).json("id invalido");
    }

    const validacion = validarYNormalizarValoresPredeterminadosTemporada(req.body);
    if (validacion.error) {
      return res.status(400).json(validacion.error);
    }

    let connection;
    try {
      connection = await mysqlConnection.promise().getConnection();
      await connection.beginTransaction();

      const [flujoRows] = await connection.query(
        "SELECT id FROM flujo_descuento_escalonado WHERE id = ? FOR UPDATE",
        [idResultado.value]
      );
      if (flujoRows.length === 0) {
        await connection.rollback();
        return res.status(404).json("Flujo no encontrado");
      }

      await connection.query(
        `DELETE frango
         FROM flujo_descuento_escalonado_rango_edad frango
         INNER JOIN flujo_descuento_escalonado_regla fregla ON fregla.id = frango.regla_id
         WHERE fregla.flujo_id = ?`,
        [idResultado.value]
      );

      await connection.query(
        "DELETE FROM flujo_descuento_escalonado_regla WHERE flujo_id = ?",
        [idResultado.value]
      );
      await connection.query(
        "DELETE FROM flujo_descuento_escalonado_tipo_persona_porcentaje WHERE flujo_id = ?",
        [idResultado.value]
      );

      await insertarReglasFlujoDescuentoEscalonado(
        connection,
        idResultado.value,
        validacion.reglas
      );
      await insertarPorcentajesPredeterminadosTemporada(
        connection,
        idResultado.value,
        validacion.porcentajes
      );

      await connection.query(
        "UPDATE flujo_descuento_escalonado SET updated_at = NOW() WHERE id = ?",
        [idResultado.value]
      );

      const flujoActualizado = await obtenerFlujoDescuentoEscalonado(
        connection,
        idResultado.value,
        "BAJA"
      );

      await connection.commit();
      res.status(200).json(flujoActualizado);
    } catch (transactionError) {
      if (connection) {
        await connection.rollback();
      }
      throw transactionError;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json("Error al actualizar el flujo de descuento escalonado");
  }
});

// Configuración de multer para fotos de perfil
const uploadFotoPerfil = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB máximo
  },
  fileFilter: (req, file, cb) => {
    // Solo formatos raster conocidos; SVG y tipos arbitrarios pueden ejecutar
    // contenido activo cuando se muestran desde una URL firmada.
    if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Solo se permiten archivos de imagen'), false);
    }
  }
});

function manejarUploadFotoPerfil(req, res, next) {
  uploadFotoPerfil.single('foto')(req, res, (error) => {
    if (error) {
      res.status(400).json(mensajeErrorUpload(error, {
        tamanio: 'La foto puede pesar hasta 5 MB',
        cantidad: 'Subí una sola foto',
        porDefecto: 'No se pudo procesar la foto',
      }));
      return;
    }
    validarContenidoArchivos(req, res, next);
  });
}

// GET /configuracion/usuario/:id? - Obtener datos del usuario
// Mismos permisos que para editar (services/usuarios-datos.js →
// puedeGestionarUsuario): admin ve a todos; admin-central, a afiliados e
// invitados; departamental, a afiliados e invitados de su departamental; el
// resto de los roles, sólo su propio perfil.
router.get(["/configuracion/usuario", "/configuracion/usuario/:id"], verifyToken, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    const userId = req.params.id ? normalizarIdPositivo(req.params.id) : normalizarIdPositivo(cabecera.id);
    if (!userId) {
      return res.status(400).json({ success: false, message: "ID de usuario inválido" });
    }
    const esPropio = userId === normalizarIdPositivo(cabecera.id);
    const rolesGestion = ["admin", "admin-central", "departamental"];
    if (!esPropio && !rolesGestion.includes(cabecera.rol)) {
      return res.status(403).json({ success: false, message: "No tienes permisos para ver este usuario" });
    }

    const db = mysqlConnection.promise();
    // La cabecera de Mi AJB sólo necesita la foto de la cuenta autenticada.
    // Esta variante nunca acepta un id en la ruta, tampoco para el staff.
    if (req.query.soloFoto === "1") {
      if (req.params.id || !esPropio) {
        return res.status(403).json({ success: false, message: "Sólo se permite consultar la foto propia" });
      }
      const [[perfil]] = await db.query("SELECT foto_archivo FROM usuario WHERE id = ?", [userId]);
      if (!perfil) return res.status(404).json({ success: false, message: "Usuario no encontrado" });
      res.set("Cache-Control", "no-store");
      return res.status(200).json({
        success: true,
        data: { foto_data: await fotoCredencialDataUri(perfil.foto_archivo) }
      });
    }

    let objetivo;
    try {
      objetivo = await cargarUsuarioObjetivo(db, userId, { actor: cabecera });
    } catch (error) {
      if (error?.statusCode === 404) {
        return res.status(404).json({ success: false, message: "Usuario no encontrado" });
      }
      throw error;
    }
    if (!puedeGestionarUsuario(cabecera, objetivo)) {
      return res.status(403).json({
        success: false,
        message: "No tienes permisos para ver este usuario"
      });
    }

    // Obtener datos del usuario
    const [usuario] = await db.query(
      `SELECT
        u.id,
        u.rol_id,
        u.area_turismo,
        u.area_coseguro,
        u.modulo_turismo,
        u.modulo_coseguro,
        u.modulo_olimpiadas,
        u.departamental_id,
        d.nombre as departamental_nombre,
        u.tipo_persona_id,
        tp.nombre as tipo_persona_nombre,
        u.parentesco_id,
        p.nombre as parentesco_nombre,
        u.es_familiar,
        u.usuario_familiar_id,
        t.id as titular_id,
        t.nombre as titular_nombre,
        t.apellido as titular_apellido,
        u.nombre,
        u.apellido,
        u.fecha_nacimiento,
        u.documento,
        u.email,
        u.telefono,
        u.direccion,
        u.dependencia_judicial,
        u.legajo,
        u.cuil,
        u.cbu,
        u.foto_archivo,
        u.habilitado,
        CASE WHEN u.password IS NOT NULL AND (COALESCE(r.nombre, '') <> 'invitado'
          OR (u.es_familiar = 'S' AND u.usuario_familiar_id IS NOT NULL)) THEN 1 ELSE 0 END as tiene_cuenta,
        r.nombre as rol_nombre
      FROM usuario u
      LEFT JOIN rol r ON r.id = u.rol_id
      LEFT JOIN tipo_persona tp ON tp.id = u.tipo_persona_id
      LEFT JOIN departamental d ON d.id = u.departamental_id
      LEFT JOIN parentesco p ON p.id = u.parentesco_id
      LEFT JOIN usuario t ON t.id = u.usuario_familiar_id
      WHERE u.id = ?`,
      [userId]
    );

    if (usuario.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Usuario no encontrado"
      });
    }

    const { titular_id: titularId, titular_nombre: titularNombre, titular_apellido: titularApellido, ...usuarioData } = usuario[0];
    // Familiar o acompañante: a quién pertenece el grupo.
    usuarioData.titular = titularId
      ? { id: titularId, nombre: titularNombre, apellido: titularApellido }
      : null;
    // true si la persona inicia sesión con su DNI (misma condición que /signin):
    // cambiarle el DNI le cambia el usuario de ingreso.
    usuarioData.tiene_cuenta = Number(usuarioData.tiene_cuenta) === 1;
    // Campos que quien consulta puede modificar con PUT /configuracion/usuario/:id.
    usuarioData.campos_editables = [...camposEditablesUsuario(cabecera, objetivo)];

    // Si tiene foto, prepararla para envío (como base64 o URL)
    if (usuarioData.foto_archivo) {
      usuarioData.foto_data = await fotoCredencialDataUri(usuarioData.foto_archivo);
    }

    res.status(200).json({
      success: true,
      data: usuarioData
    });

  } catch (error) {
    registrarErrorRuta(error);
    res.status(500).json({
      success: false,
      message: "Error al obtener datos del usuario"
    });
  }
});

// PUT /configuracion/usuario/:id - Actualizar datos del usuario
// Permisos por rol, validaciones, DNI único, historial estricto y propagación a
// otros módulos viven en services/usuarios-datos.js (actualizarDatosUsuario).
// Acá sólo se resuelve la foto (multer + S3) y se arma la respuesta, que suma a
// { success, message } los arrays cambios, propagaciones, advertencias y
// reservasAfectadas.
router.put("/configuracion/usuario/:id", verifyToken, manejarUploadFotoPerfil, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);
    const userId = normalizarIdPositivo(req.params.id);

    // Validar que el ID sea válido
    if (!userId) {
      return res.status(400).json({
        success: false,
        message: "ID de usuario inválido"
      });
    }

    let connection;
    let fotoNuevaSubida = null;
    try {
      connection = await mysqlConnection.promise().getConnection();
      await connection.beginTransaction();

      const cambios = extraerCambiosUsuario(req.body);
      const quitarFoto = normalizarBoolean(req.body?.quitar_foto);

      if (req.file || quitarFoto) {
        // Se autoriza antes de subir nada a S3.
        const { objetivo, permitidos } = await autorizarEdicionUsuario(connection, cabecera, userId);
        if (!permitidos.has("foto_archivo")) {
          const error = crearErrorNegocio("No tenés permiso para modificar la foto de este usuario", 403, "CAMPO_NO_PERMITIDO");
          error.campo = "foto_archivo";
          throw error;
        }
        if (req.file) {
          try {
            const fotoHash = crypto.randomBytes(16).toString('hex');
            const extension = getSafeFileExtension(req.file.originalname, req.file.mimetype);
            const nombreArchivo = `perfil_${fotoHash}.${extension}`;
            await uploadBufferToS3({
              key: nombreArchivo,
              buffer: req.file.buffer,
              contentType: req.file.mimetype || getMimeTypeFromFileName(nombreArchivo, "image/jpeg"),
            });
            fotoNuevaSubida = nombreArchivo;
            // Nota: NO borramos la foto anterior según requerimiento
            cambios.foto_archivo = nombreArchivo;
          } catch (fotoError) {
            console.error('Error guardando foto:', fotoError);
            await connection.rollback();
            return res.status(500).json({
              success: false,
              message: "Error al guardar la foto"
            });
          }
        } else if (objetivo.foto_archivo) {
          // Quitar la foto de perfil (el objeto en S3 se conserva, igual que al
          // reemplazarla)
          cambios.foto_archivo = null;
        }
      }

      const resultado = await actualizarDatosUsuario(connection, {
        actor: cabecera,
        usuarioId: userId,
        cambios,
        contexto: { origen: "configuracion", ...contextoDesdeRequest(req) },
      });

      // Si no hay cambios, retornar
      if (resultado.cambios.length === 0) {
        await connection.rollback();
        return res.status(200).json({
          success: true,
          message: "No hay cambios para actualizar",
          ...resumenResultado(resultado)
        });
      }

      await connection.commit();
      fotoNuevaSubida = null;

      res.status(200).json({
        success: true,
        message: "Usuario actualizado correctamente",
        ...resumenResultado(resultado)
      });

    } catch (updateError) {
      if (connection) {
        await connection.rollback();
      }
      if (fotoNuevaSubida) {
        try {
          await deleteFileFromS3(fotoNuevaSubida);
        } catch (deleteError) {
          console.error("No se pudo limpiar la foto nueva tras revertir el usuario", deleteError?.name || deleteError?.code);
        }
      }
      throw updateError;
    } finally {
      if (connection) {
        connection.release();
      }
    }

  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json(cuerpoErrorUsuario(error));
    }
    if (error?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ success: false, message: "Ya existe un usuario con esos datos" });
    }
    res.status(500).json({
      success: false,
      message: "Error al actualizar el usuario"
    });
  }
});

// POST /configuracion/usuario - Crear nuevo usuario
router.post("/configuracion/usuario", verifyToken, manejarUploadFotoPerfil, async (req, res) => {
  try {
    const cabecera = JSON.parse(req.data.data);

    // Verificar permisos - solo admin y departamental pueden crear usuarios
    if (cabecera.rol !== "admin" && cabecera.rol !== "departamental") {
      return res.status(403).json({
        success: false,
        message: "No tienes permisos para crear usuarios"
      });
    }

    const nombreNormalizado = normalizarTexto(req.body?.nombre);
    const apellidoNormalizado = normalizarTexto(req.body?.apellido);
    const emailNormalizado = normalizarTexto(req.body?.email).toLowerCase();
    const documentoTexto = normalizarTexto(req.body?.documento);
    const passwordTexto = typeof req.body?.password === "string" ? req.body.password : "";

    // Estos límites reflejan el esquema actual y evitan truncados/coerciones de MySQL.
    if (!nombreNormalizado || nombreNormalizado.length > 45
      || !apellidoNormalizado || apellidoNormalizado.length > 45
      || !emailNormalizado || emailNormalizado.length > 45
      || !esDniValido(documentoTexto)
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNormalizado)
      || passwordTexto.length < 8 || passwordTexto.length > 128) {
      return res.status(400).json({
        success: false,
        message: "Nombre, apellido, email, documento y contraseña son inválidos"
      });
    }
    const documentoValor = Number(documentoTexto);

    let connection;
    let nombreArchivo = null;
    try {
      connection = await mysqlConnection.promise().getConnection();
      await connection.beginTransaction();

      // Determinar qué campos puede asignar según el rol
      let camposPermitidos = [];
      let valorDefectoRol = null;
      let valorDefectoDepartamental = null;
      let rolEfectivo = null;
      let departamentalEfectiva = null;
      let tipoPersonaEfectivo = null;
      let fechaNacimientoEfectiva = null;

      if (cabecera.rol === "admin") {
        camposPermitidos = [
          'rol_id', 'area_turismo', 'area_coseguro', 'modulo_turismo', 'modulo_coseguro', 'modulo_olimpiadas',
          'departamental_id', 'tipo_persona_id', 'nombre', 'apellido',
          'fecha_nacimiento', 'documento', 'password', 'email', 'telefono', 'direccion', 'dependencia_judicial',
          'legajo', 'cuil', 'cbu', 'foto_archivo', 'habilitado'
        ];
      } else if (cabecera.rol === "departamental") {
        // Departamental puede crear usuarios pero con restricciones
        camposPermitidos = [
          'tipo_persona_id', 'nombre', 'apellido', 'fecha_nacimiento',
          'documento', 'password', 'email', 'telefono', 'direccion', 'dependencia_judicial', 'legajo',
          'modulo_turismo', 'modulo_coseguro', 'modulo_olimpiadas',
          'cuil', 'cbu', 'foto_archivo', 'habilitado'
        ];
        // Asignar automáticamente rol afiliado y su departamento
        const [rolAfiliado] = await connection.query(
          "SELECT id FROM rol WHERE nombre = 'afiliado' LIMIT 1"
        );
        if (rolAfiliado.length > 0) {
          valorDefectoRol = rolAfiliado[0].id;
          rolEfectivo = "afiliado";
        }
        const [usuarioDepartamental] = await connection.query(
          "SELECT departamental_id FROM usuario WHERE id = ? LIMIT 1",
          [cabecera.id]
        );
        valorDefectoDepartamental = normalizarIdPositivo(usuarioDepartamental[0]?.departamental_id);
        if (!valorDefectoDepartamental) {
          throw crearErrorNegocio("El usuario departamental no tiene una departamental válida asignada", 409);
        }
      }

      // Preparar campos para insertar
      const insertFields = [];
      const insertPlaceholders = [];
      const insertValues = [];
      const cambios = [];

      const formatearFecha = (fecha) => formatearFechaSQL(fecha);

      // Procesar rol_id
      if (camposPermitidos.includes('rol_id') && req.body.rol_id !== undefined) {
        const nuevoValor = normalizarIdPositivo(req.body.rol_id);
        if (nuevoValor === null) throw crearErrorNegocio("Rol inválido", 400);
        const [rolesValidos] = await connection.query("SELECT nombre FROM rol WHERE id = ?", [nuevoValor]);
        if (rolesValidos.length === 0) throw crearErrorNegocio("Rol inexistente", 400);
        rolEfectivo = rolesValidos[0].nombre;
        insertFields.push('rol_id');
        insertPlaceholders.push('?');
        insertValues.push(nuevoValor);
        cambios.push({
          campo: 'rol_id',
          valorAnterior: null,
          valorNuevo: nuevoValor
        });
      } else if (valorDefectoRol !== null) {
        insertFields.push('rol_id');
        insertPlaceholders.push('?');
        insertValues.push(valorDefectoRol);
        cambios.push({
          campo: 'rol_id',
          valorAnterior: null,
          valorNuevo: valorDefectoRol
        });
      } else {
        throw crearErrorNegocio("El rol es obligatorio", 400);
      }

      // Procesar departamental_id
      if (camposPermitidos.includes('departamental_id') && req.body.departamental_id !== undefined) {
        const nuevoValor = req.body.departamental_id === "" ? null : normalizarIdPositivo(req.body.departamental_id);
        if (req.body.departamental_id !== "" && nuevoValor === null) {
          throw crearErrorNegocio("Departamental inválida", 400);
        }
        if (nuevoValor !== null) {
          const [departamentalesValidas] = await connection.query(
            "SELECT id FROM departamental WHERE id = ? AND habilitado = 'Y'",
            [nuevoValor]
          );
          if (departamentalesValidas.length === 0) throw crearErrorNegocio("Departamental inexistente o deshabilitada", 400);
        }
        departamentalEfectiva = nuevoValor;
        insertFields.push('departamental_id');
        insertPlaceholders.push('?');
        insertValues.push(nuevoValor);
        cambios.push({
          campo: 'departamental_id',
          valorAnterior: null,
          valorNuevo: nuevoValor
        });
      } else if (valorDefectoDepartamental !== null) {
        departamentalEfectiva = valorDefectoDepartamental;
        insertFields.push('departamental_id');
        insertPlaceholders.push('?');
        insertValues.push(valorDefectoDepartamental);
        cambios.push({
          campo: 'departamental_id',
          valorAnterior: null,
          valorNuevo: valorDefectoDepartamental
        });
      }

      // Procesar tipo_persona_id
      if (camposPermitidos.includes('tipo_persona_id') && req.body.tipo_persona_id !== undefined) {
        const nuevoValor = req.body.tipo_persona_id === "" ? null : normalizarIdPositivo(req.body.tipo_persona_id);
        if (req.body.tipo_persona_id !== "" && nuevoValor === null) {
          throw crearErrorNegocio("Tipo de persona inválido", 400);
        }
        if (nuevoValor !== null) {
          const [tiposValidos] = await connection.query("SELECT id FROM tipo_persona WHERE id = ?", [nuevoValor]);
          if (tiposValidos.length === 0) throw crearErrorNegocio("Tipo de persona inexistente", 400);
        }
        tipoPersonaEfectivo = nuevoValor;
        insertFields.push('tipo_persona_id');
        insertPlaceholders.push('?');
        insertValues.push(nuevoValor);
        cambios.push({
          campo: 'tipo_persona_id',
          valorAnterior: null,
          valorNuevo: nuevoValor
        });
      }

      if (rolEfectivo === "afiliado" && (!departamentalEfectiva || !tipoPersonaEfectivo)) {
        throw crearErrorNegocio("Los afiliados requieren departamental y tipo de persona válidos", 400);
      }

      // Procesar áreas habilitadas (solo staff departamental / admin-central)
      for (const campoArea of ['area_turismo', 'area_coseguro']) {
        if (camposPermitidos.includes(campoArea) && req.body[campoArea] !== undefined) {
          const nuevoValor = normalizarBooleanoBinarioEstricto(req.body[campoArea]);
          if (nuevoValor === null) throw crearErrorNegocio(`El valor de ${campoArea} es inválido`, 400);
          insertFields.push(campoArea);
          insertPlaceholders.push('?');
          insertValues.push(nuevoValor);
          cambios.push({
            campo: campoArea,
            valorAnterior: null,
            valorNuevo: nuevoValor
          });
        }
      }

      for (const campoModulo of ['modulo_turismo', 'modulo_coseguro', 'modulo_olimpiadas']) {
        if (camposPermitidos.includes(campoModulo) && req.body[campoModulo] !== undefined) {
          const nuevoValor = normalizarBooleanoBinarioEstricto(req.body[campoModulo]);
          if (nuevoValor === null) throw crearErrorNegocio(`El valor de ${campoModulo} es inválido`, 400);
          insertFields.push(campoModulo);
          insertPlaceholders.push('?');
          insertValues.push(nuevoValor);
          cambios.push({ campo: campoModulo, valorAnterior: null, valorNuevo: nuevoValor });
        }
      }

      // Procesar nombre (requerido)
      insertFields.push('nombre');
      insertPlaceholders.push('?');
      insertValues.push(nombreNormalizado);
      cambios.push({
        campo: 'nombre',
        valorAnterior: null,
        valorNuevo: nombreNormalizado
      });

      // Procesar apellido (requerido)
      insertFields.push('apellido');
      insertPlaceholders.push('?');
      insertValues.push(apellidoNormalizado);
      cambios.push({
        campo: 'apellido',
        valorAnterior: null,
        valorNuevo: apellidoNormalizado
      });

      // Procesar fecha_nacimiento
      if (camposPermitidos.includes('fecha_nacimiento') && req.body.fecha_nacimiento !== undefined) {
        const fechaFormateada = formatearFecha(req.body.fecha_nacimiento);
        if (!fechaFormateada || calcularEdadEnFecha(fechaFormateada, obtenerFechaCivilHoyArgentina()) === null) {
          throw crearErrorNegocio("Fecha de nacimiento inválida", 400);
        }
        insertFields.push('fecha_nacimiento');
        insertPlaceholders.push('?');
        insertValues.push(fechaFormateada);
        fechaNacimientoEfectiva = fechaFormateada;
        cambios.push({
          campo: 'fecha_nacimiento',
          valorAnterior: null,
          valorNuevo: fechaFormateada
        });
      }
      if (rolEfectivo === "afiliado" && !fechaNacimientoEfectiva) {
        throw crearErrorNegocio("La fecha de nacimiento es obligatoria para afiliados", 400);
      }

      // Procesar documento (requerido)
      insertFields.push('documento');
      insertPlaceholders.push('?');
      insertValues.push(documentoValor);
      cambios.push({
        campo: 'documento',
        valorAnterior: null,
        valorNuevo: documentoValor
      });

      // Procesar email (requerido)
      insertFields.push('email');
      insertPlaceholders.push('?');
      insertValues.push(emailNormalizado);
      cambios.push({
        campo: 'email',
        valorAnterior: null,
        valorNuevo: emailNormalizado
      });

      // Verificar si el email ya existe
      const [emailExistente] = await connection.query(
        "SELECT id FROM usuario WHERE email = ?",
        [emailNormalizado]
      );

      if (emailExistente.length > 0) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Ya existe un usuario con este email"
        });
      }

      // Procesar telefono
      if (camposPermitidos.includes('telefono') && req.body.telefono !== undefined) {
        const telefono = normalizarTexto(req.body.telefono) || null;
        if (telefono && telefono.length > 15) throw crearErrorNegocio("Teléfono inválido", 400);
        insertFields.push('telefono');
        insertPlaceholders.push('?');
        insertValues.push(telefono);
        cambios.push({
          campo: 'telefono',
          valorAnterior: null,
          valorNuevo: telefono
        });
      }

      for (const campoContacto of ['direccion', 'dependencia_judicial']) {
        if (camposPermitidos.includes(campoContacto) && req.body[campoContacto] !== undefined) {
          const valor = normalizarTexto(req.body[campoContacto]) || null;
          if (valor && valor.length > 50) {
            throw crearErrorNegocio(
              campoContacto === 'direccion' ? "Dirección inválida" : "Dependencia judicial inválida",
              400
            );
          }
          insertFields.push(campoContacto);
          insertPlaceholders.push('?');
          insertValues.push(valor);
          cambios.push({ campo: campoContacto, valorAnterior: null, valorNuevo: valor });
        }
      }

      // Procesar legajo
      if (camposPermitidos.includes('legajo') && req.body.legajo !== undefined) {
        const legajo = normalizarTexto(req.body.legajo) || null;
        if (legajo && legajo.length > 45) throw crearErrorNegocio("Legajo inválido", 400);
        insertFields.push('legajo');
        insertPlaceholders.push('?');
        insertValues.push(legajo);
        cambios.push({
          campo: 'legajo',
          valorAnterior: null,
          valorNuevo: legajo
        });
      }

      for (const [campo, longitud] of [["cuil", 11], ["cbu", 22]]) {
        if (camposPermitidos.includes(campo) && req.body[campo] !== undefined) {
          const valor = normalizarTexto(req.body[campo]) || null;
          const valido = valor === null || (campo === "cuil" ? validarCuitCuil(valor) : validarCbu(valor));
          if (!valido || (valor !== null && valor.length !== longitud)) {
            throw crearErrorNegocio(`${campo.toUpperCase()} inválido`, 400);
          }
          insertFields.push(campo);
          insertPlaceholders.push('?');
          insertValues.push(valor);
          cambios.push({ campo, valorAnterior: null, valorNuevo: valor });
        }
      }

      // Procesar habilitado (por defecto true)
      if (camposPermitidos.includes('habilitado')) {
        const habilitadoValor = req.body.habilitado === undefined
          ? "Y"
          : normalizarSiNoEstricto(req.body.habilitado);
        if (habilitadoValor === null) throw crearErrorNegocio("El estado habilitado es inválido", 400);
        insertFields.push('habilitado');
        insertPlaceholders.push('?');
        insertValues.push(habilitadoValor);
        cambios.push({
          campo: 'habilitado',
          valorAnterior: null,
          valorNuevo: habilitadoValor
        });
      }

      // Procesar password (si viene, sino generar una por defecto o dejarla opcional)
      if (camposPermitidos.includes('password')) {
        validarPassword(passwordTexto, rolEfectivo, documentoValor);
        const passwordHash = await bcryptjs.hash(passwordTexto, 8);
        insertFields.push('password');
        insertPlaceholders.push('?');
        insertValues.push(passwordHash);
        cambios.push({
          campo: 'password',
          valorAnterior: null,
          valorNuevo: '[ESTABLECIDO]'
        });
      }

      // Procesar foto si viene
      if (camposPermitidos.includes('foto_archivo') && req.file) {
        try {
          // Generar nombre único para la foto
          const fotoHash = crypto.randomBytes(16).toString('hex');
          const extension = getSafeFileExtension(req.file.originalname, req.file.mimetype);
          nombreArchivo = `perfil_${fotoHash}.${extension}`;
          await uploadBufferToS3({
            key: nombreArchivo,
            buffer: req.file.buffer,
            contentType: req.file.mimetype || getMimeTypeFromFileName(nombreArchivo, "image/jpeg"),
          });

          insertFields.push('foto_archivo');
          insertPlaceholders.push('?');
          insertValues.push(nombreArchivo);
          cambios.push({
            campo: 'foto_archivo',
            valorAnterior: null,
            valorNuevo: nombreArchivo
          });
        } catch (fotoError) {
          console.error('Error guardando foto:', fotoError);
          await connection.rollback();
          return res.status(500).json({
            success: false,
            message: "Error al guardar la foto"
          });
        }
      }

      // Ejecutar inserción
      const insertQuery = `INSERT INTO usuario (${insertFields.join(', ')}) VALUES (${insertPlaceholders.join(', ')})`;
      const [result] = await connection.query(insertQuery, insertValues);

      const nuevoUsuarioId = result.insertId;

      // Registrar en el historial
      if (cambios.length > 0) {
        await registrarHistorial(
          connection,
          nuevoUsuarioId,
          'CREATE',
          'usuario',
          cabecera.id,
          req,
          cambios,
          'Creación de nuevo usuario'
        );
      }

      await connection.commit();
      nombreArchivo = null;

      res.status(201).json({
        success: true,
        message: "Usuario creado correctamente",
        data: {
          id: nuevoUsuarioId
        }
      });

    } catch (createError) {
      if (connection) {
        await connection.rollback();
      }
      if (nombreArchivo) {
        try {
          await deleteFileFromS3(nombreArchivo);
        } catch (deleteError) {
          console.error("No se pudo limpiar la foto del usuario no creado", deleteError?.name || deleteError?.code);
        }
      }
      throw createError;
    } finally {
      if (connection) {
        connection.release();
      }
    }

  } catch (error) {
    registrarErrorRuta(error);
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    if (error?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ success: false, message: "Ya existe un usuario con esos datos" });
    }
    res.status(500).json({
      success: false,
      message: "Error al crear el usuario"
    });
  }
});

function verifyToken(req, res, next) {
  return verificarTokenConAutorizacionActual({
    req,
    res,
    next,
    jwt,
    jwtSecret: process.env.JWT_SECRET,
    db: mysqlConnection.promise(),
    mensajeAuthorization: "No autorizado",
  });
}

router.__test = Object.freeze({
  darDeBajaTarifasTemporada,
  leerReglasAdicionalesPayload,
  quitarAdicionalesPorTramo,
  errorNegocioPreciosAdicionales,
  cuerpoErrorNegocio,
  resumenHistorialReglasAdicionales,
  adicionalesConPrecioPisado,
});

// Recepción utiliza las mismas reglas y bloqueos que el formulario de Turismo.
router.negocioRecepcion = { calcularTarifaBaseReserva, calcularAdicionalesReserva, guardarAdicionalesReserva,
  obtenerUsuarioPrincipalFamilia, crearOBuscarUsuariosReserva, insertarTarifasFamiliaresCalculadas,
  bloquearYValidarDisponibilidadReserva, asignarNumeroParcelaCamping, validarNumeroParcelaCampingExistente,
  archivarVersionReservaAntesDeReemplazo, cerrarGuardiaArchivoReserva, aplicarDescuentosReserva, guardarReservaDescuentos };
module.exports = router;
