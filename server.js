/**
 * Servidor independiente de K-Nation Radio 24/7.
 * Expone:
 *  - GET  /dj                             -> Portal autenticado de cabina DJ (Fail-Closed)
 *  - GET  /api/public/replicaradio/audio  -> Stream HTTP continuo audio/mpeg (96 kbps CBR)
 *  - GET  /api/public/replicaradio/estado -> Estado público liviano y sanitizado (micro-cacheado para Lazy SSE)
 *  - GET  /api/public/replicaradio/stream -> SSE público en vivo (solo al reproducir o abrir chat, tope por IP)
 *  - POST /api/public/replicaradio/chat   -> Enviar mensaje al chat (sin links ni apodos reservados)
 *  - POST /api/discord/interactions       -> Slash commands de creadores (Ed25519 + anti-replay ±5 min)
 *  - GET  /health                         -> Healthcheck minimalista para Railway
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cfg = require("./lib/config");
const {
  ErrorValidacion,
  limpiarTituloKpop,
  decodificarHeaderSeguro,
  esBufferMp3Valido
} = require("./lib/util");
const radioDemo = require("./lib/radio-demo");
const radioAuth = require("./lib/radio-auth");

const MAX_ARCHIVOS_BIBLIOTECA = Math.max(20, Number(process.env.RADIO_MAX_MP3_FILES) || 500);
const replicaDemoActiva = () => String(process.env.ENABLE_REPLICA_DEMO || "").toLowerCase() === "true";

const listarBibliotecaLimpia = () => radioDemo.listarMp3Respaldo().map((x) => {
  const fmt = limpiarTituloKpop(x.nombre, "");
  return { nombre: x.nombre, titulo: fmt.completo, artista: fmt.artista, cancion: fmt.cancion };
});

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

const PUBLICO = path.join(__dirname, "public");
const jsonChico = express.json({ limit: "64kb" });
const esHttps = (req) => Boolean(req.secure || req.headers["x-forwarded-proto"] === "https");
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const cacheReplicaPaginas = new Map();
const CORS_ORIGENES = new Set([
  "https://www.knation.com.ar",
  "https://knation.com.ar"
]);

function esOrigenCorsPermitido(origin, hostActual) {
  if (!origin) return false;
  if (CORS_ORIGENES.has(origin) || origin === hostActual) return true;
  const extra = String(process.env.RADIO_PUBLIC_ORIGIN || "").trim();
  if (extra && origin === extra) return true;
  if (process.env.NODE_ENV !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return true;
  }
  return false;
}

function aplicarCors(req, res) {
  const origin = String(req.headers.origin || "").trim();
  const host = req.get("host");
  const hostActual = host ? `${esHttps(req) ? "https" : "http"}://${host}` : "";
  if (esOrigenCorsPermitido(origin, hostActual)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

app.use((req, res, next) => {
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  if (!req.path.startsWith("/og-bandas/")) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  next();
});

app.use("/og-bandas", express.static(path.join(PUBLICO, "og-bandas"), {
  maxAge: "7d",
  setHeaders(res) {
    res.setHeader("Cache-Control", "public, max-age=604800");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  }
}));

app.get("/health", (_req, res) => {
  res.json({ ok: true, servicio: "knation-radio" });
});

// ── Discord Interactions Endpoint (Slash Commands: /envivo, /terminar, /radio) ──
app.post(
  "/api/discord/interactions",
  express.raw({ type: "application/json", limit: "1mb" }),
  ah(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const sig = String(req.headers["x-signature-ed25519"] || "");
    const ts = String(req.headers["x-signature-timestamp"] || "");
    const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
    if (!radioDemo.discord.verificarFirmaDiscord(rawBuf, sig, ts)) {
      return res.status(401).send("invalid request signature");
    }
    let payload;
    try {
      payload = JSON.parse(rawBuf.toString("utf8"));
    } catch {
      return res.status(400).json({ error: "Payload JSON inválido." });
    }
    const respuesta = await radioDemo.discord.manejarInteraccionDiscord(payload, {
      iniciarLiveCreador: radioDemo.iniciarLiveCreador,
      detenerLive: radioDemo.detenerLive,
      obtenerEstado: radioDemo.estado
    });
    res.json(respuesta);
  })
);

// ── Portal dedicado para el DJ (/dj) ──
app.get(["/dj", "/dj/"], (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy",
    "default-src 'self'; img-src 'self' https://i.ytimg.com https://*.ytimg.com data: blob:; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; " +
    "script-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'");
  res.sendFile(path.join(PUBLICO, "dj", "index.html"));
});

app.get("/dj/dj.css", (_req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(PUBLICO, "dj", "dj.css"));
});

app.get("/dj/dj.js", (_req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(PUBLICO, "dj", "dj.js"));
});

// ── Sesión y Auth del Portal DJ (Fail-Closed + Rate Limit + CSRF + Revocación) ──
app.get("/api/dj/sesion", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const configurado = radioAuth.claveEstaConfigurada();
  res.json({
    ok: true,
    configurado,
    requiereClave: true,
    autenticado: configurado ? radioAuth.estaAutenticado(req) : false,
    errorConfig: configurado ? "" : radioAuth.motivoBloqueoConfig()
  });
});

app.post("/api/dj/login", radioAuth.exigirMismoOrigen, jsonChico, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!radioAuth.claveEstaConfigurada()) {
    return res.status(503).json({
      error: radioAuth.motivoBloqueoConfig(),
      requiereClave: true,
      bloqueadoPorConfig: true
    });
  }
  const ip = req.ip || req.socket?.remoteAddress || "anon";
  const rl = radioAuth.verificarRateLimitLogin(ip);
  if (!rl.permitido) {
    res.setHeader("Retry-After", String(rl.reintentarSeg));
    return res.status(429).json({
      error: "Demasiados intentos fallidos. Esperá unos minutos antes de volver a intentar.",
      reintentarSeg: rl.reintentarSeg
    });
  }
  const clave = String((req.body && req.body.clave) || "");
  if (!radioAuth.verificarClave(clave)) {
    radioAuth.registrarIntentoLogin(ip, false);
    return res.status(401).json({ error: "Clave incorrecta." });
  }
  radioAuth.registrarIntentoLogin(ip, true);
  res.setHeader("Set-Cookie", radioAuth.emitirCookie(esHttps(req)));
  res.json({ ok: true, autenticado: true });
});

app.post("/api/dj/logout", radioAuth.exigirMismoOrigen, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  radioAuth.revocarSesion(req);
  res.setHeader("Set-Cookie", radioAuth.cookieBorrada(esHttps(req)));
  res.json({ ok: true });
});

// ── API protegida del Portal DJ ──
app.get("/api/dj/stream", radioAuth.exigirDj, (req, res) => {
  radioDemo.conectarSseDj(req, res);
});

app.get("/api/dj/resumen", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: true,
    estado: radioDemo.estado(),
    audioConfig: radioDemo.obtenerConfigAudio(),
    moderacion: radioDemo.moderacion.estadoModeracion(),
    calendario: radioDemo.scheduler.listarBloques(),
    locuciones: radioDemo.scheduler.listarLocuciones(),
    creadores: radioDemo.discord.listarCreadores(),
    biblioteca: listarBibliotecaLimpia()
  });
});

app.get("/api/dj/audio-config", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, config: radioDemo.obtenerConfigAudio() });
});

app.put("/api/dj/audio-config", radioAuth.exigirDj, jsonChico, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const config = radioDemo.actualizarConfigAudio(req.body || {});
  res.json({ ok: true, config });
});

app.post("/api/dj/accion", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const alAire = await radioDemo.actualizarAlAire(req.body || {});
  res.json({ ok: true, alAire });
}));

app.post("/api/dj/chat", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.moderarChat(req.body || {});
  res.json(data);
}));

app.get("/api/dj/chat/config", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, ...radioDemo.moderacion.estadoModeracion() });
});

app.put("/api/dj/chat/config", radioAuth.exigirDj, jsonChico, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.moderacion.actualizarConfigChat(req.body || {});
  res.json({ ok: true, ...data });
});

// Reportes de audiencia y planilla musical (SADAIC)
app.get("/api/dj/reportes", radioAuth.exigirDj, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const periodo = String(req.query.periodo || "hoy");
  const desde = String(req.query.desde || "");
  const hasta = String(req.query.hasta || "");
  const filtro = String(req.query.q || "");
  const est = radioDemo.estado();
  const oyentesAhora = (est && est.alAire && est.alAire.motor && est.alAire.motor.oyentesAudio) || 0;
  const reporte = radioDemo.reportes.obtenerReporte({ periodo, desde, hasta, filtro, oyentesAhora });
  res.json({ ok: true, ...reporte });
});

app.get("/api/dj/reportes/csv", radioAuth.exigirDj, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const periodo = String(req.query.periodo || "hoy");
  const desde = String(req.query.desde || "");
  const hasta = String(req.query.hasta || "");
  const tipo = String(req.query.tipo || "cronologico");
  const { filename, csv } = radioDemo.reportes.generarCsv({ periodo, desde, hasta, tipo });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
});

// Calendario semanal
app.get("/api/dj/bloques", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, ...radioDemo.scheduler.listarBloques() });
});

app.post("/api/dj/bloques", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = await radioDemo.scheduler.guardarBloque(req.body || {}, null);
  res.json({ ok: true, ...data });
}));

app.put("/api/dj/bloques/:id", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = await radioDemo.scheduler.guardarBloque(req.body || {}, req.params.id);
  res.json({ ok: true, ...data });
}));

app.delete("/api/dj/bloques/:id", radioAuth.exigirDj, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.scheduler.borrarBloque(req.params.id);
  res.json({ ok: true, ...data });
}));

app.post("/api/dj/bloques/:id/refrescar", radioAuth.exigirDj, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = await radioDemo.scheduler.recargarBloquePorId(req.params.id);
  res.json({ ok: true, ...data });
}));

// Locuciones y separadores
app.get("/api/dj/locuciones", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, ...radioDemo.scheduler.listarLocuciones() });
});

app.post(
  "/api/dj/locuciones",
  radioAuth.exigirDj,
  express.raw({ type: "*/*", limit: "20mb" }),
  ah(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const nombre = decodificarHeaderSeguro(req.headers["x-nombre"], "");
    const tipo = String(req.headers["x-tipo"] || "general").trim();
    const filename = decodificarHeaderSeguro(req.headers["x-filename"], "locucion.mp3");
    const extension = path.extname(filename) || ".mp3";
    const data = await radioDemo.scheduler.subirLocucion({
      nombre: nombre || path.basename(filename, extension),
      tipo,
      buffer: req.body,
      extension
    });
    radioDemo.emitirEstadoAire();
    res.json({ ok: true, ...data });
  })
);

