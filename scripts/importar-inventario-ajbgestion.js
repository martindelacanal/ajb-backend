"use strict";

// Mantenimiento del corte de Miramar. Se ejecuta en el servidor de Mi AJB.
// Sólo encola la orden. La notebook verifica de nuevo la simulación y escribe.
const fs = require("node:fs");
const { parseArgs } = require("node:util");
const { crearMysql } = require("../predios/lib/db-mysql");
const { simularInventario, simularDespachos } = require("../predios/lib/inventario-ajbgestion");
const { simularCompras } = require("../predios/lib/compras-ajbgestion");
const complemento = require("../predios/lib/complemento-ajbgestion");
const recuento = require("../predios/lib/recuento-ajbgestion");
const { firmar } = require("../predios/lib/firma");
const U = require("../predios/lib/util");

const ACCION = "INVENTARIO_AJBGESTION_MIRAMAR";

// Los ensayos de los cortes anteriores usan estos argumentos posicionales.
function preparar(t, datos, revision, central, despachar, compras, noviembre) {
  return prepararOperacion(t, datos, revision, central, { despachar, compras, noviembre });
}

async function prepararOperacion(t, datos, revision, central, opciones) {
  const { despachar, compras, noviembre, conciliar7287, envioProveeduria } = opciones;
  if (envioProveeduria !== undefined && (!conciliar7287 || !Number.isSafeInteger(envioProveeduria))) {
    throw U.error("El envío a Proveeduría requiere --conciliar-7287 y un número de pedido");
  }
  if ([compras, noviembre, conciliar7287, despachar !== undefined].filter(Boolean).length > 1) {
    throw U.error("Cada operación de AJBGestion se debe aplicar por separado");
  }
  const p = await t.get(`SELECT codigo, activo, escritor, equipo, equipo_id, instancia_id, version_local,
    ultima_conexion, pendientes_local FROM predio WHERE id = 1${revision ? t.forUpdate : ""}`);
  if (p?.codigo !== "MIRAMAR" || !p.activo || p.escritor !== "LOCAL" || p.equipo?.toLowerCase() !== "ajbmiramar" ||
      !p.equipo_id || !p.instancia_id) throw U.error("Revisá la instalación titular de Miramar");
  let plan, descripcion;
  if (conciliar7287) {
    plan = await recuento.simular(t, datos, envioProveeduria);
    descripcion = plan.accion;
  } else if (noviembre) {
    plan = await complemento.simular(t, complemento.verificarLote(datos));
    descripcion = complemento.ACCION;
  } else if (compras) {
    plan = await simularCompras(t, datos);
    descripcion = "Compras de AJBGestion desde el 01/12/2026";
  } else if (despachar !== undefined) {
    plan = await simularDespachos(t, datos, despachar);
    descripcion = "Envíos pendientes de AJBGestion · " + despachar.join(", ");
  } else {
    plan = await simularInventario(t, datos);
    descripcion = "Inventario inicial de AJBGestion desde el 01/12/2026";
  }
  const resultado = { aplicado: plan.aplicado, revision: plan.revision, resumen: plan.resumen };
  if (plan.aplicado || !revision) return resultado;
  if (revision !== plan.revision) throw U.error("Cambió el inventario desde la simulación");
  if (!central.enLinea(p) || Number(p.pendientes_local) !== 0) throw U.error("La notebook debe estar en línea y sincronizada");
  if (await t.get("SELECT id FROM predio_comando WHERE predio_id = 1 AND estado IN ('PENDIENTE','ENTREGADO') LIMIT 1")) {
    throw U.error("Esperá a que la notebook termine las órdenes pendientes");
  }
  if (central.paqueteCodigoParaEquipo(p.codigo, p.equipo_id).version !== p.version_local) {
    throw U.error("Esperá a que la notebook instale la versión publicada");
  }
  const contenido = JSON.stringify({
    accion: ACCION, predio: p.codigo, equipo: p.equipo_id, instancia: p.instancia_id,
    vence: Date.now() + 15 * 60000, revision, datos, despachar, compras: compras || undefined, noviembre: noviembre || undefined,
    recuento: conciliar7287 ? { eventos: 7287, proveeduria: envioProveeduria ?? 7291 } : undefined,
  });
  const cuerpo = JSON.stringify({ contenido, firma: firmar(contenido, central.claveFirma().privada) });
  const r = await t.run(`INSERT INTO predio_comando (predio_id, tipo, ruta, cuerpo, descripcion)
    VALUES (1, 'SISTEMA', ?, ?, ?)`, [ACCION, cuerpo, descripcion]);
  return { ...resultado, orden: r.insertId };
}

async function main() {
  const { values } = parseArgs({ options: {
    archivo: { type: "string" }, aplicar: { type: "string" }, "allow-production": { type: "boolean" },
    "despachar-pendientes": { type: "string" },
    compras: { type: "boolean" },
    "completar-noviembre": { type: "boolean" },
    "conciliar-7287": { type: "boolean" },
    "envio-proveeduria": { type: "string" },
  } });
  const pedidos = values["despachar-pendientes"];
  const envio = values["envio-proveeduria"];
  if (!values.archivo || (values.aplicar !== undefined && !/^[a-f0-9]{64}$/.test(values.aplicar)) ||
      (pedidos !== undefined && !/^[1-9]\d*(,[1-9]\d*)*$/.test(pedidos)) ||
      (envio !== undefined && (!values["conciliar-7287"] || !/^[1-9]\d*$/.test(envio)))) {
    throw U.error("Uso: --archivo datos.json [--despachar-pendientes 123,456 | --compras | --completar-noviembre | --conciliar-7287 [--envio-proveeduria NUMERO]] [--aplicar REVISION] [--allow-production]");
  }
  require("dotenv").config({ quiet: true });
  if (!["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST) &&
      (!values["allow-production"] || !/^verify-(ca|full)$/.test(process.env.DB_SSL_MODE))) {
    throw U.error("La réplica remota requiere --allow-production y TLS verificado");
  }
  const entrada = fs.readFileSync(values.archivo === "-" ? 0 : values.archivo, "utf8");
  const datos = JSON.parse(entrada.replace(/^\uFEFF/, ""));
  const central = require("../api/services/predios-central");
  const pool = require("../api/connection/connection").promise();
  try {
    const db = crearMysql(pool, { predioId: 1 });
    const r = await db.tx(t => prepararOperacion(t, datos, values.aplicar, central, {
      despachar: pedidos?.split(",").map(Number), compras: values.compras,
      noviembre: values["completar-noviembre"], conciliar7287: values["conciliar-7287"],
      envioProveeduria: envio === undefined ? undefined : Number(envio),
    }));
    console.log(JSON.stringify(r));
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch(e => {
  // Los mensajes de MySQL pueden contener la orden completa.
  console.error(e.name === "ErrorPredio" ? e.message : "Falló la preparación del inventario (" + (e.code || e.name) + ")");
  process.exitCode = 1;
});

module.exports = { preparar, prepararOperacion };
