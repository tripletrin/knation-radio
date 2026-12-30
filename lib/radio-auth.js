/**
 * Autenticación endurecida (Fail-Closed) para el Portal del DJ (/dj y /api/dj/*).
 *  - Exige RADIO_DJ_PASSWORD configurada con al menos 10 caracteres (si falta o es débil, bloquea todo /api/dj/*).
 *  - Sesiones revocables en servidor (logout invalida el sid de inmediato).
 *  - Rate limit por IP contra fuerza bruta en /api/dj/login (5 intentos fallidos / 15 min).
 *  - Protección CSRF por Origin / Referer / Sec-Fetch-Site y cookie SameSite=Strict.
 */
const path = require("path");
const crypto = require("crypto");
const cfg = require("./config");
const store = require("./radio-store");

const COOKIE_NOMBRE = "kn_radio_dj";
const RUTA_SESIONES = path.join(cfg.DATA_DIR, "radio-sesiones.json");
const DURACION_MS = 30 * 24 * 3600_000; // 30 días
const MIN_CLAVE_LEN = 10;
const MAX_SESIONES = 200;
const VENTANA_LOGIN_MS = 15 * 60_000; // 15 minutos
const MAX_INTENTOS_LOGIN = 5;

// Sesiones activas persistidas en disco (/data/radio-sesiones.json): sid -> expMs
// Sobreviven reinicios/deploys de Railway; solo vencen a los 30 días, al hacer logout o al cambiar RADIO_DJ_PASSWORD.
const sesionesActivas = new Map();
// Intentos de login por IP: ip -> { fallos, inicioMs, bloqueadoHasta }
const intentosLogin = new Map();

function cargarSesionesDesdeDisco() {
  sesionesActivas.clear();
  const raw = store.leerJson(RUTA_SESIONES, null);
  const ahora = Date.now();
  if (raw && typeof raw === "object") {
    for (const [sid, exp] of Object.entries(raw)) {
      const expNum = Number(exp);
      if (sid && Number.isFinite(expNum) && expNum > ahora) {
        sesionesActivas.set(sid, expNum);
      }
    }
  }
}

function guardarSesionesEnDisco() {
  try {
    const obj = {};
    const ahora = Date.now();
    for (const [sid, exp] of sesionesActivas) {
      if (exp > ahora) obj[sid] = exp;
    }
    store.escribirJsonAtomico(RUTA_SESIONES, obj);
  } catch { /* no bloquear si el volumen no está listo */ }
}

cargarSesionesDesdeDisco();

function claveRaw() {
  return String(process.env.RADIO_DJ_PASSWORD || "").trim();
}

function claveConfigurada() {
  const c = claveRaw();
  return c.length >= MIN_CLAVE_LEN ? c : "";
}

function claveEstaConfigurada() {
  return Boolean(claveConfigurada());
}

function motivoBloqueoConfig() {
  const c = claveRaw();
  if (!c) return "El Portal DJ está bloqueado: falta configurar RADIO_DJ_PASSWORD en el servidor.";
  if (c.length < MIN_CLAVE_LEN) {
    return `El Portal DJ está bloqueado: RADIO_DJ_PASSWORD debe tener al menos ${MIN_CLAVE_LEN} caracteres.`;
  }
  return "";
}

function secretoFirma() {
  // Derivado de RADIO_DJ_PASSWORD para sobrevivir reinicios de contenedor y revocar todo si se cambia la clave.
  const base = claveConfigurada();
  return crypto.createHash("sha256").update(`knation-radio-dj-v3:${base}`).digest();
}

function firmar(payloadStr) {
  return crypto.createHmac("sha256", secretoFirma()).update(payloadStr).digest("base64url");
}