app.put("/api/dj/locuciones/:id", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.scheduler.actualizarLocucion(req.params.id, req.body || {});
  radioDemo.emitirEstadoAire();
  res.json({ ok: true, ...data });
}));

app.post("/api/dj/locuciones/:id/reordenar", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.scheduler.reordenarLocucion(req.params.id, req.body || {});
  res.json({ ok: true, ...data });
}));

app.delete("/api/dj/locuciones/:id", radioAuth.exigirDj, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.scheduler.borrarLocucion(req.params.id);
  radioDemo.emitirEstadoAire();
  res.json({ ok: true, ...data });
}));

app.get("/api/dj/locuciones/:id/audio", radioAuth.exigirDj, ah(async (req, res) => {
  const { ruta } = radioDemo.scheduler.rutaAudioLocucion(req.params.id);
  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(ruta);
}));

app.put("/api/dj/locuciones-config", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.scheduler.actualizarConfigLocucion(req.body || {});
  radioDemo.emitirEstadoAire();
  res.json({ ok: true, ...data });
}));

app.post("/api/dj/locuciones/cancelar-cola", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.cancelarLocucionManual();
  res.json({ ok: true, ...data });
});

app.post("/api/dj/locuciones/reiniciar-contador", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.scheduler.reiniciarContadorLocucion();
  res.json({ ok: true, ...data });
});

