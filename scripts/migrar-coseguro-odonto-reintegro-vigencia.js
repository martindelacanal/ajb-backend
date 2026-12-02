'use strict';

// Coseguro · odontología: porcentaje de reintegro sobre el arancel y cambios de arancel
// programados por fecha de vigencia.
//
//   node scripts/migrar-coseguro-odonto-reintegro-vigencia.js               → revisa develop (no cambia nada)
//   node scripts/migrar-coseguro-odonto-reintegro-vigencia.js --apply --confirm=COSEGURO_ODONTO_REINTEGRO_VIGENCIA
//   … --target=production --allow-production --puerto-tunel=<puerto>      → producción por el túnel SSH
//
// Va después de migrar-coseguro-categorias-odontologia.js (necesita sus tablas) y es
// idempotente. Las columnas nuevas admiten NULL: «sin porcentaje definido» es un estado
// válido, en el que el importe lo sigue decidiendo quien aprueba. La tabla nueva recibe
// GRANT DML para `miajb_runtime`, la cuenta con la que corre el backend.

const fs = require('node:fs');
const net = require('node:net');
const mysql = require('mysql2/promise');
const { parsearArgumentos, obtenerEntornos, crearOpcionesConexion } = require('./migrar-webauthn-v1');

const CONFIRMACION = 'COSEGURO_ODONTO_REINTEGRO_VIGENCIA';
const USUARIO_RUNTIME = 'miajb_runtime';

const COLUMNAS = [
  ['coseguro_odonto_prestacion', 'porcentaje_reintegro',
    "DECIMAL(5,2) NULL COMMENT 'Porcentaje del arancel que se reintegra; NULL = sin definir' AFTER importe"],
  ['coseguro_solicitud_odonto', 'porcentaje_reintegro',
    "DECIMAL(5,2) NULL COMMENT 'Foto del porcentaje de reintegro al imputar' AFTER importe_unitario"],
];

const TABLAS = [
  ['coseguro_odonto_arancel_programado', `CREATE TABLE coseguro_odonto_arancel_programado (
    id INT NOT NULL AUTO_INCREMENT,
    prestacion_id INT NOT NULL,
    importe DECIMAL(12,2) NOT NULL COMMENT 'Arancel que empieza a regir en vigente_desde',
    vigente_desde DATE NOT NULL,
    estado ENUM('PENDIENTE','APLICADO','CANCELADO') NOT NULL DEFAULT 'PENDIENTE',
    usuario_id INT DEFAULT NULL COMMENT 'Quién lo programó',
    fecha_creacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fecha_resolucion DATETIME DEFAULT NULL COMMENT 'Cuándo se aplicó o se canceló',
    resuelto_usuario_id INT DEFAULT NULL COMMENT 'Quién lo canceló o reemplazó (NULL si se aplicó solo)',
    PRIMARY KEY (id),
    KEY idx_cos_odonto_prog_estado (estado, vigente_desde),
    KEY idx_cos_odonto_prog_prestacion (prestacion_id, estado),
    CONSTRAINT fk_cos_odonto_prog_prestacion FOREIGN KEY (prestacion_id) REFERENCES coseguro_odonto_prestacion (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    COMMENT='Cambios de arancel odontológico con fecha futura: a lo sumo uno pendiente por código'`],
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

async function tablasPresentes(db, nombres) {
  const [filas] = await db.query(
    `SELECT TABLE_NAME AS tabla FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${nombres.map(() => '?').join(',')})`,
    nombres
  );
  return new Set(filas.map((fila) => fila.tabla));
}

async function migrar(db, aplicar) {
  const requeridas = [...new Set(COLUMNAS.map(([tabla]) => tabla))];
  const base = await tablasPresentes(db, requeridas);
  const ausentes = requeridas.filter((tabla) => !base.has(tabla));
  if (ausentes.length) throw new Error(`Faltan tablas (${ausentes.join(', ')}): corré antes migrar-coseguro-categorias-odontologia.js`);

  const columnasFaltantes = [];
  for (const [tabla, columna, definicion] of COLUMNAS) {
    const [existe] = await db.query(`SHOW COLUMNS FROM ${db.escapeId(tabla)} WHERE Field = ?`, [columna]);
    if (existe.length) continue;
    columnasFaltantes.push(`${tabla}.${columna}`);
    if (aplicar) await db.query(`ALTER TABLE ${db.escapeId(tabla)} ADD COLUMN ${columna} ${definicion}`);
  }

  const presentes = await tablasPresentes(db, TABLAS.map(([nombre]) => nombre));
  const tablasFaltantes = TABLAS.filter(([nombre]) => !presentes.has(nombre));
  if (aplicar) for (const [, sql] of tablasFaltantes) await db.query(sql);

  // Permisos del backend sobre la tabla nueva (las columnas heredan los de su tabla).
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

  return { columnas: columnasFaltantes, tablas: tablasFaltantes.map(([nombre]) => nombre), permisos };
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
module.exports = { migrar, TABLAS, COLUMNAS };
