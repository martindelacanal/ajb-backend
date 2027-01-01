"use strict";

// La credencial breve la entrega Recepción en persona. Los tres carteles son
// públicos y no contienen datos del padrón, sesiones de cajero ni descuentos.
const { randomInt, randomBytes } = require("node:crypto");
const U = require("../../predios/lib/util");
const { puedeGestionarReservas } = require("../../predios/lib/api/comun");
const { esDniValido } = require("../security/dni");
const { limitar } = require("../security/recuperacion-password");
const { obtenerPredio } = require("./predios-central");
const perfiles = ["afiliado", "convenio", "particular"];
const codigoInvalido = () => U.error("Revisá el DNI, el acceso y el código. Si venció, pedí otro en Recepción.", 403);
const dni = d => {
  const valor = String(d ?? "").trim();
  if (!esDniValido(valor) || String(Number(valor)) !== valor) throw U.error("El DNI debe tener de 6 a 8 dígitos, sin puntos.");
  return valor;
};
const huella = (d, codigo) => U.sha256("miramar-dia/" + d + "/" + codigo);
const acciones = ["ingresar", "cotizar", "reservar"];

async function ficha(c, predio, actor, documento, perfil) {
  const r = await require("./recepcion").operar(c, predio, actor, "familia", { q: documento });
  const p = r.titular || r.particular_padron;
  if (p && String(p.dni) !== documento) throw U.error("Usá el DNI del titular de la reserva. Revisá su ficha en Recepción.", 409);
  const b = r.beneficios || {};
  const ajb = b.afiliado || b.acreditable;
  if (perfil === "afiliado" ? !ajb : ajb || (perfil === "convenio" && !b.convenios?.length)) {
    throw U.error("Ese acceso no corresponde al titular. Revisá la afiliación o las tarifas asociadas en Recepción.", 409);
  }
  return { p, opciones: b, necesitaAlta: !r.titular };
}

async function emitir(c, predio, actor, b) {
  if (predio.codigo !== "MIRAMAR" || predio.escritor !== "LOCAL" || !actor.id || !puedeGestionarReservas(actor)) throw U.error("Sólo Recepción puede habilitar el ingreso del día.", 403);
  const documento = dni(b.dni);
  const perfil = b.perfil;
  if (!perfiles.includes(perfil)) throw U.error("Elegí el acceso para reservar.");
  if (b.verificado !== true) throw U.error("Verificá el documento y la condición del titular antes de emitir el código.");
  await ficha(c, predio, actor, documento, perfil);
  const caracteres = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codigo = Array.from({ length: 12 }, () => caracteres[randomInt(caracteres.length)]).join("");
  // El pase anterior deja de servir. La medianoche local también corta el plazo.
  await c.query("DELETE FROM turismo_pase_dia WHERE vencimiento < UTC_TIMESTAMP() - INTERVAL 1 DAY LIMIT 200");
  await c.query("DELETE FROM turismo_pase_dia WHERE predio_id=? AND documento=? AND reserva_id IS NULL", [predio.id, documento]);
  await c.query(`INSERT INTO turismo_pase_dia(predio_id,huella,perfil,documento,operador_id,vencimiento)
    VALUES (?,?,?,?,?,LEAST(UTC_TIMESTAMP()+INTERVAL 20 MINUTE, DATE(UTC_TIMESTAMP()-INTERVAL 3 HOUR)+INTERVAL 27 HOUR))`,
    [predio.id, huella(documento,codigo), perfil, documento, actor.id]);
  return { codigo, perfil };
}

function solicitud(b, f, perfil, documento, hoy, operacion) {
  const fin = U.fecha(b.salida, { requerido: true });
  if (fin <= hoy || fin > U.sumarDias(hoy, 366) || b.ingreso !== hoy) throw U.error("El ingreso es hoy y la salida debe ser posterior, dentro de un año.");
  if (!Array.isArray(b.invitados) || b.invitados.length > 99) throw U.error("Revisá las personas que viajan.");
  const texto = valor => {
    if (typeof valor !== "string") throw U.error("Completá nombre y apellido.");
    return U.texto(valor, { requerido: true, max: 45 });
  };
  const persona = (v, d) => ({ dni: d, nombre: texto(v?.nombre), apellido: texto(v?.apellido),
    fecha_nacimiento: U.fecha(v?.fecha_nacimiento, { requerido: true, campo: "El nacimiento" }) });
  const viaja = b.viaja !== false;
  if (!viaja && perfil !== "afiliado") throw U.error("El titular debe estar en la reserva.");
  const titular = persona({
    nombre: f.p?.nombre || b.persona?.nombre, apellido: f.p?.apellido || b.persona?.apellido,
    fecha_nacimiento: f.p?.fecha_nacimiento || b.persona?.fecha_nacimiento
  }, documento);
  const personas = viaja ? [{ ...titular, parentesco_id: 1 }] : [];
  for (const v of b.invitados) {
    const d = dni(v?.dni);
    if (d === documento) throw U.error("El titular no puede figurar como invitado.");
    // Turismo recupera los vínculos ya registrados. Las personas nuevas
    // ingresan como invitados, sin atribuirles parentesco desde el teléfono.
    personas.push({ ...persona(v, d), parentesco_id: 5 });
  }
  if (!personas.length) throw U.error("Indicá quiénes van a viajar.");
  const convenio = perfil === "convenio" ? U.id(b.convenio_id, "La tarifa") : null;
  if (convenio && !f.opciones.convenios.some(t => Number(t.id) === convenio)) throw U.error("Elegí una de tus tarifas vigentes.");
  return {
    operacion, tipo: "GENERAL", servicio_id: U.id(b.servicio_id, "El servicio"),
    recurso_id: U.id(b.recurso_id, "El alojamiento"), regimen_id: U.id(b.regimen_id, "El régimen", false),
    fecha_inicio: hoy, fecha_fin: fin, titular_dni: documento,
    particular: f.necesitaAlta ? { ...titular, ...(f.p ? { padron_id: f.p.id } : {}) } : null,
    convenio_id: convenio, afiliado_verificado: perfil === "afiliado" && !!f.opciones.acreditable,
    perfil_esperado: perfil.toUpperCase(), solicitud_titular: perfil === "afiliado",
    personas, motivo: "Reserva presencial del día · " + perfil
  };
}

