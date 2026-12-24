"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { gzipSync } = require("node:zlib");
const { generarPar, firmar } = require("../lib/firma");
const { crearAgente } = require("../lib/agente");
const { crearSqlite, asegurarEsquema } = require("../lib/db-sqlite");
const { sembrarPredio } = require("../lib/semilla");
const N = require("../lib/negocio");
const { IMPORTADOR } = require("../lib/importacion");
const { importarInventario, simularDespachos, ejecutarOrden } = require("../lib/inventario-ajbgestion");

async function caso(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T12:00:00-03:00") });
  const db = crearSqlite(":memory:", { predioId: 1 });
  t.after(() => db.cerrar());
  asegurarEsquema(db);
  const ctx = { db, pid: 1, codigoPredio: "MIRAMAR", modo: "local", usuario: { rol: "ADMIN", nombre: "Administración" } };
  await db.tx(async c => {
    await sembrarPredio(c, ctx, "MIRAMAR");
    const articulo = { codigo: "00012", nombre: "Café", destino: "VENTA_DIRECTA", precio_compra: 500, precio_venta: 900, activo: 1 };
    await N.insertar(c, ctx, "predio_producto", { ...articulo, creado_por: IMPORTADOR });
    await c.run("UPDATE predio_producto SET fecha_modificacion='2026-11-01 00:00:00'");
    await N.insertar(c, ctx, "predio_producto", { ...articulo, codigo: "62", nombre: "Parcela", destino: "ALQUILER" });
    await N.insertar(c, ctx, "predio_venta", { estado: "CONFIRMADA", total: 40000, forma_pago: "QR", caja_id: 6, boca_id: 6, fecha: "2026-12-22 16:00:00" });
  });
  const ingreso = { id: "C19-1", fecha: "2026-12-01 00:00:00", estado: "CONFIRMADO", tipo: "INGRESO", producto_id: 21,
    cantidad: 20, unidad: "UN", destino: "Almacén" };
  const traspaso = { ...ingreso, id: "S23", fecha: "2026-12-23 21:00:00", tipo: "TRASPASO", cantidad: 8, origen: "ALMACEN", destino: "Proveeduría" };
  const datos = {
    origen: "AJBGestion", predio: "MIRAMAR", desde: "2026-12-01", hasta: "2026-12-23 21:00:00",
    productos: [
      { id_anterior: 21, nombre: "CAFE", codigo: "00012", destino: "VENTA_DIRECTA", unidad: "UN", precio_venta: 1200, precio_compra: 750 },
      { id_anterior: 22, nombre: "Jamón", codigo: "2000123", destino: "VENTA_DIRECTA", unidad: "G", precio_venta: 22, precio_compra: 11.80 },
      { id_anterior: 23, nombre: "Del año pasado", codigo: "03", destino: "VENTA_DIRECTA", unidad: "UN", precio_venta: 1000 },
    ],
    movimientos: [
      { ...ingreso, id: "C1", producto_id: 23, fecha: "2026-11-30 23:59:59" },
      { ...ingreso, id: "C2", tipo: "ARRASTRE", cantidad: 200 },
      ingreso, traspaso, { ...traspaso },
      { ...traspaso, id: "S24", estado: "PENDIENTE" }, { ...ingreso, id: "C20", estado: "ANULADO" },
      { ...ingreso, id: "C21", fecha: "2026-12-23 21:00:01" },
      { ...ingreso, id: "C22", producto_id: 22, cantidad: 2500, unidad: "G" },
      { ...traspaso, id: "S25", producto_id: 22, cantidad: 0.485, unidad: "KG" },
      { ...traspaso, id: "V30", tipo: "SALIDA", origen: "Proveeduría", destino: null, cantidad: 1 },
    ],
  };
  const simular = () => importarInventario(ctx, datos);
  const aplicar = revision => importarInventario(ctx, datos, revision);
  const foto = () => db.all("SELECT * FROM predio_outbox ORDER BY seq");
  return { ctx, db, datos, simular, aplicar, foto };
}