app.post("/api/dj/locuciones/:id/disparar", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const ahora = Boolean(req.body && req.body.ahora);
  const alAire = radioDemo.dispararLocucion(req.params.id, { ahora });
  res.json({ ok: true, alAire, locuciones: radioDemo.scheduler.listarLocuciones() });
}));

// Creadores + Lives + Bot Discord
app.get("/api/dj/creadores", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, ...radioDemo.discord.listarCreadores() });
});

app.post("/api/dj/creadores", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.discord.guardarCreador(req.body || {}, null);
  res.json({ ok: true, ...data });
}));

app.put("/api/dj/creadores/:id", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.discord.guardarCreador(req.body || {}, req.params.id);
  // Si ese creador está al aire, el cambio se aplica ya: se reconecta con los datos nuevos.
  let alAire = null;
  const live = radioDemo.liveDeCreador(req.params.id);
  if (live) {
    const creador = radioDemo.discord.buscarCreadorPorId(req.params.id);
    if (creador && creador.activo) {
      try {
        const url = radioDemo.discord.urlStreamDeCreador(creador, live.plataforma);
        alAire = radioDemo.iniciarLiveCreador({ creador, plataforma: live.plataforma, url, silencioso: true });
      } catch { alAire = radioDemo.detenerLive("dj"); }
    } else {
      alAire = radioDemo.detenerLive("dj");
    }
  }
  res.json({ ok: true, ...data, alAire });
}));

