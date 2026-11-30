import express from "express";
import { createHash } from "node:crypto";
import { authWithTenantHost, authMiddleware, adminOnly } from "../middleware/auth.js";
import { tenantHostMiddleware } from "../middleware/tenantHost.js";
import { query, withTransaction } from "../db/neon.js";
import { sendFcmToUsuario } from "../services/fcmPush.js";
import { pedidosTableHasTenantIdColumn, tableHasColumn, usuariosTenantColumnName } from "../utils/tenantScope.js";
import { pushPedidoBusinessFilter, rubroEfectivoParaTipos, pedidosHasBusinessTypeColumn, loadTenantBusinessContext } from "../utils/businessScope.js";
import { parseFotosBase64, splitUrls, toJoinedUrls } from "../utils/helpers.js";
import { uploadManyBase64, destroyCloudinaryImageBySecureUrl } from "../services/cloudinary.js";
import { getUserTenantId } from "../utils/tenantUser.js";
import {
  tipoTrabajoPermitidoParaNuevoPedido,
  tiposReclamoParaClienteTipo,
  normalizarPrioridadPedido,
  tipoPermiteSolicitudDerivacionTerceroCoopElectrica,
} from "../services/tiposReclamo.js";
import {
  notifyPedidoCierreWhatsAppSafe,
  notifyPedidoClienteActualizacionWhatsAppSafe,
  notifyPedidoAltaClienteWhatsAppSafe,
  notifyPedidoDerivacionClienteWhatsAppSafe,
  notifyPedidoClienteTextoPlanoWhatsAppSafe,
  sendTenantWhatsAppText,
} from "../services/whatsappService.js";
import {
  textoClienteFotoCalidadPendiente,
  loadActiveBusinessTypeForTenant,
} from "../services/pedidoFotoValidacionWa.js";
import { normalizeWhatsAppRecipientForMeta } from "../services/metaWhatsapp.js";
import {
  enqueueNotificacionPedidoCerradoParaTecnico,
  enqueueNotificacionSolicitudDerivacionParaAdmins,
} from "../services/notificacionesMovilEnqueue.js";
import {
  lookupDistribuidorTrafoPorNisMedidor,
  contarPedidosAbiertosMismaZona,
  OUTAGE_SECTOR_MULTI_RECLAMO,
} from "../services/pedidoZonaOutage.js";
import { buildClientesAfectadosPayload, insertClientesAfectadosLog } from "../services/clientesAfectadosLog.js";
import { registerPedidoOperativaRoutes } from "./pedidoOperativa.js";
import { allocarSiguienteNumeroPedido } from "../services/pedidoContador.js";
import { validarDiarioCampo, aplicarDiarioCampo } from "../services/trabajoCampoOffline.js";
import { validarSesionCampo, verificarActorCampo } from "../services/campoAuthorization.js";
import { logOperacionAudit } from "../services/operacionAuditLog.js";
import { ejecutarBuscarPedidosGlobal } from "../services/pedidosBuscarGlobal.js";
import {
  derivacionReclamosDesdeConfig,
  resolverContactoDerivacion,
  buildDerivacionExternaMensaje,
  etiquetaDestinoDerivacion,
  isValidWhatsappInternational,
  trimNombreDerivacion,
} from "../utils/derivacionReclamos.js";
import { propagarTelefonoReclamanteASociosCatalogoIfEmpty } from "../utils/propagarTelefonoReclamanteASocios.js";
import {
  humanChatOpenOrGetSession,
  humanChatAppendOutbound,
  humanChatActivateSession,
} from "../services/whatsappHumanChat.js";
import { actualizarSociosCatalogoCoordsSiMatchPedido } from "../utils/sociosCatalogoCoordsFromPedido.js";
import { regeocodificarPedido } from "../services/regeocodificarPedido.js";
import { getTenantProvinciaNominatim } from "../services/tenantProvincia.js";
import { upsertCorreccionOperadorDesdePedido } from "../services/correccionesDirecciones.js";

const router = express.Router();

/** Sincroniza como una sola transacción el diario offline, sin SQL enviado por el dispositivo. */
router.post(["/:id/trabajo-offline", "/:id/trabajo-offline-gps100-v2"], (req,res,next)=>{
  const gps100v2=req.path.endsWith("/trabajo-offline-gps100-v2");
  if(gps100v2 && process.env.CAMPO_GPS100_V2_ENABLED!=="true")
    return res.status(503).json({error:"Geocerca experimental deshabilitada; el trabajo se conserva."});
  return next();
}, authMiddleware, tenantHostMiddleware, async (req,res,next)=>{
  // No usar businessContextMiddleware: tiene efectos sobre el selector global de WhatsApp.
  try {
    const ctx=await loadTenantBusinessContext(Number(req.tenantId));
    req.activeBusinessType=ctx.activeBusinessType;req.businessTypeFilterEnabled=ctx.businessTypeFilterEnabled;
    next();
  } catch (_) { return res.status(503).json({error:"No se pudo verificar el rubro; el trabajo se conserva."}); }
}, async (req, res) => {
  const rol=String(req.user?.rol || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (!["tecnico","supervisor"].includes(rol)) return res.status(403).json({ error:"Solo técnico o supervisor" });
  const usuarioId=Number(req.user?.id), tenantId=Number(req.tenantId), businessType=req.activeBusinessType;
  if (!Number.isSafeInteger(usuarioId) || usuarioId<1 || !Number.isSafeInteger(tenantId) || tenantId<1 ||
      !req.businessTypeFilterEnabled || !["electricidad","agua","municipio"].includes(businessType))
    return res.status(503).json({ error:"No se pudo verificar usuario, organización y rubro" });
  if (!/^[1-9]\d*$/.test(req.params.id) || Number(req.params.id)!==req.body?.pedido_id)
    return res.status(400).json({ error:"El pedido no coincide con la operación" });
  try {
    const gps100v2=req.path.endsWith("/trabajo-offline-gps100-v2");
    if(gps100v2 ? req.body?.geo_version!==2 : Object.hasOwn(req.body||{},"geo_version"))
      return res.status(400).json({error:"La versión de geocerca no corresponde a esta ruta; el trabajo se conserva."});
    validarSesionCampo(req);
    const contexto={usuarioId,tenantId,businessType};
    const validado=validarDiarioCampo(req.body,contexto);
    const resultado=await withTransaction(async db=>{
      await verificarActorCampo(db,contexto);
      return aplicarDiarioCampo(db,req.body,contexto,validado,{gps100v2});
    });
    return res.status(resultado.repetida ? 200 : 201).json({ ok:true, operacion_id:req.body.operacion_id, ...resultado, ...(gps100v2 ? { geo_version:2 } : {}) });
  } catch (e) {
    if ([400,401,403,409,503].includes(e.statusCode)) return res.status(e.statusCode).json({error:e.message,code:e.code});
    if (e.code==='23503') return res.status(409).json({error:"El pedido ya no está disponible; se conserva el trabajo para revisión.",code:"conflicto_campo"});
    console.error("[trabajo-offline]",e?.code || "error");
    return res.status(500).json({error:"No se pudo confirmar la sincronización; el trabajo debe conservarse."});
  }
});

router.use(authWithTenantHost);

const MAX_OBSERVACIONES_DERIVACION_API = 2000;

async function assertPedidoMismoTenant(pedido, req) {
  if (!(await pedidosTableHasTenantIdColumn())) return;
  if (pedido.tenant_id == null) return;
  if (Number(pedido.tenant_id) !== Number(req.tenantId)) {
    const e = new Error("Sin permiso para este pedido");
    e.statusCode = 403;
    throw e;
  }
}

async function sqlTableExistsPublic(name) {
  try {
    const r = await query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1`,
      [name]
    );
    return r.rows.length > 0;
  } catch {
    return false;
  }
}

/** Pedido por id + tenant sin filtro `business_type` (admin multi-rubro). */
async function getPedidoPorIdEnTenant(id, tenantId) {
  const pid = Number(id);
  const tid = Number(tenantId);
  if (!Number.isFinite(pid) || pid < 1 || !Number.isFinite(tid) || tid < 1) return null;
  if (await pedidosTableHasTenantIdColumn()) {
    const r = await query(`SELECT * FROM pedidos WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [pid, tid]);
    return r.rows[0] || null;
  }
  const r = await query(`SELECT * FROM pedidos WHERE id = $1 LIMIT 1`, [pid]);
  return r.rows[0] || null;
}

async function loadNombreCliente(tenantId) {
  const tid = Number(tenantId);
  if (!Number.isFinite(tid)) return "GestorNova";
  const r = await query(`SELECT nombre FROM clientes WHERE id = $1 LIMIT 1`, [tid]);
  return String(r.rows?.[0]?.nombre || "GestorNova").trim() || "GestorNova";
}

/** Avisos al vecino (PUT / transiciones): solo si el reclamo vino por el bot / canal WhatsApp. */
function pedidoOrigenWhatsappCliente(row) {
  return String(row?.origen_reclamo || "")
    .trim()
    .toLowerCase() === "whatsapp";
}

/**
 * Avisos automáticos al teléfono del pedido (ejecución, avance, actividad en campo):
 * WhatsApp bot + cargas web/API típicas; sigue exigiendo teléfono válido en el flujo del caller.
 */
function pedidoClienteRecibeAvisosAutomaticosOperacion(row) {
  const o = String(row?.origen_reclamo || "")
    .trim()
    .toLowerCase();
  if (o === "whatsapp") return true;
  if (!o || o === "web" || o === "api" || o === "gestornova") return true;
  return false;
}

/**
 * Si `telefono_contacto` del pedido está vacío, intenta el teléfono en `socios_catalogo` por nis/medidor/nis_medidor.
 * Misma idea operativa que en electricidad: el catálogo puede tener el WA aunque el campo del pedido no se haya copiado.
 */
