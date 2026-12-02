'use strict';

// Coseguro: categorías generales del afiliado, notas internas y nomenclador odontológico.
//
//   node scripts/migrar-coseguro-categorias-odontologia.js                 → revisa develop (no cambia nada)
//   node scripts/migrar-coseguro-categorias-odontologia.js --apply --confirm=COSEGURO_CATEGORIAS_ODONTOLOGIA
//   … --target=production --allow-production --puerto-tunel=<puerto>      → producción por el túnel SSH
//
// Es idempotente: se puede volver a correr. Los aranceles iniciales sólo se cargan si el
// nomenclador está vacío, así una segunda corrida no pisa los valores que actualizó el
// auditor. Las tablas nuevas reciben GRANT DML para `miajb_runtime`, la cuenta con la que
// corre el backend (sin eso cada endpoint nuevo responde 500).

const fs = require('node:fs');
const net = require('node:net');
const mysql = require('mysql2/promise');
const { parsearArgumentos, obtenerEntornos, crearOpcionesConexion } = require('./migrar-webauthn-v1');
const { ARANCELES_INICIALES, VIGENCIA_INICIAL } = require('../api/data/coseguro-odontologia-aranceles');

const CONFIRMACION = 'COSEGURO_CATEGORIAS_ODONTOLOGIA';
const USUARIO_RUNTIME = 'miajb_runtime';

const COLUMNAS_SOLICITUD = [
  ['categoria_codigo', "VARCHAR(20) NULL COMMENT 'Categoría general elegida por el afiliado (rubro del plan 631)'"],
  ['clasificacion_pendiente', "TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = falta que el personal clasifique la prestación'"],
];

const TABLAS = [
  ['coseguro_nota_interna', `CREATE TABLE coseguro_nota_interna (
    id INT NOT NULL AUTO_INCREMENT,
    solicitud_id INT NOT NULL,
    usuario_id INT NOT NULL,
    usuario_rol VARCHAR(30) DEFAULT NULL,
    mensaje TEXT NOT NULL,
    estado_id INT DEFAULT NULL COMMENT 'Estado de la solicitud al momento de la nota',
    fecha_creacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_cos_nota_solicitud (solicitud_id),
    CONSTRAINT fk_cos_nota_solicitud FOREIGN KEY (solicitud_id) REFERENCES coseguro_solicitud (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    COMMENT='Notas del personal sobre un reintegro: nunca se muestran al afiliado'`],
  ['coseguro_odonto_prestacion', `CREATE TABLE coseguro_odonto_prestacion (
    id INT NOT NULL AUTO_INCREMENT,
    codigo VARCHAR(20) NOT NULL COMMENT 'Código del nomenclador: no cambia',
    nombre VARCHAR(160) NOT NULL,
    importe DECIMAL(12,2) NOT NULL DEFAULT 0,
    vigente_desde DATE DEFAULT NULL COMMENT 'Desde cuándo rige el importe actual',
    activo TINYINT(1) NOT NULL DEFAULT 1,
    orden INT NOT NULL DEFAULT 0,
    fecha_creacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fecha_modificacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_cos_odonto_codigo (codigo)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    COMMENT='Nomenclador odontológico: código fijo, importe actualizable'`],
  ['coseguro_odonto_prestacion_historial', `CREATE TABLE coseguro_odonto_prestacion_historial (
    id INT NOT NULL AUTO_INCREMENT,
    prestacion_id INT NOT NULL,
    usuario_id INT DEFAULT NULL,
    campo VARCHAR(30) NOT NULL,
    valor_anterior VARCHAR(200) DEFAULT NULL,
    valor_nuevo VARCHAR(200) DEFAULT NULL,
    vigente_desde DATE DEFAULT NULL,
    fecha DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_cos_odonto_hist_prestacion (prestacion_id),
    CONSTRAINT fk_cos_odonto_hist_prestacion FOREIGN KEY (prestacion_id) REFERENCES coseguro_odonto_prestacion (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`],
  ['coseguro_solicitud_odonto', `CREATE TABLE coseguro_solicitud_odonto (
    id INT NOT NULL AUTO_INCREMENT,
    solicitud_id INT NOT NULL,
    prestacion_id INT NOT NULL,
    codigo VARCHAR(20) NOT NULL COMMENT 'Foto del código al imputar',
    nombre VARCHAR(160) NOT NULL COMMENT 'Foto del nombre al imputar',
    cantidad INT NOT NULL DEFAULT 1,
    importe_unitario DECIMAL(12,2) NOT NULL COMMENT 'Foto del arancel al imputar',
    detalle VARCHAR(160) DEFAULT NULL COMMENT 'Pieza dental u otra aclaración',
    usuario_id INT DEFAULT NULL,
    fecha_creacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_cos_sol_odonto_solicitud (solicitud_id),
    KEY idx_cos_sol_odonto_prestacion (prestacion_id),
    CONSTRAINT fk_cos_sol_odonto_solicitud FOREIGN KEY (solicitud_id) REFERENCES coseguro_solicitud (id) ON DELETE CASCADE,
    CONSTRAINT fk_cos_sol_odonto_prestacion FOREIGN KEY (prestacion_id) REFERENCES coseguro_odonto_prestacion (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    COMMENT='Códigos del nomenclador imputados a cada reintegro odontológico'`],
];

