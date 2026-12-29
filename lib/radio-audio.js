/**
 * Motor de audio continuo 24/7 para K-Nation Radio (/replicaradio).
 * Optimizado para Railway Hobby ($5/mes) y compatibilidad total en Android + iOS:
 *  - Stream MP3 CBR 128 kbps (44.1 kHz, Joint Stereo) 100% alineado a límites exactos de frame MPEG-1 Layer III
 *    (sin cabeceras ID3/Xing intermedias y con -reservoir 0 para frames independientes: cero silencio en iOS/Android).
 *  - Pre-seed inicial de 64 KB (~4s) + ring buffer de 96 KB (~6s) alineado a frame para que los celulares
 *    arranquen a sonar en < 0.4s sin quedarse en buffering eterno.
 *  - Pre-buffer completo en RAM (~3-4 MB por pista) + prefetch 1 pista adelante (0 ms de corte entre canciones).
 *  - Jerarquía de fuentes limpia (cero grabaciones de celular ni remixes basura):
 *      Plan 0: Biblioteca MP3 local (/data/radio-fallback/, 208+ temas oficiales)
 *      Plan A: YouTube directo con yt-dlp nightly + cookies + Node JS solver (ejs:github) + filtro anti-remix/live
 *      Plan B: SoundCloud DESACTIVADO por defecto (solo opt-in con RADIO_ENABLE_SOUNDCLOUD=true)
 *      Plan C: Rotación automática 24/7 desde /data/radio-fallback/
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const cfg = require("./config");
const store = require("./radio-store");
const watchdog = require("./radio-watchdog");
const { limpiarTituloKpop, normBusqueda } = require("./util");

const BITRATES_PERMITIDOS = new Set([64, 80, 96, 112, 128]);
const BITRATE_ENV = Number(process.env.RADIO_BITRATE_KBPS) || 96;
const BITRATE_KBPS = BITRATES_PERMITIDOS.has(BITRATE_ENV) ? BITRATE_ENV : 96;

const MAX_OYENTES = Math.max(10, Number(process.env.RADIO_MAX_OYENTES) || 1500);
const MAX_OYENTES_POR_IP = Math.max(1, Number(process.env.RADIO_MAX_OYENTES_IP) || 5);
const MAX_BACKPRESSURE_BYTES = 128 * 1024;   // 128 KB de margen para redes móviles 4G
const MAX_PISTA_BYTES = 12 * 1024 * 1024;    // Tope 12 MB (~16 min a 96 kbps) por pista en RAM
const TIMEOUT_PREPARAR_MS = 55_000;          // Máximo 55s para descargar+transcodificar 1 pista
const BYTES_POR_SEGUNDO = (BITRATE_KBPS * 1000) / 8; // 96 kbps = 12.000 bytes/seg exactos (25% menos tráfico)
const MAX_BUFFER_RING = BYTES_POR_SEGUNDO * 6;       // ~6s (~72 KB) de burst inicial alineado a frame para celulares
const TICK_PACER_MS = 350;                   // Bloques agrupados cada 350 ms (~72% menos syscalls TCP en Node)
const LOTE_LIVE_MIN_BYTES = Math.round(BYTES_POR_SEGUNDO * (TICK_PACER_MS / 1000));
const YT_COOLDOWN_MS = 15 * 60_000;          // Cooldown ante bloqueo real de cuenta/red

const CARPETA_FALLBACK_DATA = path.join(cfg.DATA_DIR, "radio-fallback");
const CARPETA_FALLBACK_REPO = path.join(__dirname, "..", "data", "radio-fallback");
const RUTA_COOKIES_RUN = path.join(os.tmpdir(), "knation-yt-cookies-active.txt");
const DIR_YTDLP_CACHE = path.join(os.tmpdir(), "yt-dlp-cache");

try { fs.mkdirSync(CARPETA_FALLBACK_DATA, { recursive: true }); } catch { /* ok */ }
try { fs.mkdirSync(DIR_YTDLP_CACHE, { recursive: true }); } catch { /* ok */ }

// Guardamos el contenido maestro de cookies en memoria y escribimos una copia fresca antes de cada corrida
// para evitar que un kill sobre yt-dlp corrompa o trunque el archivo de cookies.
let cookiesMasterTxt = "";
function inicializarCookiesYoutube() {
  const b64 = String(process.env.RADIO_YT_COOKIES_B64 || "").trim();
  if (!b64) return;
  try {
    const raw = Buffer.from(b64, "base64").toString("utf8");
    if (raw.includes("youtube.com")) {
      cookiesMasterTxt = raw;
      fs.writeFileSync(RUTA_COOKIES_RUN, cookiesMasterTxt, { mode: 0o600 });
      console.log("[Radio Audio] Cookies de YouTube cargadas desde RADIO_YT_COOKIES_B64.");
    }
  } catch (e) {
    console.warn("[Radio Audio] No se pudo decodificar RADIO_YT_COOKIES_B64:", e.message);
  }
}
function prepararArchivoCookies() {
  if (!cookiesMasterTxt) return "";
  try {
    fs.writeFileSync(RUTA_COOKIES_RUN, cookiesMasterTxt, { mode: 0o600 });
    return RUTA_COOKIES_RUN;
  } catch {
    return "";
  }
}
inicializarCookiesYoutube();

const RUTA_COOKIES_TIKTOK = path.join(os.tmpdir(), "knation-tiktok-cookies-active.txt");
let cookiesTiktokTxt = "";
function inicializarCookiesTiktok() {
  const b64 = String(process.env.RADIO_TIKTOK_COOKIES_B64 || "").trim();
  if (!b64) return;
  try {
    const raw = Buffer.from(b64, "base64").toString("utf8");
    if (raw.includes("tiktok.com")) {
      cookiesTiktokTxt = raw;
      fs.writeFileSync(RUTA_COOKIES_TIKTOK, cookiesTiktokTxt, { mode: 0o600 });
      console.log("[Radio Audio] Cookies de TikTok cargadas desde RADIO_TIKTOK_COOKIES_B64.");
    }
  } catch (e) {
    console.warn("[Radio Audio] No se pudo decodificar RADIO_TIKTOK_COOKIES_B64:", e.message);
  }
}
function prepararArchivoCookiesTiktok() {
  if (!cookiesTiktokTxt) return "";
  try {
    fs.writeFileSync(RUTA_COOKIES_TIKTOK, cookiesTiktokTxt, { mode: 0o600 });
    return RUTA_COOKIES_TIKTOK;
  } catch {
    return "";
  }
}
inicializarCookiesTiktok();

const oyentes = new Set();
const oyentesPorIp = new Map();
let ringChunks = []; // Cada elemento empieza SIEMPRE en un límite exacto de frame MP3 (0xFF 0xFB)
let ringBytes = 0;

let workerActivo = false;
let proveedorSiguiente = null;
let onCambioPista = null;
let onCambioCola = null;
let onFinLive = null;
let onCambioOyentes = null;
let onEsperando = null;
let obtenerVolumenLocucion = null;
let reproduccionActual = null;  // { cancelar: (motivo) => void }
let preparacionActual = null;   // { cancelar: () => void }
let livePendiente = null;       // { url, titulo, artista, cancion, programa, plataforma, creadorId, creadorNombre }
let liveEnCurso = null;         // metadata del live actualmente al aire
let prefetchPromesa = null;     // Promise<{ ok, pista, buffer, fuente } | null>
let pistaPrefetch = null;       // Metadata resumida del tema que ya está en buffer/descargando
let pistaPrefetchCompleta = null; // Objeto pista completo del tema precargado (para reintegrar si el DJ reordena)
let prefetchCancelado = false;
let ringSilencioBase = [];      // Bloques MP3 silenciosos reutilizables al limpiar el ring buffer en reposo
let despertarEsperaFn = null;
let icecastProc = null;
let icecastRetryMs = 2000;
let ultimoFallback = "";
let ytBloqueadoHasta = 0;
let estadoActual = "esperando";

const BITRATES_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