async function resolverTelefonoContactoParaNotificacionCliente(row, tenantId) {
  const rawFirst = row?.telefono_contacto;
  const d0 = String(rawFirst || "").replace(/\D/g, "");
  if (d0.length >= 8) return rawFirst;
  const tid = Number(tenantId);
  if (!Number.isFinite(tid) || tid < 1) return rawFirst || "";
  const nis = String(row?.nis || "").trim();
  const med = String(row?.medidor || "").trim();
  const nm = String(row?.nis_medidor || "").trim();
  if (!nm && !nis && !med) return rawFirst || "";
  try {
    const tc = await query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'socios_catalogo' AND column_name = 'tenant_id' LIMIT 1`
    );
    const hasTenant = !!tc.rows?.length;
    const parts = [];
    const params = [];
    let i = 1;
    if (hasTenant) {
      parts.push(`tenant_id = $${i++}`);
      params.push(tid);
    }
    const ors = [];
    if (nm) {
      ors.push(`UPPER(TRIM(COALESCE(nis_medidor,''))) = UPPER(TRIM($${i++}))`);
      params.push(nm);
    }
    if (nis) {
      ors.push(`UPPER(TRIM(COALESCE(nis,''))) = UPPER(TRIM($${i++}))`);
      params.push(nis);
    }
    if (med) {
      ors.push(`UPPER(TRIM(COALESCE(medidor,''))) = UPPER(TRIM($${i++}))`);
      params.push(med);
    }
    if (!ors.length) return rawFirst || "";
    const sql = `SELECT telefono FROM socios_catalogo WHERE (${ors.join(" OR ")})
      ${parts.length ? `AND ${parts[0]}` : ""}
      AND COALESCE(NULLIF(TRIM(telefono), ''), '') <> ''
      ORDER BY CASE WHEN COALESCE(activo, TRUE) THEN 0 ELSE 1 END
      LIMIT 1`;
    const r = await query(sql, params);
    const tel = r.rows?.[0]?.telefono;
    if (tel != null && String(tel).trim()) return String(tel).trim();
  } catch (e) {
    console.warn("[pedidos] resolverTelefonoContactoParaNotificacionCliente", e?.message || e);
  }
  return rawFirst || "";
}

function parseClienteConfigJson(raw) {
  if (raw == null) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const p = JSON.parse(raw);
      return p && typeof p === "object" ? p : {};
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Alinea estados legacy (`EnProgreso`, `en_progreso`, sin tilde) con los del panel y la API.
 * Canónicos: Pendiente | Asignado | En ejecución | Cerrado | Derivado externo
 */
function normalizarEstadoPedidoOperativo(raw) {
  const s0 = raw == null || raw === "" ? "Pendiente" : String(raw).trim();
  if (!s0) return "Pendiente";
  const low = s0.toLowerCase().replace(/\s+/g, " ");
  const compact = low.replace(/[\s_-]/g, "");
  if (low === "derivado externo" || compact === "derivadoexterno") return "Derivado externo";
  if (low === "cerrado") return "Cerrado";
  if (low === "pendiente") return "Pendiente";
  if (low === "asignado") return "Asignado";
  if (
    low === "en ejecución" ||
    low === "en ejecucion" ||
    compact === "enejecución" ||
    compact === "enejecucion" ||
    compact === "enprogreso" ||
    low === "en progreso" ||
    compact === "inprogress" ||
    compact === "encurso" ||
    low === "en curso"
  ) {
    return "En ejecución";
  }
  if (low === "evidencia insuficiente" || compact === "evidenciainsuficiente") return "Evidencia insuficiente";
  if (low === "desestimado" || compact === "desestimado") return "Desestimado";
  return s0;
}

function pedidoEstadoPermiteDerivacionApi(estado, opts = {}) {
  const n = normalizarEstadoPedidoOperativo(estado);
  if (opts.desdeAltaPedidoNuevo && n === "Pendiente") return true;
  return n === "Asignado" || n === "En ejecución";
}

function pedidoEstadoEsEnEjecucionApi(estado) {
  return normalizarEstadoPedidoOperativo(estado) === "En ejecución";
}

/** Neon / drivers pueden devolver boolean, 't'/'f', 0/1. */
function pedidoFlagDerivadoExternoApi(p) {
  if (!p || p.derivado_externo == null) return false;
  const v = p.derivado_externo;
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  const s = String(v).trim().toLowerCase();
  return s === "t" || s === "true" || s === "1";
}

function pedidoEstaDerivadoExternoApi(p) {
  if (!p) return false;
  if (pedidoFlagDerivadoExternoApi(p)) return true;
  return normalizarEstadoPedidoOperativo(p.estado) === "Derivado externo";
}

let _pedidosHasDerivadoExternoCol;
async function pedidosTableHasDerivadoExternoColumn() {
  if (_pedidosHasDerivadoExternoCol === undefined) {
    _pedidosHasDerivadoExternoCol = await tableHasColumn("pedidos", "derivado_externo");
  }
  return _pedidosHasDerivadoExternoCol;
}

/**
 * Listados API (solo admin): excluye derivados fuera del tenant **solo** si piden
 * `?excluir_derivados_externos=1|true|yes`. Por defecto el listado no cambia (compatibilidad con integraciones).
 * Alineado en espíritu con la UI (checkbox «mostrar derivados»); ver NEON_pedidos_derivacion_externa.sql.
 */
async function appendWhereExcluirDerivadosExternosOpcional(req, where) {
  if (String(req.user?.rol || "").toLowerCase() !== "admin") return;
  const ex = String(req.query?.excluir_derivados_externos ?? "").trim().toLowerCase();
  if (!(ex === "1" || ex === "true" || ex === "yes")) return;
  if (!(await pedidosTableHasDerivadoExternoColumn())) return;
  where.push(`(
    COALESCE(derivado_externo, FALSE) IS NOT TRUE
    AND LOWER(regexp_replace(trim(COALESCE(estado::text, '')), '\\s+', ' ', 'g')) <> 'derivado externo'
  )`);
}

/** Neon puede devolver NUMERIC como string; la app Android (Gson) espera números JSON para lat/lng. */
function coercePedidoLatLng(row) {
  if (!row || typeof row !== "object") return row;
  const o = { ...row };
  if ((o.lat == null || o.lat === "") && o.latitud != null && o.latitud !== "") {
    o.lat = o.latitud;
  }
  if ((o.lng == null || o.lng === "") && o.longitud != null && o.longitud !== "") {
    o.lng = o.longitud;
  }
  for (const key of ["lat", "lng"]) {
    const v = o[key];
    if (v == null || v === "") {
      o[key] = null;
      continue;
    }
    const n = typeof v === "number" ? v : parseFloat(String(v).trim().replace(",", "."));
    o[key] = Number.isFinite(n) ? n : null;
  }
  if (o.estado != null && String(o.estado).trim() !== "") {
    o.estado = normalizarEstadoPedidoOperativo(o.estado);
  }
  return o;
}

function scheduleNotifyAltaReclamoWhatsApp(row, userId) {
  setImmediate(() => {
    (async () => {
      try {
        if (!pedidoOrigenWhatsappCliente(row)) return;
        const tenantId =
          row.tenant_id != null && Number.isFinite(Number(row.tenant_id))
            ? Number(row.tenant_id)
            : await getUserTenantId(userId);
        let telRaw = row.telefono_contacto;
        telRaw = await resolverTelefonoContactoParaNotificacionCliente(row, tenantId);
        const phone = String(telRaw || "").replace(/\D/g, "");
        if (!phone || phone.length < 8) return;
        const nombreEntidad = await loadNombreCliente(tenantId);
        await notifyPedidoAltaClienteWhatsAppSafe({
          tenantId,
          numeroPedido: row.numero_pedido,
          nombreEntidad,
          telefonoContactoRaw: telRaw,
          pedidoId: row.id,
          descripcion: row.descripcion,
          tipoTrabajo: row.tipo_trabajo,
        });
      } catch (e) {
        console.error("[pedidos] notify alta reclamo WA (no bloqueante)", e.message);
      }
    })();
  });
}

function scheduleNotifyCierreWhatsApp(row, bodyTelefono, userId) {
  setImmediate(() => {
    (async () => {
      try {
        if (!pedidoOrigenWhatsappCliente(row)) return;
        const tenantId =
          row.tenant_id != null && Number.isFinite(Number(row.tenant_id))
            ? Number(row.tenant_id)
            : await getUserTenantId(userId);
        const nombreEntidad = await loadNombreCliente(tenantId);
        let phoneRaw =
          bodyTelefono !== undefined && bodyTelefono !== null ? bodyTelefono : row.telefono_contacto;
        phoneRaw = await resolverTelefonoContactoParaNotificacionCliente({ ...row, telefono_contacto: phoneRaw }, tenantId);
        await notifyPedidoCierreWhatsAppSafe({
          tenantId,
          numeroPedido: row.numero_pedido,
          nombreEntidad,
          telefonoContactoRaw: phoneRaw,
          pedidoId: row.id,
        });
      } catch (e) {
        console.error("[pedidos] notify cierre WA (no bloqueante)", e.message);
      }
    })();
  });
}

/** Avisar al cliente (tel. del pedido) cuando el técnico o admin pasa a ejecución o actualiza avance. */
function scheduleNotifyClientePedidoWhatsapp({
  pedidoAntes,
  pedidoDespues,
  body,
  userId,
  estadoAntes,
}) {
  const estadoNuevo = normalizarEstadoPedidoOperativo(String(pedidoDespues.estado || ""));
  const estadoAntesNorm = normalizarEstadoPedidoOperativo(String(estadoAntes || ""));
  const becameEjecucion = estadoNuevo === "En ejecución" && estadoAntesNorm !== "En ejecución";

  const avanceExplicit = body?.avance !== undefined && body?.avance !== null;
  const avAnt = Number(pedidoAntes.avance ?? 0);
  const avNue = Number(pedidoDespues.avance ?? 0);
  const avanceChanged = avanceExplicit && avAnt !== avNue;
  const estadoPermiteAvance = estadoNuevo === "En ejecución" || estadoNuevo === "Asignado";

  const trabajoExplicit =
    body?.trabajo_realizado !== undefined && body?.trabajo_realizado !== null;
  const trabajoAnt = String(pedidoAntes.trabajo_realizado ?? "").trim();
  const trabajoNue = String(pedidoDespues.trabajo_realizado ?? "").trim();
  const trabajoChanged = trabajoExplicit && trabajoAnt !== trabajoNue;

  setImmediate(() => {
    (async () => {
      try {
        if (
          !pedidoClienteRecibeAvisosAutomaticosOperacion(pedidoAntes) &&
          !pedidoClienteRecibeAvisosAutomaticosOperacion(pedidoDespues)
        )
          return;

        const tenantId =
          pedidoAntes.tenant_id != null && Number.isFinite(Number(pedidoAntes.tenant_id))
            ? Number(pedidoAntes.tenant_id)
            : await getUserTenantId(userId);

        let phoneRawMerged =
          pedidoDespues.telefono_contacto != null && pedidoDespues.telefono_contacto !== ""
            ? pedidoDespues.telefono_contacto
            : pedidoAntes.telefono_contacto;
        phoneRawMerged = await resolverTelefonoContactoParaNotificacionCliente(
          { ...pedidoDespues, telefono_contacto: phoneRawMerged },
          tenantId
        );
        const phone = String(phoneRawMerged || "").replace(/\D/g, "");
        if (!phone || phone.length < 8) return;

        const nombreEntidad = await loadNombreCliente(tenantId);

        if (becameEjecucion) {
          await notifyPedidoClienteActualizacionWhatsAppSafe({
            tenantId,
            numeroPedido: pedidoDespues.numero_pedido,
            nombreEntidad,
            telefonoContactoRaw: phoneRawMerged,
            pedidoId: pedidoDespues.id,
            tipo: "en_ejecucion",
          });
        }
        if (avanceChanged && estadoPermiteAvance) {
          const snippet =
            pedidoDespues.trabajo_realizado != null
              ? String(pedidoDespues.trabajo_realizado)
              : body?.trabajo_realizado != null
                ? String(body.trabajo_realizado)
                : null;
          await notifyPedidoClienteActualizacionWhatsAppSafe({
            tenantId,
            numeroPedido: pedidoDespues.numero_pedido,
            nombreEntidad,
            telefonoContactoRaw: phoneRawMerged,
            pedidoId: pedidoDespues.id,
            tipo: "avance",
            avancePct: pedidoDespues.avance,
            trabajoRealizadoSnippet: snippet,
          });
        } else if (
          trabajoChanged &&
          estadoNuevo === "En ejecución" &&
          !avanceChanged
        ) {
          await notifyPedidoClienteActualizacionWhatsAppSafe({
            tenantId,
            numeroPedido: pedidoDespues.numero_pedido,
            nombreEntidad,
            telefonoContactoRaw: phoneRawMerged,
            pedidoId: pedidoDespues.id,
            tipo: "avance",
            avancePct: pedidoDespues.avance,
            trabajoRealizadoSnippet: trabajoNue || null,
          });
        }
      } catch (e) {
        console.error("[pedidos] notify cliente WA pedido (no bloqueante)", e.message);
      }
    })();
  });
}

/** Fotos u otra operativa: aviso genérico al cliente si hay teléfono y el pedido aplica. */
async function notifyClientePedidoActividadOperativa(pedido, tenantId, detalleTexto) {
  try {
    if (!pedidoClienteRecibeAvisosAutomaticosOperacion(pedido)) return;
    if (normalizarEstadoPedidoOperativo(pedido.estado) !== "En ejecución") return;
    const tid =
      pedido.tenant_id != null && Number.isFinite(Number(pedido.tenant_id))
        ? Number(pedido.tenant_id)
        : Number(tenantId);
    if (!Number.isFinite(tid) || tid < 1) return;
    let phoneRawMerged = pedido.telefono_contacto;
    phoneRawMerged = await resolverTelefonoContactoParaNotificacionCliente(pedido, tid);
    const phone = String(phoneRawMerged || "").replace(/\D/g, "");
    if (!phone || phone.length < 8) return;
    const nombreEntidad = await loadNombreCliente(tid);
    await notifyPedidoClienteActualizacionWhatsAppSafe({
      tenantId: tid,
      numeroPedido: pedido.numero_pedido,
      nombreEntidad,
      telefonoContactoRaw: phoneRawMerged,
      pedidoId: pedido.id,
      tipo: "actividad",
      actividadDetalle: detalleTexto,
    });
  } catch (e) {
    console.error("[pedidos] notify cliente actividad operativa (no bloqueante)", e.message);
  }
}

async function getPedidoInTenant(id, req) {
  const tenantId = req.tenantId;
  if (await pedidosTableHasTenantIdColumn()) {
    const params = [id, tenantId];
    const bt = await pushPedidoBusinessFilter(req, params);
    const r = await query(`SELECT * FROM pedidos WHERE id = $1 AND tenant_id = $2${bt} LIMIT 1`, params);
    return r.rows[0] || null;
  }
  const params = [id];
  const bt = await pushPedidoBusinessFilter(req, params);
  const r = await query(`SELECT * FROM pedidos WHERE id = $1${bt} LIMIT 1`, params);
  return r.rows[0] || null;
}

/** Alta acotada de mantenimiento; el técnico no obtiene permisos de administración. */
router.post("/mantenimiento-interno", async (req, res) => {
  const rol = String(req.user?.rol || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (!["admin", "administrador", "tecnico", "supervisor"].includes(rol))
    return res.status(403).json({ error: "Requiere administrador o técnico." });
  const descripcion = typeof req.body?.descripcion === "string" ? req.body.descripcion.trim() : "";
  const { lat, lng, fotos = [], operacion_id, business_type } = req.body || {};
  if (!descripcion || descripcion.length > 500 || typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90 ||
      typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180 || !Array.isArray(fotos) ||
      fotos.length > 10 || fotos.some(f => typeof f !== "string" || !/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/]+={0,2}$/i.test(f)) ||
      typeof operacion_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operacion_id) ||
      !["electricidad", "agua", "municipio"].includes(business_type)) {
    return res.status(400).json({ error: "Ingresá ubicación válida y trabajos a realizar; revisá las fotos." });
  }
  try {
    if (!(await pedidosTableHasTenantIdColumn()) || !(await pedidosHasBusinessTypeColumn()) ||
        !["electricidad", "agua", "municipio"].includes(req.activeBusinessType))
      return res.status(503).json({ error: "No se pudo determinar la organización o rubro del pedido." });
    if (business_type !== req.activeBusinessType)
      return res.status(409).json({ error: "El rubro activo cambió. Volvé al rubro original para sincronizar." });
    const hash = createHash("sha256").update(JSON.stringify({ descripcion, lat, lng, fotos, business_type })).digest("hex");
    const contadorTieneTenant = await tableHasColumn("pedido_contador", "tenant_id");
    const result = await withTransaction(async db => {
      const reservation = await db.query(`INSERT INTO mantenimiento_interno_operaciones
        (tenant_id, usuario_id, operacion_id, contenido_hash) VALUES ($1,$2,$3,$4)
        ON CONFLICT (tenant_id, usuario_id, operacion_id) DO NOTHING RETURNING operacion_id`,
        [req.tenantId, req.user.id, operacion_id, hash]);
      if (!reservation.rows.length) {
        const old = await db.query(`SELECT o.contenido_hash, p.id, p.numero_pedido FROM mantenimiento_interno_operaciones o
          LEFT JOIN pedidos p ON p.id=o.pedido_id AND p.tenant_id=o.tenant_id
          WHERE o.tenant_id=$1 AND o.usuario_id=$2 AND o.operacion_id=$3`, [req.tenantId, req.user.id, operacion_id]);
        if (!old.rows[0]?.id || old.rows[0].contenido_hash !== hash) {
          const error = new Error("La operación ya existe con otros datos o el pedido fue eliminado."); error.statusCode = 409; throw error;
        }
        return { id: old.rows[0].id, numero_pedido: old.rows[0].numero_pedido, repetida: true };
      }
      const numero = await allocarSiguienteNumeroPedido(req.tenantId, {
        ejecutar: (sql, params = []) => db.query(sql, params), tieneTenant: contadorTieneTenant,
      });
      const r = await db.query(`INSERT INTO pedidos (numero_pedido, distribuidor, cliente, tipo_trabajo, descripcion,
        prioridad, estado, avance, lat, lng, usuario_id, usuario_creador_id, fecha_creacion, foto_base64,
        tenant_id, business_type) VALUES ($1, '', NULL, 'Mantenimiento interno', $2, 'Media', 'Pendiente', 0,
        $3, $4, $5, $5, NOW(), $6, $7, $8) RETURNING id, numero_pedido`,
        [numero, descripcion, lat, lng, req.user.id, fotos.join('||') || null, req.tenantId, req.activeBusinessType]);
      await db.query(`UPDATE mantenimiento_interno_operaciones SET pedido_id=$4
        WHERE tenant_id=$1 AND usuario_id=$2 AND operacion_id=$3`, [req.tenantId, req.user.id, operacion_id, r.rows[0].id]);
      return { ...r.rows[0], repetida: false };
    });
    return res.status(result.repetida ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    if (error.statusCode === 409) return res.status(409).json({ error: error.message });
    console.error("[mantenimiento-interno]", error?.code || "error");
    return res.status(500).json({ error: "No se pudo confirmar el guardado. Se puede reintentar sin duplicar." });
  }
});

router.post("/", async (req, res) => {
  try {
    const {
      cliente,
      cliente_nombre,
      cliente_calle,
      cliente_localidad,
      cliente_numero_puerta,
      cliente_direccion,
      tipo_trabajo,
      descripcion,
      prioridad,
      lat,
      lng,
      telefono_contacto,
      nis,
      medidor,
      suministro_tipo_conexion,
      suministro_fases,
      distribuidor: distribuidorBodyRaw,
      barrio: barrioBodyRaw,
    } = req.body;

    const tenantId = req.tenantId;
    await query(`SELECT 1 FROM clientes WHERE id = $1 LIMIT 1`, [tenantId]);
    const rubro = rubroEfectivoParaTipos(req);
    const barrioBody = String(barrioBodyRaw || "").trim() || null;
    const distribuidorBody = String(distribuidorBodyRaw || "").trim() || null;
    const tt = String(tipo_trabajo || "").trim();
    if (!tt) {
      return res.status(400).json({ error: "tipo_trabajo es requerido" });
    }
    if (!tipoTrabajoPermitidoParaNuevoPedido(tt, rubro)) {
      return res.status(400).json({
        error: "tipo_trabajo no permitido para el rubro del cliente",
        tipos_permitidos: tiposReclamoParaClienteTipo(rubro),
      });
    }

    const prioridadFinal = normalizarPrioridadPedido(prioridad, tt);

    const nisK = String(nis || "").trim();
    const medK = String(medidor || "").trim();
    const tieneNisOMedidor = !!(nisK || medK);
    let distribuidorFinal = null;
    let trafoFinal = null;
    let barrioFinal = null;

    if (tieneNisOMedidor) {
      const lk = await lookupDistribuidorTrafoPorNisMedidor(nisK || medK);
      if (rubro === "municipio") {
        barrioFinal = barrioBody || distribuidorBody || lk.distribuidor || null;
        distribuidorFinal = null;
        trafoFinal = null;
      } else if (rubro === "cooperativa_agua") {
        distribuidorFinal = distribuidorBody || lk.distribuidor || null;
        trafoFinal = null;
        barrioFinal = barrioBody || null;
      } else {
        distribuidorFinal = lk.distribuidor;
        trafoFinal = lk.trafo;
        barrioFinal = barrioBody || null;
      }
    } else if (rubro === "municipio") {
      barrioFinal = barrioBody || distribuidorBody || null;
    } else if (rubro === "cooperativa_agua") {
      distribuidorFinal = distribuidorBody || null;
      barrioFinal = barrioBody || null;
    } else {
      distribuidorFinal = distribuidorBody || null;
      barrioFinal = barrioBody || null;
    }

    if (rubro === "cooperativa_electrica" && tieneNisOMedidor && (distribuidorFinal || trafoFinal)) {
      const cnt = await contarPedidosAbiertosMismaZona({
        tenantId,
        distribuidor: distribuidorFinal,
        trafo: trafoFinal,
        activeBusinessType: req.activeBusinessType,
        businessTypeFilterEnabled: req.businessTypeFilterEnabled,
      });
      if (cnt >= 4) {
        return res.status(409).json({
          error: "corte_zona_probable",
          code: OUTAGE_SECTOR_MULTI_RECLAMO,
          mensaje:
            "Hay varios reclamos abiertos en la misma zona en las últimas horas; podría tratarse de un corte de sector o general. Contactá a la cooperativa antes de registrar otro reclamo.",
        });
      }
    }

    const fotosB64 = parseFotosBase64(req.body);
    let fotoUrls = [];
    if (fotosB64.length) fotoUrls = await uploadManyBase64(fotosB64);

    const numeroPedido = await allocarSiguienteNumeroPedido(tenantId);

    const stc = String(suministro_tipo_conexion || "").trim() || null;
    const sfa = String(suministro_fases || "").trim() || null;

    const provinciaDefault = await getTenantProvinciaNominatim(tenantId);

    const hasTIns = await pedidosTableHasTenantIdColumn();
    const hasBtIns = await pedidosHasBusinessTypeColumn();
    const insertParams = [
      numeroPedido,
      distribuidorFinal,
      trafoFinal,
      cliente || null,
      tipo_trabajo || null,
      descripcion || null,
      prioridadFinal,
      lat ?? null,
      lng ?? null,
      req.user.id,
      telefono_contacto || null,
      cliente_nombre || cliente || null,
      toJoinedUrls(fotoUrls) || null,
      nis || null,
      medidor || null,
      cliente_calle ?? null,
      cliente_localidad ?? null,
      provinciaDefault ?? null,
      cliente_numero_puerta ?? null,
      cliente_direccion ?? null,
      stc,
      sfa,
      barrioFinal,
    ];
    if (hasTIns) insertParams.push(tenantId);
    if (hasBtIns) insertParams.push(req.activeBusinessType || "electricidad");
    const insert = await query(
      `INSERT INTO pedidos (
        numero_pedido, distribuidor, trafo, cliente, tipo_trabajo, descripcion, prioridad,
        estado, avance, lat, lng, usuario_id, usuario_creador_id, fecha_creacion,
        telefono_contacto, cliente_nombre, foto_urls, nis, medidor,
        cliente_calle, cliente_localidad, provincia, cliente_numero_puerta, cliente_direccion,
        suministro_tipo_conexion, suministro_fases, barrio${hasTIns ? ", tenant_id" : ""}${hasBtIns ? ", business_type" : ""}
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,
        'Pendiente',0,$8,$9,$10,$10,NOW(),
        $11,$12,$13,$14,$15,
        $16,$17,$18,$19,$20,
        $21,$22,$23${hasTIns ? ",$24" : ""}${hasBtIns ? `,$${hasTIns ? 25 : 24}` : ""}
      ) RETURNING *`,
      insertParams
    );
    const created = insert.rows[0];
    setImmediate(() => {
      propagarTelefonoReclamanteASociosCatalogoIfEmpty(created, tenantId).catch(() => {});
    });
    scheduleNotifyAltaReclamoWhatsApp(created, req.user.id);
    return res.status(201).json(coercePedidoLatLng(created));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo crear el pedido", detail: error.message });
  }
});

router.get("/", async (req, res) => {
  try {
    const { estado, limit = 300 } = req.query;
    const params = [];
    const where = [];
    if (await pedidosTableHasTenantIdColumn()) {
      params.push(req.tenantId);
      where.push(`tenant_id = $${params.length}`);
    }
    if (estado) {
      params.push(estado);
      where.push(`estado = $${params.length}`);
    }
    if (req.user.rol !== "admin") {
      params.push(req.user.id);
      where.push(`(tecnico_asignado_id = $${params.length} OR usuario_id = $${params.length})`);
    }
    await appendWhereExcluirDerivadosExternosOpcional(req, where);
    {
      const bt = await pushPedidoBusinessFilter(req, params);
      if (bt) where.push(bt.replace(/^\s*AND\s+/i, "").trim());
    }
    params.push(Number(limit));
    const sql = `
      SELECT * FROM pedidos
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY fecha_creacion DESC
      LIMIT $${params.length}
    `;
    const r = await query(sql, params);
    const rows = r.rows.map((p) => ({ ...coercePedidoLatLng(p), fotos: splitUrls(p.foto_urls) }));
    return res.json(rows);
  } catch (error) {
    return res.status(500).json({ error: "No se pudieron listar pedidos", detail: error.message });
  }
});

router.get("/mis-pedidos", async (req, res) => {
  try {
    const hasT = await pedidosTableHasTenantIdColumn();
    const params = hasT ? [req.user.id, req.tenantId] : [req.user.id];
    const dexWhere = [];
    await appendWhereExcluirDerivadosExternosOpcional(req, dexWhere);
    const dexSql = dexWhere.length ? ` AND ${dexWhere[0]}` : "";
    const bt = await pushPedidoBusinessFilter(req, params);
    const r = await query(
      hasT
        ? `SELECT * FROM pedidos
       WHERE (tecnico_asignado_id = $1 OR usuario_id = $1) AND tenant_id = $2${dexSql}${bt}
       ORDER BY fecha_creacion DESC
       LIMIT 500`
        : `SELECT * FROM pedidos
       WHERE (tecnico_asignado_id = $1 OR usuario_id = $1)${dexSql}${bt}
       ORDER BY fecha_creacion DESC
       LIMIT 500`,
      params
    );
    return res.json(r.rows.map((p) => ({ ...coercePedidoLatLng(p), fotos: splitUrls(p.foto_urls) })));
  } catch (error) {
    return res.status(500).json({ error: "No se pudieron obtener mis pedidos", detail: error.message });
  }
});

/**
 * GET /api/pedidos/buscar-global?q=texto&limit=25
 * Búsqueda unificada (número, NIS, medidor, teléfono, nombre, dirección).
 */
router.get("/buscar-global", async (req, res) => {
  try {
    const q = String(req.query.q || "")
      .trim()
      .slice(0, 80);
    if (q.length < 2) {
      return res.status(400).json({ error: "Ingrese al menos 2 caracteres" });
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 50);
    const payload = await ejecutarBuscarPedidosGlobal(req, { q, limit });
    return res.json(payload);
  } catch (error) {
    return res.status(500).json({ error: "Error en búsqueda global", detail: error.message });
  }
});

router.get("/buscar", async (req, res) => {
  try {
    const nis = String(req.query.nis || "").trim();
    const medidor = String(req.query.medidor || "").trim();
    if (!nis && !medidor) return res.status(400).json({ error: "Ingrese nis o medidor" });

    const params = [];
    const where = [];
    if (nis) {
      params.push(nis);
      where.push(`nis = $${params.length}`);
    }
    if (medidor) {
      params.push(medidor);
      where.push(`medidor = $${params.length}`);
    }

    const hasTb = await pedidosTableHasTenantIdColumn();
    let sqlWhere = where.join(" OR ");
    if (hasTb) {
      params.push(req.tenantId);
      sqlWhere = `tenant_id = $${params.length} AND (${sqlWhere})`;
    }
    const bt = await pushPedidoBusinessFilter(req, params);
    if (bt) sqlWhere = `(${sqlWhere})${bt}`;
    const r = await query(
      `SELECT * FROM pedidos WHERE ${sqlWhere} ORDER BY fecha_creacion DESC LIMIT 200`,
      params
    );
    return res.json(r.rows.map((row) => coercePedidoLatLng(row)));
  } catch (error) {
    return res.status(500).json({ error: "Error en búsqueda", detail: error.message });
  }
});

router.get("/historial/nis/:nis", async (req, res) => {
  try {
    const nis = String(req.params.nis || "").trim();
    if (!nis) return res.status(400).json({ error: "NIS requerido" });
    const hasTh = await pedidosTableHasTenantIdColumn();
    const hp = hasTh ? [nis, req.tenantId] : [nis];
    const bt = await pushPedidoBusinessFilter(req, hp);
    const r = await query(
      hasTh
        ? `SELECT * FROM pedidos WHERE nis = $1 AND tenant_id = $2${bt} ORDER BY fecha_creacion DESC`
        : `SELECT * FROM pedidos WHERE nis = $1${bt} ORDER BY fecha_creacion DESC`,
      hp
    );
    return res.json(r.rows.map((row) => coercePedidoLatLng(row)));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo obtener historial", detail: error.message });
  }
});

registerPedidoOperativaRoutes(router, {
  getPedidoInTenant,
  assertPedidoMismoTenant,
  notifyClientePedidoActividad: notifyClientePedidoActividadOperativa,
});

function pedidoTipoPermiteSolicitudDerivacion(tt) {
  return tipoPermiteSolicitudDerivacionTerceroCoopElectrica(tt);
}

function esRolTecnicoOSupervisorAuth(rol) {
  const r = String(rol || "").toLowerCase();
  return r === "tecnico" || r === "supervisor";
}

/**
 * Técnico/supervisor asignado: solicita derivación (cola admin). Ver docs/NEON_pedidos_solicitud_derivacion_tercero.sql
 * El estado operativo del pedido sigue «Asignado» o «En ejecución»; la solicitud queda marcada con solicitud_derivacion_pendiente.
 */
router.post("/:id/solicitar-derivacion-tercero", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });
    if (!esRolTecnicoOSupervisorAuth(req.user?.rol)) {
      return res.status(403).json({ error: "Solo técnico o supervisor asignado puede solicitar derivación" });
    }

    const { motivo, destino_sugerido: destinoSugRaw } = req.body || {};
    const motivoStr = motivo != null && String(motivo).trim() ? String(motivo).trim().slice(0, MAX_OBSERVACIONES_DERIVACION_API) : "";
    const destinoSug = destinoSugRaw != null ? String(destinoSugRaw).trim().slice(0, 64) : "";

    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (Number(pedido.tecnico_asignado_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: "Solo el técnico asignado puede solicitar la derivación" });
    }
    if (!pedidoEstadoPermiteDerivacionApi(pedido.estado)) {
      return res.status(400).json({ error: "Solo con asignación o en ejecución" });
    }
    if (pedidoEstaDerivadoExternoApi(pedido)) {
      return res.status(400).json({ error: "El pedido ya está derivado" });
    }
    if (!pedidoTipoPermiteSolicitudDerivacion(pedido.tipo_trabajo)) {
      return res.status(400).json({ error: "Este tipo de reclamo no admite solicitud de derivación desde el técnico" });
    }
    if (pedido.solicitud_derivacion_pendiente === true) {
      return res.status(400).json({ error: "Ya hay una solicitud pendiente" });
    }
    if (!motivoStr || motivoStr.length < 8) {
      return res.status(400).json({
        error:
          "Las observaciones para el administrador son obligatorias (mínimo 8 caracteres): qué viste en campo y por qué corresponde derivar.",
      });
    }

    const hasTa = await pedidosTableHasTenantIdColumn();
    const bind = hasTa
      ? [id, req.user.id, motivoStr || null, destinoSug, req.tenantId]
      : [id, req.user.id, motivoStr || null, destinoSug];
    const bt = await pushPedidoBusinessFilter(req, bind);
    const sql = hasTa
      ? `UPDATE pedidos SET
          solicitud_derivacion_pendiente = TRUE,
          solicitud_derivacion_fecha = NOW(),
          solicitud_derivacion_usuario_id = $2,
          solicitud_derivacion_motivo = $3,
          solicitud_derivacion_destino_sugerido = NULLIF($4,'')
        WHERE id = $1 AND tenant_id = $5${bt}
        RETURNING *`
      : `UPDATE pedidos SET
          solicitud_derivacion_pendiente = TRUE,
          solicitud_derivacion_fecha = NOW(),
          solicitud_derivacion_usuario_id = $2,
          solicitud_derivacion_motivo = $3,
          solicitud_derivacion_destino_sugerido = NULLIF($4,'')
        WHERE id = $1${bt}
        RETURNING *`;
    let r;
    try {
      r = await query(sql, bind);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/solicitud_derivacion|column/i.test(msg)) {
        return res.status(503).json({
          error:
            "Faltan columnas de solicitud de derivación. Ejecutá docs/NEON_pedidos_solicitud_derivacion_tercero.sql en Neon.",
          detail: msg.slice(0, 240),
        });
      }
      throw err;
    }
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado" });
    const updated = r.rows[0];
    void enqueueNotificacionSolicitudDerivacionParaAdmins({
      tenantId: req.tenantId,
      pedidoId: updated.id,
      numeroPedido: updated.numero_pedido,
      motivoSnippet: motivoStr,
      tecnicoNombre: req.user?.nombre || req.user?.email || null,
      tipoTrabajo: updated.tipo_trabajo || pedido.tipo_trabajo,
    }).catch(() => {});
    return res.json(coercePedidoLatLng(updated));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo registrar la solicitud", detail: error.message });
  }
});

/** Admin: rechaza la solicitud del técnico (sin derivar). */
router.post("/:id/rechazar-solicitud-derivacion-tercero", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });
    const notaAdmin =
      req.body?.nota_admin != null && String(req.body.nota_admin).trim()
        ? String(req.body.nota_admin).trim().slice(0, 500)
        : "";

    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (pedido.solicitud_derivacion_pendiente !== true) {
      return res.status(400).json({ error: "No hay solicitud pendiente" });
    }

    const nuevaNota = notaAdmin
      ? String(pedido.derivacion_nota || "").trim()
        ? `${pedido.derivacion_nota}\n[Rechazo solicitud derivación admin]: ${notaAdmin}`
        : `[Rechazo solicitud derivación admin]: ${notaAdmin}`
      : pedido.derivacion_nota;

    const hasTa = await pedidosTableHasTenantIdColumn();
    const bind = hasTa ? [id, nuevaNota ?? null, req.tenantId] : [id, nuevaNota ?? null];
    const bt = await pushPedidoBusinessFilter(req, bind);
    const sql = hasTa
      ? `UPDATE pedidos SET
          solicitud_derivacion_pendiente = FALSE,
          solicitud_derivacion_fecha = NULL,
          solicitud_derivacion_usuario_id = NULL,
          solicitud_derivacion_motivo = NULL,
          solicitud_derivacion_destino_sugerido = NULL,
          derivacion_nota = $2
        WHERE id = $1 AND tenant_id = $3 AND solicitud_derivacion_pendiente = TRUE${bt}
        RETURNING *`
      : `UPDATE pedidos SET
          solicitud_derivacion_pendiente = FALSE,
          solicitud_derivacion_fecha = NULL,
          solicitud_derivacion_usuario_id = NULL,
          solicitud_derivacion_motivo = NULL,
          solicitud_derivacion_destino_sugerido = NULL,
          derivacion_nota = $2
        WHERE id = $1 AND solicitud_derivacion_pendiente = TRUE${bt}
        RETURNING *`;
    let r;
    try {
      r = await query(sql, bind);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/solicitud_derivacion|column/i.test(msg)) {
        return res.status(503).json({
          error:
            "Faltan columnas de solicitud de derivación. Ejecutá docs/NEON_pedidos_solicitud_derivacion_tercero.sql en Neon.",
          detail: msg.slice(0, 240),
        });
      }
      throw err;
    }
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado o sin solicitud" });
    return res.json(coercePedidoLatLng(r.rows[0]));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo rechazar la solicitud", detail: error.message });
  }
});

/**
 * Admin: deriva el reclamo a un tercero con WhatsApp configurado en derivacion_reclamos.
 * Persistencia: estado Derivado externo + flags/columnas (ver docs/NEON_pedidos_derivacion_externa.sql).
 */
router.post("/:id/derivar-externo", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });

    const { destino, fila_index: filaIndexRaw, motivo, mensaje_final: mensajeFinalRaw } = req.body || {};
    const destinoStr = String(destino || "").trim();
    if (!destinoStr) return res.status(400).json({ error: "destino es obligatorio" });

    const desdeAltaPedidoNuevo =
      req.body?.desde_alta_pedido_nuevo === true ||
      String(req.body?.desde_alta_pedido_nuevo || "")
        .trim()
        .toLowerCase() === "true";

    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }

    if (!pedidoEstadoPermiteDerivacionApi(pedido.estado, { desdeAltaPedidoNuevo })) {
      return res.status(400).json({
        error: desdeAltaPedidoNuevo
          ? "Solo se puede derivar al alta un pedido en estado Pendiente recién creado (u operativo asignado/en ejecución)."
          : "Solo se puede derivar un pedido asignado o en ejecución",
      });
    }
    if (pedidoEstaDerivadoExternoApi(pedido)) {
      return res.status(400).json({ error: "El pedido ya fue derivado fuera del tenant" });
    }

    const cr = await query(`SELECT nombre, configuracion FROM clientes WHERE id = $1 LIMIT 1`, [req.tenantId]);
    const rowC = cr.rows?.[0];
    const nombreTenant = String(rowC?.nombre || "GestorNova").trim() || "GestorNova";
    const cfg = parseClienteConfigJson(rowC?.configuracion);
    const dr = derivacionReclamosDesdeConfig(cfg) || {};

    let rContact;
    const destinoLower = destinoStr.toLowerCase();
    if (destinoLower === "otro" || destinoLower === "otro_personalizado") {
      const waOv = String(
        req.body?.whatsapp_tercero ?? req.body?.telefono_tercero ?? req.body?.telefono ?? ""
      ).trim();
      const nomRaw = String(
        req.body?.nombre_tercero ?? req.body?.destino_nombre ?? req.body?.nombre_destino ?? ""
      ).trim();
      const nomOv = trimNombreDerivacion(nomRaw) || "Tercero";
      if (!waOv) {
        return res.status(400).json({
          error:
            "Para destino «Otro», enviá whatsapp_tercero (formato internacional, ej. +543434123456).",
        });
      }
      if (!isValidWhatsappInternational(waOv) || !/^\+\d{8,22}$/.test(waOv)) {
        return res.status(400).json({
          error: "whatsapp_tercero inválido: debe ser + seguido de 8 a 22 dígitos.",
        });
      }
      rContact = { whatsapp: waOv, nombre: nomOv, filaIndex: null };
    } else {
      rContact = resolverContactoDerivacion(dr, destinoStr, filaIndexRaw);
      if (rContact.error) {
        return res.status(400).json({ error: rContact.error });
      }
    }

    const adminObs =
      motivo != null && String(motivo).trim() ? String(motivo).trim().slice(0, MAX_OBSERVACIONES_DERIVACION_API) : "";
    const obsTecnico =
      pedido.solicitud_derivacion_motivo != null && String(pedido.solicitud_derivacion_motivo).trim()
        ? String(pedido.solicitud_derivacion_motivo).trim().slice(0, MAX_OBSERVACIONES_DERIVACION_API)
        : "";
    let textoObservaciones = adminObs || obsTecnico;
    if (!textoObservaciones && desdeAltaPedidoNuevo) {
      textoObservaciones = "Derivación al dar de alta el pedido desde el panel de administración.";
    }
    if (!textoObservaciones) {
      return res.status(400).json({
        error:
          "Indicá las observaciones para el tercero (motivo de derivación). Si el técnico ya cargó una solicitud, podés dejar el cuadro con ese texto o editarlo antes de confirmar.",
      });
    }
    const destinoEtiqueta = etiquetaDestinoDerivacion(destinoStr);
    const nombreEmpresaDestino = (rContact.nombre && String(rContact.nombre).trim()) || destinoEtiqueta;
    const terceroWaCliente = String(rContact.whatsapp || "").replace(/\D/g, "");
    let pedidoParaMensaje = { ...pedido };
    const latBody = req.body?.lat ?? req.body?.latitude;
    const lngBody = req.body?.lng ?? req.body?.longitude;
    if (latBody != null && lngBody != null) {
      const lx = Number(latBody);
      const ly = Number(lngBody);
      if (Number.isFinite(lx) && Number.isFinite(ly) && (Math.abs(lx) > 1e-7 || Math.abs(ly) > 1e-7)) {
        pedidoParaMensaje = { ...pedidoParaMensaje, lat: lx, lng: ly };
      }
    }
    const snapBase = buildDerivacionExternaMensaje({
      nombreTenant,
      pedido: pedidoParaMensaje,
      nombreEmpresaDestino,
      textoObservacionesTecnico: textoObservaciones,
    });
    const mensajeFinal =
      mensajeFinalRaw != null && String(mensajeFinalRaw).trim()
        ? String(mensajeFinalRaw).trim().slice(0, 6000)
        : "";
    const snap = mensajeFinal || snapBase;

    const hasTa = await pedidosTableHasTenantIdColumn();
    const upParams = [
      id,
      "Derivado externo",
      true,
      destinoStr,
      rContact.nombre ? rContact.nombre.slice(0, 200) : null,
      req.user.id,
      textoObservaciones.slice(0, MAX_OBSERVACIONES_DERIVACION_API),
      snap,
    ];
    const bind = hasTa ? [...upParams, req.tenantId] : [...upParams];
    const bt = await pushPedidoBusinessFilter(req, bind);
    const sql = hasTa
      ? `UPDATE pedidos SET
          estado = $2,
          derivado_externo = $3,
          derivado_a = $4,
          derivado_destino_nombre = $5,
          fecha_derivacion = NOW(),
          usuario_derivacion_id = $6,
          derivacion_nota = $7,
          derivacion_mensaje_snapshot = $8,
          solicitud_derivacion_pendiente = FALSE,
          solicitud_derivacion_fecha = NULL,
          solicitud_derivacion_usuario_id = NULL,
          solicitud_derivacion_motivo = NULL,
          solicitud_derivacion_destino_sugerido = NULL
        WHERE id = $1 AND tenant_id = $9${bt}
        RETURNING *`
      : `UPDATE pedidos SET
          estado = $2,
          derivado_externo = $3,
          derivado_a = $4,
          derivado_destino_nombre = $5,
          fecha_derivacion = NOW(),
          usuario_derivacion_id = $6,
          derivacion_nota = $7,
          derivacion_mensaje_snapshot = $8,
          solicitud_derivacion_pendiente = FALSE,
          solicitud_derivacion_fecha = NULL,
          solicitud_derivacion_usuario_id = NULL,
          solicitud_derivacion_motivo = NULL,
          solicitud_derivacion_destino_sugerido = NULL
        WHERE id = $1${bt}
        RETURNING *`;

    let r;
    try {
      r = await query(sql, bind);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/derivado_externo|derivacion_|column/i.test(msg)) {
        return res.status(503).json({
          error:
            "Faltan columnas de derivación en la base. Ejecutá docs/NEON_pedidos_derivacion_externa.sql en Neon.",
          detail: msg.slice(0, 240),
        });
      }
      throw err;
    }
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado" });

    const row = r.rows[0];
    void (async () => {
      try {
        await notifyPedidoDerivacionClienteWhatsAppSafe({
          tenantId: req.tenantId,
          numeroPedido: row.numero_pedido,
          nombreEntidad: nombreTenant,
          telefonoContactoRaw: row.telefono_contacto,
          pedidoId: row.id,
          destinoNombre: row.derivado_destino_nombre || nombreEmpresaDestino,
          terceroWhatsAppDigits: terceroWaCliente.length >= 8 ? terceroWaCliente : undefined,
        });
      } catch (e) {
        console.error("[pedidos] aviso cliente derivación externa (no bloqueante)", e.message);
      }
    })();
    const waRaw = String(rContact.whatsapp || "").replace(/\D/g, "");
    /** Misma forma canónica que el webhook (`normalizeWhatsAppRecipientForMeta`) para que el bot encuentre la sesión. */
    const waDigits = normalizeWhatsAppRecipientForMeta(waRaw);
    let waTerceroResult = { ok: false, error: "sin_numero_whatsapp_valido" };
    if (waDigits.length >= 8) {
      waTerceroResult = await sendTenantWhatsAppText({
        tenantId: req.tenantId,
        toDigits: waRaw,
        bodyText: snap,
        pedidoId: row.id,
        logContext: "derivacion_tercero",
      });
      try {
        const { id: sid } = await humanChatOpenOrGetSession(
          req.tenantId,
          waDigits,
          rContact.nombre || nombreEmpresaDestino,
          { expiresInHours: 2 }
        );
        const stub = `[Derivación externa] Pedido #${row.numero_pedido ?? row.id}. El mensaje operativo se envió al contacto por WhatsApp (servidor). Respondé por este hilo; un operador te verá en el panel.`;
        await humanChatAppendOutbound(sid, stub, {
          source: "derivacion_externa",
          pedido_id: row.id,
        });
        await humanChatActivateSession(sid, req.tenantId, req.user.id);
      } catch (e) {
        console.error("[pedidos] human chat derivación tercero", e?.message || e);
      }
    }
    return res.json({
      ...coercePedidoLatLng(row),
      _derivacion_whatsapp_enviado: waTerceroResult.ok === true,
      _derivacion_whatsapp_envio_error: waTerceroResult.ok ? null : String(waTerceroResult.error || "send_failed"),
    });
  } catch (error) {
    return res.status(500).json({ error: "No se pudo registrar la derivación", detail: error.message });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const p = await getPedidoInTenant(req.params.id, req);
    if (!p) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(p, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (req.user.rol !== "admin" && p.tecnico_asignado_id && p.tecnico_asignado_id !== req.user.id) {
      return res.status(403).json({ error: "Sin permiso para ver este pedido" });
    }
    return res.json({ ...coercePedidoLatLng(p), fotos: splitUrls(p.foto_urls) });
  } catch (error) {
    return res.status(500).json({ error: "No se pudo obtener pedido", detail: error.message });
  }
});

