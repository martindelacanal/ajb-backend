"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { crearMysql } = require("../predios/lib/db-mysql");
const { crearSqlite, asegurarEsquema } = require("../predios/lib/db-sqlite");
const { ddlTabla } = require("../predios/lib/esquema");
const { ejecutarOrden } = require("../predios/lib/inventario-ajbgestion");
const { generarPar, verificar } = require("../predios/lib/firma");
const { IMPORTADOR } = require("../predios/lib/importacion");
const { preparar, prepararOperacion } = require("../scripts/importar-inventario-ajbgestion");

test("el recuento del pedido 7287 no se combina con otras operaciones del corte", async () => {
  for (const opcion of [{ compras: true }, { noviembre: true }, { despachar: [7291] }]) {
    await assert.rejects(prepararOperacion(null, {}, null, null, { ...opcion, conciliar7287: true, envioProveeduria: 7292 }), /por separado/);
  }
  await assert.rejects(prepararOperacion(null, {}, null, null, { envioProveeduria: 7292 }), /requiere --conciliar/);
});

test("la orden firma el envío de Proveeduría que se simuló y conserva el 7291 como opción original", async t => {
  const recuento = require("../predios/lib/recuento-ajbgestion");
  const llaves = generarPar();
  const central = { claveFirma: () => llaves, enLinea: () => true, paqueteCodigoParaEquipo: () => ({ version: "actual" }) };
  const ordenes = [];
  const db = {
    forUpdate: " FOR UPDATE",
    get: async sql => sql.includes("FROM predio_comando") ? null : { codigo: "MIRAMAR", activo: 1, escritor: "LOCAL",
      equipo: "ajbmiramar", equipo_id: "principal", instancia_id: "test", pendientes_local: 0, version_local: "actual" },
    run: async (_sql, [, cuerpo, descripcion]) => ({ insertId: ordenes.push({ ...JSON.parse(cuerpo), descripcion }) }),
  };
  t.mock.method(recuento, "simular", async (_db, _datos, envio = 7291) =>
    ({ aplicado: false, accion: "Recuento " + envio, revision: String(envio).repeat(16), resumen: [] }));
  for (const envioProveeduria of [undefined, 7292]) {
    const opciones = { conciliar7287: true, envioProveeduria };
    const plan = await prepararOperacion(db, {}, null, central, opciones);
    const resultado = await prepararOperacion(db, {}, plan.revision, central, opciones);
    const { contenido, firma, descripcion } = ordenes[resultado.orden - 1];
    assert.ok(verificar(contenido, firma, llaves.publica));
    const pedido = envioProveeduria ?? 7291;
    assert.deepEqual(JSON.parse(contenido).recuento, { eventos: 7287, proveeduria: pedido });
    assert.equal(descripcion, "Recuento " + pedido);
  }
});