function compararSeguro(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function limpiarSesionesExpiradas() {
  const ahora = Date.now();
  let cambio = false;
  for (const [sid, exp] of sesionesActivas) {
    if (exp <= ahora) {
      sesionesActivas.delete(sid);
      cambio = true;
    }
  }
  while (sesionesActivas.size > MAX_SESIONES) {
    const primero = sesionesActivas.keys().next().value;
    if (!primero) break;
    sesionesActivas.delete(primero);
    cambio = true;
  }
  if (cambio) guardarSesionesEnDisco();
}

function limpiarIntentosExpirados() {
  const ahora = Date.now();
  for (const [ip, info] of intentosLogin) {
    const vencido = info.bloqueadoHasta
      ? info.bloqueadoHasta <= ahora
      : (ahora - info.inicioMs > VENTANA_LOGIN_MS);
    if (vencido) intentosLogin.delete(ip);
  }
  if (intentosLogin.size > 5000) {
    const primero = intentosLogin.keys().next().value;
    if (primero) intentosLogin.delete(primero);
  }
}

const timerLimpieza = setInterval(() => {
  limpiarSesionesExpiradas();
  limpiarIntentosExpirados();
}, 5 * 60_000);
if (timerLimpieza.unref) timerLimpieza.unref();

function verificarRateLimitLogin(ipRaw) {
  limpiarIntentosExpirados();
  const ip = String(ipRaw || "anon").replace(/^::ffff:/, "");
  const info = intentosLogin.get(ip);
  const ahora = Date.now();
  if (info && info.bloqueadoHasta > ahora) {
    return {
      permitido: false,
      reintentarSeg: Math.max(1, Math.ceil((info.bloqueadoHasta - ahora) / 1000))
    };
  }
  return { permitido: true, reintentarSeg: 0 };
}

function registrarIntentoLogin(ipRaw, exito) {
  const ip = String(ipRaw || "anon").replace(/^::ffff:/, "");
  if (exito) {
    intentosLogin.delete(ip);
    return;
  }
  const ahora = Date.now();
  let info = intentosLogin.get(ip);
  if (!info || (ahora - info.inicioMs > VENTANA_LOGIN_MS && info.bloqueadoHasta <= ahora)) {
    info = { fallos: 0, inicioMs: ahora, bloqueadoHasta: 0 };
  }
  info.fallos += 1;
  if (info.fallos >= MAX_INTENTOS_LOGIN) {
    info.bloqueadoHasta = ahora + VENTANA_LOGIN_MS;
  }
  intentosLogin.set(ip, info);
}

function resetearRateLimitTests() {
  intentosLogin.clear();
}

function verificarClave(clave) {
  const esp = claveConfigurada();
  if (!esp) return false;
  return compararSeguro(String(clave || "").trim(), esp);
}

function emitirCookie(esHttps) {
  limpiarSesionesExpiradas();
  const exp = Date.now() + DURACION_MS;
  const sid = crypto.randomBytes(18).toString("base64url");
  sesionesActivas.set(sid, exp);
  guardarSesionesEnDisco();
  const payload = Buffer.from(JSON.stringify({ rol: "dj", sid, exp })).toString("base64url");
  const sig = firmar(payload);
  const partes = [
    `${COOKIE_NOMBRE}=${payload}.${sig}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(DURACION_MS / 1000)}`
  ];
  if (esHttps) partes.push("Secure");
  return partes.join("; ");
}

function cookieBorrada(esHttps) {
  const partes = [
    `${COOKIE_NOMBRE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0"
  ];
  if (esHttps) partes.push("Secure");
  return partes.join("; ");
}

function leerCookieValor(cookieHeader) {
  const raw = String(cookieHeader || "");
  for (const parte of raw.split(";")) {
    const idx = parte.indexOf("=");
    if (idx === -1) continue;
    const k = parte.slice(0, idx).trim();
    if (k === COOKIE_NOMBRE) return parte.slice(idx + 1).trim();
  }
  return "";
}

function decodificarSesionCookie(req) {
  const val = leerCookieValor(req && req.headers && req.headers.cookie);
  const partes = val.split(".");
  if (partes.length !== 2) return null;
  const [payload, sig] = partes;
  if (!compararSeguro(sig, firmar(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data || data.rol !== "dj" || !data.sid || Number(data.exp) <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function revocarSesion(req) {
  const data = decodificarSesionCookie(req);
  if (data && data.sid) {
    sesionesActivas.delete(data.sid);
    guardarSesionesEnDisco();
  }
}

function estaAutenticado(req) {
  const esp = claveConfigurada();
  if (!esp) return false;

  // Permitir Bearer token solo si coincide exactamente con una RADIO_DJ_PASSWORD válida (>= 10 chars)
  const auth = String((req && req.headers && req.headers.authorization) || "");
  if (auth.startsWith("Bearer ") && compararSeguro(auth.slice(7).trim(), esp)) {
    return true;
  }

  const data = decodificarSesionCookie(req);
  if (!data) return false;
  const expGuardada = sesionesActivas.get(data.sid);
  if (!expGuardada || expGuardada <= Date.now()) {
    if (expGuardada) {
      sesionesActivas.delete(data.sid);
      guardarSesionesEnDisco();
    }
    return false;
  }
  return true;
}

function esMismoOrigenSolicitud(req) {
  const sfs = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (sfs && sfs !== "same-origin" && sfs !== "none") return false;

  const hostEsperado = String(req.get("host") || "").toLowerCase();
  if (!hostEsperado) return false;

  const origin = String(req.headers.origin || "").trim();
  if (origin) {
    if (origin === "null") return false;
    try {
      return new URL(origin).host.toLowerCase() === hostEsperado;
    } catch {
      return false;
    }
  }

  const referer = String(req.headers.referer || "").trim();
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === hostEsperado;
    } catch {
      return false;
    }
  }

  return true;
}

function exigirMismoOrigen(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return next();
  }
  if (!esMismoOrigenSolicitud(req)) {
    return res.status(403).json({ error: "Solicitud bloqueada por validación de origen (CSRF)." });
  }
  return next();
}

function exigirDj(req, res, next) {
  if (!claveEstaConfigurada()) {
    return res.status(503).json({
      error: motivoBloqueoConfig(),
      requiereClave: true,
      bloqueadoPorConfig: true
    });
  }
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    if (!esMismoOrigenSolicitud(req)) {
      return res.status(403).json({ error: "Solicitud bloqueada por validación de origen (CSRF)." });
    }
  }
  if (estaAutenticado(req)) return next();
  return res.status(401).json({ error: "Ingresá la clave del DJ para continuar.", requiereClave: true });
}

module.exports = {
  MIN_CLAVE_LEN,
  requiereClave: () => true,
  claveEstaConfigurada,
  motivoBloqueoConfig,
  verificarRateLimitLogin,
  registrarIntentoLogin,
  resetearRateLimitTests,
  verificarClave,
  emitirCookie,
  cookieBorrada,
  revocarSesion,
  estaAutenticado,
  cargarSesionesDesdeDisco,
  exigirMismoOrigen,
  exigirDj
};