/** Tras cerrar vía SQL en la app, dispara aviso WA al teléfono del pedido (mismas credenciales que el tenant). */
/**
 * Tras actualizar el pedido por SQL directo (Neon en la app), dispara el mismo aviso WA que haría PUT /pedidos/:id.
 * event: inicio | avance
 */
router.post("/:id/whatsapp-aviso-cliente", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const event = String(req.body?.event || "").toLowerCase();
    if (!["inicio", "avance"].includes(event)) {
      return res.status(400).json({ error: "event debe ser inicio o avance" });
    }
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (req.user.rol !== "admin" && pedido.tecnico_asignado_id && pedido.tecnico_asignado_id !== req.user.id) {
      return res.status(403).json({ error: "Sin permiso para notificar este pedido" });
    }

    const ut = req.tenantId;
    const tenantId =
      pedido.tenant_id != null && Number.isFinite(Number(pedido.tenant_id)) ? Number(pedido.tenant_id) : ut;
    if (!pedidoClienteRecibeAvisosAutomaticosOperacion(pedido)) {
      return res.status(400).json({
        error:
          "Este reclamo no está habilitado para avisos automáticos al cliente (origen no reconocido o sin canal configurado)",
      });
    }
    const nombreEntidad = await loadNombreCliente(tenantId);
    let phoneRaw = pedido.telefono_contacto;
    phoneRaw = await resolverTelefonoContactoParaNotificacionCliente(pedido, tenantId);

    if (event === "inicio") {
      if (!pedidoEstadoEsEnEjecucionApi(pedido.estado)) {
        return res.status(400).json({ error: "El pedido debe estar en estado En ejecución" });
      }
      const r = await notifyPedidoClienteActualizacionWhatsAppSafe({
        tenantId,
        numeroPedido: pedido.numero_pedido,
        nombreEntidad,
        telefonoContactoRaw: phoneRaw,
        pedidoId: pedido.id,
        tipo: "en_ejecucion",
      });
      return res.json({ ok: true, ...r });
    }

    const r = await notifyPedidoClienteActualizacionWhatsAppSafe({
      tenantId,
      numeroPedido: pedido.numero_pedido,
      nombreEntidad,
      telefonoContactoRaw: phoneRaw,
      pedidoId: pedido.id,
      tipo: "avance",
      avancePct: pedido.avance,
      trabajoRealizadoSnippet: pedido.trabajo_realizado || null,
    });
    return res.json({ ok: true, ...r });
  } catch (error) {
    return res.status(500).json({ error: "No se pudo enviar el aviso", detail: error.message });
  }
});