// ── Utilidades de frames MPEG-1 Layer III (96 kbps, 44100 Hz -> 313 o 314 bytes por frame) ──
function longitudFrameMp3En(buf, pos) {
  if (pos + 4 > buf.length) return 0;
  if (buf[pos] !== 0xff || (buf[pos + 1] & 0xe0) !== 0xe0) return 0;
  const versionBits = (buf[pos + 1] >> 3) & 0x03; // 3 = MPEG-1
  const layerBits = (buf[pos + 1] >> 1) & 0x03;   // 1 = Layer III
  const bitrateIdx = (buf[pos + 2] >> 4) & 0x0f;
  const srIdx = (buf[pos + 2] >> 2) & 0x03;       // 0 = 44100 Hz en MPEG-1
  const padding = (buf[pos + 2] >> 1) & 0x01;
  const kbps = BITRATES_MPEG1_L3[bitrateIdx] || 0;
  if (versionBits !== 3 || layerBits !== 1 || kbps !== BITRATE_KBPS || srIdx !== 0) return 0;
  return Math.floor((144 * kbps * 1000) / 44100) + padding;
}

/**
 * Indexa los offsets exactos de inicio de cada frame MP3 válido dentro de un Buffer,
 * descartando cualquier basura o cabecera suelta para que el stream sea 100% continuo.
 */
function limpiarYAlinearBufferMp3(rawBuf) {
  if (!rawBuf || rawBuf.length < 200) return { buffer: rawBuf || Buffer.alloc(0), offsets: [0] };
  const frames = [];
  let total = 0;
  let i = 0;
  while (i + 4 <= rawBuf.length) {
    const len = longitudFrameMp3En(rawBuf, i);
    if (len > 0 && i + len <= rawBuf.length) {
      // Verificamos que sea fin de buffer o que el siguiente también sea frame válido
      if (i + len === rawBuf.length || longitudFrameMp3En(rawBuf, i + len) > 0) {
        frames.push(rawBuf.subarray(i, i + len));
        total += len;
        i += len;
        continue;
      }
    }
    i++;
  }
  if (!frames.length) return { buffer: rawBuf, offsets: [0] };
  const limpio = Buffer.concat(frames, total);
  const offsets = [];
  let pos = 0;
  for (const f of frames) {
    offsets.push(pos);
    pos += f.length;
  }
  offsets.push(limpio.length);
  return { buffer: limpio, offsets };
}

// Pre-genera 4 segundos (~48 KB a 96k) de frames MP3 silenciosos válidos al arrancar para que cualquier celular
// que toque Play en frío reciba un burst inmediato alineado a frame y empiece a sonar al instante.
function limpiarRingConSilencio() {
  if (ringSilencioBase.length) {
    ringChunks = [...ringSilencioBase];
    ringBytes = ringChunks.reduce((acc, b) => acc + b.length, 0);
  } else {
    ringChunks = [];
    ringBytes = 0;
  }
}

function presembrarSilencioInicial() {
  const ff = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
    "-t", "4",
    "-c:a", "libmp3lame", "-b:a", `${BITRATE_KBPS}k`, "-ar", "44100", "-ac", "2",
    "-write_xing", "0", "-id3v2_version", "0", "-reservoir", "0",
    "-f", "mp3", "pipe:1"
  ], { stdio: ["ignore", "pipe", "ignore"] });
  const chunks = [];
  ff.stdout.on("data", (c) => chunks.push(c));
  ff.on("error", () => {});
  ff.on("close", () => {
    if (!chunks.length) return;
    const { buffer, offsets } = limpiarYAlinearBufferMp3(Buffer.concat(chunks));
    const bloques = [];
    let prev = 0;
    for (let k = 1; k < offsets.length; k++) {
      if (offsets[k] - prev >= 4096 || k === offsets.length - 1) {
        const slice = buffer.subarray(prev, offsets[k]);
        if (slice.length > 0) bloques.push(slice);
        prev = offsets[k];
      }
    }
    ringSilencioBase = bloques;
    if (ringBytes === 0 && bloques.length) {
      limpiarRingConSilencio();
    }
  });
}
presembrarSilencioInicial();

// ── Configuración de Fade in / Fade out entre canciones (persistida en radio-store) ──
function obtenerConfigAudio() {
  const db = store.cargarDb();
  const c = (db && db.configAudio) || {};
  const seg = Number(c.fadeSegundos);
  return {
    fadeActivo: Boolean(c.fadeActivo),
    fadeSegundos: Number.isFinite(seg) ? Math.max(1, Math.min(15, Math.round(seg * 2) / 2)) : 4
  };
}

function actualizarConfigAudio(body = {}) {
  const db = store.cargarDb();
  if (!db.configAudio) db.configAudio = { fadeActivo: false, fadeSegundos: 4 };
  const antes = obtenerConfigAudio();
  if (body.fadeActivo !== undefined) db.configAudio.fadeActivo = Boolean(body.fadeActivo);
  if (body.fadeSegundos !== undefined) {
    const s = Number(body.fadeSegundos);
    if (Number.isFinite(s) && s >= 1 && s <= 15) {
      db.configAudio.fadeSegundos = Math.round(s * 2) / 2;
    }
  }
  store.guardarDb();
  const despues = obtenerConfigAudio();
  // Si cambió el fade y ya había una canción musical precargada, la reprocesamos en el próximo prefetch
  if ((antes.fadeActivo !== despues.fadeActivo || antes.fadeSegundos !== despues.fadeSegundos) && pistaPrefetch && pistaPrefetch.origen !== "locucion") {
    cancelarPrefetch();
    asegurarPrefetch();
  }
  return despues;
}

/**
 * Aplica fade-in/fade-out suave (curva qsin) y/o ajuste de volumen sobre un Buffer MP3 CBR en RAM.
 * Si no hay filtros activos o falla ffmpeg, devuelve el buffer original intacto.
 */
function aplicarFadeYVolumenMp3Buffer(buffer, { fadeSeg = 0, volumenPct = 100 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4096) return Promise.resolve(buffer);
  const durSeg = buffer.length / BYTES_POR_SEGUNDO;
  const filtros = [];
  const vol = Math.max(50, Math.min(150, Math.round(Number(volumenPct) || 100)));
  if (vol !== 100) {
    filtros.push(`volume=${(vol / 100).toFixed(2)}`);
  }
  const fReq = Number(fadeSeg) || 0;
  if (fReq >= 0.5 && durSeg >= 6) {
    const s = Math.min(fReq, Math.max(0.5, (durSeg - 2) / 2));
    const stOut = Math.max(s, durSeg - s);
    filtros.push(`afade=t=in:st=0:d=${s.toFixed(2)}:curve=qsin`);
    filtros.push(`afade=t=out:st=${stOut.toFixed(2)}:d=${s.toFixed(2)}:curve=qsin`);
  }
  if (!filtros.length) return Promise.resolve(buffer);

  return new Promise((resolve) => {
    const ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "mp3", "-i", "pipe:0",
      "-af", filtros.join(","),
      "-vn", "-c:a", "libmp3lame", "-b:a", `${BITRATE_KBPS}k`, "-ar", "44100", "-ac", "2",
      "-write_xing", "0", "-id3v2_version", "0", "-reservoir", "0",
      "-f", "mp3", "pipe:1"
    ], { stdio: ["pipe", "pipe", "ignore"] });
    const chunks = [];
    let total = 0;
    let listo = false;
    const fin = (out) => {
      if (listo) return;
      listo = true;
      clearTimeout(t);
      matarProceso(ff);
      resolve(out);
    };
    const t = setTimeout(() => fin(buffer), 20_000);
    ff.stdout.on("data", (ch) => {
      if (total + ch.length <= MAX_PISTA_BYTES) {
        chunks.push(ch);
        total += ch.length;
      }
    });
    ff.stdin.on("error", () => {});
    ff.on("error", () => fin(buffer));
    ff.on("close", (code) => {
      if (code === 0 && total >= 4096) fin(Buffer.concat(chunks, total));
      else fin(buffer);
    });
    try { ff.stdin.end(buffer); } catch { fin(buffer); }
  });
}