app.delete("/api/dj/creadores/:id", radioAuth.exigirDj, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  let alAire = null;
  if (radioDemo.liveDeCreador(req.params.id)) {
    alAire = radioDemo.detenerLive("dj");
  }
  const data = radioDemo.discord.borrarCreador(req.params.id);
  res.json({ ok: true, ...data, alAire });
}));

app.post("/api/dj/creadores/:id/live", radioAuth.exigirDj, jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const creador = radioDemo.discord.buscarCreadorPorId(req.params.id);
  if (!creador) return res.status(404).json({ error: "Ese creador no existe." });
  const plataforma = String((req.body && req.body.plataforma) || "").toLowerCase();
  const tituloExtra = String((req.body && req.body.titulo) || "").trim().slice(0, 60);
  const url = radioDemo.discord.urlStreamDeCreador(creador, plataforma);
  const alAire = radioDemo.iniciarLiveCreador({ creador, plataforma, url, tituloExtra });
  res.json({ ok: true, alAire });
}));

app.post("/api/dj/live/control", radioAuth.exigirDj, jsonChico, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const b = req.body || {};
  const cambios = {};
  if (b.volumen !== undefined) cambios.volumen = b.volumen;
  if (b.silenciado !== undefined) cambios.silenciado = b.silenciado;
  const alAire = radioDemo.controlarLive(cambios);
  res.json({ ok: true, alAire });
});

app.post("/api/dj/live/detener", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const alAire = radioDemo.detenerLive("dj");
  res.json({ ok: true, alAire });
});

app.post("/api/dj/discord/registrar", radioAuth.exigirDj, ah(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = await radioDemo.discord.registrarComandosDiscord();
  res.json(data);
}));

app.put("/api/dj/discord/config", radioAuth.exigirDj, jsonChico, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const data = radioDemo.discord.guardarDiscordAdminIds((req.body && req.body.discordAdminIds) || []);
  res.json({ ok: true, ...data });
});

