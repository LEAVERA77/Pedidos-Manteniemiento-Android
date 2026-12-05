import { currentBaileysTenantContext } from './baileysTenantContext.js';
import { query } from "../db/neon.js";
import {
  tipoTrabajoPermitidoParaNuevoPedido,
  prioridadPredeterminadaPorTipoTrabajo,
  normalizarRubroCliente,
} from "./tiposReclamo.js";
import {
  normalizeBusinessTypeInput,
  rubroNormToBusinessType,
  businessTypeToRubroParaTipos,
} from "./businessType.js";
import {
  lookupDistribuidorTrafoPorNisMedidor,
  contarPedidosAbiertosMismaZona,
  OUTAGE_SECTOR_MULTI_RECLAMO,
} from "./pedidoZonaOutage.js";
import { lookupDistribuidorTrafoPorProximidadSocio } from "./pedidoDistribuidorTrafoPorProximidad.js";
import { parseDomicilioLibreArgentina, separarNumeroDuplicadoEnCalle } from "../utils/parseDomicilioArg.js";
import {
  coordsValidasWgs84,
  parLatLngPasaCheckWhatsappDb,
  ensureWhatsappPedidoCoordsForDb,
  finalizePedidoWaInsertCoordinates,
} from "./whatsappGeolocalizacionGarantizada.js";
import {
  enriquecerSociosCatalogoCoordsDesdePedidoWhatsapp,
  upsertTelefonoSociosCatalogoDesdePedidoWa,
  esCoordenadaPlaceholderBuenosAiresPedidoWhatsapp,
} from "../utils/sociosCatalogoCoordsFromPedido.js";
import { obtenerProvinciaCodigoPostalCatalogoPorIdentificador } from "./buscarCoordenadasPorNisMedidor.js";
import { resolverCoordenadasCandidatoWhatsapp } from "./pipelineGeocodificacionPedido.js";
import {
  geocodeCalleNumeroLocalidadArgentina,
  geocodeDomicilioSimpleQArgentina,
  reverseGeocodeArgentina,
} from "./nominatimClient.js";
import { coordenadasPlausiblesParaLocalidadTenant } from "./tenantLocalidades.js";
import {
  buildTelemetriaForCorrelation,
  geocodWaOperacionFinishOk,
} from "./geocodWaOperaciones.js";
import { allocarSiguienteNumeroPedido } from "./pedidoContador.js";

/**
 * Cuando el pedido WA no aporta GPS útil (p. ej. pin Obelisco / fallback) pero sí domicilio en fila:
 * intenta Nominatim por calle+localidad solo para enriquecer `socios_catalogo` (no modifica el pedido).
 * made by leavera77
 */
async function intentarGeocodificarDomicilioParaEnriquecerSociosCatalogoWa(pedidoRow, tenantId) {
  const tid = Number(tenantId);
  if (!pedidoRow || !Number.isFinite(tid) || tid < 1) return null;
  let calle = pedidoRow.cliente_calle != null ? String(pedidoRow.cliente_calle).trim() : "";
  let num = pedidoRow.cliente_numero_puerta != null ? String(pedidoRow.cliente_numero_puerta).trim() : "";
  let loc = pedidoRow.cliente_localidad != null ? String(pedidoRow.cliente_localidad).trim() : "";
  const prov = pedidoRow.provincia != null ? String(pedidoRow.provincia).trim() : "";
  const dir = pedidoRow.cliente_direccion != null ? String(pedidoRow.cliente_direccion).trim() : "";
  if (!calle && !loc && dir) {
    const parsed = parseDomicilioLibreArgentina(dir, null);
    if (parsed) {
      if (!calle) calle = String(parsed.calle || "").trim();
      if (!num && parsed.numero) num = String(parsed.numero).trim();
      if (!loc && parsed.localidad) loc = String(parsed.localidad).trim();
    } else if (!calle) {
      calle = dir;
    }
  }
  const sp = separarNumeroDuplicadoEnCalle(calle || null, num || null);
  if (sp.stripped) {
    calle = String(sp.calle || "").trim();
    if (!num && sp.numero) num = String(sp.numero).trim();
  }
  const numGeo = num && num !== "0" ? num : "";
  const cpRaw = pedidoRow.codigo_postal != null ? String(pedidoRow.codigo_postal).replace(/\D/g, "") : "";
  const postalDigits = cpRaw.length >= 4 && cpRaw.length <= 8 ? cpRaw : "";
  if (!calle || !loc) return null;

  const candidatos = [];
  try {
    const sq = await geocodeDomicilioSimpleQArgentina({
      calle,
      numero: numGeo,
      localidad: loc,
      stateOrProvince: prov,
      postalCode: postalDigits,
    });
    if (sq && coordsValidasWgs84(sq.lat, sq.lng)) {
      candidatos.push({ la: Number(sq.lat), lo: Number(sq.lng) });
    }
  } catch (_) {}
  try {
    const gr = await geocodeCalleNumeroLocalidadArgentina(loc, calle, numGeo, {
      allowTenantCentroidFallback: false,
      catalogStrict: false,
      stateOrProvince: prov.length >= 2 ? prov : undefined,
      postalCode: postalDigits.length >= 4 ? postalDigits : undefined,
    });
    if (gr && coordsValidasWgs84(gr.lat, gr.lng)) {
      candidatos.push({ la: Number(gr.lat), lo: Number(gr.lng) });
    }
  } catch (_) {}

  for (const c of candidatos) {
    const { la, lo } = c;
    if (!coordsValidasWgs84(la, lo) || esCoordenadaPlaceholderBuenosAiresPedidoWhatsapp(la, lo)) continue;
    try {
      const ok = await coordenadasPlausiblesParaLocalidadTenant(la, lo, tid, loc, prov, postalDigits);
      if (ok) return { lat: la, lng: lo };
    } catch (_) {}
  }
  return null;
}