async function procesarEfectosPista(pista, buffer) {
  if (!pista || !Buffer.isBuffer(buffer)) return buffer;
  if (pista.origen === "locucion") {
    const volLoc = typeof obtenerVolumenLocucion === "function" ? obtenerVolumenLocucion() : 100;
    return aplicarFadeYVolumenMp3Buffer(buffer, { fadeSeg: 0, volumenPct: volLoc });
  }
  if (pista.origen === "live") return buffer;
  const cfgAud = obtenerConfigAudio();
  if (!cfgAud.fadeActivo || cfgAud.fadeSegundos <= 0) return buffer;
  return aplicarFadeYVolumenMp3Buffer(buffer, { fadeSeg: cfgAud.fadeSegundos, volumenPct: 100 });
}

// ── Descubrimiento de archivos MP3 de respaldo local ──
function listarMp3Respaldo() {
  const encontrados = [];
  const vistos = new Set();
  for (const dir of [CARPETA_FALLBACK_DATA, CARPETA_FALLBACK_REPO]) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.toLowerCase().endsWith(".mp3")) continue;
        const full = path.join(dir, f);
        if (vistos.has(f.toLowerCase())) continue;
        const stat = fs.statSync(full);
        if (stat.isFile() && stat.size > 4096) {
          vistos.add(f.toLowerCase());
          encontrados.push({ nombre: f, ruta: full });
        }
      }
    } catch { /* ignorar */ }
  }
  return encontrados.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

function elegirMp3Respaldo(excluirRutas = new Set()) {
  const lista = listarMp3Respaldo();
  if (!lista.length) return null;
  if (lista.length === 1) return lista[0];
  const filtrados = lista.filter((x) => x.ruta !== ultimoFallback && !excluirRutas.has(x.ruta));
  const pool = filtrados.length ? filtrados : lista.filter((x) => x.ruta !== ultimoFallback);
  const finalPool = pool.length ? pool : lista;
  const elegido = finalPool[Math.floor(Math.random() * finalPool.length)];
  ultimoFallback = elegido.ruta;
  return elegido;
}

function parsearTituloDesdeArchivo(nombreArchivo) {
  const info = limpiarTituloKpop(nombreArchivo, "");
  return { artista: info.artista, titulo: info.cancion, completo: info.completo };
}

function crearPistaRespaldo(excluirRutas) {
  const mp3 = elegirMp3Respaldo(excluirRutas);
  if (!mp3) return null;
  const info = parsearTituloDesdeArchivo(mp3.nombre);
  return {
    titulo: info.completo,
    artista: info.artista,
    cancion: info.titulo,
    portada: "",
    rutaLocal: mp3.ruta,
    origen: "respaldo",
    fuente: "MP3 Local"
  };
}

// ── Plan 0: Busca si la canción pedida ya existe en nuestra biblioteca local de MP3 (/data/radio-fallback/) ──
function buscarMp3LocalCoincidente(pista) {
  if (pista.rutaLocal && fs.existsSync(pista.rutaLocal)) {
    return { nombre: path.basename(pista.rutaLocal), ruta: pista.rutaLocal };
  }
  const lista = listarMp3Respaldo();
  if (!lista.length) return null;
  const limpio = limpiarTituloKpop(pista.titulo || pista.query || "", pista.artista || "");
  const cancionNorm = normBusqueda(pista.cancion || limpio.cancion);
  const artistaNorm = normBusqueda(pista.artista || limpio.artista);
  const tokensCancion = cancionNorm.split(" ").filter((w) => w.length >= 2);
  const tokensArtista = artistaNorm.split(" ").filter((w) => w.length >= 2 && w !== "nation" && w !== "radio");
  if (!tokensCancion.length) return null;

  for (const arch of lista) {
    const infoArch = parsearTituloDesdeArchivo(arch.nombre);
    const archCancionNorm = normBusqueda(infoArch.titulo);
    const archArtistaNorm = normBusqueda(`${infoArch.artista} ${arch.nombre}`);
    // Exigimos que todos los tokens de la canción coincidan con el título de la canción del archivo
    const matchCancion = tokensCancion.every((t) => archCancionNorm.split(" ").includes(t) || archCancionNorm === cancionNorm);
    if (!matchCancion) continue;
    if (!tokensArtista.length || tokensArtista.some((t) => archArtistaNorm.includes(t))) {
      return arch;
    }
  }
  return null;
}

function leerMp3LocalABuffer(rutaMp3) {
  return new Promise((resolve) => {
    const ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-i", rutaMp3,
      "-vn", "-c:a", "libmp3lame", "-b:a", `${BITRATE_KBPS}k`, "-ar", "44100", "-ac", "2",
      "-write_xing", "0", "-id3v2_version", "0", "-reservoir", "0",
      "-f", "mp3", "pipe:1"
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let total = 0;
    let resuelto = false;
    const fin = (res) => {
      if (resuelto) return;
      resuelto = true;
      clearTimeout(t);
      matarProceso(ff);
      resolve(res);
    };
    const t = setTimeout(() => fin({ ok: false, error: "Timeout leyendo MP3 local" }), 25_000);
    ff.stdout.on("data", (ch) => {
      if (total + ch.length > MAX_PISTA_BYTES) return fin({ ok: true, buffer: Buffer.concat(chunks, total) });
      chunks.push(ch);
      total += ch.length;
    });
    ff.on("error", (e) => fin({ ok: false, error: e.message }));
    ff.on("close", () => {
      if (total >= 6 * 1024) fin({ ok: true, buffer: Buffer.concat(chunks, total) });
      else fin({ ok: false, error: "MP3 local vacío o corrupto" });
    });
  });
}

function limpiarQueryBusqueda(pista) {
  const base = String(pista.query || `${pista.artista || ""} ${pista.cancion || ""}` || pista.titulo || "").trim();
  return base
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\[[^\]]*(official|mv|m\/v|audio|video|lyric|lyrics|color coded|hd|4k)[^\]]*\]/gi, " ")
    .replace(/\([^)]*(official|mv|m\/v|audio|video|lyric|lyrics|color coded|hd|4k)[^)]*\)/gi, " ")
    .replace(/[—–|•·]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-:\s]+/, "")
    .trim()
    .slice(0, 120);
}

const HOSTS_YOUTUBE_PERMITIDOS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be"
]);

function validarTargetYtDlp(target) {
  const t = String(target || "").trim();
  if (!t || t.startsWith("-") || /[\u0000-\u001f\u007f]/.test(t)) return false;
  if (/^https:\/\/www\.youtube\.com\/watch\?v=[a-zA-Z0-9_-]{11}$/.test(t)) return true;
  if (/^(ytsearch5|scsearch5):[^\s-][^\u0000-\u001f\u007f]{1,140}$/.test(t)) return true;
  return false;
}

function normalizarUrlPlaylistSegura(input) {
  const s = String(input || "").trim();
  if (!s || s.startsWith("-") || /[\u0000-\u001f\u007f]/.test(s)) return "";
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(s)) {
    return `https://www.youtube.com/playlist?list=${s}`;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (!HOSTS_YOUTUBE_PERMITIDOS.has(u.hostname.toLowerCase())) return "";
    const listId = String(u.searchParams.get("list") || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(listId)) return "";
    return `https://www.youtube.com/playlist?list=${listId}`;
  } catch {
    return "";
  }
}

function esUrlLivePermitida(url, plataforma) {
  const u = String(url || "").trim();
  if (!u || u.startsWith("-")) return false;
  if (plataforma === "twitch") {
    return /^https:\/\/www\.twitch\.tv\/[a-zA-Z0-9._-]{1,50}$/.test(u);
  }
  if (plataforma === "tiktok") {
    return /^https:\/\/www\.tiktok\.com\/@[a-zA-Z0-9._-]{1,50}\/live$/.test(u);
  }
  return false;
}

function esErrorBotYoutube(msg) {
  return /sign in to confirm you.?re not a bot|confirm you.?re not a bot|429|too many requests/i.test(String(msg || ""));
}