/** Tras INSERT directo en Neon (app WebView), avisa al cliente del alta si hay teléfono y el reclamo sigue pendiente. */
router.post("/:id/notify-alta-cliente-whatsapp", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (normalizarEstadoPedidoOperativo(pedido.estado) !== "Pendiente") {
      return res.status(400).json({ error: "Solo se notifica en reclamos pendientes (recién cargados)" });
    }
    const uid = Number(req.user.id);
    const esAdmin = req.user.rol === "admin";
    const creador = Number(pedido.usuario_creador_id) === uid;
    const owner = Number(pedido.usuario_id) === uid;
    if (!esAdmin && !creador && !owner) {
      return res.status(403).json({ error: "Sin permiso para notificar este pedido" });
    }
    const ut = req.tenantId;
    const tenantId =
      pedido.tenant_id != null && Number.isFinite(Number(pedido.tenant_id)) ? Number(pedido.tenant_id) : ut;
    if (!pedidoOrigenWhatsappCliente(pedido)) {
      return res.status(400).json({ error: "Solo reclamos con origen WhatsApp reciben aviso de alta al cliente" });
    }
    const nombreEntidad = await loadNombreCliente(tenantId);
    let telAlta = pedido.telefono_contacto;
    telAlta = await resolverTelefonoContactoParaNotificacionCliente(pedido, tenantId);
    const r = await notifyPedidoAltaClienteWhatsAppSafe({
      tenantId,
      numeroPedido: pedido.numero_pedido,
      nombreEntidad,
      telefonoContactoRaw: telAlta,
      pedidoId: pedido.id,
      descripcion: pedido.descripcion,
      tipoTrabajo: pedido.tipo_trabajo,
    });
    return res.json({ ok: true, ...r });
  } catch (error) {
    return res.status(500).json({ error: "No se pudo enviar el aviso de alta", detail: error.message });
  }
});

