"use strict";

// Un servidor que no puede preparar su grupo al arrancar tiene que volver a
// intentarlo solo. El 8/12/2026 Windows impidió lanzar el coordinador en la
// notebook de Miramar y el sistema quedó fuera de servicio hasta el siguiente
// reinicio, un día y medio después.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { once, EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { spawn } = require("node:child_process");
const { setTimeout: esperar } = require("node:timers/promises");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { crearSnapshotDirecta, aplicarPendiente } = require("../lib/respaldo-lan");
const { crearServicioLan } = require("../lib/servicio-lan");
const { respuesta } = require("../lib/http-lan");

const dirAppReal = path.join(__dirname, "..");
const ejecutable = process.platform === "win32" && fs.existsSync(path.join(dirAppReal, "windows", "ajb-quorum.exe"));
// Así falla spawn cuando Windows impide ejecutar el archivo: lanza en el acto.
const lanzamientoImpedido = () => Object.assign(new Error("spawn UNKNOWN"), { errno: -4094, code: "UNKNOWN", syscall: "spawn" });

async function hasta(fn, ms = 6000) {
  for (const limite = Date.now() + ms; Date.now() < limite;) {
    const resultado = await fn();
    if (resultado) return resultado;
    await esperar(20);
  }
  assert.fail("No ocurrió la recuperación esperada del respaldo local");
}

// Una notebook sola: su coordinador es simulado y ninguna otra PC del grupo
// acredita un servidor, así que nunca llega a tener mayoría.
async function notebookSola(t, { bloqueos = 0 } = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "ajb-preparacion-"));
  const base = path.join(raiz, "predio"), app = path.join(raiz, "app");
  fs.mkdirSync(path.join(base, "datos"), { recursive: true });
  fs.mkdirSync(path.join(app, "windows"), { recursive: true });
  fs.writeFileSync(path.join(app, "windows", "ajb-quorum.exe"), "simulado");
  const db = crearSqlite(path.join(base, "datos", "predio.db"), { predioId: 1 });
  asegurarEsquema(db);
  const pedidos = [];
  const sinServidor = http.createServer((req, res) => {
    pedidos.push(`${req.method} ${req.url.split("?")[0]}`);
    req.resume();
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ mensaje: "Sin servidor acreditado" }));
  });
  sinServidor.listen(0, "127.0.0.1");
  await once(sinServidor, "listening");
  const id = "a".repeat(64);
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const clavePublica = publicKey.export({ type: "spki", format: "pem" });
  const ha = { habilitado: true, grupoId: "grupo_preparacion", equipoId: id, nodoId: id, rolInstalacion: "Principal",
    clave: "1".repeat(64), claveDatos: "f".repeat(64), clavePublicaTestigo: clavePublica, permitirDegradado: false,
    miembros: [{ id, nombre: "Notebook", url: `http://127.0.0.1:${sinServidor.address().port}`, preferido: true }],
    quorum: { puerto: 29002, direccion: "127.0.0.1:29002", secreto: "e".repeat(64), bootstrap: [],
      clavePrivada: privateKey.export({ type: "pkcs8", format: "pem" }) } };
  const config = { predio_id: 1, respaldo_lan: ha };
  const control = { bloqueos, intentos: 0, superpuestos: 0 }, mensajes = [], procesos = [];
  const servicio = crearServicioLan({ base, dirApp: app, config, db, ha, log: m => mensajes.push(m),
    esperaPreparacion: () => 25,
    opcionesConsenso: {
      esperaInicio: () => 25,
      // El coordinador simulado no atiende pedidos: sin vigilancia nadie lo reinicia.
      intervaloVigilancia: 3600000,
      crearProceso() {
        // El supervisor reintenta todo lanzamiento que falla: la superposición
        // se anota acá y se comprueba al terminar la prueba.
        if (!procesos.every(p => p.cerrado)) control.superpuestos++;
        control.intentos++;
        if (control.bloqueos > 0) {
          control.bloqueos--;
          throw lanzamientoImpedido();
        }
        const p = new EventEmitter();
        p.stdout = new PassThrough(); p.stderr = new PassThrough();
        p.cerrar = () => { if (!p.cerrado) { p.cerrado = true; p.emit("close", 0); } };
        p.kill = () => { p.cerrar(); return true; };
        p.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); }, final(callback) { p.cerrar(); callback(); } });
        // Anuncia una dirección, como el real, y queda en marcha: alcanza para
        // comprobar cuántos se lanzan.
        p.stdout.write("127.0.0.1:9\n");
        procesos.push(p);
        return p;
      },
    } });
  t.after(async () => {
    servicio.detener();
    for (const p of procesos) p.cerrar();
    sinServidor.closeAllConnections?.();
    await new Promise(resolve => sinServidor.close(resolve));
    await esperar(60);
    db.cerrar();
    fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 5 });
    assert.equal(control.superpuestos, 0, "nunca hay dos coordinadores sobre el mismo diario");
  });
  return { servicio, ha, control, mensajes, procesos, pedidos, clavePublica };
}