// ── Broadcaster MP3 en memoria (chunks 100% alineados a límites de frame MP3) ──
function difundirChunk(chunk) {
  if (!chunk || !chunk.length) return;

  ringChunks.push(chunk);
  ringBytes += chunk.length;
  while (ringBytes > MAX_BUFFER_RING && ringChunks.length > 1) {
    const viejo = ringChunks.shift();
    ringBytes -= viejo.length;
  }

  for (const res of [...oyentes]) {
    if (res.writableEnded || res.destroyed) {
      oyentes.delete(res);
      continue;
    }
    if (res.writableLength > MAX_BACKPRESSURE_BYTES) continue;
    try { res.write(chunk); } catch { oyentes.delete(res); }
  }

  if (icecastProc && icecastProc.stdin && !icecastProc.stdin.destroyed && icecastProc.stdin.writableLength < MAX_BACKPRESSURE_BYTES * 2) {
    try { icecastProc.stdin.write(chunk); } catch { /* se reconecta solo */ }
  }
}

// ── Conector opcional a Icecast/Shoutcast externo ──
function iniciarIcecastSiConfigurado() {
  const url = String(process.env.RADIO_ICECAST_URL || "").trim();
  if (!url || icecastProc) return;
  const p = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "mp3", "-i", "pipe:0",
    "-c:a", "copy",
    "-content_type", "audio/mpeg",
    "-ice_name", "K-Nation Radio",
    "-ice_genre", "K-Pop",
    "-f", "mp3",
    url
  ], { stdio: ["pipe", "ignore", "pipe"] });
  icecastProc = p;
  p.on("error", (err) => console.error("[Radio Icecast] Error spawn:", err.message));
  p.stderr.on("data", (d) => console.error("[Radio Icecast]", String(d).trim().slice(0, 200)));
  p.on("close", () => {
    if (icecastProc === p) icecastProc = null;
    const espera = icecastRetryMs;
    icecastRetryMs = Math.min(5000, icecastRetryMs + 1000);
    const t = setTimeout(iniciarIcecastSiConfigurado, espera);
    if (t.unref) t.unref();
  });
  setTimeout(() => { if (icecastProc === p) icecastRetryMs = 2000; }, 10_000).unref?.();
}

// ── Limpieza garantizada de procesos hijos (sin zombis) ──
function matarProceso(proc) {
  if (!proc || proc.killed || !proc.pid) return;
  try { proc.kill("SIGTERM"); } catch { /* ya murió */ }
  const t = setTimeout(() => {
    try { if (proc.pid && proc.exitCode === null && !proc.killed) proc.kill("SIGKILL"); } catch { /* ya murió */ }
  }, 800);
  if (t.unref) t.unref();
}

function notificarCambioCola() {
  if (typeof onCambioCola === "function") {
    try { onCambioCola(); } catch { /* ok */ }
  }
}

function cancelarPrefetch() {
  prefetchCancelado = true;
  prefetchPromesa = null;
  const habia = Boolean(pistaPrefetch || pistaPrefetchCompleta);
  pistaPrefetch = null;
  pistaPrefetchCompleta = null;
  if (preparacionActual) {
    try { preparacionActual.cancelar(); } catch { /* ok */ }
    preparacionActual = null;
  }
  if (habia) notificarCambioCola();
}

function obtenerPistaPrefetchCompleta() {
  return pistaPrefetchCompleta ? { ...pistaPrefetchCompleta } : null;
}

function hayOyentesActivos() {
  return oyentes.size > 0 || Boolean(process.env.RADIO_ICECAST_URL);
}

function detenerActual(motivo = "skip") {
  // Si el DJ forzó un tema nuevo o encoló sobre un prefetch automático de respaldo, reemplazamos el prefetch
  if (motivo === "dj_ahora" || motivo === "playlist_dj" || (pistaPrefetch && pistaPrefetch.origen === "respaldo")) {
    cancelarPrefetch();
  }
  if (reproduccionActual) {
    try { reproduccionActual.cancelar(motivo); } catch { /* ok */ }
  }
}

const PALABRAS_NO_ESTUDIO = /\b(remix|sped\s*up|slowed|reverb|nightcore|cover|karaoke|instrumental|8d|mashup|bootleg|piano\s*ver|guitar\s*ver|acoustic|fancam|live\s*at|concert|tour|encore|crowd|reaction|teaser|trailer|dance\s*practice|recording\s*behind|1\s*hour|loop|medley|lo-?fi|flip|ai\s*cover)\b/i;
const REGEX_REJECT_NO_ESTUDIO = "(?i)\\b(remix|sped\\s*up|slowed|reverb|nightcore|cover|karaoke|instrumental|8d|mashup|bootleg|piano\\s*ver|guitar\\s*ver|acoustic|fancam|live\\s*at|concert|tour|encore|crowd|reaction|teaser|trailer|dance\\s*practice|recording\\s*behind|1\\s*hour|loop|medley|lo-?fi|flip|ai\\s*cover)\\b";