router.post("/:id/notify-cierre-whatsapp", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (normalizarEstadoPedidoOperativo(pedido.estado) !== "Cerrado") {
      return res.status(400).json({ error: "El pedido debe estar en estado Cerrado" });
    }
    const ut = req.tenantId;
    const tenantId =
      pedido.tenant_id != null && Number.isFinite(Number(pedido.tenant_id)) ? Number(pedido.tenant_id) : ut;
    if (!pedidoOrigenWhatsappCliente(pedido)) {
      return res.status(400).json({ error: "Solo reclamos con origen WhatsApp reciben aviso de cierre al cliente" });
    }
    const nombreEntidad = await loadNombreCliente(tenantId);
    const phoneOverride = req.body?.telefono_contacto;
    let telCierre = phoneOverride !== undefined ? phoneOverride : pedido.telefono_contacto;
    telCierre = await resolverTelefonoContactoParaNotificacionCliente({ ...pedido, telefono_contacto: telCierre }, tenantId);
    const r = await notifyPedidoCierreWhatsAppSafe({
      tenantId,
      numeroPedido: pedido.numero_pedido,
      nombreEntidad,
      telefonoContactoRaw: telCierre,
      pedidoId: pedido.id,
    });
    return res.json({ ok: true, ...r });
  } catch (error) {
    return res.status(500).json({ error: "No se pudo procesar la notificación", detail: error.message });
  }
});

/** Registro de clientes afectados al cerrar (SAIDI/SAIFI). El pedido debe estar Cerrado. */
router.post("/:id/clientes-afectados", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (
      req.user.rol !== "admin" &&
      pedido.tecnico_asignado_id &&
      pedido.tecnico_asignado_id !== req.user.id
    ) {
      return res.status(403).json({ error: "Sin permiso para este pedido" });
    }
    if (normalizarEstadoPedidoOperativo(pedido.estado) !== "Cerrado") {
      return res.status(400).json({ error: "El pedido debe estar cerrado antes de registrar clientes afectados" });
    }

    const built = await buildClientesAfectadosPayload(pedido, req.user.id, req.body);
    if (!built.ok) return res.status(built.status).json({ error: built.error });
    try {
      const saved = await insertClientesAfectadosLog(built.row);
      return res.status(201).json(saved);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/does not exist|relation .*clientes_afectados/i.test(msg)) {
        return res.status(503).json({
          error:
            "Falta la tabla clientes_afectados_log (u otras). Ejecutá docs/NEON_clientes_afectados_infra.sql en Neon.",
        });
      }
      throw err;
    }
  } catch (error) {
    return res.status(500).json({ error: "No se pudo registrar clientes afectados", detail: error.message });
  }
});