test("una falla al preparar el grupo se reintenta sola y no lanza un segundo coordinador", { timeout: 20000 }, async t => {
  const { servicio, ha, control, mensajes, procesos, clavePublica } = await notebookSola(t);
  // La firma no coincide: falla el último paso, con el coordinador ya lanzado.
  ha.clavePublicaTestigo = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
  await assert.rejects(servicio.iniciar(), /La firma del grupo no coincide/);
  assert.equal(procesos.length, 1);
  // El detalle queda en el registro; a la red sólo sale un aviso sin datos de la PC.
  assert.ok(mensajes.some(m => /no pudo prepararse \(La firma del grupo no coincide con su configuración\)\. Se reintenta en 1 s/.test(m)));
  await assert.rejects(servicio.consultarQuorum(), e => {
    assert.match(e.message, /todavía no pudo prepararse en esta PC\. El sistema lo reintenta solo/);
    assert.doesNotMatch(e.message, /firma/);
    return true;
  });
  await hasta(() => mensajes.filter(m => m.includes("no pudo prepararse")).length >= 3);
  assert.equal(procesos.length, 1, "los reintentos conservan el coordinador que ya estaba lanzado");
  assert.equal(control.intentos, 1);
  ha.clavePublicaTestigo = clavePublica;
  await hasta(() => mensajes.some(m => m.includes("quedó preparado después de los reintentos")));
  assert.equal(procesos.length, 1);
  // Ya preparado, sólo le falta la mayoría: el mensaje vuelve a ser el de la espera normal.
  await assert.rejects(servicio.consultarQuorum(), /Esperando una mayoría de PCs conectadas en el camping/);
  const lineas = mensajes.filter(m => m.includes("no pudo prepararse")).length;
  await esperar(200);
  assert.equal(mensajes.filter(m => m.includes("no pudo prepararse")).length, lineas, "preparado, no vuelve a reintentar");
});

test("si Windows no deja lanzar el coordinador, el servicio igual arranca, dice la causa y se recupera solo", { timeout: 20000 }, async t => {
  const { servicio, control, mensajes, procesos } = await notebookSola(t, { bloqueos: Infinity });
  // El arranque ya no falla por el lanzamiento: sigue adelante y sondea.
  await assert.rejects(servicio.iniciar(), /Windows no permitió iniciar el coordinador del respaldo en esta PC \(spawn UNKNOWN\)/);
  assert.equal(procesos.length, 0);
  assert.ok(!mensajes.some(m => m.includes("no pudo prepararse")), "no es una falla de preparación: el coordinador se reintenta por su cuenta");
  await hasta(() => control.intentos >= 3);
  await assert.rejects(servicio.consultarQuorum(), /Windows no permitió iniciar el coordinador del respaldo en esta PC \(spawn UNKNOWN\)\. El sistema lo reintenta solo/);
  assert.match(servicio.estado().error, /Windows no permitió iniciar el coordinador/);
  control.bloqueos = 0;
  await hasta(() => procesos.length === 1);
  await assert.rejects(servicio.consultarQuorum(), /Esperando una mayoría de PCs conectadas en el camping/);
  assert.ok(mensajes.some(m => m.includes("pudo iniciar después de los reintentos")));
});