function construirRegexTituloRequerido(pista) {
  const limpio = limpiarTituloKpop(pista.titulo || pista.query || "", pista.artista || "");
  const tokens = normBusqueda(pista.cancion || limpio.cancion)
    .split(" ")
    .filter((w) => w.length >= 3 && !/^(feat|ft|ver|version|the|and|for|with|official|audio|video)$/.test(w));
  if (!tokens.length) return "";
  const clave = tokens.sort((a, b) => b.length - a.length)[0];
  return `(?i)${clave.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
}

// ── Descarga + transcodificación rápida a Buffer MP3 96 kbps sin cabeceras en memoria ──
function descargarAMp3Buffer(target, metaLabel, opciones = {}) {
  return new Promise((resolve) => {
    if (!validarTargetYtDlp(target)) {
      return resolve({ ok: false, abortado: false, error: "Destino yt-dlp bloqueado por seguridad." });
    }
    let yt = null;
    let ff = null;
    let abortado = false;
    let resuelto = false;
    let errYt = "";
    let errFf = "";
    const chunks = [];
    let totalBytes = 0;

    const finalizar = (resultado) => {
      if (resuelto) return;
      resuelto = true;
      clearTimeout(timer);
      if (yt) {
        try { yt.stdout?.unpipe(); } catch {}
        matarProceso(yt);
      }
      if (ff) {
        try { ff.stdin?.end(); } catch {}
        matarProceso(ff);
      }
      if (preparacionActual && preparacionActual.cancelar === cancelar) preparacionActual = null;
      resolve(resultado);
    };

    const cancelar = () => {
      abortado = true;
      finalizar({ ok: false, abortado: true, error: "Cancelado" });
    };
    preparacionActual = { cancelar };

    const argsYt = [
      "--no-playlist",
      "--no-part",
      "--cache-dir", DIR_YTDLP_CACHE,
      "--no-progress",
      "--socket-timeout", "15",
      "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/18/best"
    ];

    const esBusqueda = target.startsWith("ytsearch") || target.startsWith("scsearch");
    if (esBusqueda) {
      argsYt.push("--max-downloads", "1", "--ignore-errors", "--match-filter", "duration >= 65 & duration <= 450");
      if (opciones.rechazarNoEstudio) {
        argsYt.push("--reject-title", REGEX_REJECT_NO_ESTUDIO);
      }
      if (opciones.matchTitleRegex) {
        argsYt.push("--match-title", opciones.matchTitleRegex);
      }
    }

    if (!target.startsWith("scsearch")) {
      argsYt.push("--no-js-runtimes", "--js-runtimes", "node");
      const cFile = prepararArchivoCookies();
      if (cFile) argsYt.push("--cookies", cFile);
    }

    argsYt.push("-o", "-", "--", target);

    yt = spawn("yt-dlp", argsYt, { stdio: ["ignore", "pipe", "pipe"] });
    ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-i", "pipe:0",
      "-vn",
      "-c:a", "libmp3lame",
      "-b:a", `${BITRATE_KBPS}k`,
      "-ar", "44100",
      "-ac", "2",
      "-write_xing", "0",
      "-id3v2_version", "0",
      "-reservoir", "0",
      "-f", "mp3",
      "pipe:1"
    ], { stdio: ["pipe", "pipe", "pipe"] });

    yt.stdout.pipe(ff.stdin);
    yt.stdout.on("error", () => {});
    ff.stdin.on("error", () => {});

    yt.stderr.on("data", (d) => { if (errYt.length < 2500) errYt += String(d); });
    ff.stderr.on("data", (d) => { if (errFf.length < 1000) errFf += String(d); });

    const timer = setTimeout(() => {
      if (!resuelto) {
        if (totalBytes >= 360 * 1024) {
          finalizar({ ok: true, abortado: false, buffer: Buffer.concat(chunks, totalBytes) });
        } else {
          finalizar({ ok: false, abortado: false, error: `Timeout preparando (${metaLabel}): ${errYt.trim() || "sin datos"}` });
        }
      }
    }, TIMEOUT_PREPARAR_MS);

    ff.stdout.on("data", (chunk) => {
      if (abortado || resuelto) return;
      if (totalBytes + chunk.length > MAX_PISTA_BYTES) {
        finalizar({ ok: true, abortado: false, buffer: Buffer.concat(chunks, totalBytes) });
        return;
      }
      chunks.push(chunk);
      totalBytes += chunk.length;
    });

    yt.on("error", (err) => finalizar({ ok: false, abortado, error: `yt-dlp spawn error: ${err.code || err.message}` }));
    ff.on("error", (err) => finalizar({ ok: false, abortado, error: `ffmpeg spawn error: ${err.code || err.message}` }));

    ff.on("close", (code) => {
      if (abortado) return finalizar({ ok: false, abortado: true, error: "Cancelado" });
      if (totalBytes >= 36 * 1024) {
        return finalizar({ ok: true, abortado: false, buffer: Buffer.concat(chunks, totalBytes) });
      }
      const detalle = errYt.trim() || errFf.trim() || `Exit code ${code}`;
      finalizar({ ok: false, abortado: false, error: detalle });
    });
  });
}

// ── Prepara 1 pista en memoria: Plan 0 (Biblioteca MP3) -> Plan A (YouTube Estudio) -> [Plan B SoundCloud solo opt-in] ──
async function prepararPistaEnMemoria(pista) {
  const res = await prepararPistaCruda(pista);
  if (res && res.ok && res.buffer) {
    res.buffer = await procesarEfectosPista(res.pista || pista, res.buffer);
  }
  return res;
}

async function prepararPistaCruda(pista) {
  // Plan 0: Coincidencia exacta en /data/radio-fallback/ (208+ MP3 oficiales de estudio)
  const localMatch = buscarMp3LocalCoincidente(pista);
  if (localMatch) {
    const rLocal = await leerMp3LocalABuffer(localMatch.ruta);
    if (rLocal.ok && rLocal.buffer) {
      if (pista.origen !== "respaldo") watchdog.registrarExito();
      return { ok: true, pista, buffer: rLocal.buffer, fuente: pista.origen === "respaldo" ? "MP3 Local" : "Biblioteca MP3" };
    }
  }

  const limpio = limpiarTituloKpop(pista.titulo || pista.query || "", pista.artista || "");
  const qLimpia = limpiarQueryBusqueda({
    ...pista,
    titulo: limpio.completo,
    artista: limpio.artista,
    cancion: limpio.cancion,
    query: `${limpio.artista} ${limpio.cancion}`
  });
  const rechazarNoEstudio = !PALABRAS_NO_ESTUDIO.test(pista.titulo || pista.query || "");
  const matchTitleRegex = construirRegexTituloRequerido(pista);
  const optsBusqueda = { rechazarNoEstudio, matchTitleRegex };

  let ultimoError = "";
  let ultimaFuente = "YouTube";

  // Plan A: YouTube directo (ID exacto o búsqueda oficial con filtro de estudio)
  if (Date.now() >= ytBloqueadoHasta) {
    if (pista.youtubeId) {
      const rYt = await descargarAMp3Buffer(`https://www.youtube.com/watch?v=${pista.youtubeId}`, "YouTube");
      if (rYt.abortado) return { ok: false, abortado: true };
      if (rYt.ok && rYt.buffer) {
        watchdog.registrarExito();
        return { ok: true, pista, buffer: rYt.buffer, fuente: "YouTube" };
      }
      ultimoError = rYt.error || "No disponible en YouTube";
      // Si el ID específico estaba caído/bloqueado por región, reintentamos buscando el audio oficial en YouTube
      if (!esErrorBotYoutube(ultimoError) && qLimpia) {
        const rYtSearch = await descargarAMp3Buffer(`ytsearch5:${qLimpia} official audio`, "YouTube Search", optsBusqueda);
        if (rYtSearch.abortado) return { ok: false, abortado: true };
        if (rYtSearch.ok && rYtSearch.buffer) {
          watchdog.registrarExito();
          return { ok: true, pista, buffer: rYtSearch.buffer, fuente: "YouTube" };
        }
      }
    } else if (qLimpia) {
      let rYt = await descargarAMp3Buffer(`ytsearch5:${qLimpia} official audio`, "YouTube", optsBusqueda);
      if (rYt.abortado) return { ok: false, abortado: true };
      if (!rYt.ok && !esErrorBotYoutube(rYt.error)) {
        // Segundo intento en YouTube sin sufijo "official audio" (para B-sides o MVs únicos), manteniendo filtro anti-fancam/remix
        rYt = await descargarAMp3Buffer(`ytsearch5:${qLimpia}`, "YouTube", optsBusqueda);
        if (rYt.abortado) return { ok: false, abortado: true };
      }
      if (rYt.ok && rYt.buffer) {
        watchdog.registrarExito();
        return { ok: true, pista, buffer: rYt.buffer, fuente: "YouTube" };
      }
      ultimoError = rYt.error || "No encontrado en YouTube";
    }

    if (esErrorBotYoutube(ultimoError)) {
      console.warn("[Radio Audio] YouTube devolvió bot-check/429; enfriando YouTube por 15 min.");
      ytBloqueadoHasta = Date.now() + YT_COOLDOWN_MS;
    } else if (ultimoError) {
      console.warn(`[Radio Audio] YouTube falló para "${pista.titulo}": ${ultimoError}`);
    }
  }

  // Plan B (SoundCloud): DESACTIVADO por defecto porque los sellos de K-Pop bloquean con DRM las versiones
  // de estudio y SoundCloud devuelve remixes/grabaciones en vivo. Solo se usa si RADIO_ENABLE_SOUNDCLOUD=true.
  if (String(process.env.RADIO_ENABLE_SOUNDCLOUD || "").toLowerCase() === "true" && qLimpia) {
    ultimaFuente = "SoundCloud";
    const rSc = await descargarAMp3Buffer(`scsearch5:${qLimpia}`, "SoundCloud", optsBusqueda);
    if (rSc.abortado) return { ok: false, abortado: true };
    if (rSc.ok && rSc.buffer) {
      watchdog.registrarExito();
      return { ok: true, pista, buffer: rSc.buffer, fuente: "SoundCloud" };
    }
    ultimoError = rSc.error || ultimoError;
  }

  await watchdog.registrarFallo({
    fuente: `yt-dlp (${ultimaFuente})`,
    tema: pista.titulo,
    error: ultimoError || "Sin formato de estudio disponible"
  });
  return { ok: false, abortado: false, error: ultimoError };
}

