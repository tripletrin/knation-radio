/**
 * Persistencia atómica en disco (DATA_DIR) para K-Nation Radio:
 *  - DATA_DIR/radio-programacion.json  (bloques semanales, locuciones, config de locución, creadores)
 *  - DATA_DIR/radio-locuciones/        (archivos MP3 128 kbps de locuciones/separadores)
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cfg = require("./config");

const RUTA_DB = path.join(cfg.DATA_DIR, "radio-programacion.json");
const DIR_LOCUCIONES = path.join(cfg.DATA_DIR, "radio-locuciones");
const TZ_AR = "America/Argentina/Buenos_Aires";

try { fs.mkdirSync(DIR_LOCUCIONES, { recursive: true }); } catch { /* ok */ }

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
}

function leerJson(ruta, fallback) {
  try {
    if (!fs.existsSync(ruta)) return fallback;
    return JSON.parse(fs.readFileSync(ruta, "utf8"));
  } catch {
    return fallback;
  }
}

function escribirJsonAtomico(ruta, datos) {
  const dir = path.dirname(ruta);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${ruta}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(datos, null, 2), "utf8");
  fs.renameSync(tmp, ruta);
}

function estadoInicial() {
  return {
    bloques: [],
    locuciones: [],
    configLocucion: {
      activo: true,
      modo: "canciones", // "canciones" | "minutos"
      cadaCanciones: 4,
      cadaMinutos: 15
    },
    creadores: []
  };
}

let dbCache = null;

function cargarDb() {
  if (dbCache) return dbCache;
  const raw = leerJson(RUTA_DB, null);
  const def = estadoInicial();
  if (!raw || typeof raw !== "object") {
    dbCache = def;
    return dbCache;
  }
  dbCache = {
    bloques: Array.isArray(raw.bloques) ? raw.bloques : [],
    locuciones: Array.isArray(raw.locuciones) ? raw.locuciones : [],
    configLocucion: { ...def.configLocucion, ...(raw.configLocucion || {}) },
    creadores: Array.isArray(raw.creadores) ? raw.creadores : []
  };
  return dbCache;
}

function guardarDb() {
  if (!dbCache) return;
  escribirJsonAtomico(RUTA_DB, dbCache);
}

/** Devuelve día de la semana (0=Dom..6=Sáb) y minutos desde medianoche (0..1439) en hora Argentina. */
function relojArgentina(fecha = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ_AR,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  const partes = Object.fromEntries(fmt.formatToParts(fecha).map((p) => [p.type, p.value]));
  const mapaDias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dia = mapaDias[partes.weekday] ?? 0;
  const hora = Number(partes.hour) % 24;
  const minuto = Number(partes.minute) % 60;
  return {
    dia,
    hora,
    minuto,
    minutosDelDia: hora * 60 + minuto,
    textoHora: `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`
  };
}

function parsearHoraAMinutos(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function normalizarHora(hhmm) {
  const mins = parsearHoraAMinutos(hhmm);
  if (mins === null) return "";
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}

module.exports = {
  RUTA_DB,
  DIR_LOCUCIONES,
  TZ_AR,
  uuid,
  cargarDb,
  guardarDb,
  relojArgentina,
  parsearHoraAMinutos,
  normalizarHora
};