test("detener el servicio cancela el reintento de la preparación", { timeout: 20000 }, async t => {
  const { servicio, ha, mensajes, clavePublica } = await notebookSola(t);
  ha.clavePublicaTestigo = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
  await assert.rejects(servicio.iniciar(), /La firma del grupo no coincide/);
  await hasta(() => mensajes.filter(m => m.includes("no pudo prepararse")).length >= 2);
  servicio.detener();
  // Con la causa ya resuelta, un reintento que hubiera quedado pendiente
  // prepararía el grupo y volvería a sondear después de detener.
  ha.clavePublicaTestigo = clavePublica;
  const lineas = mensajes.length;
  await esperar(250);
  assert.ok(!mensajes.some(m => m.includes("quedó preparado")), "detenido, no vuelve a preparar el grupo");
  assert.equal(mensajes.length, lineas, "detenido, no registra nada más");
});

test("sin coordinador propio la PC no le pide el control al servidor que está atendiendo", { timeout: 20000 }, async t => {
  const { servicio, ha, control, procesos, pedidos } = await notebookSola(t, { bloqueos: Infinity });
  await assert.rejects(servicio.iniciar(), /Windows no permitió iniciar el coordinador/);
  // Otra PC del grupo que quedó atendiendo: entregar el control le pausa las ventas.
  const enServicio = { id: "b".repeat(64), nombre: "Caja", url: ha.miembros[0].url };
  const pedido = { haciaId: ha.nodoId, revision: { indice: 0, sha256: "0".repeat(64) }, acuse: {} };
  const retornos = () => pedidos.filter(p => p === "POST /lan/retorno").length;
  assert.equal(await servicio.transporte.solicitarRetorno(enServicio, pedido), undefined);
  assert.equal(retornos(), 0, "no hay coordinador que pueda recibir el control");
  control.bloqueos = 0;
  await hasta(() => procesos.length === 1);
  // Con el coordinador en marcha el pedido vuelve a salir; acá la otra PC lo rechaza.
  await assert.rejects(servicio.transporte.solicitarRetorno(enServicio, pedido));
  assert.equal(retornos(), 1);
});