// ── Pacer exacto a 128 kbps emitiendo ÚNICAMENTE frames MP3 enteros (cero cortes en iOS/Android) ──
function reproducirBufferPaced(rawBuffer) {
  return new Promise((resolve) => {
    const { buffer, offsets } = limpiarYAlinearBufferMp3(rawBuffer);
    if (!buffer.length) return resolve({ ok: false, abortado: false });

    let idxOffset = 0; // índice dentro de `offsets` (offsets[idxOffset] = byte actual alineado a frame)
    let terminado = false;
    const inicioNs = process.hrtime.bigint();

    const terminar = (resultado) => {
      if (terminado) return;
      terminado = true;
      clearInterval(timer);
      if (reproduccionActual && reproduccionActual.cancelar === cancelar) reproduccionActual = null;
      resolve(resultado);
    };

    const cancelar = (motivo) => terminar({ ok: true, abortado: true, motivo });
    reproduccionActual = { cancelar };

    const timer = setInterval(() => {
      if (terminado) return;
      const elapsedSec = Number(process.hrtime.bigint() - inicioNs) / 1e9;
      const bytesObjetivo = Math.min(buffer.length, Math.floor(elapsedSec * BYTES_POR_SEGUNDO));

      // Avanzamos hasta el límite exacto de frame MP3 más cercano <= bytesObjetivo
      let nuevoIdx = idxOffset;
      while (nuevoIdx + 1 < offsets.length && offsets[nuevoIdx + 1] <= bytesObjetivo) {
        nuevoIdx++;
      }
      if (elapsedSec * BYTES_POR_SEGUNDO >= buffer.length) {
        nuevoIdx = offsets.length - 1;
      }

      if (nuevoIdx > idxOffset) {
        const desde = offsets[idxOffset];
        const hasta = offsets[nuevoIdx];
        idxOffset = nuevoIdx;
        if (hasta > desde) {
          difundirChunk(buffer.subarray(desde, hasta));
        }
      }

      if (offsets[idxOffset] >= buffer.length || idxOffset >= offsets.length - 1) {
        terminar({ ok: true, abortado: false });
      }
    }, TICK_PACER_MS);
    if (timer.unref) timer.unref();
  });
}

// Silencio corto de respaldo únicamente si el servidor no tuviera ningún MP3 local ni cola
function reproducirSilencioEspera() {
  return new Promise((resolve) => {
    let terminado = false;
    const fin = (r) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(t);
      if (reproduccionActual && reproduccionActual.cancelar === cancelar) reproduccionActual = null;
      resolve(r);
    };
    const cancelar = (motivo) => fin({ ok: true, abortado: true, motivo });
    reproduccionActual = { cancelar };
    const t = setTimeout(() => fin({ ok: true, abortado: false }), 3000);
    if (t.unref) t.unref();
  });
}

// ── Inicia el prefetch en segundo plano de la próxima pista mientras suena la actual ──
function lanzarPrefetchSiguiente() {
  if (prefetchPromesa || typeof proveedorSiguiente !== "function") return;
  prefetchCancelado = false;
  prefetchPromesa = (async () => {
    for (let intento = 0; intento < 3; intento++) {
      if (prefetchCancelado) return null;
      const hayOyentes = hayOyentesActivos();
      let sig = proveedorSiguiente({ hayOyentes });
      // Si la cola está vacía pero hay oyentes/Icecast, precargamos también el siguiente MP3 local 24/7
      // para transición con 0 ms de silencio y para mostrarlo en "A continuación"
      if (!sig && hayOyentes) {
        sig = crearPistaRespaldo();
      }
      if (!sig) return null;

      pistaPrefetchCompleta = { ...sig };
      pistaPrefetch = {
        id: sig.id || null,
        titulo: sig.titulo || "Tema K-Pop",
        artista: sig.artista || "",
        cancion: sig.cancion || "",
        youtubeId: sig.youtubeId || "",
        bloqueId: sig.bloqueId || "",
        origen: sig.origen || "dj"
      };
      notificarCambioCola();

      const res = await prepararPistaEnMemoria(sig);
      if (prefetchCancelado) {
        pistaPrefetch = null;
        pistaPrefetchCompleta = null;
        notificarCambioCola();
        return null;
      }
      if (res && res.ok && res.buffer) {
        return res;
      }
      pistaPrefetch = null;
      pistaPrefetchCompleta = null;
      notificarCambioCola();
    }
    return null;
  })().catch(() => {
    pistaPrefetch = null;
    pistaPrefetchCompleta = null;
    notificarCambioCola();
    return null;
  });
}

function asegurarPrefetch({ reemplazarRespaldo = false } = {}) {
  if (reemplazarRespaldo && pistaPrefetch && pistaPrefetch.origen === "respaldo") {
    cancelarPrefetch();
  }
  if (estadoActual === "sonando" && !prefetchPromesa && !preparacionActual) {
    lanzarPrefetchSiguiente();
  }
}

// ── Control del live: volumen (0-150 %) y silencio, aplicados en caliente sobre el PCM ──
let liveVolumenPct = 100;
let liveSilenciado = false;
function controlLive() { return { volumen: liveVolumenPct, silenciado: liveSilenciado }; }
function ajustarControlLive({ volumen, silenciado } = {}) {
  if (volumen !== undefined) {
    const v = Math.round(Number(volumen));
    if (Number.isFinite(v)) liveVolumenPct = Math.max(0, Math.min(150, v));
  }
  if (silenciado !== undefined) liveSilenciado = Boolean(silenciado);
  return controlLive();
}
function escalarPcm16(buf) {
  if (!liveSilenciado) {
    if (liveVolumenPct === 100) return buf;
  }
  const g = liveSilenciado ? 0 : liveVolumenPct / 100;
  const n = buf.length - (buf.length % 2);
  const out = Buffer.allocUnsafe(n);
  if (g === 0) { out.fill(0); return out; }
  for (let i = 0; i < n; i += 2) {
    let v = Math.round(buf.readInt16LE(i) * g);
    if (v > 32767) v = 32767; else if (v < -32768) v = -32768;
    out.writeInt16LE(v, i);
  }
  return out;
}

