"use strict";
const U = require("../../predios/lib/util");
const { crearMysql } = require("../../predios/lib/db-mysql");
const { proyeccion } = require("../../predios/lib/api/proyeccion");
const { crearNotificacion } = require("./notificaciones");
const { enviarCorreoPlantilla } = require("./correo");
const { esCorreoValido } = require("./correo/config");

function periodo({ frecuencia, hora }, ahora = U.fechaHora()) {
  const hoy = ahora.slice(0, 10);
  if (Number(ahora.slice(11,13)) < Number(hora)) return null;
  const hasta = U.sumarDias(hoy, -1);
  let desde;
  if (frecuencia === "DIARIA") desde = hasta;
  else if (frecuencia === "SEMANAL" && new Date(hoy).getUTCDay() === 1) desde = U.sumarDias(hoy, -7);
  else if (frecuencia === "MENSUAL" && hoy.endsWith("-01")) desde = hasta.slice(0,8) + "01";
  return desde ? { desde, hasta, dias: Math.round((Date.parse(hoy) - Date.parse(desde)) / 86400000) } : null;
}

const numero = n => Number(n).toLocaleString("es-AR", { maximumFractionDigits: 3 });
function csv(valor) {
  if (typeof valor === "number") return String(valor).replace(".", ",");
  let texto = String(valor || "").replace(/[\r\n\t]/g, " ");
  if (/^\s*[=+@-]/.test(texto)) texto = "'" + texto;
  return '"' + texto.replace(/"/g, '""') + '"';
}
function prepararInforme(filas, tickets, rango, pendientes) {
  const principales = filas.filter(p => p.vendido > 0).sort((a,b) => b.importe-a.importe).slice(0, 6);
  const comprar = filas.filter(p => p.compra > 0);
  const fecha = d => d.split("-").reverse().join("/");
  const periodo = rango.desde === rango.hasta ? fecha(rango.desde) : fecha(rango.desde) + " al " + fecha(rango.hasta);
  const titulo = "Miramar · Ventas del " + periodo;
  const parrafos = [
    numero(tickets.n) + " ventas confirmadas por $" + numero(tickets.total) + ".",
    "Según el consumo de esos " + rango.dias + " días y el stock actual, habría que reponer " + comprar.length + " productos para cubrir otro período igual.",
  ];
  if (principales.length) parrafos.push("Mayor facturación por producto · " + principales.map(p => p.producto + " (" + numero(p.vendido) + " " + p.unidad + ")").join(", ") + ".");
  if (pendientes) parrafos.push("Hay movimientos pendientes de sincronización. Estas cifras son provisorias.");
  const lineas = ["Producto;Categoría;Unidad;Vendido;Importe;Stock actual;Consumo;Venta estimada;Consumo estimado;Compra sugerida"];
  for (const p of filas) lineas.push([p.producto, p.categoria, p.unidad, p.vendido, p.importe, p.stock,
    p.consumo, p.estimado, p.necesario, p.compra].map(csv).join(";"));
  return { titulo, parrafos, archivo: { filename: "miramar-" + rango.desde + "-" + rango.hasta + ".csv",
    content: Buffer.from("\uFEFF" + lineas.join("\r\n"), "utf8"), contentType: "text/csv; charset=utf-8" } };
}

async function informe(db, p, rango) {
  const { filas } = await proyeccion({ db: crearMysql(db, { predioId: p.id }), pid: p.id, usuario: { rol: "ADMIN" }, query: rango });
  const [[tickets]] = await db.query(`SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM predio_venta
    WHERE predio_id=? AND estado='CONFIRMADA' AND fecha>=? AND fecha<?`, [p.id, rango.desde, U.sumarDias(rango.hasta, 1)]);
  return prepararInforme(filas, tickets, rango, Number(p.pendientes_local) || p.sin_conexion);
}

// La clave única corresponde al período, el destinatario y el canal. Sólo un
// proceso puede reclamarlo. Los fallos permiten hasta tres intentos espaciados.
const clave = "predio_id=? AND usuario_id=? AND canal=? AND desde=? AND hasta=?";
async function tomar(c, id) {
  const [nueva] = await c.query(`INSERT IGNORE INTO turismo_reporte_envio(predio_id,usuario_id,canal,desde,hasta,intento)
    VALUES(?,?,?,?,?,UTC_TIMESTAMP())`, id);
  if (nueva.affectedRows === 1) return true;
  const [reintento] = await c.query(`UPDATE turismo_reporte_envio SET intentos=intentos+1,intento=UTC_TIMESTAMP()
    WHERE ${clave} AND terminado IS NULL AND intentos<3 AND intento < UTC_TIMESTAMP()-INTERVAL 15 MINUTE`, id);
  return reintento.affectedRows === 1;
}
async function ejecutar(pool, { ahora = U.fechaHora(), notificar = crearNotificacion, enviar = enviarCorreoPlantilla, resumir = informe } = {}) {
  const [predios] = await pool.query(`SELECT p.id,p.codigo,p.pendientes_local,r.correo,r.notificacion,r.frecuencia,r.hora,
    (p.escritor='LOCAL' AND (p.ultima_conexion IS NULL OR p.ultima_conexion < NOW()-INTERVAL 15 MINUTE)) AS sin_conexion
    FROM predio p JOIN turismo_reporte_predio r ON r.predio_id=p.id
    WHERE p.codigo='MIRAMAR' AND p.activo=1 AND (r.correo=1 OR r.notificacion=1)`);
  let entregas = 0;
  for (const p of predios) {
    const rango = periodo(p, ahora);
    if (!rango) continue;
    // Mismos destinatarios que en predios-avisos y el panel de predios.
    const [destinos] = await pool.query(`SELECT u.id,u.email FROM usuario u JOIN rol r ON r.id=u.rol_id
      WHERE r.nombre='admin' AND u.habilitado='Y' AND COALESCE(u.bloqueo_tipo,'') <> 'total'`);
    let datos;
    for (const u of destinos) for (const canal of ["NOTIFICACION","CORREO"]) {
      const email = canal === "CORREO";
      if (email ? !Number(p.correo) || !esCorreoValido(u.email) : !Number(p.notificacion)) continue;
      const id = [p.id, u.id, canal, rango.desde, rango.hasta];
      if (!await tomar(pool, id)) continue;
      const c = await pool.getConnection();
      try {
        if (!datos) datos = await resumir(c, p, rango);
        if (email) {
          const r = await enviar({ para: u.email, asunto: datos.titulo, titulo: datos.titulo,
            parrafos: datos.parrafos, adjuntos: [datos.archivo] });
          if (!r?.enviado) throw Object.assign(new Error("Correo no enviado"), { code: "ENVIO_PENDIENTE" });
        } else {
          await c.beginTransaction();
          await notificar(c, { usuarioId: u.id, tipo: "PREDIO_REPORTE", titulo: datos.titulo,
            mensaje: datos.parrafos.join("\n"), payload: { predio: p.codigo, ...rango } });
        }
        await c.query("UPDATE turismo_reporte_envio SET terminado=UTC_TIMESTAMP() WHERE " + clave, id);
        if (!email) await c.commit();
        entregas++;
      } catch (e) {
        if (!email) await c.rollback();
        console.error("[reportes-miramar]", canal, e?.code || "ERROR");
      } finally { c.release(); }
    }
  }
  return entregas;
}
function iniciar(pool) {
  let activo = false;
  const ciclo = async () => {
    if (activo) return;
    activo = true;
    try { await ejecutar(pool); }
    catch (e) { console.error("[reportes-miramar]", e?.code || "ERROR"); }
    finally { activo = false; }
  };
  setTimeout(ciclo, 30000).unref();
  setInterval(ciclo, 5 * 60000).unref();
}
module.exports = { iniciar, ejecutar, periodo, prepararInforme, informe };