const SIN_PERMISO = new Set([
  'ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR',
  'ER_SPECIFIC_ACCESS_DENIED_ERROR', 'ER_CANT_CREATE_USER_WITH_GRANT', 'ER_NONEXISTING_GRANT', 'ER_PASSWORD_NO_MATCH',
]);

async function cuentasRuntime(db) {
  try {
    const [filas] = await db.query('SELECT user, host FROM mysql.user WHERE user = ?', [USUARIO_RUNTIME]);
    return filas.map((fila) => ({ user: fila.user, host: fila.host }));
  } catch (error) {
    if (!SIN_PERMISO.has(error.code)) throw error;
    return null;
  }
}

async function tablasPresentes(db) {
  const [filas] = await db.query(
    `SELECT TABLE_NAME AS tabla FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${TABLAS.map(() => '?').join(',')})`,
    TABLAS.map(([nombre]) => nombre)
  );
  return new Set(filas.map((fila) => fila.tabla));
}

async function migrar(db, aplicar) {
  const [solicitudes] = await db.query(
    "SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coseguro_solicitud'"
  );
  if (Number(solicitudes[0].total) !== 1) throw new Error('Falta la tabla coseguro_solicitud: corré antes la migración de coseguro');

  const [columnas] = await db.query(
    `SHOW COLUMNS FROM coseguro_solicitud WHERE Field IN (${COLUMNAS_SOLICITUD.map(() => '?').join(',')})`,
    COLUMNAS_SOLICITUD.map(([nombre]) => nombre)
  );
  const existentes = new Set(columnas.map((columna) => columna.Field));
  const columnasFaltantes = COLUMNAS_SOLICITUD.filter(([nombre]) => !existentes.has(nombre));
  if (aplicar && columnasFaltantes.length) {
    await db.query(`ALTER TABLE coseguro_solicitud ${columnasFaltantes.map(([nombre, definicion]) => `ADD COLUMN ${nombre} ${definicion}`).join(', ')}`);
  }

  const presentes = await tablasPresentes(db);
  const tablasFaltantes = TABLAS.filter(([nombre]) => !presentes.has(nombre));
  if (aplicar) for (const [, sql] of tablasFaltantes) await db.query(sql);

  // Aranceles iniciales: sólo con el nomenclador vacío.
  let arancelesPorCargar = ARANCELES_INICIALES.length;
  if (presentes.has('coseguro_odonto_prestacion') || aplicar) {
    const [[conteo]] = await db.query('SELECT COUNT(*) AS total FROM coseguro_odonto_prestacion');
    arancelesPorCargar = Number(conteo.total) === 0 ? ARANCELES_INICIALES.length : 0;
    if (aplicar && arancelesPorCargar) {
      await db.beginTransaction();
      try {
        for (const arancel of ARANCELES_INICIALES) {
          await db.query(
            'INSERT INTO coseguro_odonto_prestacion (codigo, nombre, importe, vigente_desde, orden) VALUES (?, ?, ?, ?, ?)',
            [arancel.codigo, arancel.nombre, arancel.importe, VIGENCIA_INICIAL, arancel.orden]
          );
        }
        await db.commit();
      } catch (error) { await db.rollback(); throw error; }
    }
  }

  // Permisos del backend sobre las tablas nuevas.
  const cuentas = await cuentasRuntime(db);
  const [[sesion]] = await db.query('SELECT CURRENT_USER() AS usuario, DATABASE() AS base');
  const permisos = { cuentas: cuentas ? cuentas.map((cuenta) => `${cuenta.user}@${cuenta.host}`) : null, otorgados: 0, aviso: null };
  if (String(sesion.usuario).startsWith(`${USUARIO_RUNTIME}@`)) {
    permisos.aviso = 'Conectado como la cuenta runtime: no puede otorgarse permisos a sí misma';
  } else if (!cuentas) {
    permisos.aviso = 'La cuenta conectada no puede leer mysql.user: otorgá los permisos con la cuenta administrativa';
  } else if (aplicar) {
    for (const cuenta of cuentas) {
      for (const [tabla] of TABLAS) {
        await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${db.escapeId(sesion.base)}.${db.escapeId(tabla)} TO ${db.escape(cuenta.user)}@${db.escape(cuenta.host)}`);
        permisos.otorgados += 1;
      }
    }
  }

  return {
    columnas: columnasFaltantes.map(([nombre]) => nombre),
    tablas: tablasFaltantes.map(([nombre]) => nombre),
    aranceles: arancelesPorCargar,
    permisos,
  };
}

async function main() {
  const opciones = parsearArgumentos();
  if (opciones.target === 'all') throw new Error('Indicá un solo destino: --target=develop o --target=production');
  if (opciones.target !== 'develop' && !opciones.allowProduction) throw new Error('Producción requiere --allow-production');
  if (opciones.apply && opciones.confirmacion !== CONFIRMACION) throw new Error(`Aplicar requiere --confirm=${CONFIRMACION}`);
  const puerto = process.argv.find((argumento) => argumento.startsWith('--puerto-tunel='))?.split('=')[1];
  if (puerto !== undefined && (!/^\d{1,5}$/.test(puerto) || Number(puerto) < 1 || Number(puerto) > 65535)) throw new Error('Puerto de túnel inválido');
  const base = process.argv.find((argumento) => argumento.startsWith('--base='))?.split('=')[1];
  if (base !== undefined && (opciones.target !== 'develop' || !/^[A-Za-z0-9_]{1,64}$/.test(base))) throw new Error('--base sólo se admite en develop y con un nombre simple');

  for (const entorno of obtenerEntornos(opciones, fs.readFileSync(opciones.envFile, 'utf8'))) {
    const config = crearOpcionesConexion(entorno.config);
    if (base) config.database = base;
    if (puerto) config.stream = () => net.connect({ host: '127.0.0.1', port: Number(puerto) });
    if (config.ssl && entorno.config.DB_SSL_MODE === 'verify-full') config.ssl.verifyIdentity = true;
    const db = await mysql.createConnection(config);
    try {
      const [[lock]] = await db.query("SELECT GET_LOCK('ajb:coseguro-categorias-odontologia', 15) AS adquirido");
      if (Number(lock.adquirido) !== 1) throw new Error('Hay otra migración de coseguro en curso');
      const resultado = await migrar(db, opciones.apply);
      console.log(JSON.stringify({ entorno: entorno.nombre, modo: opciones.apply ? 'apply' : 'check', ...resultado }));
    } finally { await db.end(); }
  }
}

if (require.main === module) main().catch((error) => { console.error(error.code || error.message); process.exitCode = 1; });
module.exports = { migrar, TABLAS, COLUMNAS_SOLICITUD };