// ── Retransmisión en vivo en tiempo real (Twitch / TikTok Live -> yt-dlp -> ffmpeg 96k -> bloques MP3 alineados) ──
function reproducirStreamEnVivo(liveObj) {
  return new Promise((resolve) => {
    if (!liveObj || !esUrlLivePermitida(liveObj.url, liveObj.plataforma)) {
      return resolve({ ok: false, abortado: false, error: "URL de transmisión en vivo bloqueada por seguridad." });
    }

    let yt = null;
    let ff = null;
    let dec = null;
    let terminado = false;
    let abortado = false;
    let recibioAudio = false;
    let errYt = "";
    let errFf = "";
    let resto = Buffer.alloc(0);
    let loteFrames = [];
    let loteBytes = 0;

    const volcarLoteLive = () => {
      if (!loteBytes) return;
      const out = loteFrames.length === 1 ? loteFrames[0] : Buffer.concat(loteFrames, loteBytes);
      loteFrames = [];
      loteBytes = 0;
      difundirChunk(out);
    };

    const terminar = (res) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(timerInicio);
      if (!abortado) volcarLoteLive();
      if (yt) {
        try { yt.stdout?.unpipe(); } catch {}
        matarProceso(yt);
      }
      if (dec) {
        try { dec.stdout?.unpipe(); } catch {}
        matarProceso(dec);
      }
      if (ff) {
        try { ff.stdin?.end(); } catch {}
        matarProceso(ff);
      }
      if (reproduccionActual && reproduccionActual.cancelar === cancelar) reproduccionActual = null;
      resolve(res);
    };

    const cancelar = (motivo) => {
      abortado = true;
      terminar({ ok: recibioAudio, abortado: true, motivo });
    };
    reproduccionActual = { cancelar };

    const argsYt = [
      "--no-part",
      "--no-progress",
      "--socket-timeout", "15",
      "--cache-dir", DIR_YTDLP_CACHE,
      "-f", "audio_only/bestaudio/best"
    ];
    if (liveObj.plataforma === "tiktok") {
      const cTk = prepararArchivoCookiesTiktok();
      if (cTk) argsYt.push("--cookies", cTk);
    }
    argsYt.push("-o", "-", "--", liveObj.url);

    yt = spawn("yt-dlp", argsYt, { stdio: ["ignore", "pipe", "pipe"] });
    // Decodifica a PCM (para poder cambiar volumen/silencio en caliente) y recodifica a MP3
    dec = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-i", "pipe:0",
      "-vn", "-ar", "44100", "-ac", "2",
      "-f", "s16le", "pipe:1"
    ], { stdio: ["pipe", "pipe", "pipe"] });
    ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "pipe:0",
      "-c:a", "libmp3lame", "-b:a", `${BITRATE_KBPS}k`, "-ar", "44100", "-ac", "2",
      "-write_xing", "0", "-id3v2_version", "0", "-reservoir", "0",
      "-f", "mp3",
      "pipe:1"
    ], { stdio: ["pipe", "pipe", "pipe"] });

    yt.stdout.pipe(dec.stdin);
    yt.stdout.on("error", () => {});
    dec.stdin.on("error", () => {});
    ff.stdin.on("error", () => {});
    dec.stderr.on("data", (d) => { if (errFf.length < 600) errFf += String(d); });
    let restoPcm = Buffer.alloc(0);
    dec.stdout.on("data", (chunk) => {
      if (terminado || abortado) return;
      const b = restoPcm.length ? Buffer.concat([restoPcm, chunk]) : chunk;
      const util = b.length - (b.length % 4); // frames estéreo completos
      restoPcm = util < b.length ? Buffer.from(b.subarray(util)) : Buffer.alloc(0);
      if (util > 0) { try { ff.stdin.write(escalarPcm16(b.subarray(0, util))); } catch {} }
    });
    dec.on("close", () => { try { ff.stdin.end(); } catch {} });
    dec.on("error", (err) => terminar({ ok: recibioAudio, abortado, error: `ffmpeg: ${err.message}` }));
    yt.stderr.on("data", (d) => { if (errYt.length < 1200) errYt += String(d); });
    ff.stderr.on("data", (d) => { if (errFf.length < 600) errFf += String(d); });

    // Si en 28s no arrancó a salir audio (ej. el creador no está en vivo todavía), cortamos limpio y volvemos a la música
    const timerInicio = setTimeout(() => {
      if (!recibioAudio && !terminado) {
        terminar({ ok: false, abortado: false, error: errYt.trim() || "No se detectó transmisión en vivo activa." });
      }
    }, 28_000);
    if (timerInicio.unref) timerInicio.unref();

    ff.stdout.on("data", (chunk) => {
      if (terminado || abortado) return;
      const combinado = resto.length ? Buffer.concat([resto, chunk]) : chunk;
      let i = 0;
      while (i + 4 <= combinado.length) {
        const len = longitudFrameMp3En(combinado, i);
        if (len > 0) {
          if (i + len <= combinado.length) {
            loteFrames.push(Buffer.from(combinado.subarray(i, i + len)));
            loteBytes += len;
            i += len;
            continue;
          }
          break; // frame incompleto: guardar en resto para el próximo chunk
        }
        i++;
      }
      resto = i < combinado.length ? Buffer.from(combinado.subarray(i)) : Buffer.alloc(0);
      if (loteBytes > 0) {
        const primerPaquete = !recibioAudio;
        if (primerPaquete) {
          recibioAudio = true;
          clearTimeout(timerInicio);
          estadoActual = "sonando";
          if (typeof onCambioPista === "function") {
            onCambioPista({ ...liveObj, origen: "live", estado: "sonando" });
          }
        }
        if (primerPaquete || loteBytes >= LOTE_LIVE_MIN_BYTES) {
          volcarLoteLive();
        }
      }
    });

    yt.on("error", (err) => terminar({ ok: recibioAudio, abortado, error: `yt-dlp: ${err.message}` }));
    ff.on("error", (err) => terminar({ ok: recibioAudio, abortado, error: `ffmpeg: ${err.message}` }));
    ff.on("close", (code) => {
      if (abortado) return terminar({ ok: recibioAudio, abortado: true, motivo: "live_cortado" });
      terminar({
        ok: recibioAudio,
        abortado: false,
        error: recibioAudio ? "" : (errYt.trim() || errFf.trim() || `Stream finalizado (code ${code})`)
      });
    });
  });
}

function iniciarLive(liveObj) {
  livePendiente = { ...liveObj, inicioTs: Date.now() };
  cancelarPrefetch();
  if (despertarEsperaFn) {
    try { despertarEsperaFn(); } catch { /* ok */ }
  }
  // Corte inmediato de lo que esté sonando (canción, playlist o live anterior)
  if (reproduccionActual) {
    try { reproduccionActual.cancelar("live_creador"); } catch { /* ok */ }
  }
}

function detenerLive(motivo = "live_fin") {
  const habia = Boolean(livePendiente || liveEnCurso);
  livePendiente = null;
  if (liveEnCurso && reproduccionActual) {
    try { reproduccionActual.cancelar(motivo); } catch { /* ok */ }
  }
  return habia;
}

// ── Bucle principal 24/7 con pre-buffer encadenado + Prioridad 0 (Live Creadores) ──
async function bucleWorker() {
  if (workerActivo) return;
  workerActivo = true;
  iniciarIcecastSiConfigurado();

  while (workerActivo) {
    const hayIcecast = Boolean(process.env.RADIO_ICECAST_URL);

    // 0. Prioridad absoluta: Live en vivo de creador (corta cualquier canción/playlist)
    if (livePendiente) {
      const liveActual = livePendiente;
      livePendiente = null;
      liveEnCurso = liveActual;
      estadoActual = "buffering";
      if (typeof onCambioPista === "function") {
        onCambioPista({ ...liveActual, origen: "live", estado: "buffering" });
      }
      const resLive = await reproducirStreamEnVivo(liveActual);
      liveEnCurso = null;
      if (typeof onFinLive === "function") {
        try { onFinLive(liveActual, resLive); } catch { /* ok */ }
      }
      continue;
    }

    // 1. Usar pista ya precargada en RAM (0 ms gap)
    let preparado = null;
    if (prefetchPromesa) {
      const p = prefetchPromesa;
      prefetchPromesa = null;
      preparado = await p;
      pistaPrefetch = null;
      pistaPrefetchCompleta = null;
    }

    // Si entró un live mientras esperábamos el prefetch, saltar directo al live
    if (livePendiente) continue;

    // 2. Si no había nada precargado, pedir siguiente de cola/DJ/calendario
    const hayOyentes = oyentes.size > 0 || hayIcecast;
    if (!preparado || !preparado.ok) {
      const pista = typeof proveedorSiguiente === "function" ? proveedorSiguiente({ hayOyentes }) : null;
      if (!pista && !hayOyentes) {
        if (estadoActual !== "esperando") {
          estadoActual = "esperando";
          // Limpiar cualquier fragmento viejo (ej. una locución previa) para que el próximo oyente no la vuelva a escuchar al entrar
          limpiarRingConSilencio();
        }
        if (typeof onEsperando === "function") {
          try { onEsperando(); } catch { /* ok */ }
        }
        await new Promise((resolve) => {
          let listo = false;
          const wake = () => {
            if (listo) return;
            listo = true;
            clearTimeout(t);
            if (despertarEsperaFn === wake) despertarEsperaFn = null;
            resolve();
          };
          despertarEsperaFn = wake;
          const t = setTimeout(wake, 1000);
          if (t.unref) t.unref();
        });
        continue;
      }
      if (pista) {
        estadoActual = "buffering";
        if (typeof onCambioPista === "function") {
          onCambioPista({ ...pista, estado: "buffering" });
        }
        preparado = await prepararPistaEnMemoria(pista);
        if (livePendiente || (preparado && preparado.abortado)) continue;
      }
    }

    // 3. Plan C: Si no hubo pista de cola o falló, cargar inmediatamente un MP3 oficial de /data/radio-fallback/
    if (!preparado || !preparado.ok || !preparado.buffer) {
      if (!hayOyentesActivos()) continue;
      const respaldo = crearPistaRespaldo();
      if (respaldo) {
        const rLocal = await leerMp3LocalABuffer(respaldo.rutaLocal);
        if (rLocal.ok && rLocal.buffer) {
          const bufProc = await procesarEfectosPista(respaldo, rLocal.buffer);
          preparado = { ok: true, pista: respaldo, buffer: bufProc, fuente: "MP3 Local" };
        }
      }
    }

    if (livePendiente) continue;

    // 4. Reproducción 100% fluida desde RAM alineada a frames + prefetch simultáneo del próximo tema
    if (preparado && preparado.ok && preparado.buffer) {
      estadoActual = "sonando";
      lanzarPrefetchSiguiente();
      if (typeof onCambioPista === "function") {
        onCambioPista({ ...preparado.pista, fuente: preparado.fuente, estado: "sonando" });
      }
      await reproducirBufferPaced(preparado.buffer);
      continue;
    }

    // 5. Único caso extremo: sin cola y carpeta MP3 vacía
    estadoActual = "esperando";
    if (typeof onCambioPista === "function") {
      onCambioPista({
        titulo: "K-Nation Radio · Esperando temas",
        artista: "K-Nation Radio",
        cancion: "Esperando temas",
        portada: "",
        origen: "respaldo",
        fuente: "En espera",
        estado: "esperando"
      });
    }
    await reproducirSilencioEspera();
  }
}