function guardarMp3ValidadoEnBiblioteca(rawHeaderFilename, buffer) {
  const nombreRaw = decodificarHeaderSeguro(rawHeaderFilename, "");
  const nombreLimpio = path.basename(nombreRaw)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 140);
  if (!nombreLimpio || nombreLimpio.toLowerCase() === ".mp3" || !nombreLimpio.toLowerCase().endsWith(".mp3")) {
    throw new ErrorValidacion("Subí un archivo .mp3 con nombre válido.", 400);
  }
  if (!Buffer.isBuffer(buffer) || buffer.length < 4096) {
    throw new ErrorValidacion("Archivo MP3 vacío o demasiado chico.", 400);
  }
  if (!esBufferMp3Valido(buffer)) {
    throw new ErrorValidacion("El archivo subido no contiene audio MP3 (MPEG Layer III) válido.", 400);
  }
  const dirDestino = path.join(cfg.DATA_DIR, "radio-fallback");
  fs.mkdirSync(dirDestino, { recursive: true });
  const destino = path.join(dirDestino, nombreLimpio);
  if (!fs.existsSync(destino)) {
    const existentes = fs.readdirSync(dirDestino).filter((f) => f.toLowerCase().endsWith(".mp3"));
    if (existentes.length >= MAX_ARCHIVOS_BIBLIOTECA) {
      throw new ErrorValidacion(`Se alcanzó el límite máximo de ${MAX_ARCHIVOS_BIBLIOTECA} archivos MP3 en la biblioteca.`, 400);
    }
  }
  fs.writeFileSync(destino, buffer);
  return nombreLimpio;
}

// Biblioteca MP3 local (colchón aleatorio)
app.get("/api/dj/biblioteca", radioAuth.exigirDj, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, archivos: listarBibliotecaLimpia() });
});

app.post(
  "/api/dj/biblioteca/subir",
  radioAuth.exigirDj,
  express.raw({ type: "*/*", limit: "25mb" }),
  ah(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const nombreLimpio = guardarMp3ValidadoEnBiblioteca(req.headers["x-filename"], req.body);
    res.json({
      ok: true,
      archivo: nombreLimpio,
      bytes: req.body.length,
      archivos: listarBibliotecaLimpia()
    });
  })
);

// ── Carga protegida de MP3 de respaldo hacia el Volume /data/radio-fallback/ ──
app.post(
  "/api/admin/upload-mp3",
  express.raw({ type: "*/*", limit: "25mb" }),
  ah(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const tokenEsperado = String(process.env.RADIO_UPLOAD_TOKEN || "").trim();
    if (!tokenEsperado || tokenEsperado.length < 16) {
      return res.status(503).json({ error: "Carga remota de MP3 deshabilitada." });
    }
    const authHdr = String(req.headers.authorization || "");
    const tokenRecibido = authHdr.startsWith("Bearer ") ? authHdr.slice(7).trim() : "";
    const a = Buffer.from(tokenEsperado);
    const b = Buffer.from(tokenRecibido);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: "No autorizado." });
    }
    const nombreLimpio = guardarMp3ValidadoEnBiblioteca(req.headers["x-filename"], req.body);
    res.json({ ok: true, archivo: nombreLimpio, bytes: req.body.length });
  })
);

// ── Endpoints públicos para el widget embebido en www.knation.com.ar ──
app.options("/api/public/replicaradio/*", (req, res) => {
  aplicarCors(req, res);
  res.status(204).end();
});

app.get("/replicaradio/radio-replica.js", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=60");
  res.sendFile(path.join(PUBLICO, "replicaradio", "radio-replica.js"));
});

app.get("/replicaradio/logo-knation-radio.webp", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.sendFile(path.join(PUBLICO, "replicaradio", "logo-knation-radio.webp"));
});

app.get("/api/public/replicaradio/audio", (req, res) => {
  aplicarCors(req, res);
  radioDemo.conectarAudio(req, res);
});

app.get("/api/public/replicaradio/bienvenida", (req, res) => {
  aplicarCors(req, res);
  res.setHeader("Cache-Control", "no-store");
  const bienv = radioDemo.scheduler.obtenerAudioBienvenida();
  if (!bienv || !bienv.ruta) {
    return res.status(404).end();
  }
  res.setHeader("Content-Type", "audio/mpeg");
  res.sendFile(bienv.ruta);
});

app.get("/api/public/replicaradio/estado", (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3");
  aplicarCors(req, res);
  res.json({ ok: true, ...radioDemo.estadoPublico() });
});

app.get("/api/public/replicaradio/stream", (req, res) => {
  aplicarCors(req, res);
  radioDemo.conectarSse(req, res);
});