function pedidoTieneCoordsValidasDb(p) {
  const la = p?.lat != null ? Number(p.lat) : NaN;
  const ln = p?.lng != null ? Number(p.lng) : NaN;
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
  if (Math.abs(la) < 1e-6 && Math.abs(ln) < 1e-6) return false;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return false;
  return true;
}

/**
 * Admin: guardar coordenadas obtenidas por geocodificación en el panel (Nominatim vía servidor).
 * Solo si el pedido aún no tiene lat/lng válidos.
 */
router.post("/:id/coords-geocode-panel", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });
    const la = Number(req.body?.lat);
    const ln = Number(req.body?.lng ?? req.body?.lon);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) {
      return res.status(400).json({ error: "lat y lng numéricos requeridos" });
    }
    if (Math.abs(la) > 90 || Math.abs(ln) > 180) {
      return res.status(400).json({ error: "coordenadas fuera de rango WGS84" });
    }
    if (Math.abs(la) < 1e-6 && Math.abs(ln) < 1e-6) {
      return res.status(400).json({ error: "No se aceptan coordenadas 0,0" });
    }

    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }

    if (pedidoTieneCoordsValidasDb(pedido)) {
      return res.json(coercePedidoLatLng(pedido));
    }

    const hasT = await pedidosTableHasTenantIdColumn();
    const bindCg = hasT ? [id, la, ln, req.tenantId] : [id, la, ln];
    const btcg = await pushPedidoBusinessFilter(req, bindCg);
    const r = await query(
      hasT
        ? `UPDATE pedidos SET lat = $2, lng = $3
           WHERE id = $1 AND tenant_id = $4${btcg}
           RETURNING *`
        : `UPDATE pedidos SET lat = $2, lng = $3
           WHERE id = $1${btcg}
           RETURNING *`,
      bindCg
    );
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado" });
    return res.json(coercePedidoLatLng(r.rows[0]));
  } catch (error) {
    return res.status(500).json({ error: "No se pudieron guardar las coordenadas", detail: error.message });
  }
});

/**
 * Admin: corrección manual WGS84 en mapa (sobrescribe lat/lng aunque ya existan).
 * No aplica a pedidos cerrados o derivados fuera (solo operativa abierta).
 * Persiste también en `correcciones_direcciones` para reutilizar la ubicación en futuros reclamos con el mismo domicilio.
 * Integraciones sin id de pedido: `POST /api/direcciones/corregir` (misma tabla, mismo upsert).
 */
async function handleCoordsManualCorreccion(req, res) {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });
    const la = Number(req.body?.lat);
    const ln = Number(req.body?.lng ?? req.body?.lon);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) {
      return res.status(400).json({ error: "lat y lng numéricos requeridos" });
    }
    if (Math.abs(la) > 90 || Math.abs(ln) > 180) {
      return res.status(400).json({ error: "coordenadas fuera de rango WGS84" });
    }
    if (Math.abs(la) < 1e-6 && Math.abs(ln) < 1e-6) {
      return res.status(400).json({ error: "No se aceptan coordenadas 0,0" });
    }

    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }

    const es = normalizarEstadoPedidoOperativo(pedido.estado);
    if (es === "Cerrado" || es === "Derivado externo" || pedidoEstaDerivadoExternoApi(pedido)) {
      return res.status(400).json({ error: "No se puede mover la ubicación de un pedido cerrado o derivado" });
    }

    const nombreAdm = String(req.user?.nombre || req.user?.email || "admin").trim().slice(0, 120);
    const marcaUbic =
      "\n\n[Ubicación] Posición del pedido corregida manualmente en el mapa por " + nombreAdm + ".";
    const desc0 = String(pedido.descripcion || "");
    const nuevaDesc = desc0.includes("corregida manualmente en el mapa") ? desc0 : `${desc0}${marcaUbic}`;

    const hasT = await pedidosTableHasTenantIdColumn();
    const bindCm = hasT ? [id, la, ln, nuevaDesc, req.tenantId] : [id, la, ln, nuevaDesc];
    const btcm = await pushPedidoBusinessFilter(req, bindCm);
    const r = await query(
      hasT
        ? `UPDATE pedidos SET lat = $2, lng = $3, descripcion = $4
           WHERE id = $1 AND tenant_id = $5${btcm}
           RETURNING *`
        : `UPDATE pedidos SET lat = $2, lng = $3, descripcion = $4
           WHERE id = $1${btcm}
           RETURNING *`,
      bindCm
    );
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado" });
    const updated = coercePedidoLatLng(r.rows[0]);

    let correccionDireccionGuardada = false;
    let correccionDireccionInfo = null;
    try {
      correccionDireccionInfo = await upsertCorreccionOperadorDesdePedido({
        tenantId: Number(req.tenantId),
        pedido,
        lat: la,
        lng: ln,
        usuarioId: req.user?.id ?? null,
      });
      correccionDireccionGuardada = correccionDireccionInfo?.ok === true;
    } catch (e) {
      console.warn("[coords-manual] correcciones_direcciones:", e?.message || e);
    }

    // Actualizar socios_catalogo de forma síncrona para asegurar persistencia inmediata
    let catalogoActualizado = false;
    let catalogoInfo = null;
    try {
      const resultado = await actualizarSociosCatalogoCoordsSiMatchPedido({
        pedido: r.rows[0],
        lat: la,
        lng: ln,
        tenantId: req.tenantId,
      });
      catalogoActualizado = resultado.ok === true;
      catalogoInfo = resultado;
      if (catalogoActualizado) {
        console.info("[coords-manual] ✓ Catálogo actualizado: socio id=%s", resultado.sociosId);
      } else {
        console.info("[coords-manual] ⚠ Catálogo NO actualizado: %s", resultado.reason || "sin razón");
      }
    } catch (e) {
      console.warn("[coords-manual] ✗ Error al actualizar catálogo:", e?.message || e);
    }

    return res.json({
      ...updated,
      _catalogoActualizado: catalogoActualizado,
      _catalogoInfo: catalogoInfo,
      _correccionDireccionGuardada: correccionDireccionGuardada,
      _correccionDireccionInfo: correccionDireccionInfo,
    });
  } catch (error) {
    return res.status(500).json({ error: "No se pudieron guardar las coordenadas", detail: error.message });
  }
}

router.put("/:id/coords-manual", adminOnly, handleCoordsManualCorreccion);
router.post("/:id/corregir-posicion", adminOnly, handleCoordsManualCorreccion);

/**
 * Admin: Re-geocodificar pedido con sistema inteligente de 5 capas
 * Actualiza coordenadas usando: catálogo → normalización → Nominatim → interpolación → fallback
 * Útil para pedidos viejos o con coords incorrectas
 */
router.post("/:id/regeocodificar", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ error: "id inválido" });
    }
    
    const pedido = await getPedidoPorIdEnTenant(id, req.tenantId);
    if (!pedido) {
      return res.status(404).json({ error: "Pedido no encontrado" });
    }
    
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) {
        return res.status(403).json({ error: e.message });
      }
      throw e;
    }
    
    // Ejecutar re-geocodificación
    const resultado = await regeocodificarPedido(id, req.tenantId, { req, ignoreBusinessTypeFilter: true });
    
    // 200 + success:false: la petición es válida; el fallo es resultado de negocio (sin coords),
    // no "Bad Request". Evita confusión en DevTools y monitores (400 = request mal formado).
    if (!resultado.success) {
      return res.status(200).json({
        success: false,
        error: resultado.mensaje || "No se pudo re-geocodificar",
        mensaje: resultado.mensaje || "No se pudo re-geocodificar",
        log: resultado.log || []
      });
    }
    
    // Actualizar socios_catalogo si aplica
    if (resultado.fuente !== "catalogo_manual" && resultado.fuente !== "catalogo") {
      setImmediate(() => {
        actualizarSociosCatalogoCoordsSiMatchPedido({
          pedido,
          lat: resultado.lat,
          lng: resultado.lng,
          tenantId: req.tenantId,
        }).catch((e) => console.warn("[regeocodificar] sync socios_catalogo", e?.message || e));
      });
    }
    
    return res.json({
      success: true,
      mensaje: resultado.mensaje,
      coordenadas: {
        lat: resultado.lat,
        lng: resultado.lng
      },
      fuente: resultado.fuente,
      log: resultado.log
    });
    
  } catch (error) {
    console.error("[regeocodificar] Error:", error);
    return res.status(500).json({
      error: "Error al re-geocodificar pedido",
      detail: error.message
    });
  }
});

/** Admin: abrir hilo de chat humano (panel) ante valoración baja — mismo patrón que derivación a terceros. */
router.post("/:id/abrir-chat-calificacion-baja", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    const raw = String(pedido.telefono_contacto || "").replace(/\D/g, "");
    const waDigits = normalizeWhatsAppRecipientForMeta(raw);
    if (!waDigits || String(waDigits).length < 8) {
      return res.status(400).json({ error: "Teléfono de contacto inválido para WhatsApp" });
    }
    const nombre = String(pedido.cliente_nombre || "").trim() || `Pedido #${pedido.numero_pedido ?? id}`;
    const { id: sid } = await humanChatOpenOrGetSession(req.tenantId, waDigits, nombre, { expiresInHours: 48 });
    const stub = `[Seguimiento calificación] Pedido #${pedido.numero_pedido ?? id}. Valoración baja: coordiná la respuesta con el cliente por este hilo.`;
    await humanChatAppendOutbound(sid, stub, { source: "opinion_cliente_baja", pedido_id: id });
    await humanChatActivateSession(sid, req.tenantId, req.user.id);
    return res.json({ ok: true, humanChatSessionId: sid });
  } catch (error) {
    return res.status(500).json({ error: "No se pudo abrir el chat", detail: error.message });
  }
});

