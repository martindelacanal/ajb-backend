"use strict";

// Mantenimiento del corte de Miramar. Se ejecuta en el servidor de Mi AJB.
// Sólo encola la orden. La notebook verifica de nuevo la simulación y escribe.
const fs = require("node:fs");
const { parseArgs } = require("node:util");
const { crearMysql } = require("../predios/lib/db-mysql");
const { simularInventario, simularDespachos } = require("../predios/lib/inventario-ajbgestion");
const { simularCompras } = require("../predios/lib/compras-ajbgestion");
const complemento = require("../predios/lib/complemento-ajbgestion");
const { firmar } = require("../predios/lib/firma");
const U = require("../predios/lib/util");

const ACCION = "INVENTARIO_AJBGESTION_MIRAMAR";

async function preparar(t, datos, revision, central, despachar, compras = false, noviembre = false) {
  if (noviembre && (compras || despachar !== undefined)) throw U.error("El complemento de noviembre se aplica por separado");
  if (compras && despachar !== undefined) throw U.error("Las compras históricas se importan por separado");
  const p = await t.get(`SELECT codigo, activo, escritor, equipo, equipo_id, instancia_id, version_local,
    ultima_conexion, pendientes_local FROM predio WHERE id = 1${revision ? t.forUpdate : ""}`);
  if (p?.codigo !== "MIRAMAR" || !p.activo || p.escritor !== "LOCAL" || p.equipo?.toLowerCase() !== "ajbmiramar" ||
      !p.equipo_id || !p.instancia_id) throw U.error("Revisá la instalación titular de Miramar");
  const plan = noviembre ? await complemento.simular(t, complemento.verificarLote(datos))
    : compras ? await simularCompras(t, datos)
    : despachar === undefined ? await simularInventario(t, datos) : await simularDespachos(t, datos, despachar);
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
  });
  const cuerpo = JSON.stringify({ contenido, firma: firmar(contenido, central.claveFirma().privada) });
  const r = await t.run(`INSERT INTO predio_comando (predio_id, tipo, ruta, cuerpo, descripcion)
    VALUES (1, 'SISTEMA', ?, ?, ?)`, [ACCION, cuerpo, noviembre ? complemento.ACCION
      : compras ? "Compras de AJBGestion desde el 01/12/2026" : despachar
      ? "Envíos pendientes de AJBGestion · " + despachar.join(", ")
      : "Inventario inicial de AJBGestion desde el 01/12/2026"]);
  return { ...resultado, orden: r.insertId };
}

async function main() {
  const { values } = parseArgs({ options: {
    archivo: { type: "string" }, aplicar: { type: "string" }, "allow-production": { type: "boolean" },
    "despachar-pendientes": { type: "string" },
    compras: { type: "boolean" },
    "completar-noviembre": { type: "boolean" },
  } });
  const pedidos = values["despachar-pendientes"];
  if (!values.archivo || (values.aplicar !== undefined && !/^[a-f0-9]{64}$/.test(values.aplicar)) ||
      (pedidos !== undefined && !/^[1-9]\d*(,[1-9]\d*)*$/.test(pedidos))) {
    throw U.error("Uso: --archivo datos.json [--despachar-pendientes 123,456 | --compras | --completar-noviembre] [--aplicar REVISION] [--allow-production]");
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
    const r = await db.tx(t => preparar(t, datos, values.aplicar, central, pedidos?.split(",").map(Number),
      values.compras, values["completar-noviembre"]));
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

module.exports = { preparar };