test("Miramar parte de cero y descuenta cada traspaso una sola vez, sin arrastre ni ventas nuevas", async t => {
  const { db, simular, aplicar, datos, foto } = await caso(t);
  const antes = await foto();
  const plan = await simular();
  assert.deepEqual(await foto(), antes);
  assert.deepEqual(plan.resumen.excluidos, { anteriores: 1, posteriores: 1, arrastres: 1, anulados: 1, pendientes: 1, repetidos: 1 });
  assert.equal(plan.resumen.altas, 1);
  assert.equal(plan.resumen.actualizaciones, 1);
  assert.deepEqual(plan.resumen.por_boca, [
    { boca: "Almacén", productos: 2, unidades: 12, kilos: 2.015 },
    { boca: "Proveeduría", productos: 2, unidades: 7, kilos: 0.485 },
  ]);
  const r = await aplicar(plan.revision);
  assert.equal(r.aplicado, true);
  assert.deepEqual(await db.all("SELECT codigo,unidad,precio_venta FROM predio_producto ORDER BY id"), [
    { codigo: "00012", unidad: null, precio_venta: 1200 }, { codigo: "62", unidad: null, precio_venta: 900 },
    { codigo: "2000123", unidad: "KG", precio_venta: 22000 },
  ]);
  assert.deepEqual((await db.all("SELECT producto_id,boca_id,cantidad FROM predio_stock ORDER BY producto_id,boca_id")).map(Object.values),
    [[1, 1, 12], [1, 5, 7], [3, 1, 2.015], [3, 5, 0.485]]);
  assert.deepEqual(await db.all("SELECT boca_id,total FROM predio_venta"), [{ boca_id: 6, total: 40000 }]);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_caja_movimiento")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento WHERE tipo='ALTA_INICIAL'")).n, 4);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_precio_historial")).n, 2);
  const despues = await foto();
  assert.equal((await aplicar(plan.revision)).repetido, true);
  datos.movimientos[2].cantidad = 24;
  await assert.rejects(simular(), /Ya se migró/);
  assert.deepEqual(await foto(), despues);
});

test("se conservan precios locales, códigos con ceros, nuevas fichas sin stock y altas posteriores de Recepción", async t => {
  const { db, datos, simular, aplicar } = await caso(t);
  await db.run("UPDATE predio_producto SET precio_venta=1700,fecha_modificacion='2026-12-10' WHERE id=1");
  datos.productos.push({ id_anterior: 24, codigo: "00099", nombre: "Detergente", destino: "USO_INTERNO", unidad: "UN", fecha_alta: "2026-12-04" });
  const plan = await simular();
  assert.equal(plan.resumen.locales_conservados, 1);
  await db.run("INSERT INTO predio_producto (predio_id,id,nombre,destino,activo) VALUES (1,3,'Dormis','ALQUILER',1)");
  await db.run("UPDATE predio_secuencia SET ultimo=3 WHERE tabla='predio_producto'");
  await aplicar(plan.revision);
  assert.equal((await db.get("SELECT precio_venta FROM predio_producto WHERE id=1")).precio_venta, 1700);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_producto WHERE destino='ALQUILER'")).n, 2);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_producto WHERE codigo='00099'")).n, 1);
});

test("no aplicar cantidades ambiguas, saldos negativos, referencias contradictorias ni datos de otra boca o predio", async t => {
  const { datos, simular, foto, ctx } = await caso(t);
  const antes = await foto();
  for (const [cambio, mensaje] of [
    [{ cantidad: 0.0001 }, /Cantidad/], [{ cantidad: 2 }, /saldo/],
    [{ fecha: "2026-02-30" }, /Fecha/], [{ estado: "DESCONOCIDO" }, /Estado/],
    [{ id: "S23" }, /versiones/], [{ unidad: "KG" }, /kilos/],
    [{ destino: "Recepción" }, /Boca/], [{ destino: "No existe" }, /Boca/],
  ]) {
    const actual = datos.movimientos[2];
    datos.movimientos[2] = { ...actual, ...cambio };
    await assert.rejects(simular(), mensaje);
    datos.movimientos[2] = actual;
  }
  datos.productos[0].codigo = "62";
  await assert.rejects(simular(), /otro producto/);
  datos.desde = "2026-11-01";
  await assert.rejects(simular(), /corte/);
  ctx.codigoPredio = "PARADOR";
  await assert.rejects(simular(), /Miramar/);
  assert.deepEqual(await foto(), antes);
});