async function atender(c, accion, b) {
  if (!acciones.includes(accion)) throw U.error("Operación desconocida.", 404);
  const documento = dni(b.dni);
  const codigo = String(b.codigo || "").replace(/[ -]/g, "").toUpperCase();
  if (!/^[A-Z2-9]{12}$/.test(codigo) || !perfiles.includes(b.perfil)) throw codigoInvalido();
  const [[pase]] = await c.query(`SELECT id,predio_id,operador_id,perfil,reserva_id,solicitud
    FROM turismo_pase_dia WHERE huella=? AND documento=? AND perfil=? AND vencimiento>UTC_TIMESTAMP() FOR UPDATE`,
    [huella(documento,codigo), documento, b.perfil]);
  if (!pase) throw codigoInvalido();
  const marca = U.sha256(JSON.stringify(b.reserva || {}));
  if (pase.reserva_id) {
    if (accion === "reservar" && pase.solicitud === marca) return { id: pase.reserva_id };
    throw U.error("El código ya se usó para una reserva.", 409);
  }
  const predio = await obtenerPredio(c, "MIRAMAR");
  if (!predio?.activo || Number(pase.predio_id) !== Number(predio.id) || predio.escritor !== "LOCAL") throw codigoInvalido();
  const [[actor]] = await c.query(`SELECT id,rol,nombre,gestionar_reservas,general_usuario_id FROM predio_usuario
    WHERE predio_id=? AND id=? AND activo=1 AND debe_cambiar_clave=0 FOR SHARE`, [predio.id, pase.operador_id]);
  if (!actor || !puedeGestionarReservas(actor)) throw codigoInvalido();
  const operar = (a, datos) => require("./recepcion").operar(c, predio, actor, a, datos);
  const f = await ficha(c, predio, actor, documento, pase.perfil);
  const hoy = U.hoy();
  const o = await operar("opciones", {});
  if (accion === "ingresar") {
    return { hoy, servicios: o.servicios, recursos: o.recursos, regimenes: o.regimenes,
      vinculos: o.servicio_regimenes, horarios: o.horarios,
      convenios: pase.perfil === "convenio" ? f.opciones.convenios.map(t => ({ id: t.id, nombre: t.nombre })) : [],
      completar: ["nombre", "apellido", "fecha_nacimiento"].filter(k => !f.p?.[k]) };
  }
  const entrada = solicitud(b.reserva || {}, f, pase.perfil, documento, hoy, "dia-" + randomBytes(18).toString("hex"));
  const servicio = o.servicios.find(s => s.id === entrada.servicio_id);
  if (!servicio || !o.recursos.some(r => r.servicio_id === servicio.id && r.id === entrada.recurso_id) ||
      (servicio.modelo_tarifa !== "PRECIO_UNICO" && !o.servicio_regimenes.some(v => v.servicio_id === servicio.id && v.regimen_id === entrada.regimen_id))) {
    throw U.error("Elegí un servicio, alojamiento y régimen disponibles en Miramar.");
  }
  const cot = await operar("cotizar", entrada);
  const revision = U.sha256(JSON.stringify([pase.id, marca, cot.cotizacion_esperada]));
  if (accion === "cotizar") return { total: cot.total, tarifa: cot.perfil_tarifa.nombre, revision };
  if (b.revision !== revision || U.hoy() !== hoy) throw U.error("Los datos o el importe cambiaron. Volvé a revisar la reserva.", 409);
  const r = await operar("guardar", { ...entrada, cotizacion_esperada: cot.cotizacion_esperada });
  await c.query("UPDATE turismo_pase_dia SET reserva_id=?,solicitud=? WHERE id=?", [r.id, marca, pase.id]);
  return { id: r.id };
}

function instalar(router, pool) {
  router.post("/MIRAMAR/dia/:accion", async (req,res) => {
    res.set("Cache-Control", "no-store");
    let c;
    try {
      const db = pool();
      if (!req.is("application/json") || !req.body || !acciones.includes(req.params.accion)) throw codigoInvalido();
      await limitar(db, "miramar-dia-ip:" + req.ip, 250, 600, process.env.JWT_SECRET);
      await limitar(db, "miramar-dia-dni:" + dni(req.body.dni), 30, 600, process.env.JWT_SECRET);
      c = await db.getConnection();
      await c.beginTransaction();
      const resultado = await atender(c, req.params.accion, req.body);
      await c.commit();
      res.json(resultado);
    } catch (e) {
      if (c) await c.rollback();
      if (e.statusCode === 429) return res.status(429).json({ mensaje: "Demasiados intentos. Esperá unos minutos antes de volver a probar." });
      if (e instanceof U.ErrorPredio && e.status < 500) return res.status(e.status).json({ mensaje: e.message });
      console.error("[miramar-dia]", e?.code || "ERROR");
      res.status(503).json({ mensaje: "No pudimos completar la operación. Consultá a Recepción." });
    } finally { c?.release(); }
  });
}
module.exports = { emitir, atender, solicitud, instalar };
