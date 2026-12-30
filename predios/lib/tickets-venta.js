"use strict";

// El ID enlaza la operación con pagos, caja, stock y cierres. El número que
// ve el cliente es un comprobante de esa operación, inmutable y por boca.
const N = require("./negocio");
const U = require("./util");

const INICIO_MIRAMAR = "2027-01-01 00:00:00"; // Misma hora argentina que predio_venta.fecha.
const DIGITOS = 10; // id es INT en la réplica.
const prefijo = boca => `ticket.${boca}.`;
const clave = (boca, id) => prefijo(boca) + String(id).padStart(DIGITOS, "0");
const huella = (claveTicket, numero) => U.sha256(claveTicket + ":" + numero);

// predio_recepcion_recibo ya guarda las respuestas de las operaciones de
// venta. Esta clave interna (no aceptada como operación del cliente) guarda
// sólo el número como entero JSON. Viaja con los mismos respaldos y réplica.
// El índice único (predio_id, clave) permite consultar el último de una boca
// sin contar ventas ni depender de una secuencia local al restaurar una copia.
async function registrarVenta(t, ctx, datos) {
  let numero;
  const id = await N.insertar(t, ctx, "predio_venta", async ventaId => {
    if (ctx.codigoPredio === "MIRAMAR" && datos.fecha >= INICIO_MIRAMAR) {
      const boca = datos.boca_id;
      // POST /ventas es sólo local. BEGIN IMMEDIATE serializa las cajas y
      // reserva el ID antes de leer el último número, incluidas las anuladas.
      const k = clave(boca, ventaId);
      const anterior = await t.get(`SELECT clave, huella, respuesta FROM predio_recepcion_recibo
        WHERE predio_id = ? AND clave BETWEEN ? AND ? ORDER BY clave DESC LIMIT 1${t.forUpdate}`,
      [ctx.pid, clave(boca, 0), prefijo(boca) + "9".repeat(DIGITOS)]);
      const ultimo = anterior ? Number(anterior.respuesta) : 0;
      if (anterior && (anterior.clave >= k || !Number.isSafeInteger(ultimo) || ultimo < 1 || ultimo >= ventaId ||
          huella(anterior.clave, ultimo) !== anterior.huella)) {
        throw U.error("Revisá la numeración de tickets de esta boca antes de cobrar.", 409);
      }
      numero = ultimo + 1;
      // Encolar primero el comprobante. Aunque se corte el lote de subida,
      // la réplica nunca mostrará el ID general de una venta recién numerada.
      await N.insertar(t, ctx, "predio_recepcion_recibo", {
        clave: k, huella: huella(k, numero), respuesta: String(numero),
      });
    }
    return datos;
  });
  return { id, numero_ticket: numero ?? id };
}

// Fragmento SQL para SQLite y MySQL. Sin comprobante por boca, se conserva
// el número impreso originalmente, incluso al reimprimir o anular.
function ticketSql(alias, campo, aplica) {
  const id = `${alias}.${campo}`;
  const numero = `COALESCE(CAST(tk.respuesta AS SIGNED), ${id})`;
  const condicion = `tk.predio_id = ${alias}.predio_id AND tk.clave = CONCAT('ticket.', ${alias}.boca_id, '.',
    SUBSTR(CONCAT('${"0".repeat(DIGITOS)}', ${id}), -${DIGITOS}))`;
  return {
    union: `LEFT JOIN predio_recepcion_recibo tk ON ${condicion}${aplica ? " AND " + aplica : ""}`,
    numero: aplica ? `CASE WHEN ${aplica} THEN ${numero} END` : numero,
  };
}

const ticketVenta = ticketSql("v", "id");
const ticketCaja = ticketSql("m", "venta_id");
const ticketPermiso = ticketSql("x", "referencia_id", "x.tipo='ANULAR_VENTA'");
const ticketStock = ticketSql("m", "referencia_id", "m.referencia_tipo='venta'");

// En la cuenta de una estadía sólo se guarda venta_id. Tomar la boca de la
// venta original, sin interpretar ni publicar observaciones del movimiento.
const ticketEstadia = {
  campos: `${ticketVenta.numero} AS numero_ticket, b.nombre AS boca`,
  union: `LEFT JOIN predio_venta v ON v.predio_id=m.predio_id AND v.id=m.venta_id
    LEFT JOIN predio_boca b ON b.predio_id=v.predio_id AND b.id=v.boca_id
    ${ticketVenta.union}`,
};

function rotuloTicket(fila) {
  return String(fila.numero_ticket ?? fila.venta_id) + (fila.boca ? " · " + fila.boca : "");
}

// Para avisos y cuentas que pueden mezclar varias bocas.
async function referenciaTicket(db, pid, ventaId) {
  const venta = await db.get(`SELECT ${ticketVenta.numero} AS numero_ticket, b.nombre AS boca
    FROM predio_venta v JOIN predio_boca b ON b.predio_id=v.predio_id AND b.id=v.boca_id
    ${ticketVenta.union}
    WHERE v.predio_id=? AND v.id=?`, [pid, ventaId]);
  return venta ? rotuloTicket(venta) : String(ventaId);
}

module.exports = { registrarVenta, ticketVenta, ticketCaja, ticketPermiso, ticketStock, ticketEstadia, rotuloTicket, referenciaTicket };