test("si cambia el destino o ya hay movimientos locales no se suma otra vez", async t => {
  const { db, simular, aplicar } = await caso(t);
  const plan = await simular();
  await db.run("UPDATE predio_producto SET precio_venta=1800 WHERE id=1");
  await assert.rejects(aplicar(plan.revision), /Cambió/);
  await db.run("INSERT INTO predio_stock (predio_id,id,boca_id,producto_id,cantidad) VALUES(1,1,1,1,7)");
  await assert.rejects(simular(), /operaciones/);
  assert.equal((await db.get("SELECT SUM(cantidad) total FROM predio_stock")).total, 7);
});

test("una falla al registrar el último saldo revierte catálogo, precios, movimientos y sincronización", async t => {
  const { db, simular, aplicar, foto } = await caso(t);
  const antes = await foto();
  const plan = await simular();
  db.exec("CREATE TRIGGER fallo BEFORE INSERT ON predio_stock WHEN NEW.boca_id=5 BEGIN SELECT RAISE(ABORT,'Ensayo'); END;");
  await assert.rejects(aplicar(plan.revision), /Ensayo/);
  assert.deepEqual(await foto(), antes);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_stock")).n, 0);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_producto")).n, 2);
  assert.equal((await db.get("SELECT precio_venta FROM predio_producto WHERE id=1")).precio_venta, 900);
});

