/**
 * Autenticación liviana para el Portal del DJ (/dj y /api/dj/*).
 * Si RADIO_DJ_PASSWORD está configurada en el entorno, exige login con cookie HttpOnly firmada (HMAC-SHA256).
 * Si RADIO_DJ_PASSWORD está vacía, permite acceso libre (ideal para pruebas en demo).
 */
const crypto = require("crypto");

const COOKIE_NOMBRE = "kn_radio_dj";
const DURACION_MS = 14 * 24 * 3600_000; // 14 días
const SECRETO_MEM = crypto.randomBytes(32).toString("hex");

function claveConfigurada() {
  return String(process.env.RADIO_DJ_PASSWORD || "").trim();
}

function secretoFirma() {
  const base = claveConfigurada() || SECRETO_MEM;
  return crypto.createHash("sha256").update(`knation-radio-dj-v1:${base}`).digest();
}

function firmar(payloadStr) {
  return crypto.createHmac("sha256", secretoFirma()).update(payloadStr).digest("base64url");
}

function compararSeguro(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function verificarClave(clave) {
  const esp = claveConfigurada();
  if (!esp) return true;
  return compararSeguro(String(clave || "").trim(), esp);
}

function emitirCookie(esHttps) {
  const exp = Date.now() + DURACION_MS;
  const payload = Buffer.from(JSON.stringify({ rol: "dj", exp })).toString("base64url");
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

function estaAutenticado(req) {
  const esp = claveConfigurada();
  if (!esp) return true;

  // Permitir Bearer token para scripts/integraciones
  const auth = String((req && req.headers && req.headers.authorization) || "");
  if (auth.startsWith("Bearer ") && compararSeguro(auth.slice(7).trim(), esp)) {
    return true;
  }

  const val = leerCookieValor(req && req.headers && req.headers.cookie);
  const partes = val.split(".");
  if (partes.length !== 2) return false;
  const [payload, sig] = partes;
  if (!compararSeguro(sig, firmar(payload))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Boolean(data && data.rol === "dj" && Number(data.exp) > Date.now());
  } catch {
    return false;
  }
}

function exigirDj(req, res, next) {
  if (estaAutenticado(req)) return next();
  return res.status(401).json({ error: "Ingresá la clave del DJ para continuar.", requiereClave: true });
}

module.exports = {
  requiereClave: () => Boolean(claveConfigurada()),
  verificarClave,
  emitirCookie,
  cookieBorrada,
  estaAutenticado,
  exigirDj
};
