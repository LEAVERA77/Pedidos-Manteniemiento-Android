import express from "express";
import cors from "cors";
import compression from "compression";

import { query } from "./db/neon.js";
import { requestContextMiddleware, logApiError } from "./middleware/requestContext.js";
import authRoutes from "./routes/auth.js";
import pedidosRoutes from "./routes/pedidos.js";
import pedidosResumenSeguroRoutes from "./routes/pedidosResumenSeguro.js";
import pedidosAsignacionSeguraRoutes from "./routes/pedidosAsignacionSegura.js";
import direccionesRoutes from "./routes/direcciones.js";
import usuariosRoutes from "./routes/usuarios.js";
import directorioNombresRoutes from "./routes/directorioNombres.js";
import estadoSesionRoutes from "./routes/estadoSesion.js";
import clientesRoutes from "./routes/clientes.js";
import clientesFinalesRoutes from "./routes/clientesFinales.js";
import distribuidoresRoutes from "./routes/distribuidores.js";
import estadisticasRoutes from "./routes/estadisticas.js";
import notificacionesRoutes from "./routes/notificaciones.js";
import whatsappRoutes from "./routes/whatsapp.js";
import baileysTenantAdminRoutes from "./routes/baileysTenantAdmin.js";
import whatsappBroadcastRoutes from "./routes/whatsappBroadcast.js";
import tenantSwitchRoutes from "./routes/tenantSwitch.js";
import setupTechnicianTenantsPublic from "./routes/setupTechnicianTenantsPublic.js";
import setupWizardRoutes from "./routes/setupWizard.js";
import whatsappHumanChatRoutes from "./routes/whatsappHumanChat.js";
import webhooksWhatsappRoutes from "./routes/webhooksWhatsapp.js";
import webhooksWhapiAliasRoutes from "./routes/webhooks/whapi.js";
import webhooksMetaRoutes from "./routes/webhooksMeta.js";
import configUbicacionRoutes from "./routes/configUbicacion.js";
import whatsappGeocodeRoutes from "./routes/whatsappGeocode.js";
import geocodeNominatimRoutes from "./routes/geocodeNominatim.js";
import callesNormalizadasRoutes from "./routes/callesNormalizadas.js";
import adminRoutes from "./routes/admin.js";
import redElectricaInfraRoutes from "./routes/redElectricaInfra.js";
import subestacionesCatalogoRoutes from "./routes/subestacionesCatalogo.js";
import sociosCatalogoAdminRoutes from "./routes/sociosCatalogoAdmin.js";
import geocodWaOperacionesRoutes from "./routes/geocodWaOperaciones.js";
import infraAfectadosRoutes from "./routes/infraAfectados.js";
import incidenciasRoutes from "./routes/incidencias.js";
import eventoCorteMasivoRoutes from "./routes/eventoCorteMasivo.js";
import tenantOperativaSettingsRoutes from "./routes/tenantOperativaSettings.js";
import debugRoutes from "./routes/debug.js";
import iaRoutes from "./routes/ia.js";
import {
  callLlmChatCompletions,
  hasLlmConfigured,
  resolveLlmProviders,
} from "./services/llmClient.js";
import sociosExportRoutes from "./routes/sociosExport.js";
import padronPedidoRoutes from "./routes/padronPedido.js";
import sqlRoutes from "./routes/sql.js";
import {
  authLoginLimiter,
  authResetRequestLimiter,
  authVerifyPasswordLimiter,
  generalApiLimiter,
  geocodeRouteLimiter,
  sqlGatewayLimiter,
} from "./middleware/rateLimits.js";