/** Persistir rotación del visor «Imagen del reclamo» (0–359°, admin o técnico asignado). Requiere columna `reclamo_imagen_rotacion`. */
router.patch("/:id/reclamo-imagen-rotacion", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: "id inválido" });
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    if (
      req.user.rol !== "admin" &&
      pedido.tecnico_asignado_id &&
      pedido.tecnico_asignado_id !== req.user.id
    ) {
      return res.status(403).json({ error: "Sin permiso para actualizar este pedido" });
    }
    if (!(await tableHasColumn("pedidos", "reclamo_imagen_rotacion"))) {
      return res.status(501).json({
        error:
          "Falta columna reclamo_imagen_rotacion. Ejecutá docs/NEON_pedidos_reclamo_imagen_rotacion.sql en Neon.",
      });
    }
    const raw = req.body?.reclamo_imagen_rotacion ?? req.body?.angulo_grados;
    const ang = Number(raw);
    if (!Number.isFinite(ang)) return res.status(400).json({ error: "reclamo_imagen_rotacion inválido" });
    const norm = ((Math.round(ang) % 360) + 360) % 360;
    const hasTUp = await pedidosTableHasTenantIdColumn();
    const params = hasTUp ? [norm, id, req.tenantId] : [norm, id];
    const bt = await pushPedidoBusinessFilter(req, params);
    const sql = hasTUp
      ? `UPDATE pedidos SET reclamo_imagen_rotacion = $1 WHERE id = $2 AND tenant_id = $3${bt} RETURNING *`
      : `UPDATE pedidos SET reclamo_imagen_rotacion = $1 WHERE id = $2${bt} RETURNING *`;
    const r = await query(sql, params);
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado" });
    return res.json(coercePedidoLatLng(r.rows[0]));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo guardar rotación", detail: error.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const pedido = await getPedidoInTenant(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    const rolLowerPut = String(req.user?.rol || "").toLowerCase();
    const esAdminApiPut = rolLowerPut === "admin" || rolLowerPut === "administrador";
    if (
      !esAdminApiPut &&
      pedido.tecnico_asignado_id &&
      pedido.tecnico_asignado_id !== req.user.id
    ) {
      return res.status(403).json({ error: "Sin permiso para actualizar este pedido" });
    }

    const {
      estado,
      avance,
      trabajo_realizado,
      tecnico_cierre,
      firma_cliente,
      firma_nombre,
      nis,
      medidor,
      cliente_nombre,
      cliente_direccion,
      cliente_numero_puerta,
      cliente_referencia,
      cliente_calle,
      cliente_localidad,
      telefono_contacto,
    } = req.body;

    const estadoAntesRaw = String(pedido.estado || "");
    const estadoAntesNorm = normalizarEstadoPedidoOperativo(estadoAntesRaw);
    const estadoBodyRaw =
      estado !== undefined && estado !== null ? String(estado).trim() : null;
    const estadoParam =
      estadoBodyRaw === null || estadoBodyRaw === ""
        ? null
        : normalizarEstadoPedidoOperativo(estadoBodyRaw);
    if (
      (estadoParam === "Evidencia insuficiente" || estadoParam === "Desestimado") &&
      !esAdminApiPut
    ) {
      return res.status(403).json({ error: "Solo administradores pueden usar este estado operativo" });
    }

    // La app Android pide control optimista: evita cerrar si el estado cambió
    // desde que el cliente consultó. El gateway SQL legado sigue siendo otra vía.
    const cierreCondicionalAndroid = !esAdminApiPut && estadoParam === "Cerrado" && req.body?.cierre_requiere_ejecucion === true;
    if (cierreCondicionalAndroid && estadoAntesNorm !== "En ejecución") {
      return res.status(409).json({ error: "El pedido debe estar En ejecución para cerrarlo", code: "cierre_requiere_ejecucion" });
    }

    const estadoPedidoNorm = estadoAntesNorm;
    const fotosB64 = parseFotosBase64(req.body);
    if (estadoPedidoNorm === "Desestimado" && fotosB64.length) {
      return res.status(400).json({ error: "No se pueden agregar fotos a un reclamo desestimado" });
    }

    let mergedUrls = splitUrls(pedido.foto_urls);
    const becameDesestimado = estadoParam === "Desestimado" && estadoAntesNorm !== "Desestimado";
    if (becameDesestimado) {
      for (const u of splitUrls(pedido.foto_urls)) {
        await destroyCloudinaryImageBySecureUrl(u).catch(() => {});
      }
      mergedUrls = [];
    } else if (fotosB64.length) {
      const newUrls = await uploadManyBase64(fotosB64);
      mergedUrls = [...mergedUrls, ...newUrls];
    }

    if (
      estadoAntesNorm === "Derivado externo" &&
      estadoParam === "Pendiente" &&
      !esAdminApiPut
    ) {
      return res.status(403).json({
        error: "Solo administradores pueden volver a Pendiente un pedido derivado externamente",
      });
    }
    /** Admin: Pendiente desde Derivado externo — sacar del filtro «derivados fuera» pero conservar auditoría de derivación. */
    let derivacionRevertSql = "";
    if (
      estadoAntesNorm === "Derivado externo" &&
      estadoParam === "Pendiente" &&
      esAdminApiPut &&
      (await pedidosTableHasDerivadoExternoColumn())
    ) {
      derivacionRevertSql = ", derivado_externo = FALSE";
      if (await tableHasColumn("pedidos", "fecha_reversion_pendiente")) {
        derivacionRevertSql += ", fecha_reversion_pendiente = NOW()";
      }
      if (await tableHasColumn("pedidos", "usuario_reversion_id")) {
        derivacionRevertSql += ", usuario_reversion_id = $9";
      }
    }
    const cerrandoOperativo =
      estadoParam === "Cerrado" && estadoAntesNorm !== "Cerrado";
    let avanceParam = avance ?? null;
    if (cerrandoOperativo) avanceParam = 100;
    if (avanceParam !== null && avanceParam !== undefined && !cerrandoOperativo) {
      const avNue = Number(avanceParam);
      const avAnt = Number(pedido.avance ?? 0);
      if (Number.isFinite(avNue) && Number.isFinite(avAnt) && avNue < avAnt) {
        return res.status(400).json({
          error: `El avance no puede ser menor a ${Math.round(avAnt)}% (ya registrado).`,
          code: "avance_no_retrocede",
          avance_minimo: Math.round(avAnt),
        });
      }
    }
    const hasTUp = await pedidosTableHasTenantIdColumn();
    const upParams = [
      id,
      estadoParam,
      avanceParam,
      trabajo_realizado ?? null,
      tecnico_cierre ?? null,
      mergedUrls.length ? toJoinedUrls(mergedUrls) : null,
      firma_cliente ?? null,
      firma_nombre ?? null,
      req.user.id,
      nis ?? null,
      medidor ?? null,
      cliente_nombre ?? null,
      cliente_direccion ?? null,
      cliente_numero_puerta ?? null,
      cliente_referencia ?? null,
      telefono_contacto ?? null,
      estadoAntesRaw,
      cliente_calle ?? null,
      cliente_localidad ?? null,
    ];
    if (hasTUp) upParams.push(req.tenantId);
    const btUp = await pushPedidoBusinessFilter(req, upParams);
    const r = await query(
      `UPDATE pedidos SET
         estado = COALESCE($2, estado),
         avance = COALESCE($3, avance),
         trabajo_realizado = COALESCE($4, trabajo_realizado),
         tecnico_cierre = COALESCE($5, tecnico_cierre),
         foto_urls = COALESCE($6, foto_urls),
         firma_cliente = COALESCE($7, firma_cliente),
         firma_nombre = COALESCE($8, firma_nombre),
         firma_fecha = CASE WHEN $7 IS NOT NULL THEN NOW() ELSE firma_fecha END,
         fecha_avance = CASE WHEN $3 IS NOT NULL THEN NOW() ELSE fecha_avance END,
         fecha_cierre = CASE WHEN $2 = 'Cerrado' THEN NOW() ELSE fecha_cierre END,
         usuario_avance_id = CASE WHEN $3 IS NOT NULL THEN $9 ELSE usuario_avance_id END,
         usuario_cierre_id = CASE WHEN $2 = 'Cerrado' THEN $9 ELSE usuario_cierre_id END,
         usuario_inicio_id = CASE
           WHEN $2::text = 'En ejecución' AND ($17::text IS NULL OR $17::text IS DISTINCT FROM 'En ejecución')
           THEN $9
           ELSE usuario_inicio_id
         END,
         nis = COALESCE($10, nis),
         medidor = COALESCE($11, medidor),
         cliente_nombre = COALESCE($12, cliente_nombre),
         cliente_direccion = COALESCE($13, cliente_direccion),
         cliente_numero_puerta = COALESCE($14, cliente_numero_puerta),
         cliente_referencia = COALESCE($15, cliente_referencia),
         telefono_contacto = COALESCE($16, telefono_contacto),
         cliente_calle = COALESCE($18, cliente_calle),
         cliente_localidad = COALESCE($19, cliente_localidad)${derivacionRevertSql}
       WHERE id = $1${hasTUp ? " AND tenant_id = $20" : ""}${btUp}${cierreCondicionalAndroid ? " AND estado IS NOT DISTINCT FROM $17::text" : ""}
       RETURNING *`,
      upParams
    );
    const updated = r.rows[0];
    if (!updated && cierreCondicionalAndroid) {
      return res.status(409).json({ error: "El estado del pedido cambió. Actualizá antes de cerrar.", code: "cierre_estado_cambio" });
    }
    let rowOut = updated;
    if (becameDesestimado) {
      const exCol = (await tableHasColumn("pedidos", "foto_base64")) ? ", foto_base64 = NULL" : "";
      if (hasTUp) {
        await query(`UPDATE pedidos SET foto_urls = NULL${exCol} WHERE id = $1 AND tenant_id = $2`, [id, req.tenantId]);
      } else {
        await query(`UPDATE pedidos SET foto_urls = NULL${exCol} WHERE id = $1`, [id]);
      }
      const rClear = await query(
        hasTUp ? `SELECT * FROM pedidos WHERE id = $1 AND tenant_id = $2 LIMIT 1` : `SELECT * FROM pedidos WHERE id = $1 LIMIT 1`,
        hasTUp ? [id, req.tenantId] : [id]
      );
      if (rClear.rows?.[0]) rowOut = coercePedidoLatLng(rClear.rows[0]);
    }

    const hasMotMr = await tableHasColumn("pedidos", "motivo_rechazo_foto");
    const hasMotMd = await tableHasColumn("pedidos", "motivo_desestimacion");
    const hasFotoVal = await tableHasColumn("pedidos", "foto_evidencia_validada");
    if (hasMotMr && req.body.motivo_rechazo_foto !== undefined) {
      await query(
        hasTUp
          ? `UPDATE pedidos SET motivo_rechazo_foto = $2 WHERE id = $1 AND tenant_id = $3`
          : `UPDATE pedidos SET motivo_rechazo_foto = $2 WHERE id = $1`,
        hasTUp ? [id, req.body.motivo_rechazo_foto ?? null, req.tenantId] : [id, req.body.motivo_rechazo_foto ?? null]
      );
    }
    if (hasMotMd && req.body.motivo_desestimacion !== undefined) {
      await query(
        hasTUp
          ? `UPDATE pedidos SET motivo_desestimacion = $2 WHERE id = $1 AND tenant_id = $3`
          : `UPDATE pedidos SET motivo_desestimacion = $2 WHERE id = $1`,
        hasTUp ? [id, req.body.motivo_desestimacion ?? null, req.tenantId] : [id, req.body.motivo_desestimacion ?? null]
      );
    }
    if (hasFotoVal && req.body.foto_evidencia_validada !== undefined && esAdminApiPut) {
      const fv = !!req.body.foto_evidencia_validada;
      await query(
        hasTUp
          ? `UPDATE pedidos SET foto_evidencia_validada = $2 WHERE id = $1 AND tenant_id = $3`
          : `UPDATE pedidos SET foto_evidencia_validada = $2 WHERE id = $1`,
        hasTUp ? [id, fv, req.tenantId] : [id, fv]
      );
    }
    if (
      (hasMotMr && req.body.motivo_rechazo_foto !== undefined) ||
      (hasMotMd && req.body.motivo_desestimacion !== undefined) ||
      (hasFotoVal && req.body.foto_evidencia_validada !== undefined && esAdminApiPut)
    ) {
      const rRf = await query(
        hasTUp ? `SELECT * FROM pedidos WHERE id = $1 AND tenant_id = $2 LIMIT 1` : `SELECT * FROM pedidos WHERE id = $1 LIMIT 1`,
        hasTUp ? [id, req.tenantId] : [id]
      );
      if (rRf.rows?.[0]) rowOut = coercePedidoLatLng(rRf.rows[0]);
    }

    try {
      let fotoCierreUrl = null;
      const bfc = req.body?.foto_cierre_base64;
      if (typeof bfc === "string" && bfc.trim()) {
        const urls = await uploadManyBase64([bfc.trim()]);
        fotoCierreUrl = urls[0] || null;
      } else if (typeof req.body?.foto_cierre === "string") {
        const s = req.body.foto_cierre.trim();
        if (/^https?:\/\//i.test(s)) fotoCierreUrl = s;
      }
      if (fotoCierreUrl && (await tableHasColumn("pedidos", "foto_cierre"))) {
        const rFc = await query(`UPDATE pedidos SET foto_cierre = $1 WHERE id = $2 RETURNING *`, [fotoCierreUrl, id]);
        if (rFc.rows?.[0]) rowOut = rFc.rows[0];
      }
      const mats = req.body?.materiales;
      if (Array.isArray(mats) && mats.length && (await sqlTableExistsPublic("pedido_materiales"))) {
        await query(`DELETE FROM pedido_materiales WHERE pedido_id = $1`, [id]);
        for (const m of mats) {
          const d = String(m?.descripcion ?? "").trim();
          const cant = Number(m?.cantidad);
          if (!d || !Number.isFinite(cant)) continue;
          const un = m?.unidad != null ? String(m.unidad).trim().slice(0, 32) : null;
          await query(
            `INSERT INTO pedido_materiales (pedido_id, descripcion, cantidad, unidad) VALUES ($1, $2, $3, $4)`,
            [id, d, cant, un]
          );
        }
        const rMat = await query(`SELECT * FROM pedidos WHERE id = $1`, [id]);
        if (rMat.rows?.[0]) rowOut = rMat.rows[0];
      }
      if (req.body?.incidencia_id != null && (await tableHasColumn("pedidos", "incidencia_id"))) {
        const iid = Number(req.body.incidencia_id);
        if (Number.isFinite(iid) && iid >= 0) {
          const rInc = await query(`UPDATE pedidos SET incidencia_id = $1 WHERE id = $2 RETURNING *`, [iid, id]);
          if (rInc.rows?.[0]) rowOut = rInc.rows[0];
        }
      }
    } catch (sup) {
      console.warn("[pedidos PUT] suplemento foto_cierre/materiales/incidencia_id", sup?.message || sup);
    }

    if (String(rowOut.telefono_contacto || "").trim()) {
      setImmediate(() => {
        propagarTelefonoReclamanteASociosCatalogoIfEmpty(rowOut, req.tenantId).catch(() => {});
      });
    }
    const becameCerrado = estadoParam === "Cerrado" && estadoAntesNorm !== "Cerrado";
    if (becameCerrado) {
      scheduleNotifyCierreWhatsApp(rowOut, telefono_contacto, req.user.id);
      setImmediate(() => {
        enqueueNotificacionPedidoCerradoParaTecnico({
          tecnicoUsuarioId: pedido.tecnico_asignado_id,
          pedidoId: rowOut.id,
          numeroPedido: rowOut.numero_pedido,
          cerradoPorUsuarioId: req.user.id,
        }).catch(() => {});
      });
    }
    scheduleNotifyClientePedidoWhatsapp({
      pedidoAntes: pedido,
      pedidoDespues: rowOut,
      body: req.body,
      userId: req.user.id,
      estadoAntes: estadoAntesRaw,
    });

    const becameEvidenciaInsuf =
      estadoParam === "Evidencia insuficiente" && estadoAntesNorm !== "Evidencia insuficiente";
    if (becameEvidenciaInsuf && pedidoOrigenWhatsappCliente(rowOut)) {
      setImmediate(() => {
        (async () => {
          try {
            const tenantId =
              rowOut.tenant_id != null && Number.isFinite(Number(rowOut.tenant_id))
                ? Number(rowOut.tenant_id)
                : await getUserTenantId(req.user.id);
            const bt = await loadActiveBusinessTypeForTenant(tenantId);
            let phoneRaw = rowOut.telefono_contacto;
            phoneRaw = await resolverTelefonoContactoParaNotificacionCliente(rowOut, tenantId);
            const bodyTxt = textoClienteFotoCalidadPendiente(bt, rowOut.numero_pedido);
            await notifyPedidoClienteTextoPlanoWhatsAppSafe({
              tenantId,
              telefonoContactoRaw: phoneRaw,
              pedidoId: rowOut.id,
              bodyText: bodyTxt,
              logContext: "cliente_pedido_evidencia_insuficiente",
            });
          } catch (e) {
            console.error("[pedidos] notify evidencia insuficiente WA", e?.message || e);
          }
        })();
      });
    }

    const estadoCambio =
      estadoParam && String(estadoParam).trim() && String(estadoParam) !== estadoAntesNorm;
    const avanceCambio =
      avanceParam != null && Number(avanceParam) !== Number(pedido.avance ?? 0);
    if (estadoCambio || avanceCambio) {
      setImmediate(() => {
        logOperacionAudit({
          tenantId: req.tenantId,
          usuarioId: req.user?.id,
          pedidoId: id,
          accion: estadoCambio ? "pedido_estado" : "pedido_avance",
          estadoAnterior: estadoAntesNorm,
          estadoNuevo: estadoCambio ? estadoParam : null,
          detalle: avanceCambio
            ? { avance_anterior: pedido.avance, avance_nuevo: avanceParam }
            : null,
          req,
        }).catch((e) => console.warn("[audit]", e?.message || e));
      });
    }

    return res.json(coercePedidoLatLng(rowOut));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo actualizar pedido", detail: error.message });
  }
});