async function columnasUsuarios() {
  const cols = await query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'usuarios'`
  );
  return new Set((cols.rows || []).map((c) => c.column_name));
}

let _pedidosColsCache = null;
export function __resetPedidosColsCacheForTests() {
  _pedidosColsCache = null;
}
async function columnasPedidos() {
  if (_pedidosColsCache) return _pedidosColsCache;
  const cols = await query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pedidos'`
  );
  _pedidosColsCache = new Set((cols.rows || []).map((c) => c.column_name));
  return _pedidosColsCache;
}

/** Persiste en BD el log de regeo automático (WhatsApp) para el panel admin; no falla si la columna no existe aún. */
export async function persistirGeocodeLogWhatsappEnPedido(pedidoId, tenantId, resultado) {
  if (!pedidoId || !Number.isFinite(Number(pedidoId)) || !resultado) return;
  try {
    const chk = await query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'pedidos' AND column_name = 'geocode_log_whatsapp'
       LIMIT 1`
    );
    if (!chk.rows?.length) return;
    const pin_ok =
      !!resultado.success &&
      coordsValidasWgs84(resultado.lat, resultado.lng);
    const payload = {
      at: new Date().toISOString(),
      success: !!resultado.success,
      pin_ok,
      pipeline: resultado.pipeline || null,
      fuente: resultado.fuente || null,
      fuente_final: resultado.fuente_final != null ? resultado.fuente_final : resultado.fuente || null,
      mensaje: resultado.mensaje || null,
      lat: resultado.lat != null ? Number(resultado.lat) : null,
      lng: resultado.lng != null ? Number(resultado.lng) : null,
      log: (Array.isArray(resultado._logLines) ? resultado._logLines : resultado.log || []).slice(0, 500),
      pasos: Array.isArray(resultado.pasos) ? resultado.pasos.slice(0, 400) : undefined,
      errores: Array.isArray(resultado.errores) ? resultado.errores.slice(0, 80) : undefined,
      warnings: Array.isArray(resultado.warnings) ? resultado.warnings.slice(0, 40) : undefined,
      geocoding_audit: resultado.geocoding_audit || resultado.geocodingAudit || null,
    };
    await query(
      `UPDATE pedidos SET geocode_log_whatsapp = $1::jsonb WHERE id = $2 AND tenant_id = $3`,
      [JSON.stringify(payload), pedidoId, tenantId]
    );
  } catch (e) {
    console.warn("[pedido-whatsapp-bot] geocode_log_whatsapp UPDATE", e?.message || e);
  }
}

export async function getFirstAdminUserIdForTenant(tenantId) {
  const colSet = await columnasUsuarios();
  const hasTenant = colSet.has("tenant_id");
  const hasCliente = colSet.has("cliente_id");
  const col = hasTenant ? "tenant_id" : hasCliente ? "cliente_id" : null;
  if (!col) return null;
  const r = await query(
    `SELECT id FROM usuarios
     WHERE ${col} = $1 AND activo = TRUE
       AND (
         LOWER(COALESCE(rol::text, '')) = 'admin'
         OR LOWER(COALESCE(rol::text, '')) = 'administrador'
       )
     ORDER BY id ASC
     LIMIT 1`,
    [tenantId]
  );
  return r.rows?.[0]?.id ?? null;
}

export async function getFirstAnyActiveUserIdForTenant(tenantId) {
  const colSet = await columnasUsuarios();
  const hasTenant = colSet.has("tenant_id");
  const hasCliente = colSet.has("cliente_id");
  const col = hasTenant ? "tenant_id" : hasCliente ? "cliente_id" : null;
  if (!col) return null;
  const r = await query(
    `SELECT id FROM usuarios WHERE ${col} = $1 AND activo = TRUE ORDER BY id ASC LIMIT 1`,
    [tenantId]
  );
  return r.rows?.[0]?.id ?? null;
}

async function pedidoColumnNullable(columnName) {
  const r = await query(
    `SELECT is_nullable FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'pedidos' AND column_name = $1 LIMIT 1`,
    [columnName]
  );
  return String(r.rows?.[0]?.is_nullable || "").toUpperCase() === "YES";
}

/**
 * Admin → cualquier usuario activo del tenant → WHATSAPP_BOT_FALLBACK_USUARIO_ID → NULL si el esquema lo permite.
 */
export async function resolveUsuarioCreadorParaPedidoWhatsapp(tenantId) {
  let uid = await getFirstAdminUserIdForTenant(tenantId);
  if (uid != null) return uid;
  uid = await getFirstAnyActiveUserIdForTenant(tenantId);
  if (uid != null) return uid;
  const fb = Number(process.env.WHATSAPP_BOT_FALLBACK_USUARIO_ID || "");
  if (Number.isFinite(fb) && fb >= 1) return fb;

  const pCols = await columnasPedidos();
  const needU = pCols.has("usuario_id");
  const needC = pCols.has("usuario_creador_id");
  if (!needU && !needC) return null;

  const uNull = !needU || (await pedidoColumnNullable("usuario_id"));
  const cNull = !needC || (await pedidoColumnNullable("usuario_creador_id"));
  if (!uNull || !cNull) {
    throw new Error("sin_usuario_para_pedido_whatsapp");
  }
  return null;
}

/**
 * Crea un pedido desde el bot (creador: admin, cualquier usuario del tenant, env de respaldo o NULL si el esquema lo permite).
 */
export async function crearPedidoDesdeWhatsappBot({
  tenantId,
  tipoCliente,
  tipoTrabajo,
  descripcion,
  telefonoContacto,
  lat,
  lng,
  contactName,
  nis,
  medidor,
  nisMedidor,
  clienteDireccion,
  clienteCalle,
  clienteNumeroPuerta,
  clienteLocalidad,
  provincia,
  codigoPostal,
  suministroTipoConexion,
  suministroFases,
  barrio,
  notaUbicacionInterna,
  correlationId,
  /** Una URL Cloudinary (misma convención que fotos de app/web: columna `foto_urls`). */
  fotoUrlOpcionalWhatsapp = null,
  prioridadOverride = null,
  notaAdicional = null,
  /** Reclamo sin NIS/medidor (p. ej. denuncia anónima coop. eléctrica). */
  modoAnonimoWhatsapp = false,
  /** Línea de negocio activa ('electricidad' | 'agua' | 'municipio'). */
  businessType = null,
}) {
  // Sin repositorio aislado verificado, no permitir escrituras desde Baileys tenant.
  if (currentBaileysTenantContext()) throw new Error('baileys_pedido_no_aislado');
  const tt = String(tipoTrabajo || "").trim();
  let de = String(descripcion || "").trim();
  const notaInt =
    notaUbicacionInterna != null && String(notaUbicacionInterna).trim()
      ? String(notaUbicacionInterna).trim()
      : "";
  if (notaInt && !de.includes(notaInt)) {
    de = `${de}\n\n${notaInt}`;
  }
  if (notaAdicional && !de.includes(notaAdicional)) {
    de = `${de}\n\n${notaAdicional}`;
  }
  if (!tt || !de) {
    throw new Error("tipo_y_descripcion_requeridos");
  }
  const resolvedBusinessType =
    normalizeBusinessTypeInput(businessType) ||
    rubroNormToBusinessType(normalizarRubroCliente(tipoCliente));
  const effectiveTipoCliente = resolvedBusinessType
    ? businessTypeToRubroParaTipos(resolvedBusinessType)
    : tipoCliente;
  if (!tipoTrabajoPermitidoParaNuevoPedido(tt, effectiveTipoCliente)) {
    throw new Error("tipo_trabajo_invalido");
  }

  const rubroCliente = normalizarRubroCliente(effectiveTipoCliente);
  let provinciaIn = provincia != null && String(provincia).trim() ? String(provincia).trim() : null;
  let codigoPostalIn =
    codigoPostal != null && String(codigoPostal).trim()
      ? String(codigoPostal)
          .trim()
          .replace(/\D/g, "")
      : null;
  if (codigoPostalIn && (codigoPostalIn.length < 4 || codigoPostalIn.length > 8)) {
    codigoPostalIn = null;
  }

  const usuarioId = await resolveUsuarioCreadorParaPedidoWhatsapp(Number(tenantId));

  const nisT = nis != null && String(nis).trim() ? String(nis).trim() : null;
  const medT = medidor != null && String(medidor).trim() ? String(medidor).trim() : null;
  const nmT = nisMedidor != null && String(nisMedidor).trim() ? String(nisMedidor).trim() : null;
  const lookupKey = nmT || nisT || medT;
  const tieneIdentificadorSum = !!(nmT || nisT || medT);

  if (tieneIdentificadorSum) {
    try {
      const metaCat = await obtenerProvinciaCodigoPostalCatalogoPorIdentificador({
        tenantId: Number(tenantId),
        nis: nisT,
        medidor: medT,
        nisMedidor: nmT,
      });
      if (metaCat) {
        if (!provinciaIn && metaCat.provincia) provinciaIn = metaCat.provincia;
        if (!codigoPostalIn && metaCat.codigo_postal) {
          const d = String(metaCat.codigo_postal).replace(/\D/g, "");
          if (d.length >= 4 && d.length <= 8) codigoPostalIn = d;
        }
      }
    } catch (e) {
      console.warn("[pedido-whatsapp-bot] meta provincia/CP catálogo", e?.message || e);
    }
  }

  let distribuidorVal = null;
  let trafoVal = null;
  if (tieneIdentificadorSum && lookupKey && rubroCliente !== "municipio") {
    const lk = await lookupDistribuidorTrafoPorNisMedidor(lookupKey);
    distribuidorVal = lk.distribuidor;
    trafoVal = lk.trafo;
  }

  const numeroPedido = await allocarSiguienteNumeroPedido(Number(tenantId));

  const cn = String(contactName || "").trim();
  const clienteNombre =
    cn || `WhatsApp ${String(telefonoContacto || "").replace(/\D/g, "")}`.trim() || "WhatsApp";

  const pCols = await columnasPedidos();
  const hasTenant = pCols.has("tenant_id");
  const hasOrigen = pCols.has("origen_reclamo");

  const dirT =
    clienteDireccion != null && String(clienteDireccion).trim()
      ? String(clienteDireccion).trim()
      : null;

  let calleT = clienteCalle != null && String(clienteCalle).trim() ? String(clienteCalle).trim() : null;
  let numT =
    clienteNumeroPuerta != null && String(clienteNumeroPuerta).trim()
      ? String(clienteNumeroPuerta).trim()
      : null;
  let locT =
    clienteLocalidad != null && String(clienteLocalidad).trim() ? String(clienteLocalidad).trim() : null;

  if (dirT) {
    const parsed = parseDomicilioLibreArgentina(dirT, locT);
    if (parsed) {
      if (!calleT) calleT = parsed.calle;
      if (!numT && parsed.numero) numT = parsed.numero;
      if (!locT) locT = parsed.localidad;
    }
  }

  if (calleT) {
    const sp = separarNumeroDuplicadoEnCalle(calleT, numT);
    if (sp.stripped) {
      calleT = sp.calle;
      if (!numT && sp.numero) numT = sp.numero;
    }
  }

  const telemetria = correlationId ? buildTelemetriaForCorrelation(correlationId) : null;
  if (telemetria?.recordPaso) {
    await telemetria.recordPaso({
      slug: "antes_resolver_pipeline",
      t: new Date().toISOString(),
      detail: "inicio geocodificación pre-INSERT",
    });
  }
  const geoRes = await resolverCoordenadasCandidatoWhatsapp(
    {
      cliente_calle: calleT,
      cliente_numero_puerta: numT,
      cliente_localidad: locT,
      provincia: provinciaIn,
      codigo_postal: codigoPostalIn,
      cliente_nombre: clienteNombre,
      nis: nisT,
      medidor: medT,
      nis_medidor: nmT,
      lat,
      lng,
    },
    tenantId,
    { telemetria }
  );
  if (!geoRes.success || !coordsValidasWgs84(geoRes.lat, geoRes.lng)) {
    throw new Error("whatsapp_geocod_fallo");
  }
  const ensuredGeo = ensureWhatsappPedidoCoordsForDb(geoRes.lat, geoRes.lng);
  let latFinal = ensuredGeo.lat;
  let lngFinal = ensuredGeo.lng;
  if (ensuredGeo.coerced) {
    try {
      console.error(
        JSON.stringify({
          evt: "whatsapp_pedido_coords_ensure_from_geo",
          tenantId: Number(tenantId),
          rawLat: geoRes.lat,
          rawLng: geoRes.lng,
        })
      );
    } catch (_) {}
  }

  const provTMerge =
    (geoRes.provincia_persistencia != null && String(geoRes.provincia_persistencia).trim()) ||
    (provinciaIn != null && String(provinciaIn).trim()) ||
    null;
  let barrioDesdeSesionOInferido =
    barrio != null && String(barrio).trim() ? String(barrio).trim() : "";
  const rubroInfBarrio =
    rubroCliente === "municipio" ||
    rubroCliente === "cooperativa_electrica" ||
    rubroCliente === "cooperativa_agua";
  if (
    rubroInfBarrio &&
    !barrioDesdeSesionOInferido &&
    coordsValidasWgs84(latFinal, lngFinal) &&
    !esCoordenadaPlaceholderBuenosAiresPedidoWhatsapp(latFinal, lngFinal)
  ) {
    try {
      const rev = await reverseGeocodeArgentina(latFinal, lngFinal);
      if (rev?.barrio) barrioDesdeSesionOInferido = String(rev.barrio).trim();
    } catch (e) {
      try {
        console.warn("[pedido-whatsapp-bot] reverse barrio", e?.message || e);
      } catch (_) {}
    }
  }
  const cpFromGeo = geoRes.codigo_postal_persistencia;
  const cpMerge =
    cpFromGeo && String(cpFromGeo).replace(/\D/g, "").length >= 4 && String(cpFromGeo).replace(/\D/g, "").length <= 8
      ? String(cpFromGeo).replace(/\D/g, "")
      : codigoPostalIn && codigoPostalIn.length >= 4 && codigoPostalIn.length <= 8
        ? codigoPostalIn
        : null;

  let coordsWhatsappParaCatalogo = null;
  if (
    coordsValidasWgs84(latFinal, lngFinal) &&
    !esCoordenadaPlaceholderBuenosAiresPedidoWhatsapp(latFinal, lngFinal)
  ) {
    coordsWhatsappParaCatalogo = { lat: latFinal, lng: lngFinal };
  }

  const sinIdentidadPadron = !tieneIdentificadorSum;
  const inferirInfraPorProximidad =
    rubroCliente === "cooperativa_electrica" &&
    !!modoAnonimoWhatsapp &&
    sinIdentidadPadron &&
    (!distribuidorVal || !trafoVal) &&
    coordsValidasWgs84(latFinal, lngFinal) &&
    !esCoordenadaPlaceholderBuenosAiresPedidoWhatsapp(latFinal, lngFinal);

  if (inferirInfraPorProximidad) {
    try {
      const prox = await lookupDistribuidorTrafoPorProximidadSocio({
        tenantId: Number(tenantId),
        lat: latFinal,
        lng: lngFinal,
      });
      if (!distribuidorVal && prox.distribuidor) distribuidorVal = prox.distribuidor;
      if (!trafoVal && prox.trafo) trafoVal = prox.trafo;
      if ((prox.distribuidor || prox.trafo) && prox.distanceM != null) {
        const distL = prox.distribuidor ? `Dist. ${prox.distribuidor}` : "";
        const trafL = prox.trafo ? `Trafo ${prox.trafo}` : "";
        const sep = distL && trafL ? " · " : "";
        de =
          `${de}\n\n_(Infra inferida por socio más cercano (~${prox.distanceM} m)${distL || trafL ? `: ${distL}${sep}${trafL}` : ""})_`;
      }
    } catch (e) {
      console.warn("[pedido-whatsapp-bot] infra proximidad socio", e?.message || e);
    }
  }

  if (rubroCliente === "cooperativa_electrica" && (distribuidorVal || trafoVal)) {
    const cnt = await contarPedidosAbiertosMismaZona({
      tenantId: Number(tenantId),
      distribuidor: distribuidorVal,
      trafo: trafoVal,
    });
    if (cnt >= 4) {
      throw new Error(OUTAGE_SECTOR_MULTI_RECLAMO);
    }
  }

  const cols = [
    "numero_pedido",
    "distribuidor",
    "cliente",
    "tipo_trabajo",
    "descripcion",
    "prioridad",
    "estado",
    "avance",
    "lat",
    "lng",
    "fecha_creacion",
    "telefono_contacto",
    "cliente_nombre",
  ];
  const vals = [
    numeroPedido,
    distribuidorVal,
    null,
    tt,
    de,
    prioridadOverride || prioridadPredeterminadaPorTipoTrabajo(tt),
    "Pendiente",
    0,
    latFinal,
    lngFinal,
    new Date(),
    telefonoContacto || null,
    clienteNombre,
  ];

  if (pCols.has("usuario_id")) {
    cols.push("usuario_id");
    vals.push(usuarioId);
  }
  if (pCols.has("usuario_creador_id")) {
    cols.push("usuario_creador_id");
    vals.push(usuarioId);
  }

  if (pCols.has("trafo")) {
    cols.push("trafo");
    vals.push(trafoVal);
  }

  if (pCols.has("nis") && nisT) {
    cols.push("nis");
    vals.push(nisT);
  }
  if (pCols.has("medidor") && medT) {
    cols.push("medidor");
    vals.push(medT);
  }
  if (pCols.has("nis_medidor") && nmT) {
    cols.push("nis_medidor");
    vals.push(nmT);
  }

  if (pCols.has("cliente_direccion") && dirT) {
    cols.push("cliente_direccion");
    vals.push(dirT);
  }

  if (pCols.has("cliente_calle") && calleT) {
    cols.push("cliente_calle");
    vals.push(calleT);
  }
  if (pCols.has("cliente_numero_puerta") && numT) {
    cols.push("cliente_numero_puerta");
    vals.push(numT);
  }
  if (pCols.has("cliente_localidad") && locT) {
    cols.push("cliente_localidad");
    vals.push(locT);
  }

  const provT = provTMerge;
  const cpOk = cpMerge;
  if (pCols.has("provincia") && provT) {
    cols.push("provincia");
    vals.push(provT);
  }
  if (pCols.has("codigo_postal") && cpOk) {
    cols.push("codigo_postal");
    vals.push(cpOk);
  }

  const stc =
    suministroTipoConexion != null && String(suministroTipoConexion).trim()
      ? String(suministroTipoConexion).trim()
      : null;
  const sfa =
    suministroFases != null && String(suministroFases).trim()
      ? String(suministroFases).trim()
      : null;
  if (pCols.has("suministro_tipo_conexion") && stc) {
    cols.push("suministro_tipo_conexion");
    vals.push(stc);
  }
  if (pCols.has("suministro_fases") && sfa) {
    cols.push("suministro_fases");
    vals.push(sfa);
  }

  const barrioT =
    (rubroCliente === "municipio" ||
      rubroCliente === "cooperativa_electrica" ||
      rubroCliente === "cooperativa_agua") &&
    barrioDesdeSesionOInferido
      ? String(barrioDesdeSesionOInferido).slice(0, 200)
      : null;
  if (pCols.has("barrio") && barrioT) {
    cols.push("barrio");
    vals.push(barrioT);
  }

  const preLog = ensureWhatsappPedidoCoordsForDb(latFinal, lngFinal);
  latFinal = preLog.lat;
  lngFinal = preLog.lng;
  if (preLog.coerced && telemetria?.recordPaso) {
    try {
      await telemetria.recordPaso({
        slug: "coords_ensure_pre_geocode_log",
        ok: true,
        detail: "solo_variables_vals_se_actualizan_en_apply_final",
      });
    } catch (_) {}
  }

  if (pCols.has("geocoding_audit") && geoRes.geocoding_audit) {
    cols.push("geocoding_audit");
    vals.push(JSON.stringify(geoRes.geocoding_audit));
  }
  if (pCols.has("geocode_log_whatsapp")) {
    cols.push("geocode_log_whatsapp");
    vals.push(
      JSON.stringify({
        at: new Date().toISOString(),
        pipeline: "pre_insert",
        success: true,
        pin_ok: parLatLngPasaCheckWhatsappDb(latFinal, lngFinal),
        fuente: geoRes.fuente_final || geoRes.fuente || null,
        fuente_final: geoRes.fuente_final || geoRes.fuente || null,
        mensaje: null,
        lat: latFinal,
        lng: lngFinal,
        log: (geoRes.log || []).slice(0, 500),
        pasos: (geoRes.pasos || []).slice(0, 400),
        errores: geoRes.errores || [],
        geocoding_audit: geoRes.geocoding_audit || null,
      })
    );
  }

  if (hasTenant) {
    cols.push("tenant_id");
    vals.push(Number(tenantId));
  }
  if (pCols.has("business_type") && resolvedBusinessType) {
    cols.push("business_type");
    vals.push(resolvedBusinessType);
  }
  if (hasOrigen) {
    cols.push("origen_reclamo");
    vals.push("whatsapp");
  }

  const fotoWa =
    fotoUrlOpcionalWhatsapp != null && String(fotoUrlOpcionalWhatsapp).trim()
      ? String(fotoUrlOpcionalWhatsapp).trim()
      : null;
  if (pCols.has("foto_urls") && fotoWa) {
    cols.push("foto_urls");
    vals.push(fotoWa);
  }

  if (cols.length !== vals.length) {
    throw new Error(`pedido_wa_cols_vals_mismatch cols=${cols.length} vals=${vals.length}`);
  }

  const latColIdxPre = cols.indexOf("lat");
  const lngColIdxPre = cols.indexOf("lng");
  if (latColIdxPre < 0 || lngColIdxPre < 0) {
    throw new Error("pedido_wa_insert_sin_columnas_lat_lng");
  }

  // `pedidos`: CHECK solo sobre columnas `lat`/`lng` (migración pedidos_whatsapp_coords_wgs84_check); no hay `latitud`/`longitud` en este INSERT.
  const finalized = finalizePedidoWaInsertCoordinates(cols, vals, latFinal, lngFinal);
  latFinal = finalized.latFinal;
  lngFinal = finalized.lngFinal;
  const latIdx = finalized.latIdx;
  const lngIdx = finalized.lngIdx;

  const latParsed = Number(vals[latColIdxPre]);
  const lngParsed = Number(vals[lngColIdxPre]);
  if (!Number.isFinite(latParsed) || !Number.isFinite(lngParsed)) {
    throw new Error(`pedido_wa_insert_coords_invalidas lat=${latParsed} lng=${lngParsed}`);
  }
  if (!parLatLngPasaCheckWhatsappDb(latParsed, lngParsed)) {
    console.warn(
      JSON.stringify({
        evt: "pedido_wa_pre_insert_check_warn",
        lat: latParsed,
        lng: lngParsed,
        note: "finalizePedidoWaInsertCoordinates debería haber aplicado fallback AR",
      })
    );
  }

  const ph = cols.map((_, i) => `$${i + 1}`).join(", ");
  const debugWaCoords =
    process.env.DEBUG_WA_COORDS === "1" ||
    process.env.DEBUG_WA_PEDIDO_INSERT === "1" ||
    process.env.DEBUG_WA_PEDIDO_INSERT === "true";
  if (debugWaCoords) {
    const li = cols.indexOf("lat");
    const gi = cols.indexOf("lng");
    try {
      console.log(
        JSON.stringify({
          evt: "pedido_wa_pre_insert",
          colsLen: cols.length,
          latIndex: li,
          lngIndex: gi,
          latValue: li >= 0 ? vals[li] : null,
          lngValue: gi >= 0 ? vals[gi] : null,
          checkPasses: li >= 0 && gi >= 0 ? parLatLngPasaCheckWhatsappDb(Number(vals[li]), Number(vals[gi])) : false,
        })
      );
    } catch (_) {}
  }

  const waInsertVerbose =
    process.env.WA_INSERT_DEBUG === "1" ||
    process.env.WA_INSERT_DEBUG === "true" ||
    process.env.DEBUG_WA_COORDS === "1";
  if (waInsertVerbose) {
    const latI = cols.indexOf("lat");
    const lngI = cols.indexOf("lng");
    const latitudI = cols.indexOf("latitud");
    const longitudI = cols.indexOf("longitud");
    try {
      console.log("=== [WA_INSERT_DEBUG] ===");
      console.log("cols:", JSON.stringify(cols));
      console.log("vals:", JSON.stringify(vals));
      console.log("lat index:", latI, "value:", latI !== -1 ? vals[latI] : "NO_ENCONTRADO");
      console.log("lng index:", lngI, "value:", lngI !== -1 ? vals[lngI] : "NO_ENCONTRADO");
      console.log("latitud index:", latitudI, "value:", latitudI !== -1 ? vals[latitudI] : "NO_ENCONTRADO");
      console.log("longitud index:", longitudI, "value:", longitudI !== -1 ? vals[longitudI] : "NO_ENCONTRADO");
      console.log("========================");
    } catch (e) {
      console.warn("[WA_INSERT_DEBUG] log_error", String(e?.message || e));
    }
  }

  let insert;
  try {
    insert = await query(`INSERT INTO pedidos (${cols.join(", ")}) VALUES (${ph}) RETURNING *`, vals);
  } catch (insertErr) {
    try {
      const baseLog = {
        evt: "pedido_wa_insert_error",
        tenantId: Number(tenantId),
        origen_reclamo: hasOrigen ? "whatsapp" : "(sin columna)",
        lat: latFinal,
        lng: lngFinal,
        latType: typeof latFinal,
        lngType: typeof lngFinal,
        latFinite: Number.isFinite(Number(latFinal)),
        lngFinite: Number.isFinite(Number(lngFinal)),
        latIdx,
        lngIdx,
        valsAtLat: latIdx >= 0 ? vals[latIdx] : null,
        valsAtLng: lngIdx >= 0 ? vals[lngIdx] : null,
        valsAtLatType: latIdx >= 0 ? typeof vals[latIdx] : null,
        valsAtLngType: lngIdx >= 0 ? typeof vals[lngIdx] : null,
        checkPasa: parLatLngPasaCheckWhatsappDb(latFinal, lngFinal),
        colsLen: cols.length,
        colNames: cols.slice(),
        code: insertErr?.code,
        message: String(insertErr?.message || insertErr).slice(0, 800),
        pgDetail: insertErr?.detail != null ? String(insertErr.detail).slice(0, 400) : null,
        constraint: insertErr?.constraint ?? null,
      };
      console.error(JSON.stringify(baseLog));
      if (process.env.DEBUG_WA_PEDIDO_INSERT === "1" || process.env.DEBUG_WA_PEDIDO_INSERT === "true") {
        const undefIdx = [];
        for (let i = 0; i < vals.length; i++) if (vals[i] === undefined) undefIdx.push(i);
        console.error(
          JSON.stringify({
            evt: "pedido_wa_insert_error_debug",
            tenantId: Number(tenantId),
            colNames: cols.slice(),
            latIdx,
            lngIdx,
            valsAtLat: latIdx >= 0 ? vals[latIdx] : null,
            valsAtLng: lngIdx >= 0 ? vals[lngIdx] : null,
            undefIndices: undefIdx,
            valsLen: vals.length,
            constraint: insertErr?.constraint,
            detail: insertErr?.detail != null ? String(insertErr.detail).slice(0, 500) : null,
          })
        );
      }
    } catch (_) {}
    throw insertErr;
  }
  const pedidoRow = insert.rows[0];
  if (
    pedidoRow &&
    (process.env.WA_INSERT_DEBUG === "1" ||
      process.env.WA_INSERT_DEBUG === "true" ||
      process.env.DEBUG_WA_COORDS === "1")
  ) {
    try {
      console.log(
        "[WA_INSERT_DEBUG] INSERT OK id=",
        pedidoRow.id,
        "lat=",
        pedidoRow.lat,
        "lng=",
        pedidoRow.lng,
        "numero=",
        pedidoRow.numero_pedido
      );
    } catch (_) {}
  }
  if (correlationId) {
    await geocodWaOperacionFinishOk(correlationId, {
      pedidoId: pedidoRow.id,
      numeroPedido: pedidoRow.numero_pedido,
      fuente: geoRes.fuente_final || geoRes.fuente,
    });
  }
  setImmediate(() => {
    (async () => {
      const tid = Number(tenantId);
      await notificarAdminsNuevoPedidoWhatsappSafe(tid, pedidoRow).catch(() => {});
      await upsertTelefonoSociosCatalogoDesdePedidoWa({
        pedido: pedidoRow,
        tenantId: tid,
        barrioCatalogo: barrioT,
      }).catch((e) => console.warn("[pedido-whatsapp-bot] socios_catalogo tel WA", e?.message || e));

      const enriquecerCoords = (la, lo) =>
        enriquecerSociosCatalogoCoordsDesdePedidoWhatsapp({
          pedido: pedidoRow,
          tenantId: tid,
          lat: la,
          lng: lo,
        }).catch((e) => console.warn("[pedido-whatsapp-bot] socios_catalogo WA", e?.message || e));

      if (coordsWhatsappParaCatalogo) {
        await enriquecerCoords(coordsWhatsappParaCatalogo.lat, coordsWhatsappParaCatalogo.lng);
      } else {
        try {
          const porDomicilio = await intentarGeocodificarDomicilioParaEnriquecerSociosCatalogoWa(pedidoRow, tid);
          if (
            porDomicilio &&
            coordsValidasWgs84(porDomicilio.lat, porDomicilio.lng) &&
            !esCoordenadaPlaceholderBuenosAiresPedidoWhatsapp(porDomicilio.lat, porDomicilio.lng)
          ) {
            await enriquecerCoords(porDomicilio.lat, porDomicilio.lng);
          }
        } catch (e) {
          console.warn("[pedido-whatsapp-bot] socios_catalogo geo_domicilio_WA", e?.message || e);
        }
      }
    })();
  });
  return pedidoRow;
}

/**
 * Inserta filas en notificaciones_movil para admins del tenant (app móvil / panel que las lea).
 * El front web en GitHub Pages suele refrescar pedidos vía polling; este hook acelera avisos en clientes que consuman la tabla.
 */
async function notificarAdminsNuevoPedidoWhatsappSafe(tenantId, pedido) {
  if (!pedido?.id) return;
  try {
    const t = await query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'notificaciones_movil' LIMIT 1`
    );
    if (!t.rows.length) return;

    const colSet = await columnasUsuarios();
    const hasTenant = colSet.has("tenant_id");
    const hasCliente = colSet.has("cliente_id");
    const col = hasTenant ? "tenant_id" : hasCliente ? "cliente_id" : null;
    if (!col) return;

    let admins = await query(
      `SELECT id FROM usuarios
       WHERE ${col} = $1 AND activo = TRUE
         AND (
           LOWER(COALESCE(rol::text, '')) = 'admin'
           OR LOWER(COALESCE(rol::text, '')) = 'administrador'
         )`,
      [tenantId]
    );
    let recipients = admins.rows || [];
    if (!recipients.length) {
      const anyU = await query(
        `SELECT id FROM usuarios WHERE ${col} = $1 AND activo = TRUE ORDER BY id ASC`,
        [tenantId]
      );
      recipients = anyU.rows || [];
    }
    if (!recipients.length) {
      console.warn("[pedido-whatsapp-bot] notificaciones_movil: sin usuarios activos para tenant", tenantId);
      return;
    }
    const titulo = "Nuevo reclamo (WhatsApp)";
    const cuerpo = `Se registró el reclamo *${pedido.numero_pedido}* desde WhatsApp.`;
    for (const a of recipients) {
      await query(
        `INSERT INTO notificaciones_movil (usuario_id, pedido_id, titulo, cuerpo, leida)
         VALUES ($1, $2, $3, $4, FALSE)`,
        [a.id, pedido.id, titulo, cuerpo]
      );
    }
    console.log("[pedido-whatsapp-bot] notificaciones_movil", {
      tenantId,
      pedidoId: pedido.id,
      numero: pedido.numero_pedido,
      destinatarios: recipients.length,
    });
  } catch (e) {
    console.error("[pedido-whatsapp-bot] notificar admins", e?.message || e);
  }
}