test("la carga respeta conteos, porciones y pedidos en curso, incluso después de la simulación", async t => {
  const { db, simular, aplicar, datos } = await caso(t);
  const plan = await simular();
  await db.run("INSERT INTO predio_conteo(predio_id,id,boca_id,fecha_inicio,estado) VALUES(1,1,5,'2026-12-24','PENDIENTE')");
  await assert.rejects(aplicar(plan.revision), /conteo/);
  await db.run("UPDATE predio_conteo SET estado='COMPLETO'");
  await db.run("INSERT INTO predio_config(predio_id,id,clave,valor) VALUES(1,999,'porcion.insumo.1','30')");
  await assert.rejects(aplicar(plan.revision), /porción/);
  await db.run("DELETE FROM predio_config WHERE clave='porcion.insumo.1'");
  await db.run(`INSERT INTO predio_solicitud(predio_id,id,producto_id,cantidad,boca_origen_id,boca_destino_id,estado,fecha_solicitud)
    VALUES(1,1,1,1,1,5,'DESPACHADA','2026-12-24')`);
  await assert.rejects(aplicar(plan.revision), /operaciones/);
  datos.movimientos[2].destino = "Proveeduría";
  await assert.rejects(simular(), /bocas/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_stock")).n, 0);
});

test("una coincidencia revisada conserva el ID, cambia el nombre y convierte gramos y precios juntos", async t => {
  const { db, simular, aplicar, datos } = await caso(t);
  const p = datos.productos[0];
  Object.assign(p, { nombre: "Café molido", destino: "VENTA_COMPUESTA", unidad: "G", precio_compra: 12, precio_venta: 18 });
  for (const m of datos.movimientos.filter(m => m.producto_id === 21)) m.unidad = "G";
  await assert.rejects(simular(), /otro producto/);
  p.ficha_previa = { id: 1, nombre: "Café", codigo: "00012", destino: "VENTA_DIRECTA", unidad: "UN" };
  for (const [k, v] of Object.entries({ id: 9, nombre: "Café nuevo", codigo: "12", destino: "USO_INTERNO", unidad: "KG" })) {
    const antes = p.ficha_previa[k];
    p.ficha_previa[k] = v;
    await assert.rejects(simular(), /ficha previa/);
    p.ficha_previa[k] = antes;
  }
  const plan = await simular();
  assert.equal(plan.resumen.altas, 1);
  await aplicar(plan.revision);
  assert.deepEqual(await db.get("SELECT nombre,codigo,unidad,destino,precio_compra,precio_venta FROM predio_producto WHERE id=1"),
    { nombre: "Café molido", codigo: "00012", unidad: "KG", destino: "VENTA_COMPUESTA", precio_compra: 12000, precio_venta: 18000 });
  assert.equal((await db.get("SELECT cantidad FROM predio_stock WHERE producto_id=1 AND boca_id=5")).cantidad, 0.007);
  const auditoria = await db.get("SELECT detalle FROM predio_auditoria WHERE accion='Actualización desde AJBGestion'");
  assert.equal(JSON.parse(auditoria.detalle).anterior.nombre, "Café");
});

test("un código confirmado nunca redefine una ficha local, con stock mínimo, ventas o recetas", async t => {
  const { db, datos, simular } = await caso(t);
  const p = datos.productos[0];
  p.nombre = "Café molido";
  p.ficha_previa = { id: 1, nombre: "Café", codigo: "00012", destino: "VENTA_DIRECTA", unidad: "UN" };
  const plan = await simular();
  assert.equal(plan.productos[0].cambios.nombre, p.nombre);
  await db.run("UPDATE predio_producto SET fecha_modificacion='2026-12-02' WHERE id=1");
  await assert.rejects(simular(), /actividad local/);
  await db.run("UPDATE predio_producto SET fecha_modificacion='2026-11-05',stock_minimo=1 WHERE id=1");
  p.unidad = "G";
  for (const m of datos.movimientos.filter(m => m.producto_id === 21)) m.unidad = "G";
  await assert.rejects(simular(), /pasar a kilos/);
  await db.run("UPDATE predio_producto SET stock_minimo=0 WHERE id=1");
  await db.run("INSERT INTO predio_config(predio_id,id,clave,valor) VALUES(1,999,'porcion.insumo.40','1')");
  await assert.rejects(simular(), /actividad local/);
  await db.run("DELETE FROM predio_config WHERE clave='porcion.insumo.40'");
  await db.run("INSERT INTO predio_venta_item(predio_id,id,venta_id,producto_id,cantidad,precio_unitario,subtotal) VALUES(1,1,1,1,1,500,500)");
  await assert.rejects(simular(), /actividad local/);
});

test("un recibo sin compra del corte requiere pedido y despacho de este mes y sólo acredita su destino", async t => {
  const { datos, simular } = await caso(t);
  const recibo = { ...datos.movimientos[3], tipo: "RECIBO_SIN_COMPRA", pedido: 36, fecha_despacho: "2026-12-19", id: "S36" };
  datos.movimientos.push(recibo);
  assert.deepEqual((await simular()).resumen.por_boca.map(b => b.unidades), [12, 15]);
  for (const cambio of [{ pedido: null }, { fecha_despacho: "2026-11-29" }, { fecha_despacho: "2026-12-24" },
    { origen: "Proveeduría" }, { destino: "Almacén" }]) {
    datos.movimientos[datos.movimientos.length - 1] = { ...recibo, ...cambio };
    await assert.rejects(simular(), /pedido recibido/);
  }
  datos.movimientos[datos.movimientos.length - 1] = { ...recibo, estado: "PENDIENTE" };
  assert.deepEqual((await simular()).resumen.por_boca.map(b => b.unidades), [12, 7]);
});

test("la corrección de escala exige dos importes históricos, código y edición previa al corte", async t => {
  const { db, datos, simular, aplicar } = await caso(t);
  await db.run("UPDATE predio_producto SET precio_compra=0.5,precio_venta=0.9 WHERE id=1");
  await db.run("INSERT INTO predio_precio_historial(predio_id,id,producto_id,fecha,origen) VALUES(1,1,1,'2026-11-15','EDICION')");
  assert.deepEqual((await simular()).productos[0].cambios, {});
  datos.productos[0].corregir_escala = true;
  await assert.rejects(simular(), /escala/);
  await db.run(`INSERT INTO predio_precio_historial(predio_id,id,producto_id,fecha,origen,precio_compra,precio_venta)
    VALUES(1,2,1,'2026-10-01','IMPORTACION',500,950)`);
  await assert.rejects(simular(), /escala/);
  await db.run("UPDATE predio_precio_historial SET precio_venta=900 WHERE id=2");
  await db.run("UPDATE predio_producto SET fecha_modificacion='2026-12-05' WHERE id=1");
  await assert.rejects(simular(), /escala/);
  await db.run("UPDATE predio_producto SET fecha_modificacion='2026-11-15' WHERE id=1");
  const plan = await simular();
  assert.deepEqual(plan.productos[0].cambios, { precio_compra: 750, precio_venta: 1200 });
  await db.run("UPDATE predio_secuencia SET ultimo=2 WHERE tabla='predio_precio_historial'");
  await db.run("INSERT OR IGNORE INTO predio_secuencia(predio_id,tabla,ultimo) VALUES (1,'predio_precio_historial',2)");
  await aplicar(plan.revision);
  assert.equal((await db.get("SELECT precio_venta FROM predio_producto WHERE id=1")).precio_venta, 1200);
});

test("los pendientes salen del archivo aplicado, por pedido expreso y una sola vez, sin aceptar en destino", async t => {
  const { db, datos, aplicar, simular, foto } = await caso(t);
  const m = datos.movimientos.find(m => m.estado === "PENDIENTE");
  Object.assign(m, { id: "S-7340-21", cantidad: 5 });
  datos.movimientos.push({ ...m, id: "S-7341-21", cantidad: 7 }, { ...m, id: "S-7267-21", cantidad: 14 });
  const pedidos = [7340, 7341];
  const plan = () => simularDespachos(db, datos, pedidos);
  await assert.rejects(plan(), /Primero/);
  await aplicar((await simular()).revision);
  const antes = await foto();
  const p = await plan();
  assert.equal(p.aplicado, false);
  assert.deepEqual(p.resumen.map(s => s.unidades), [5, 7]);
  await assert.rejects(simularDespachos(db, datos, [7340, 7340]), /sin repetir/);
  await assert.rejects(simularDespachos(db, datos, [7267]), /insuficiente/);
  await assert.rejects(simularDespachos(db, datos, [7340, 7342]), /renglones/);
  await assert.rejects(simularDespachos(db, { ...datos, hasta: "2026-12-23 22:00:00" }, pedidos), /otro archivo/);
  assert.deepEqual(await foto(), antes);
  const claves = generarPar(), equipo = "principal";
  const orden = async (revision, seleccion = pedidos) => {
    const contenido = JSON.stringify({ accion: "INVENTARIO_AJBGESTION_MIRAMAR", equipo, instancia: "prueba",
      predio: "MIRAMAR", datos, despachar: seleccion, revision, vence: Date.now() + 60000 });
    return db.tx(tx => ejecutarOrden(tx, { contenido, firma: firmar(contenido, claves.privada) }, {
      config: { predio_id: 1, predio_codigo: "MIRAMAR", clave_publica: claves.publica }, equipoId: equipo, instancia: "prueba",
      grupo: { habilitado: true, escritor: true, nodoId: equipo, miembros: [{ id: equipo, preferido: true }] },
      consultarQuorum: async () => ({ solo_principal: true, regreso_automatico: false, votantes: [equipo], escritor: equipo }),
    }));
  };
  await assert.rejects(orden(p.revision, [7340]), /simulación/);
  await db.run("UPDATE predio_stock SET cantidad=13 WHERE boca_id=1 AND producto_id=1");
  await assert.rejects(orden(p.revision), /simulación/);
  await db.run("UPDATE predio_stock SET cantidad=12 WHERE boca_id=1 AND producto_id=1");
  await db.run(`CREATE TRIGGER falla BEFORE INSERT ON predio_solicitud WHEN NEW.cantidad=7
      BEGIN SELECT RAISE(ABORT, 'falla simulada'); END`);
  const antesDelFallo = await foto();
  await assert.rejects(orden(p.revision), /falla simulada/);
  assert.deepEqual(await foto(), antesDelFallo);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud")).n, 0);
  await db.run("DROP TRIGGER falla");
  const resultado = await orden(p.revision);
  assert.equal(resultado.repetido, false);
  assert.equal(resultado.lotes.length, 2);
  const luego = await foto();
  assert.equal((await orden(p.revision)).repetido, true);
  assert.deepEqual(await foto(), luego);
  await assert.rejects(simularDespachos(db, datos, [7340]), /ya despachados/);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_solicitud WHERE estado='DESPACHADA'")).n, 2);
  assert.deepEqual(await db.all("SELECT boca_id,cantidad FROM predio_stock WHERE producto_id=1 ORDER BY boca_id"),
    [{ boca_id: 1, cantidad: 0 }, { boca_id: 5, cantidad: 7 }]);
});

test("la orden firmada sólo se ejecuta en la principal de Miramar y registra un único inventario", async t => {
  const { db, datos, simular } = await caso(t);
  const claves = generarPar(), equipo = "notebook";
  const grupo = { habilitado: true, escritor: true, nodoId: equipo, miembros: [{ id: equipo, preferido: true }] };
  const quorum = { solo_principal: true, regreso_automatico: false, votantes: [equipo], escritor: equipo };
  const agente = crearAgente({
    db, base: "", version: "test", log() {},
    config: { predio_codigo: "MIRAMAR", predio_id: 1, clave_publica: claves.publica },
    controlEquipo: { equipoId: equipo, comprobar() {} }, grupoLocal: () => grupo, consultarQuorum: async () => quorum,
  });
  const instancia = (await db.get("SELECT valor FROM predio_meta WHERE clave='instancia_id'")).valor;
  const accion = "INVENTARIO_AJBGESTION_MIRAMAR";
  const orden = { accion, predio: "MIRAMAR", instancia, equipo, vence: Date.now() + 300000, datos, revision: (await simular()).revision };
  const enviar = (id, cambios = {}, otraClave = false) => {
    const solicitud = JSON.stringify({ ...orden, ...cambios });
    const cuerpo = { contenido: solicitud, firma: firmar(solicitud, otraClave ? generarPar().privada : claves.privada) };
    const comandos = [{ id, tipo: "SISTEMA", ruta: accion, cuerpo }];
    const contenido = JSON.stringify({ tipo: "predio-paquete", predio_id: 1, comandos });
    return agente.importarPaquete(gzipSync(JSON.stringify({
      tipo: "predio-paquete-firmado", contenido, firma: firmar(contenido, claves.privada),
    })));
  };
  assert.equal((await enviar(11, {}, true)).errores, 1);
  assert.equal((await enviar(12, { instancia: "otra" })).errores, 1);
  assert.equal((await enviar(13, { vence: Date.now() })).errores, 1);
  assert.equal((await enviar(14, { revision: null })).errores, 1);
  quorum.regreso_automatico = true;
  assert.equal((await enviar(15)).errores, 1);
  quorum.regreso_automatico = false;
  grupo.escritor = false;
  assert.equal((await enviar(16)).errores, 1);
  grupo.escritor = true;
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_stock")).n, 0);
  assert.equal((await enviar(17)).errores, 0);
  assert.equal((await enviar(17)).errores, 0);
  assert.equal((await enviar(18)).errores, 0);
  const acuse = JSON.parse((await db.get("SELECT respuesta FROM predio_comando_ejecutado WHERE comando_id=18")).respuesta);
  assert.equal(acuse.repetido, true);
  assert.equal(acuse.revision, orden.revision);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_movimiento")).n, 4);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_auditoria WHERE entidad='stock' AND origen='SISTEMA'")).n, 1);
  assert.equal((await db.get("SELECT COUNT(*) n FROM predio_usuario")).n, 0);
});
