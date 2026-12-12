/**
 * Servidor independiente de K-Nation Radio 24/7.
 * Expone:
 *  - GET  / y /replicaradio               -> Réplica de prueba de www.knation.com.ar con reproductor embebido
 *  - GET  /api/public/replicaradio/audio  -> Stream HTTP continuo audio/mpeg (128 kbps)
 *  - GET  /api/public/replicaradio/stream -> SSE en vivo (chat, pedidos, cola, nowPlaying, watchdog)
 *  - GET  /api/public/replicaradio/estado -> Estado actual JSON
 *  - POST /api/public/replicaradio/chat   -> Enviar mensaje al chat
 *  - POST /api/public/replicaradio/pedido -> Enviar pedido de canción
 *  - POST /api/public/replicaradio/dj     -> Acciones de Consola DJ (?dj=1)
 *  - GET  /api/public/replicaradio/pagina -> Proxy de solo lectura para prototipo PJAX
 *  - GET  /health                         -> Healthcheck para Railway
 */
require("dotenv").config();
const path = require("path");
const express = require("express");
const cfg = require("./lib/config");
const radioDemo = require("./lib/radio-demo");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

const PUBLICO = path.join(__dirname, "public");
const jsonChico = express.json({ limit: "16kb" });
const esHttps = (req) => Boolean(req.secure || req.headers["x-forwarded-proto"] === "https");
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const cacheReplicaPaginas = new Map();
const CORS_ORIGENES = new Set([
  "https://www.knation.com.ar",
  "https://knation.com.ar",
  "https://knation-gestor.up.railway.app"
]);

function aplicarCors(req, res) {
  const origin = req.headers.origin;
  const hostActual = `${esHttps(req) ? "https" : "http"}://${req.get("host")}`;
  if (
    origin &&
    (CORS_ORIGENES.has(origin) ||
      origin === hostActual ||
      /^https:\/\/[a-z0-9-]+\.up\.railway\.app$/i.test(origin) ||
      /^http:\/\/localhost(:\d+)?$/.test(origin))
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  next();
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, servicio: "knation-radio", ...radioDemo.estado().alAire.motor });
});

app.options("/api/public/replicaradio/*", (req, res) => {
  aplicarCors(req, res);
  res.status(204).end();
});

app.get("/replicaradio/radio-replica.js", (_req, res) => {
  res.setHeader("Cache-Control", "no-cache");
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

app.get("/api/public/replicaradio/estado", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  aplicarCors(req, res);
  res.json({ ok: true, ...radioDemo.estado() });
});

app.get("/api/public/replicaradio/stream", (req, res) => {
  aplicarCors(req, res);
  radioDemo.conectarSse(req, res);
});

app.post("/api/public/replicaradio/chat", jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  aplicarCors(req, res);
  const ip = req.ip || req.socket.remoteAddress || "anon";
  const msg = radioDemo.agregarMensaje(req.body || {}, ip);
  res.json({ ok: true, msg });
}));

app.post("/api/public/replicaradio/pedido", jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  aplicarCors(req, res);
  const ip = req.ip || req.socket.remoteAddress || "anon";
  const pedido = radioDemo.agregarPedido(req.body || {}, ip);
  res.json({ ok: true, pedido });
}));

app.post("/api/public/replicaradio/dj", jsonChico, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  aplicarCors(req, res);
  const alAire = await radioDemo.actualizarAlAire(req.body || {});
  res.json({ ok: true, alAire });
}));

app.get("/api/public/replicaradio/pagina", ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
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
  const scriptUrl = `${origin}/replicaradio/radio-replica.js?v=13`;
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

app.listen(cfg.PORT, () => {
  console.log(`📻 K-Nation Radio 24/7 escuchando en puerto ${cfg.PORT} (DATA_DIR=${cfg.DATA_DIR})`);
});