async function getPedidoInTenantOpinionDescargo(id, req) {
  const tenantId = req.tenantId;
  if (await pedidosTableHasTenantIdColumn()) {
    const r = await query(`SELECT * FROM pedidos WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [
      id,
      tenantId,
    ]);
    return r.rows[0] || null;
  }
  const r = await query(`SELECT * FROM pedidos WHERE id = $1 LIMIT 1`, [id]);
  return r.rows[0] || null;
}

router.patch("/:id/opinion-descargo", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID inválido" });
    const pedido = await getPedidoInTenantOpinionDescargo(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    const raw =
      req.body?.descargo !== undefined
        ? req.body.descargo
        : req.body?.opinion_descargo_empresa;
    const descargo = raw == null ? "" : String(raw).trim();
    if (descargo.length > 4000) {
      return res.status(400).json({ error: "Descargo demasiado largo (máx. 4000 caracteres)" });
    }
    const { guardarDescargoEmpresaEnPedido } = await import("../services/pedidoOpinionDescargo.js");
    let row = await guardarDescargoEmpresaEnPedido(id, descargo, req.tenantId, req, {
      skipBusinessFilter: true,
    });
    if (descargo) {
      try {
        const { reabrirPedidoOperativaTrasDescargoGuardado } = await import(
          "../services/pedidoReabrirTrasDescargo.js"
        );
        const reopened = await reabrirPedidoOperativaTrasDescargoGuardado(id, req.tenantId);
        if (reopened) row = reopened;
      } catch (e) {
        console.warn("[opinion-descargo] reabrir pedido", e?.message || e);
      }
    }
    let whatsappEnviado = false;
    let humanChatSessionId = null;
    let notifyWarning = null;
    if (descargo) {
      try {
        const { notificarDescargoYAbrirChatHumano } = await import("../services/pedidoOpinionDescargo.js");
        const { getFirstAdminUserIdForTenant } = await import("../services/pedidoWhatsappBot.js");
        const uid =
          req.user?.id != null && Number.isFinite(Number(req.user.id))
            ? Number(req.user.id)
            : await getFirstAdminUserIdForTenant(req.tenantId);
        const fx = await notificarDescargoYAbrirChatHumano(row, descargo, req.tenantId, uid);
        whatsappEnviado = !!fx.whatsappEnviado;
        humanChatSessionId = fx.humanChatSessionId ?? null;
        if (fx.skipReason === "sin_telefono") {
          notifyWarning = "sin_telefono_contacto";
        }
      } catch (e) {
        notifyWarning = e?.message || "notify_failed";
        console.warn("[opinion-descargo] notify", e?.message || e);
      }
    }
    const pedidoReabierto =
      descargo && String(row?.estado || "").trim().toLowerCase() === "pendiente";
    return res.json({
      ...coercePedidoLatLng(row),
      whatsappEnviado,
      humanChatSessionId,
      notifyWarning,
      pedidoReabierto,
    });
  } catch (error) {
    return res.status(500).json({
      error: "No se pudo guardar el descargo",
      detail: error.message,
    });
  }
});

/** Tras guardar por Neon en el cliente: WhatsApp + chat humano (requiere descargo ya persistido). */
router.post("/:id/opinion-descargo/notificar", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID inválido" });
    const pedido = await getPedidoInTenantOpinionDescargo(id, req);
    if (!pedido) return res.status(404).json({ error: "Pedido no encontrado" });
    try {
      await assertPedidoMismoTenant(pedido, req);
    } catch (e) {
      if (e.statusCode === 403) return res.status(403).json({ error: e.message });
      throw e;
    }
    const descargo = String(pedido.opinion_descargo_empresa || "").trim();
    if (!descargo) {
      return res.status(400).json({ error: "No hay descargo guardado en el pedido" });
    }
    const { notificarDescargoYAbrirChatHumano } = await import("../services/pedidoOpinionDescargo.js");
    const { getFirstAdminUserIdForTenant } = await import("../services/pedidoWhatsappBot.js");
    const uid =
      req.user?.id != null && Number.isFinite(Number(req.user.id))
        ? Number(req.user.id)
        : await getFirstAdminUserIdForTenant(req.tenantId);
    const fx = await notificarDescargoYAbrirChatHumano(pedido, descargo, req.tenantId, uid);
    return res.json({
      ok: true,
      whatsappEnviado: !!fx.whatsappEnviado,
      humanChatSessionId: fx.humanChatSessionId ?? null,
      skipReason: fx.skipReason || null,
    });
  } catch (error) {
    return res.status(500).json({
      error: "No se pudo notificar el descargo",
      detail: error.message,
    });
  }
});

/** Una sola operación transaccional: todos pendientes del tenant o ninguno; un aviso resumen. */
router.post("/asignacion-masiva", adminOnly, async (req, res) => {
  const ids = req.body?.pedido_ids;
  const tecnico = req.body?.tecnico_asignado_id;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
      ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647) ||
      new Set(ids).size !== ids.length || !Number.isSafeInteger(tecnico) || tecnico < 1 || tecnico > 2147483647) {
    return res.status(400).json({ error: "Seleccioná entre 1 y 100 pedidos válidos y un técnico activo." });
  }
  try {
    const ucol = await usuariosTenantColumnName();
    if (!(await pedidosTableHasTenantIdColumn()) || !["tenant_id", "cliente_id"].includes(ucol)) {
      return res.status(503).json({ error: "La asignación masiva requiere aislamiento de tenant en pedidos y usuarios." });
    }
    const hasAsignadoPor = await tableHasColumn("pedidos", "asignado_por_id");
    const params = [ids, req.tenantId];
    const bt = await pushPedidoBusinessFilter(req, params);
    const up = [ids, req.tenantId, tecnico];
    if (hasAsignadoPor) up.push(req.user.id);
    const btUp = await pushPedidoBusinessFilter(req, up);
    const resultado = await withTransaction(async db => {
      const u = await db.query(`SELECT id, rol, activo FROM usuarios WHERE id = $1 AND ${ucol} = $2 AND activo = TRUE FOR SHARE`, [tecnico, req.tenantId]);
      const rol = String(u.rows[0]?.rol || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      if (!u.rows.length || !["tecnico", "supervisor"].includes(rol)) {
        const error = new Error("El técnico no está activo o no pertenece a esta organización."); error.statusCode = 400; throw error;
      }
      const actual = await db.query(`SELECT id, numero_pedido FROM pedidos WHERE id = ANY($1::int[]) AND tenant_id = $2 AND estado = 'Pendiente' AND tecnico_asignado_id IS NULL${bt} ORDER BY id FOR UPDATE`, params);
      if (actual.rows.length !== ids.length) {
        const error = new Error("Algún pedido ya no está pendiente y libre, o dejó de estar disponible. Actualizá la lista."); error.statusCode = 409; throw error;
      }
      const changed = await db.query(`UPDATE pedidos SET tecnico_asignado_id = $3${hasAsignadoPor ? ", asignado_por_id = $4" : ""}, fecha_asignacion = NOW(), estado = 'Asignado' WHERE id = ANY($1::int[]) AND tenant_id = $2 AND estado = 'Pendiente' AND tecnico_asignado_id IS NULL${btUp} RETURNING id, numero_pedido`, up);
      if (changed.rows.length !== ids.length) {
        const error = new Error("Los pedidos cambiaron durante la asignación. Actualizá y volvé a intentar."); error.statusCode = 409; throw error;
      }
      const nombres = changed.rows.map(x => String(x.numero_pedido || `#${x.id}`).trim().slice(0, 40)).slice(0, 8);
      const mas = changed.rows.length > nombres.length ? ` y ${changed.rows.length - nombres.length} más` : "";
      const titulo = "Pedidos asignados";
      const cuerpo = `Tenés ${changed.rows.length} pedido(s) asignado(s): ${nombres.join(", ")}${mas}. Revisá el mapa.`;
      const notif = await db.query(`INSERT INTO notificaciones_movil (usuario_id, pedido_id, titulo, cuerpo, leida) VALUES ($1, NULL, $2, $3, FALSE) RETURNING id`, [tecnico, titulo, cuerpo]);
      return { cantidad: changed.rows.length, pedidos: changed.rows, notifId: notif.rows[0].id };
    });
    // FCM es un intento posterior al commit; la cola durable sigue siendo la fuente de verdad.
    void sendFcmToUsuario(tecnico, { tipo: "asignacion_masiva", notificacionId: resultado.notifId, cantidad: resultado.cantidad })
      .catch(() => console.warn("[asignacion-masiva] no se pudo intentar FCM"));
    const { notifId: _notifId, ...publico } = resultado;
    return res.json({ ok: true, ...publico, notificacion: "encolada" });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 409) return res.status(error.statusCode).json({ error: error.message });
    console.error("[asignacion-masiva]", error?.code || "error");
    return res.status(500).json({ error: "No se pudo confirmar la asignación. Actualizá la lista antes de reintentar." });
  }
});

router.put("/:id/asignar", adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const tecnicoAsignadoId = Number(req.body.tecnico_asignado_id);
    if (!tecnicoAsignadoId) return res.status(400).json({ error: "tecnico_asignado_id es requerido" });

    const ucol = await usuariosTenantColumnName();
    const ru = ucol
      ? await query(
          `SELECT id, rol, activo FROM usuarios WHERE id = $1 AND ${ucol} = $2 AND activo = TRUE LIMIT 1`,
          [tecnicoAsignadoId, req.tenantId]
        )
      : await query("SELECT id, rol, activo FROM usuarios WHERE id = $1 LIMIT 1", [tecnicoAsignadoId]);
    if (!ru.rows.length || !ru.rows[0].activo) return res.status(400).json({ error: "Técnico inválido o inactivo" });

    const hasTa = await pedidosTableHasTenantIdColumn();
    const bindAs = hasTa ? [id, tecnicoAsignadoId, req.user.id, req.tenantId] : [id, tecnicoAsignadoId, req.user.id];
    const bta = await pushPedidoBusinessFilter(req, bindAs);
    // Pendiente → Asignado: paridad con asignación del front y cierre masivo del técnico
    const r = await query(
      hasTa
        ? `UPDATE pedidos
       SET tecnico_asignado_id = $2, fecha_asignacion = NOW(), asignado_por_id = $3,
           estado = CASE WHEN estado = 'Pendiente' THEN 'Asignado' ELSE estado END
       WHERE id = $1 AND tenant_id = $4${bta}
       RETURNING *`
        : `UPDATE pedidos
       SET tecnico_asignado_id = $2, fecha_asignacion = NOW(), asignado_por_id = $3,
           estado = CASE WHEN estado = 'Pendiente' THEN 'Asignado' ELSE estado END
       WHERE id = $1${bta}
       RETURNING *`,
      bindAs
    );
    if (!r.rows.length) return res.status(404).json({ error: "Pedido no encontrado" });
    return res.json(coercePedidoLatLng(r.rows[0]));
  } catch (error) {
    return res.status(500).json({ error: "No se pudo asignar técnico", detail: error.message });
  }
});

export default router;

