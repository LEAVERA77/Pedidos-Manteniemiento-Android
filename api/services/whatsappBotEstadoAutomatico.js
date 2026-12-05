/** Flujo de estado existente: depende solo de adaptadores inyectados.
 * No verifica por sí solo aislamiento por tenant ni identidad del remitente.
 */
export async function responderEstadoAutomaticoWa(phone, tid, phoneNumberId, {query, reply, warn = console.warn} = {}) {
  if (typeof query !== "function" || typeof reply !== "function" || typeof warn !== "function") throw Error("Adaptadores de estado incompletos");
  try {
    const dig = String(phone || "").replace(/\D/g, "");
    if (dig.length < 8) return false;
    const r = await query(
      `SELECT numero_pedido, tipo_trabajo, estado, fecha_creacion
       FROM pedidos
       WHERE tenant_id = $1 AND estado NOT IN ('Cerrado','Desestimado','Derivado externo')
         AND (telefono_contacto = $2
              OR regexp_replace(COALESCE(telefono_contacto,''),'\\D','','g') LIKE '%' || $3)
       ORDER BY fecha_creacion DESC LIMIT 3`,
      [Number(tid), phone, dig.slice(-10)]
    );
    if (!r.rows?.length) {
      await reply(
        phone,
        "No encontramos reclamos abiertos asociados a tu número.\n\n" +
          "Podés escribir *0* para buscar por NIS/nombre, o *menú* para ver opciones.",
        tid,
        phoneNumberId
      );
      return true;
    }
    let msg = "📋 *Tus reclamos abiertos:*\n\n";
    for (const p of r.rows) {
      const fecha = p.fecha_creacion ? new Date(p.fecha_creacion).toLocaleDateString("es-AR") : "";
      msg += `• *${p.numero_pedido || "#"}* — ${p.tipo_trabajo || "Sin tipo"}\n  Estado: *${p.estado}* (${fecha})\n\n`;
    }
    msg += "_Escribí *menú* para más opciones._";
    await reply(phone, msg, tid, phoneNumberId);
    return true;
  } catch (e) {
    warn("[wa-auto-status]", e?.message || e);
    return false;
  }
}