app.post("/api/public/replicaradio/chat", jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  aplicarCors(req, res);
  const ip = req.ip || req.socket?.remoteAddress || "anon";
  const msg = radioDemo.agregarMensaje(req.body || {}, ip);
  res.json({ ok: true, msg });
}));

// ── Modo réplica de prueba (APAGADO por defecto en producción: ENABLE_REPLICA_DEMO=false) ──
app.get("/api/public/replicaradio/pagina", ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!replicaDemoActiva()) {
    return res.status(404).json({ error: "Modo réplica deshabilitado." });
  }
  aplicarCors(req, res);
  const rutaRaw = String(req.query.ruta || "/").trim();
  if (!rutaRaw.startsWith("/") || rutaRaw.startsWith("//") || rutaRaw.includes("..")) {
    return res.status(400).json({ error: "Ruta inválida." });
  }
  const ruta = rutaRaw.slice(0, 180);
  const ahora = Date.now();
  const prev = cacheReplicaPaginas.get(ruta);
  let html = prev && ahora - prev.ts < 5 * 60_000 ? prev.html : "";
  if (!html) {
    const r = await fetch(`https://www.knation.com.ar${ruta}`, {
      headers: { "User-Agent": "KNationRadioReplica/2.0 (+https://www.knation.com.ar)" },
      signal: AbortSignal.timeout(9000)
    });
    if (!r.ok) return res.status(502).json({ error: "No se pudo cargar esa sección de knation.com.ar." });
    html = await r.text();
    if (cacheReplicaPaginas.size > 25) cacheReplicaPaginas.clear();
    cacheReplicaPaginas.set(ruta, { html, ts: ahora });
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(html);
}));

app.get(["/", "/replicaradio", "/replicaradio/"], ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!replicaDemoActiva()) {
    return res.redirect(302, "https://www.knation.com.ar/");
  }
  res.setHeader("Content-Security-Policy",
    "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; img-src * data: blob:; style-src * 'unsafe-inline'; " +
    "font-src * data:; script-src * 'unsafe-inline' 'unsafe-eval'; media-src * blob:; connect-src *; " +
    "base-uri https://www.knation.com.ar; frame-ancestors 'none'");
  const ahora = Date.now();
  const prev = cacheReplicaPaginas.get("/");
  let html = prev && ahora - prev.ts < 5 * 60_000 ? prev.html : "";
  if (!html) {
    const r = await fetch("https://www.knation.com.ar/", {
      headers: { "User-Agent": "KNationRadioReplica/2.0 (+https://www.knation.com.ar)" },
      signal: AbortSignal.timeout(9000)
    });
    if (!r.ok) return res.status(502).send("No se pudo obtener la portada de knation.com.ar en este momento.");
    html = await r.text();
    cacheReplicaPaginas.set("/", { html, ts: ahora });
  }
  const proto = esHttps(req) ? "https" : "http";
  const host = req.get("host");
  const origin = `${proto}://${host}`;
  const scriptUrl = `${origin}/replicaradio/radio-replica.js?v=19`;
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, '<head$1><base href="https://www.knation.com.ar/">');
  } else {
    html = '<base href="https://www.knation.com.ar/">' + html;
  }
  const inyeccion = `<script>window.__KN_RR_ORIGIN__=${JSON.stringify(origin)};</script><script src="${scriptUrl}" defer></script>`;
  if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, `${inyeccion}</body>`);
  else html += inyeccion;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(html);
}));

app.use((err, _req, res, _next) => {
  const status = Number(err && err.status) || 500;
  res.status(status).json({ error: (err && err.message) || "Error interno." });
});

if (require.main === module) {
  process.on("unhandledRejection", (reason) => {
    console.error("[Radio] Promesa rechazada no controlada:", reason && reason.stack ? reason.stack : reason);
  });
  if (!radioAuth.claveEstaConfigurada()) {
    console.warn(`[SEGURIDAD] ${radioAuth.motivoBloqueoConfig()}`);
  }
  app.listen(cfg.PORT, () => {
    console.log(`📻 K-Nation Radio 24/7 escuchando en puerto ${cfg.PORT} (DATA_DIR=${cfg.DATA_DIR})`);
  });
}

module.exports = app;
