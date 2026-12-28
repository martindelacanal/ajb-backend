"use strict";

// Caché de lectura separada de predio.db. No participa en el outbox ni en
// las copias completas que se hacen al confirmar operaciones comerciales.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { setImmediate: ceder } = require("node:timers/promises");
const U = require("./util");
const FORMATO_SITUACION = 2;

function crearPadronLocal(base, predioId) {
  const { DatabaseSync } = require("node:sqlite");
  const carpeta = path.join(base, "datos");
  const archivo = path.join(carpeta, "padron-miramar-" + U.id(predioId) + ".db");

  function leer(fn) {
    if (!fs.existsSync(archivo)) return null;
    const db = new DatabaseSync(archivo, { readOnly: true });
    try { return fn(db); }
    finally { db.close(); }
  }

  function tieneSituacion(db) {
    return db.prepare("PRAGMA user_version").get().user_version >= FORMATO_SITUACION;
  }

  function estado() {
    return leer(db => {
      const fila = db.prepare("SELECT version, fecha, total FROM version WHERE total = (SELECT COUNT(*) FROM persona)").get();
      // Una versión anterior de la app pudo recibir los campos nuevos sin
      // guardarlos. Mantener su copia, pero pedir todos los datos al reconectar.
      if (fila && !tieneSituacion(db)) fila.version = null;
      return fila;
    });
  }

  function buscar(_t, { numero, nombre, usuario_id, legajo }) {
    return leer(db => {
      const opcionales = tieneSituacion(db) ? "situacion, departamental_padron" : "NULL AS situacion, NULL AS departamental_padron";
      const select = "SELECT usuario_id, legajo, nombre, documento, departamental_id, afiliado, " + opcionales + " FROM persona WHERE ";
      if (usuario_id) return db.prepare(select + "usuario_id = ? AND legajo = ?").all(usuario_id, legajo);
      if (numero) return db.prepare(select + "(numero = ? OR dni = ?) ORDER BY nombre, legajo LIMIT 10").all(numero, numero);
      if (!nombre || nombre.length < 3) return [];
      return db.prepare(select + "instr(busqueda, ?) > 0 ORDER BY nombre, legajo LIMIT 10").all(U.normalizarBusqueda(nombre));
    }) || [];
  }

  async function instalar({ version, total, personas }, autorizado) {
    if (!Array.isArray(personas) || !total || total !== personas.length ||
        crypto.createHash("sha256").update(JSON.stringify(personas)).digest("hex") !== version) {
      throw new Error("El padrón recibido está incompleto");
    }
    fs.mkdirSync(carpeta, { recursive: true, mode: 0o700 });
    const temporal = archivo + "." + crypto.randomUUID() + ".tmp";
    let db;
    try {
      fs.closeSync(fs.openSync(temporal, "wx", 0o600));
      db = new DatabaseSync(temporal);
      db.exec("BEGIN; PRAGMA user_version = " + FORMATO_SITUACION + "; CREATE TABLE version (version TEXT, total INTEGER, fecha TEXT);" +
        "CREATE TABLE persona (usuario_id INTEGER, legajo TEXT, nombre TEXT, documento TEXT, departamental_id INTEGER, afiliado INTEGER," +
        " numero TEXT, dni TEXT, busqueda TEXT, situacion TEXT, departamental_padron TEXT, PRIMARY KEY (usuario_id, legajo));" +
        "CREATE INDEX ix_legajo ON persona(numero); CREATE INDEX ix_dni ON persona(dni)");
      const insertar = db.prepare("INSERT INTO persona VALUES (?,?,?,?,?,?,?,?,?,?,?)");
      for (const [i, p] of personas.entries()) {
        if (!Number.isSafeInteger(p.usuario_id) || p.usuario_id < 1 || !/^\d{1,9}$/.test(p.legajo) ||
            typeof p.nombre !== "string" || !p.nombre.trim() || p.nombre.length > 160 ||
            [p.situacion, p.departamental_padron].some(x => x != null && (typeof x !== "string" || x.length > 160)) ||
            (p.documento != null && !/^\d{1,12}$/.test(p.documento))) throw new Error("Ficha de padrón no válida");
        insertar.run(p.usuario_id, String(p.legajo), p.nombre, p.documento ?? null, p.departamental_id ?? null,
          p.afiliado == null ? null : Number(p.afiliado), String(Number(p.legajo)),
          p.documento ? String(Number(p.documento)) : null, U.normalizarBusqueda(p.nombre),
          p.situacion ?? null, p.departamental_padron ?? null);
        // El servidor debe seguir atendiendo cajas y renovando su permiso LAN
        // durante la carga. Hasta el reemplazo las lecturas ven la copia anterior.
        if (i % 500 === 0) {
          await ceder();
          if (!autorizado()) throw new Error("Cambió el servidor autorizado");
        }
      }
      db.prepare("INSERT INTO version VALUES (?, ?, ?)").run(version, total, U.fechaHora());
      db.exec("COMMIT");
      db.close();
      db = null;
      if (!autorizado()) throw new Error("Cambió el servidor autorizado");
      fs.renameSync(temporal, archivo);
    } finally {
      db?.close();
      fs.rmSync(temporal, { force: true });
    }
  }
  return { estado, buscar, instalar };
}

module.exports = { crearPadronLocal };