test("con el coordinador real, el grupo elige servidor y vuelve a escribir cuando Windows deja de impedir los lanzamientos", {
  skip: !ejecutable, timeout: 120000,
}, async t => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "ajb-preparacion-real-"));
  const grupoId = "grupo_impedido", claveDatos = "f".repeat(64), secreto = "e".repeat(64);
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const clavePrivada = privateKey.export({ type: "pkcs8", format: "pem" });
  const clavePublicaTestigo = publicKey.export({ type: "spki", format: "pem" });
  const control = { impedido: true, intentos: 0, lanzados: 0 }, nodos = [], mensajes = [];
  const escuchar = async (servidor, ip = "127.0.0.1") => { servidor.listen(0, ip); await once(servidor, "listening"); return servidor.address().port; };
  const cerrar = async servidor => { servidor.closeAllConnections?.(); if (servidor.listening) await new Promise(resolve => servidor.close(resolve)); };
  // Las PCs se encuentran por su dirección fija, sin anuncios en la red.
  const ubicacion = { equipo() { return null; }, direccionesRaft() { return {}; } };
  t.after(async () => {
    for (const n of nodos) n.servicio?.detener();
    for (const n of nodos) { await cerrar(n.http); n.db?.cerrar(); }
    await esperar(300);
    fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 5 });
  });
  const abrirDB = n => { n.db = crearSqlite(path.join(n.base, "datos", "predio.db"), { predioId: 1 }); asegurarEsquema(n.db); };
  const reservas = [];
  for (const letra of ["a", "b", "c"]) {
    const base = path.join(raiz, letra);
    fs.mkdirSync(path.join(base, "datos"), { recursive: true });
    const n = { id: letra.repeat(64), base, ip: "127.0.0." + (nodos.length + 2) };
    n.http = http.createServer(async (req, res) => {
      // Raft usa TLS real entre los ejecutables; aquí sólo se sustituye el
      // certificado HTTPS del servidor de prueba, igual que en quorum-lan.test.js.
      req.socket.encrypted = true;
      if (!await n.servicio.manejar(req, res)) {
        if (!n.servicio.estado().escritor) return n.servicio.reenviar(req, res);
        respuesta(res, 200, { equipo: n.id });
      }
    });
    n.url = "http://" + n.ip + ":" + await escuchar(n.http, n.ip);
    const reserva = http.createServer();
    n.puerto = await escuchar(reserva);
    reservas.push(reserva);
    abrirDB(n);
    nodos.push(n);
  }
  await Promise.all(reservas.map(cerrar));
  const miembros = nodos.map((n, i) => ({ id: n.id, nombre: "PC " + (i + 1), url: n.url, clave: String(i + 1).repeat(64), preferido: i === 0 }));
  const bootstrap = nodos.map(n => ({ id: n.id, address: n.ip + ":" + n.puerto }));
  for (const [i, n] of nodos.entries()) {
    n.ha = { habilitado: true, grupoId, equipoId: n.id, nodoId: n.id, rolInstalacion: i ? "Respaldo" : "Principal",
      clave: miembros[i].clave, claveDatos, clavePublicaTestigo, permitirDegradado: false, miembros: miembros.map(({ clave, ...m }) => m),
      quorumPendiente: true };
    n.config = { predio_id: 1, respaldo_lan: n.ha };
  }
  const semilla = crearSnapshotDirecta({ db: nodos[0].db, base: nodos[0].base, config: nodos[0].config, indice: 0 });
  const inicial = { grupoId, termino: 0, miembros, ultimo: { indice: 0, sha256: semilla.manifest.sha256 }, preferidoId: nodos[0].id };
  const abrir = n => {
    n.servicio = crearServicioLan({ base: n.base, dirApp: dirAppReal, config: n.config, db: n.db, ha: n.ha, ubicarGrupo: () => ubicacion,
      alReiniciar: () => { n.reiniciar = true; },
      log: m => { mensajes.push(m); if (mensajes.length > 60) mensajes.shift(); },
      opcionesConsenso: { esperaInicio: () => 150,
        crearProceso(...args) {
          control.intentos++;
          if (control.impedido) throw lanzamientoImpedido();
          control.lanzados++;
          return spawn(...args);
        } } });
  };
  const arrancar = n => {
    abrirDB(n); abrir(n);
    n.db.configurarTransacciones(n.servicio);
    n.servicio.iniciar().catch(e => mensajes.push(e.message));
  };
  for (const [i, n] of nodos.entries()) {
    abrir(n);
    if (i === 0) n.servicio.registrarInicial(semilla);
    else await n.servicio.recibirInicial(semilla, { remitenteId: nodos[0].id });
    n.servicio.detener(); n.db.cerrar();
    delete n.ha.quorumPendiente;
    n.ha.quorum = { puerto: n.puerto, direccion: bootstrap[i].address, secreto, clavePrivada, bootstrap, inicial };
    aplicarPendiente({ base: n.base, config: n.config });
    arrancar(n);
  }
  // Mientras Windows lo impide: ningún coordinador, nadie con el control y la causa a la vista.
  await hasta(() => control.intentos >= 9);
  assert.equal(control.lanzados, 0);
  assert.ok(nodos.every(n => !n.servicio.estado().escritor));
  await assert.rejects(nodos[0].servicio.consultarQuorum(), /Windows no permitió iniciar el coordinador del respaldo en esta PC \(spawn UNKNOWN\)/);
  // Windows deja de impedirlo: nadie reinicia el servidor y el grupo se forma solo.
  control.impedido = false;
  const activo = await hasta(async () => {
    for (const n of nodos.filter(n => n.reiniciar)) {
      // El servidor real se reinicia al instalar la copia confirmada.
      n.reiniciar = false;
      n.servicio.detener();
      await n.db.exclusivo(() => {});
      n.db.cerrar();
      aplicarPendiente({ base: n.base, config: n.config });
      arrancar(n);
    }
    const escritores = nodos.filter(n => n.servicio.estado().escritor);
    assert.ok(escritores.length <= 1, "la mayoría habilita a un solo escritor");
    if (!escritores.length) return null;
    await new Promise(setImmediate);
    await escritores[0].db.exclusivo(() => {});
    return escritores[0].servicio.estado().escritor ? escritores[0] : null;
  }, 60000).catch(e => { e.message += "\n" + mensajes.slice(-15).join("\n"); throw e; });
  assert.ok(control.lanzados >= 3, "los tres coordinadores terminaron arrancando");
  await activo.db.tx(tx => tx.run("INSERT INTO predio_config(predio_id,id,clave,valor) VALUES(1,1,'ultima_venta',?) ON CONFLICT(predio_id,id) DO UPDATE SET valor=excluded.valor", ["101"]))
    .catch(e => { e.message += "\n" + mensajes.slice(-15).join("\n"); throw e; });
  assert.equal(activo.db.conexion.prepare("SELECT valor FROM predio_config WHERE clave='ultima_venta'").get()?.valor, "101");
});