// Usa tablas temporales exclusivas de la conexión de desarrollo.
test("la revisión calculada por Mi AJB coincide con la notebook y la orden no carga stock en la central",
  { skip: !process.env.PREDIOS_TEST_MYSQL_ENV }, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T12:00:00-03:00") });
    const { parsearBloquesEnv, crearOpcionesConexion } = require("../scripts/migrar-webauthn-v1");
    const config = parsearBloquesEnv(fs.readFileSync(process.env.PREDIOS_TEST_MYSQL_ENV, "utf8")).develop;
    assert.ok(["localhost", "127.0.0.1", "::1"].includes(config.DB_HOST));
    const c = await require("mysql2/promise").createConnection({
      ...crearOpcionesConexion(config), decimalNumbers: true, timezone: "-03:00", dateStrings: ["DATE"],
    });
    t.after(() => c.end());
    const local = crearSqlite(":memory:", { predioId: 1 });
    t.after(() => local.cerrar());
    asegurarEsquema(local);
    const db = crearMysql(c, { predioId: 1 });
    for (const tabla of ["predio_boca", "predio_config", "predio_producto", "predio_precio_historial",
      "predio_conteo", "predio_solicitud", "predio_auditoria", "predio_movimiento", "predio_stock",
      "predio_venta_item", "predio_compra_item"]) {
      await c.query(ddlTabla(tabla, "mysql").replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMPORARY TABLE"));
    }
    await c.query(`CREATE TEMPORARY TABLE predio (id INT, codigo TEXT, activo INT, escritor TEXT, equipo TEXT,
      equipo_id TEXT, instancia_id TEXT, version_local TEXT, ultima_conexion DATETIME, pendientes_local INT)`);
    await c.query(`INSERT INTO predio VALUES (1,'MIRAMAR',1,'LOCAL','ajbmiramar','principal','instancia','nueva',NOW(),0)`);
    await c.query(`CREATE TEMPORARY TABLE predio_comando (id INT PRIMARY KEY AUTO_INCREMENT, predio_id INT,
      tipo TEXT, ruta TEXT, cuerpo MEDIUMTEXT, descripcion TEXT, estado VARCHAR(20) DEFAULT 'PENDIENTE')`);
    for (const d of [db, local]) {
      await d.run("INSERT INTO predio_boca(predio_id,id,nombre,activo,es_almacen,es_origen,es_destino) VALUES(1,1,'Almacén',1,1,1,1),(1,5,'Proveeduría',1,0,1,1)");
      await d.run(`INSERT INTO predio_producto(predio_id,id,nombre,activo,destino,codigo,precio_compra,precio_venta,margen,creado_por,fecha_modificacion)
        VALUES (1,9,'Aceite',1,'VENTA_DIRECTA','00015',123.45,200,50,?,'2026-11-05 00:00:00')`, [IMPORTADOR]);
    }
    const datos = {
      origen: "AJBGestion", predio: "MIRAMAR", desde: "2026-12-01", hasta: "2026-12-23 11:20:00",
      productos: [{ id_anterior: 35, nombre: "Aceite refinado", codigo: "00015", destino: "VENTA_DIRECTA", unidad: "UN", precio_compra: 700, precio_venta: 900,
        ficha_previa: { id: 9, nombre: "Aceite", codigo: "00015", destino: "VENTA_DIRECTA", unidad: "UN" } }],
      movimientos: [
        { id: "c1", fecha: "2026-12-01", tipo: "INGRESO", destino: "Almacén", estado: "CONFIRMADO", cantidad: 15, unidad: "UN", producto_id: 35 },
        { id: "s2", fecha: "2026-12-03", tipo: "TRASPASO", origen: "Almacén", destino: "Proveeduría", estado: "CONFIRMADO", cantidad: 3, unidad: "UN", producto_id: 35 },
        { id: "S-7340-35", fecha: "2026-12-04", tipo: "TRASPASO", origen: "Almacén", destino: "Proveeduría", estado: "PENDIENTE", cantidad: 4, unidad: "UN", producto_id: 35 },
      ],
    };
    const claves = generarPar();
    const central = { claveFirma: () => claves, enLinea: () => true, paqueteCodigoParaEquipo: () => ({ version: "nueva" }) };
    const { revision } = await preparar(db, datos, null, central);
    await assert.rejects(preparar(db, datos, "a".repeat(64), central), /simulación/);
    await assert.rejects(preparar(db, datos, revision, { ...central, enLinea: () => false }), /sincronizada/);
    assert.equal((await db.get("SELECT COUNT(*) n FROM predio_comando")).n, 0);
    const enviada = await preparar(db, datos, revision, central);
    await assert.rejects(preparar(db, datos, revision, central), /pendientes/);
    const orden = await db.get("SELECT cuerpo FROM predio_comando WHERE id = ?", [enviada.orden]);
    const aplicar = cuerpo => local.tx(tx => ejecutarOrden(tx, JSON.parse(cuerpo), {
      config: { predio_codigo: "MIRAMAR", predio_id: 1, clave_publica: claves.publica },
      equipoId: "principal", instancia: "instancia",
      grupo: { habilitado: true, escritor: true, nodoId: "principal", miembros: [{ id: "principal", preferido: true }] },
      consultarQuorum: async () => ({ solo_principal: true, regreso_automatico: false, escritor: "principal", votantes: ["principal"] }),
    }));
    const acuse = await aplicar(orden.cuerpo);
    assert.equal(acuse.aplicado, true);
    assert.equal((await local.get("SELECT nombre FROM predio_producto WHERE id=9")).nombre, "Aceite refinado");
    assert.deepEqual(acuse.resumen, enviada.resumen);
    assert.deepEqual(await local.all("SELECT boca_id,cantidad FROM predio_stock ORDER BY boca_id"),
      [{ boca_id: 1, cantidad: 12 }, { boca_id: 5, cantidad: 3 }]);
    assert.equal((await db.get("SELECT COUNT(*) n FROM predio_stock")).n, 0);
    assert.equal((await db.get("SELECT precio_venta FROM predio_producto WHERE id=9")).precio_venta, 200);

    // Simulamos que la réplica ya recibió el inventario. Sólo la notebook debe despachar.
    await db.run("UPDATE predio_comando SET estado='OK'");
    for (const tabla of ["predio_movimiento", "predio_stock", "predio_auditoria"]) {
      for (const fila of await local.all("SELECT * FROM " + tabla)) {
        const campos = Object.keys(fila);
        await db.run(`INSERT INTO ${tabla} (${campos.join(",")}) VALUES (${db.lista(campos.length)})`, Object.values(fila));
      }
    }
    const prepararEnvios = r => preparar(db, datos, r, central, [7340]);
    const simulacion = await prepararEnvios(null);
    assert.deepEqual(simulacion.resumen, [{ pedido: 7340, destino: "Proveeduría", renglones: 1, unidades: 4 }]);
    await assert.rejects(prepararEnvios(revision), /simulación/);
    const nueva = await prepararEnvios(simulacion.revision);
    const despachos = await db.get("SELECT cuerpo FROM predio_comando WHERE id = ?", [nueva.orden]);
    const respuesta = await aplicar(despachos.cuerpo);
    assert.equal(respuesta.aplicado, true);
    assert.deepEqual(respuesta.resumen, simulacion.resumen);
    assert.deepEqual(await local.all("SELECT boca_id,cantidad FROM predio_stock ORDER BY boca_id"),
      [{ boca_id: 1, cantidad: 8 }, { boca_id: 5, cantidad: 3 }]);
    assert.equal((await local.get("SELECT estado FROM predio_solicitud")).estado, "DESPACHADA");
    assert.equal((await db.get("SELECT cantidad FROM predio_stock WHERE boca_id=1")).cantidad, 12);
    assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud")).n, 0);

    // El archivo de compras comparte el canal firmado, sin volver a ingresar mercadería.
    await db.run("UPDATE predio_comando SET estado='OK'");
    const archivo = {
      cabeceras: [{ ID_EMPRESA: 1, CODIGO: 89, FECHA_CARGA: "2026-12-01", PROVEEDOR: "Café", FACTURA: "0001-004", IMPORTE_TOTAL: 1600 }],
      renglones: [{ ID_EMPRESA: 1, CODIGO: 89, PRODUCTO: "Aceite", CANTIDAD: 8, PRECIO_UNITARIO: 200 }],
    };
    const archivar = rev => preparar(db, archivo, rev, central, undefined, true);
    const prueba = await archivar(null);
    const ordenArchivo = await archivar(prueba.revision);
    const firmada = await db.get("SELECT cuerpo FROM predio_comando WHERE id = ?", [ordenArchivo.orden]);
    assert.deepEqual((await aplicar(firmada.cuerpo)).resumen, prueba.resumen);
    const doc = await local.get("SELECT * FROM predio_config WHERE clave LIKE 'ajbgestion.compra.%'");
    assert.equal((await db.get("SELECT COUNT(*) n FROM predio_config WHERE clave LIKE 'ajbgestion.compra.%'")).n, 0);
    await db.run("INSERT INTO predio_config (predio_id,id,clave,valor) VALUES (?,?,?,?)", [1, doc.id, doc.clave, doc.valor]);
    assert.equal((await archivar(null)).aplicado, true);
    const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "central", usuario: { rol: "SUPERVISOR", bocas: [1] },
      query: { q: "0001-004", f_desde: "2026-12-01" } };
    const api = require("../predios/lib/api");
    const listado = await api.ejecutar(ctx, "GET", "/listados/compras_anteriores");
    assert.equal(listado.total, 1);
    assert.equal(listado.filas[0].proveedor, "Café");
    assert.equal(listado.filas[0].total_items, 1600);
    assert.equal(listado.filas[0].remito, null);
    const porNombre = await api.ejecutar({ ...ctx, query: { q: "CAFE" } }, "GET", "/listados/compras_anteriores");
    assert.equal(porNombre.total, 1);
    assert.equal(porNombre.filas[0].proveedor, "Café");
    assert.equal((await api.ejecutar(ctx, "GET", "/compras-anteriores/" + doc.id)).items.length, 1);
  });