// ── Lectura rápida de metadata de playlists con yt-dlp --flat-playlist -J (URL canónica reconstruida + --) ──
function leerPlaylistYtDlp(playlistIdOrUrl) {
  return new Promise((resolve, reject) => {
    const urlCanonica = normalizarUrlPlaylistSegura(playlistIdOrUrl);
    if (!urlCanonica) {
      return reject(new Error("Playlist de YouTube inválida o rechazada por seguridad."));
    }
    const args = [
      "--flat-playlist", "-J", "--no-warnings", "--playlist-end", "60",
      "--cache-dir", DIR_YTDLP_CACHE,
      "--no-js-runtimes", "--js-runtimes", "node"
    ];
    const cFile = prepararArchivoCookies();
    if (cFile) args.push("--cookies", cFile);
    args.push("--", urlCanonica);
    const p = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      matarProceso(p);
      reject(new Error("Timeout leyendo metadata de playlist con yt-dlp."));
    }, 22_000);
    p.stdout.on("data", (d) => { out += String(d); });
    p.stderr.on("data", (d) => { if (err.length < 600) err += String(d); });
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || !out.trim()) return reject(new Error(err.trim() || `yt-dlp exit ${code}`));
      try {
        const j = JSON.parse(out);
        const entries = Array.isArray(j.entries) ? j.entries : [];
        const items = entries
          .filter((e) => e && e.id && /^[a-zA-Z0-9_-]{11}$/.test(e.id))
          .map((e) => ({
            youtubeId: e.id,
            titulo: String(e.title || "Tema K-Pop").trim(),
            artista: String(e.uploader || e.channel || "").replace(/\s*[-–—]\s*Topic$/i, "").trim(),
            portada: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`
          }));
        resolve(items);
      } catch (e) {
        reject(e);
      }
    });
  });
}

function obtenerIp(req) {
  return String((req && (req.ip || req.socket?.remoteAddress)) || "anon").replace(/^::ffff:/, "");
}

// ── Conexión de oyente HTTP continuo (compatible con Android MediaCodec + iOS CoreAudio/AVPlayer) ──
function conectarOyenteHttp(req, res) {
  if (oyentes.size >= MAX_OYENTES) {
    return res.status(503).send("Radio llena por el momento.");
  }
  const ip = obtenerIp(req);
  const actualesIp = oyentesPorIp.get(ip) || 0;
  if (actualesIp >= MAX_OYENTES_POR_IP) {
    return res.status(429).send("Demasiadas conexiones de audio simultáneas desde tu red.");
  }

  try { req.socket?.setNoDelay?.(true); } catch { /* ok */ }

  res.status(200);
  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader("Accept-Ranges", "none");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (res.flushHeaders) res.flushHeaders();

  oyentes.add(res);
  oyentesPorIp.set(ip, actualesIp + 1);
  if (typeof onCambioOyentes === "function") {
    try { onCambioOyentes({ evento: "conectar", ip, actuales: oyentes.size }); } catch { /* ok */ }
  }

  let liberado = false;
  const liberar = () => {
    if (liberado) return;
    liberado = true;
    oyentes.delete(res);
    const n = (oyentesPorIp.get(ip) || 1) - 1;
    if (n <= 0) oyentesPorIp.delete(ip);
    else oyentesPorIp.set(ip, n);
    if (typeof onCambioOyentes === "function") {
      try { onCambioOyentes({ evento: "desconectar", ip, actuales: oyentes.size }); } catch { /* ok */ }
    }
  };
  req.on("close", liberar);
  res.on("close", liberar);

  // Burst inmediato (~48-72 KB) alineado al inicio exacto de un frame MP3 (0xFF 0xFB)
  for (const ch of ringChunks) {
    try { res.write(ch); } catch { liberar(); return; }
  }

  // Si el worker estaba durmiendo sin oyentes, despertarlo al instante
  if (despertarEsperaFn) {
    try { despertarEsperaFn(); } catch { /* ok */ }
  }
  if (estadoActual === "sonando" && !prefetchPromesa && !liveEnCurso) {
    lanzarPrefetchSiguiente();
  }
}

function configurar({
  obtenerSiguiente,
  alCambiarPista,
  alCambiarCola,
  alTerminarLive,
  alCambiarOyentes,
  alEsperarSinOyentes,
  obtenerVolumenLocucionPct
}) {
  proveedorSiguiente = obtenerSiguiente;
  onCambioPista = alCambiarPista;
  onCambioCola = alCambiarCola || null;
  onFinLive = alTerminarLive || null;
  onCambioOyentes = alCambiarOyentes || null;
  onEsperando = alEsperarSinOyentes || null;
  obtenerVolumenLocucion = obtenerVolumenLocucionPct || null;
  bucleWorker().catch((err) => console.error("[Radio Audio] Error fatal en worker:", err));
}

function estadoMotor() {
  return {
    oyentesAudio: oyentes.size,
    maxOyentes: MAX_OYENTES,
    maxOyentesPorIp: MAX_OYENTES_POR_IP,
    bitrateKbps: BITRATE_KBPS,
    tickPacerMs: TICK_PACER_MS,
    estado: estadoActual,
    configAudio: obtenerConfigAudio(),
    liveEnCurso: liveEnCurso ? {
      creadorId: liveEnCurso.creadorId || "",
      creadorNombre: liveEnCurso.creadorNombre || "",
      plataforma: liveEnCurso.plataforma || "",
      url: liveEnCurso.url || "",
      titulo: liveEnCurso.titulo || "",
      inicioTs: liveEnCurso.inicioTs || 0
    } : null,
    prefetchActivo: Boolean(prefetchPromesa),
    proximaPrecargada: pistaPrefetch,
    youtubeEnCooldown: Date.now() < ytBloqueadoHasta,
    cookiesYoutube: Boolean(cookiesMasterTxt),
    cookiesTiktok: Boolean(cookiesTiktokTxt),
    soundcloudHabilitado: String(process.env.RADIO_ENABLE_SOUNDCLOUD || "").toLowerCase() === "true",
    icecastActivo: Boolean(icecastProc),
    icecastConfigurado: Boolean(process.env.RADIO_ICECAST_URL),
    mp3Respaldo: listarMp3Respaldo().length,
    carpetaRespaldo: CARPETA_FALLBACK_DATA
  };
}

module.exports = {
  BITRATE_KBPS,
  TICK_PACER_MS,
  MAX_OYENTES_POR_IP,
  configurar,
  conectarOyenteHttp,
  detenerActual,
  cancelarPrefetch,
  obtenerPistaPrefetchCompleta,
  hayOyentesActivos,
  asegurarPrefetch,
  obtenerConfigAudio,
  actualizarConfigAudio,
  iniciarLive,
  detenerLive,
  controlLive,
  ajustarControlLive,
  crearPistaRespaldo,
  leerPlaylistYtDlp,
  validarTargetYtDlp,
  normalizarUrlPlaylistSegura,
  esUrlLivePermitida,
  estadoMotor,
  listarMp3Respaldo
};