export function createHttpApp() {
  const app = express();
  app.set("trust proxy", Number(process.env.TRUST_PROXY_COUNT) || 1);

  app.use(requestContextMiddleware);

  const allowedOrigins = new Set(
    String(
      process.env.CORS_ALLOWED_ORIGINS ||
        "https://leavera77.github.io,http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173,http://127.0.0.1:3000"
    )
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const corsOptionsDelegate = (req, callback) => {
    const origin = req.header("Origin");
    const corsOptions = {
      origin: false,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Requested-With",
        "X-Hub-Signature-256",
        "X-Request-Id",
        "X-GestorNova-Technician-Key",
        "If-None-Match",
      ],
      exposedHeaders: ["X-Neon-Cache", "ETag"],
      optionsSuccessStatus: 204,
      maxAge: 86400,
    };

    if (!origin) {
      corsOptions.origin = true;
      return callback(null, corsOptions);
    }

    if (allowedOrigins.has(origin)) {
      corsOptions.origin = true;
      return callback(null, corsOptions);
    }

    const host = req.get("host");
    if (host && (origin === `https://${host}` || origin === `http://${host}`)) {
      corsOptions.origin = true;
      return callback(null, corsOptions);
    }

    return callback(null, corsOptions);
  };

  app.use(cors(corsOptionsDelegate));
  app.options("*", cors(corsOptionsDelegate));
  app.use(
    compression({
      threshold: 1024,
      level: 6,
    })
  );

  app.use((req, res, next) => {
    if (!req.path.startsWith("/api")) return next();
    return generalApiLimiter(req, res, next);
  });

  app.use("/api/webhooks/whatsapp/meta", webhooksMetaRoutes);
  app.use(express.json({ limit: "25mb" }));
  app.use(express.urlencoded({ extended: true, limit: "25mb" }));

  app.get("/", (_req, res) => {
    res.json({ ok: true, service: "pedidosmg-api", status: "live" });
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "pedidosmg-api", db: "not-checked" });
  });

  let lastHealthDbOkAt = 0;
  app.get("/health/db", async (req, res) => {
    const ttlMs =
      process.env.NODE_ENV === "test"
        ? 0
        : Math.max(0, Number(process.env.HEALTH_DB_CACHE_MS ?? 60000) || 0);
    const forceFresh =
      String(req.query?.fresh || "").trim() === "1" ||
      String(req.query?.fresh || "").trim().toLowerCase() === "true";

    if (!forceFresh && ttlMs > 0 && lastHealthDbOkAt > 0 && Date.now() - lastHealthDbOkAt < ttlMs) {
      return res.json({ ok: true, service: "pedidosmg-api", db: "ok", cached: true });
    }
    try {
      await query("SELECT 1");
      lastHealthDbOkAt = Date.now();
      res.json({ ok: true, service: "pedidosmg-api", db: "ok" });
    } catch (error) {
      lastHealthDbOkAt = 0;
      res.status(500).json({ ok: false, service: "pedidosmg-api", db: "error", error: error.message });
    }
  });

  /** Comparar con `git log` del repo: Render inyecta `RENDER_GIT_COMMIT` si el build viene de Git. */
  app.get("/api/health/deploy", (_req, res) => {
    res.json({
      service: "pedidosmg-api",
      gitCommit: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || process.env.SOURCE_VERSION || null,
      node: process.version,
    });
  });

  let lastIaProbeCache = null;
  let lastIaProbeAt = 0;
  /** Salud de IA sin exponer claves ni datos de clientes; probe real cacheado 60s para cuidar cuota gratuita. */
  app.get("/api/health/ia", async (req, res) => {
    const providers = resolveLlmProviders();
    const primary = providers[0] || null;
    if (String(req.query?.probar || "") !== "1") {
      return res.json({
        ok: hasLlmConfigured(),
        configurada: hasLlmConfigured(),
        proveedor: primary ? primary.label : null,
        modelo: primary ? primary.model : null,
      });
    }
    if (!primary) {
      return res.status(503).json({
        ok: false,
        configurada: false,
        proveedor: null,
        modelo: null,
        error: "sin_clave_ia",
      });
    }
    const now = Date.now();
    const cacheTtlMs = lastIaProbeCache?.ok ? 60_000 : 10_000;
    if (lastIaProbeCache && now - lastIaProbeAt < cacheTtlMs) {
      return res.status(lastIaProbeCache.ok ? 200 : 502).json({
        ...lastIaProbeCache,
        cached: true,
      });
    }
    const t0 = Date.now();
    const ping = await callLlmChatCompletions({
      tag: "health-ia",
      messages: [{ role: "user", content: "Respondé solo OK." }],
      temperature: 0,
      max_tokens: 16,
      signal: AbortSignal.timeout(8000),
    });
    const payload = {
      ok: ping.ok,
      configurada: true,
      proveedor: ping.provider || primary.label,
      modelo: ping.model || primary.model,
      latencia_ms: Date.now() - t0,
      status_upstream: ping.status || null,
      error: ping.ok ? null : ping.error || null,
    };
    lastIaProbeCache = payload;
    lastIaProbeAt = Date.now();
    return res.status(ping.ok ? 200 : 502).json(payload);
  });

  /** Rutas debug que pegan a Nominatim: mismo bucket que /api/geocode. */
  app.use("/api/debug/nominatim-test", geocodeRouteLimiter);
  app.use("/api/debug/nominatim-raw", geocodeRouteLimiter);

  /** Diagnóstico despliegue: GET /api/debug/version (commit + heurísticas WA INSERT). */
  app.use("/api/debug", debugRoutes);

  app.use("/api/geocode", geocodeRouteLimiter);
  app.use("/api/whatsapp/geocode", geocodeRouteLimiter);

  app.use("/api/auth/login", (req, res, next) => {
    if (req.method !== "POST") return next();
    return authLoginLimiter(req, res, next);
  });
  app.use("/api/auth/verify-password", (req, res, next) => {
    if (req.method !== "POST") return next();
    return authVerifyPasswordLimiter(req, res, next);
  });
  app.use("/api/auth/verify-login-otp", (req, res, next) => {
    if (req.method !== "POST") return next();
    return authLoginLimiter(req, res, next);
  });
  app.use("/api/auth/password-reset/request", (req, res, next) => {
    if (req.method !== "POST") return next();
    return authResetRequestLimiter(req, res, next);
  });
  app.use("/api/auth/password-reset/confirm", (req, res, next) => {
    if (req.method !== "POST") return next();
    return authLoginLimiter(req, res, next);
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/sql", sqlGatewayLimiter, sqlRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/admin", redElectricaInfraRoutes);
  app.use("/api/admin", subestacionesCatalogoRoutes);
  app.use("/api/admin", sociosCatalogoAdminRoutes);
  app.use("/api/admin/geocod-wa-operaciones", geocodWaOperacionesRoutes);
  app.use("/api/config", configUbicacionRoutes);
  app.use("/api/whatsapp", whatsappGeocodeRoutes);
  app.use("/api/whatsapp/broadcast", whatsappBroadcastRoutes);
  app.use("/api/tenant", tenantSwitchRoutes);
  app.use("/api/setup", setupTechnicianTenantsPublic);
  app.use("/api/setup", setupWizardRoutes);
  app.use("/api/geocode", geocodeNominatimRoutes);
  app.use("/api/calles-normalizadas", callesNormalizadasRoutes);
  app.use("/api/pedidos-resumen-seguro", pedidosResumenSeguroRoutes);
  app.use("/api/pedidos-asignacion-segura", pedidosAsignacionSeguraRoutes);
  app.use("/api/pedidos", pedidosRoutes);
  app.use("/api/incidencias", incidenciasRoutes);
  app.use("/api/evento-corte-masivo", eventoCorteMasivoRoutes);
  app.use("/api/direcciones", direccionesRoutes);
  app.use("/api/tenant-operativa", tenantOperativaSettingsRoutes);
  app.use("/api/infra-afectados", infraAfectadosRoutes);
  app.use("/api/directorio", directorioNombresRoutes);
  app.use("/api/sesion", estadoSesionRoutes);
  app.use("/api/usuarios", usuariosRoutes);
  app.use("/api/clientes", clientesRoutes);
  app.use("/api/clientes-finales", clientesFinalesRoutes);
  app.use("/api/distribuidores", distribuidoresRoutes);
  app.use("/api/estadisticas", estadisticasRoutes);
  app.use("/api/notificaciones", notificacionesRoutes);
  app.use("/api/whatsapp/baileys-v2", baileysTenantAdminRoutes);
  app.use("/api/whatsapp", whatsappRoutes);
  app.use("/api/whatsapp/human-chat", whatsappHumanChatRoutes);
  app.use("/api/webhooks/whatsapp", webhooksWhatsappRoutes);
  app.use("/api/webhooks/whapi", webhooksWhapiAliasRoutes);
  app.use("/api/ia", iaRoutes);
  app.use("/api/socios", sociosExportRoutes);
  app.use("/api/padron-pedido", padronPedidoRoutes);

  app.get("/api/app-version", async (_req, res) => {
    try {
      const r = await query(
        `SELECT version_code, version_name, apk_url, release_notes, force_update
         FROM app_version
         ORDER BY version_code DESC
         LIMIT 1`
      );
      if (!r.rows.length) return res.status(404).json({ error: "No hay versión configurada" });
      const row = r.rows[0];
      return res.json({
        versionCode: row.version_code,
        versionName: row.version_name || `v${row.version_code}`,
        apkUrl: row.apk_url || "",
        releaseNotes: row.release_notes || "",
        forceUpdate: !!row.force_update,
      });
    } catch (error) {
      return res.status(500).json({ error: "Error al consultar versión", detail: error.message });
    }
  });

  app.use((err, req, res, _next) => {
    logApiError(err, req);
    res.status(err.status || 500).json({
      error: err.publicMessage || "Error interno del servidor",
      detail: process.env.NODE_ENV === "production" ? undefined : err.message,
    });
  });

  return app;
}

// Last updated: 2026-04-11 02:15 - Endpoint admin para migración automática de socios_catalogo
