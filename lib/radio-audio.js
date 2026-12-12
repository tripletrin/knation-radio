/**
 * Motor de audio continuo 24/7 para K-Nation Radio (/replicaradio).
 * Optimizado para Railway Hobby ($5/mes) y reproducción fluida sin cortes:
 *  - Pre-buffer completo en memoria (~3-4 MB por pista, máx. 2 pistas en RAM = ~8 MB).
 *  - Mientras suena la pista N a tasa exacta de 128 kbps (16 KB/s sin jitter), se prepara
 *    en segundo plano la pista N+1 para transición instantánea (0 ms de silencio entre temas).
 *  - Máximo 1 par de procesos (yt-dlp + ffmpeg) activo a la vez, cero archivos en disco
 *    para pedidos en vivo.
 *  - Circuit-breaker inteligente contra el bot-check de YouTube en IPs de datacenter:
 *    si YouTube pide "Sign in to confirm you're not a bot", pasa directo a SoundCloud
 *    (duration > 60s) durante 30 min para no trabar cada canción.
 *  - Soporte opcional de cookies YouTube vía env RADIO_YT_COOKIES_B64 (base64 de cookies.txt).
 *  - Respaldo local 24/7 (MP3 en data/radio-fallback/) si fallan todas las fuentes.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const cfg = require("./config");
const watchdog = require("./radio-watchdog");
const { limpiarTituloKpop, normBusqueda } = require("./util");

const MAX_OYENTES = Math.max(10, Number(process.env.RADIO_MAX_OYENTES) || 120);
const MAX_BACKPRESSURE_BYTES = 64 * 1024;    // 64 KB por cliente lento
const MAX_PISTA_BYTES = 14 * 1024 * 1024;    // Tope 14 MB (~14 min a 128 kbps) por pista en RAM
const TIMEOUT_PREPARAR_MS = 55_000;          // Máximo 55s para descargar+transcodificar 1 pista
const MAX_BUFFER_RING = 48 * 1024;           // Últimos 48 KB (~3s) para arranque fluido de nuevos oyentes
const BYTES_POR_SEGUNDO = 16_000;            // 128 kbps = 16.000 bytes/seg exactos
const TICK_PACER_MS = 100;                   // Emite 1.600 bytes cada 100 ms
const YT_COOLDOWN_MS = 30 * 60_000;          // 30 min de circuit-breaker si YT tira bot-check

const CARPETA_FALLBACK_DATA = path.join(cfg.DATA_DIR, "radio-fallback");
const CARPETA_FALLBACK_REPO = path.join(__dirname, "..", "data", "radio-fallback");
const RUTA_COOKIES_TMP = path.join(os.tmpdir(), "knation-yt-cookies.txt");

try { fs.mkdirSync(CARPETA_FALLBACK_DATA, { recursive: true }); } catch { /* ok */ }

// Si se configuró RADIO_YT_COOKIES_B64 en Railway, la escribimos en /tmp al arrancar
let cookiesPath = "";
function inicializarCookiesYoutube() {
  const b64 = String(process.env.RADIO_YT_COOKIES_B64 || "").trim();
  if (!b64) return;
  try {
    const raw = Buffer.from(b64, "base64").toString("utf8");
    if (raw.includes("youtube.com")) {
      fs.writeFileSync(RUTA_COOKIES_TMP, raw, { mode: 0o600 });
      cookiesPath = RUTA_COOKIES_TMP;
      console.log("[Radio Audio] Cookies de YouTube cargadas desde RADIO_YT_COOKIES_B64.");
    }
  } catch (e) {
    console.warn("[Radio Audio] No se pudo decodificar RADIO_YT_COOKIES_B64:", e.message);
  }
}
inicializarCookiesYoutube();

const oyentes = new Set();
let ringChunks = [];
let ringBytes = 0;

let workerActivo = false;
let proveedorSiguiente = null;
let onCambioPista = null;
let reproduccionActual = null;  // { cancelar: (motivo) => void }
let preparacionActual = null;   // { cancelar: () => void }
let prefetchPromesa = null;     // Promise<{ pista, buffer, fuente } | null>
let pistaPrefetch = null;       // Metadata del tema que ya está en buffer/descargando (bloqueado para transición sin corte)
let prefetchCancelado = false;
let icecastProc = null;
let icecastRetryMs = 2000;
let ultimoFallback = "";
let ytBloqueadoHasta = 0;
let estadoActual = "esperando"; // "esperando" | "buffering" | "sonando"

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

function elegirMp3Respaldo() {
  const lista = listarMp3Respaldo();
  if (!lista.length) return null;
  if (lista.length === 1) return lista[0];
  const filtrados = lista.filter((x) => x.ruta !== ultimoFallback);
  const pool = filtrados.length ? filtrados : lista;
  const elegido = pool[Math.floor(Math.random() * pool.length)];
  ultimoFallback = elegido.ruta;
  return elegido;
}

function parsearTituloDesdeArchivo(nombreArchivo) {
  const info = limpiarTituloKpop(nombreArchivo, "");
  return { artista: info.artista, titulo: info.cancion, completo: info.completo };
}

// ── Plan 0: Busca si la canción pedida ya existe en nuestra biblioteca local de MP3 (/data/radio-fallback/) ──
function buscarMp3LocalCoincidente(pista) {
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
    const textoArch = normBusqueda(`${infoArch.artista} ${infoArch.titulo} ${arch.nombre}`);
    const matchCancion = tokensCancion.every((t) => textoArch.includes(t));
    if (!matchCancion) continue;
    if (!tokensArtista.length || tokensArtista.some((t) => textoArch.includes(t))) {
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
      "-vn", "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-ac", "2",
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
      if (total >= 32 * 1024) fin({ ok: true, buffer: Buffer.concat(chunks, total) });
      else fin({ ok: false, error: "MP3 local vacío o corrupto" });
    });
  });
}

function limpiarQueryBusqueda(pista) {
  const base = String(pista.query || `${pista.artista || ""} ${pista.cancion || ""}` || pista.titulo || "").trim();
  return base
    .replace(/\[[^\]]*(official|mv|m\/v|audio|video|lyric|lyrics|color coded|hd|4k)[^\]]*\]/gi, " ")
    .replace(/\([^)]*(official|mv|m\/v|audio|video|lyric|lyrics|color coded|hd|4k)[^)]*\)/gi, " ")
    .replace(/[—–|•·]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function quitarNoLatin(s) {
  return String(s || "").replace(/[^\x20-\x7E\u00C0-\u024F]/g, " ").replace(/\s+/g, " ").trim();
}

function esErrorBotYoutube(msg) {
  return /sign in to confirm you.?re not a bot|confirm you.?re not a bot|cookies-from-browser|429|too many requests/i.test(String(msg || ""));
}

// ── Broadcaster MP3 en memoria ──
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
  if (!proc || proc.killed) return;
  try { proc.kill("SIGTERM"); } catch { /* ya murió */ }
  const t = setTimeout(() => {
    try { if (proc.exitCode === null && !proc.killed) proc.kill("SIGKILL"); } catch { /* ya murió */ }
  }, 800);
  if (t.unref) t.unref();
}

function cancelarPrefetch() {
  prefetchCancelado = true;
  prefetchPromesa = null;
  pistaPrefetch = null;
  if (preparacionActual) {
    try { preparacionActual.cancelar(); } catch { /* ok */ }
    preparacionActual = null;
  }
}

function detenerActual(motivo = "skip") {
  // Si el DJ forzó un tema nuevo ("dj_ahora") o cargó una playlist nueva, descartamos lo precargado
  if (motivo === "dj_ahora" || motivo === "playlist_dj") {
    cancelarPrefetch();
  }
  if (reproduccionActual) {
    try { reproduccionActual.cancelar(motivo); } catch { /* ok */ }
  }
}

const PALABRAS_REMIX = /\b(remix|sped\s*up|slowed|reverb|nightcore|cover|karaoke|instrumental|8d|mashup|bootleg|piano\s*ver|guitar\s*ver|acoustic\s*ver|fancam|teaser|medley|lo-?fi|flip|edit)\b/i;

function construirRegexTituloRequerido(pista) {
  const limpio = limpiarTituloKpop(pista.titulo || pista.query || "", pista.artista || "");
  const tokens = normBusqueda(pista.cancion || limpio.cancion)
    .split(" ")
    .filter((w) => w.length >= 3 && !/^(feat|ft|ver|version|the|and|for|with|official|audio|video)$/.test(w));
  if (!tokens.length) return "";
  // Exigir que la palabra más distintiva del nombre de la canción aparezca en el título de SoundCloud
  // (evita que al buscar "BTS SWIM" suene "DNA")
  const clave = tokens.sort((a, b) => b.length - a.length)[0];
  return `(?i)${clave.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
}

// ── Descarga + transcodificación rápida a Buffer MP3 128 kbps en memoria (SIN -re) ──
function descargarAMp3Buffer(target, metaLabel, opciones = {}) {
  return new Promise((resolve) => {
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
      "--no-cache-dir",
      "--no-warnings",
      "--quiet",
      "--socket-timeout", "15",
      "-f", "bestaudio[ext=m4a]/bestaudio/best"
    ];
    if (target.startsWith("scsearch")) {
      // Busca hasta 8 resultados, saltea previews <=60s, tracks DRM, remixes/covers no pedidos y canciones que no coincidan con el título
      argsYt.push("--match-filter", "duration > 60", "--max-downloads", "1", "--ignore-errors");
      if (opciones.rechazarRemixes) {
        argsYt.push("--reject-title", "(?i)\\b(remix|sped\\s*up|slowed|reverb|nightcore|cover|karaoke|instrumental|8d|mashup|bootleg|piano\\s*ver|guitar\\s*ver|acoustic\\s*ver|fancam|teaser|medley|lo-?fi|flip|edit)\\b");
      }
      if (opciones.matchTitleRegex) {
        argsYt.push("--match-title", opciones.matchTitleRegex);
      }
    } else {
      argsYt.push("--js-runtimes", "node");
      if (cookiesPath) argsYt.push("--cookies", cookiesPath);
    }
    argsYt.push("-o", "-", target);

    yt = spawn("yt-dlp", argsYt, { stdio: ["ignore", "pipe", "pipe"] });
    ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-i", "pipe:0",
      "-vn",
      "-c:a", "libmp3lame",
      "-b:a", "128k",
      "-ar", "44100",
      "-ac", "2",
      "-f", "mp3",
      "pipe:1"
    ], { stdio: ["pipe", "pipe", "pipe"] });

    yt.stdout.pipe(ff.stdin);
    yt.stdout.on("error", () => {});
    ff.stdin.on("error", () => {});

    yt.stderr.on("data", (d) => { if (errYt.length < 1000) errYt += String(d); });
    ff.stderr.on("data", (d) => { if (errFf.length < 1000) errFf += String(d); });

    const timer = setTimeout(() => {
      if (!resuelto) {
        // Si ya descargó al menos 480 KB (~30s de audio), sirve; si no, abortamos por timeout
        if (totalBytes >= 480 * 1024) {
          finalizar({ ok: true, abortado: false, buffer: Buffer.concat(chunks, totalBytes) });
        } else {
          finalizar({ ok: false, abortado: false, error: `Timeout preparando (${metaLabel}): ${errYt.trim() || "sin datos"}` });
        }
      }
    }, TIMEOUT_PREPARAR_MS);

    ff.stdout.on("data", (chunk) => {
      if (abortado || resuelto) return;
      if (totalBytes + chunk.length > MAX_PISTA_BYTES) {
        // Tope de RAM alcanzado (~14 min): cortamos limpio y usamos lo descargado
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
      // Mínimo ~48 KB (~3s) para considerar que la pista es válida
      if (totalBytes >= 48 * 1024) {
        return finalizar({ ok: true, abortado: false, buffer: Buffer.concat(chunks, totalBytes) });
      }
      const detalle = errYt.trim() || errFf.trim() || `Exit code ${code}`;
      finalizar({ ok: false, abortado: false, error: detalle });
    });
  });
}

// ── Prepara 1 pista en memoria con cascada inteligente (MP3 Local -> SoundCloud/YouTube + anti-remix) ──
async function prepararPistaEnMemoria(pista) {
  // Plan 0: Si ya tenemos esta canción exacta en /data/radio-fallback/, la reproducimos directo (0% remix, 0% DRM)
  const localMatch = buscarMp3LocalCoincidente(pista);
  if (localMatch) {
    const rLocal = await leerMp3LocalABuffer(localMatch.ruta);
    if (rLocal.ok && rLocal.buffer) {
      watchdog.registrarExito();
      return { ok: true, pista, buffer: rLocal.buffer, fuente: "Biblioteca MP3" };
    }
  }

  const preferirSoundCloud =
    String(process.env.RADIO_PRIMARY_SOURCE || "").toLowerCase() === "soundcloud" ||
    (!cookiesPath && Date.now() < ytBloqueadoHasta);

  const limpio = limpiarTituloKpop(pista.titulo || pista.query || "", pista.artista || "");
  const qLimpia = limpiarQueryBusqueda({ ...pista, titulo: limpio.completo, artista: limpio.artista, cancion: limpio.cancion, query: `${limpio.artista} ${limpio.cancion}` });
  const qLatin = quitarNoLatin(qLimpia);
  const rechazarRemixes = !PALABRAS_REMIX.test(pista.titulo || pista.query || "");
  const matchTitleRegex = construirRegexTituloRequerido(pista);

  const intentarYouTube = async () => {
    const targetYt = pista.youtubeId
      ? `https://www.youtube.com/watch?v=${pista.youtubeId}`
      : `ytsearch1:${qLimpia || limpio.completo} official audio`;
    const r = await descargarAMp3Buffer(targetYt, "YouTube");
    if (!r.ok && !r.abortado && esErrorBotYoutube(r.error)) {
      if (Date.now() >= ytBloqueadoHasta) {
        console.warn("[Radio Audio] YouTube pidió bot-check en esta IP; cambiando a SoundCloud prioritario por 30 min.");
      }
      ytBloqueadoHasta = Date.now() + YT_COOLDOWN_MS;
    }
    return { ...r, fuente: "YouTube" };
  };

  const intentarSoundCloud = async () => {
    if (!qLimpia && !qLatin) return { ok: false, abortado: false, error: "Sin texto de búsqueda para SoundCloud", fuente: "SoundCloud" };
    const primera = qLatin.length >= 4 ? qLatin : qLimpia;
    const opts = { rechazarRemixes, matchTitleRegex };
    let r = await descargarAMp3Buffer(`scsearch8:${primera}`, "SoundCloud", opts);
    if (!r.ok && !r.abortado && qLimpia && qLimpia !== primera) {
      r = await descargarAMp3Buffer(`scsearch8:${qLimpia}`, "SoundCloud", opts);
    }
    return { ...r, fuente: "SoundCloud" };
  };

  const orden = preferirSoundCloud ? [intentarSoundCloud, intentarYouTube] : [intentarYouTube, intentarSoundCloud];
  let ultimoError = "";
  let ultimaFuente = "";

  for (const paso of orden) {
    // Si YouTube acaba de quedar en cooldown y ya intentamos SoundCloud, no insistimos con YT
    if (paso === intentarYouTube && !cookiesPath && Date.now() < ytBloqueadoHasta) continue;
    const res = await paso();
    if (res.abortado) return { ok: false, abortado: true };
    if (res.ok && res.buffer) {
      watchdog.registrarExito();
      return { ok: true, pista, buffer: res.buffer, fuente: res.fuente };
    }
    ultimoError = res.error || "Error desconocido";
    ultimaFuente = res.fuente;
    console.warn(`[Radio Audio] ${res.fuente} falló para "${pista.titulo}": ${ultimoError}`);
  }

  // Solo avisamos al Watchdog si fallaron TODAS las fuentes para esta pista
  await watchdog.registrarFallo({
    fuente: `yt-dlp (${ultimaFuente || "YT+SC"})`,
    tema: pista.titulo,
    error: ultimoError
  });
  return { ok: false, abortado: false, error: ultimoError };
}

// ── Pacer exacto a 128 kbps (16.000 B/s) con compensación de drift (cero cortes, casi 0% CPU) ──
function reproducirBufferPaced(buffer) {
  return new Promise((resolve) => {
    let offset = 0;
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
      const objetivo = Math.min(buffer.length, Math.floor(elapsedSec * BYTES_POR_SEGUNDO));
      if (objetivo > offset) {
        const chunk = buffer.subarray(offset, objetivo);
        offset = objetivo;
        difundirChunk(chunk);
      }
      if (offset >= buffer.length) {
        terminar({ ok: true, abortado: false });
      }
    }, TICK_PACER_MS);
    if (timer.unref) timer.unref();
  });
}

// ── Reproducción de MP3 local de respaldo (o silencio válido si la carpeta está vacía) ──
function reproducirArchivoLocal(rutaMp3) {
  return new Promise((resolve) => {
    let resuelto = false;
    let abortado = false;
    let motivoAborto = "";
    let ff = null;

    const finalizar = (res) => {
      if (resuelto) return;
      resuelto = true;
      if (ff) matarProceso(ff);
      if (reproduccionActual && reproduccionActual.cancelar === cancelar) reproduccionActual = null;
      resolve(res);
    };

    const cancelar = (motivo) => {
      abortado = true;
      motivoAborto = motivo;
      finalizar({ ok: true, abortado: true, motivo });
    };
    reproduccionActual = { cancelar };

    const args = rutaMp3
      ? ["-hide_banner", "-loglevel", "error", "-re", "-i", rutaMp3, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-ac", "2", "-f", "mp3", "pipe:1"]
      : ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "5", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "pipe:1"];

    ff = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    ff.stdout.on("data", (chunk) => {
      if (!abortado) difundirChunk(chunk);
    });
    let huboError = false;
    ff.on("error", (err) => {
      huboError = true;
      console.error("[Radio Audio] Error ffmpeg local:", err.message);
      setTimeout(() => finalizar({ ok: false, abortado, error: err.message }), 3000);
    });
    ff.on("close", () => {
      if (!huboError) finalizar({ ok: true, abortado, motivo: motivoAborto });
    });
  });
}

// ── Inicia el prefetch en segundo plano de la próxima pista mientras suena la actual ──
// Si el tema elegido falla (ej. DRM/caído), prueba automáticamente hasta 3 temas seguidos en segundo plano
// para que nunca se rompa el buffer mientras la canción actual sigue sonando.
function lanzarPrefetchSiguiente() {
  if (prefetchPromesa || typeof proveedorSiguiente !== "function") return;
  prefetchCancelado = false;
  prefetchPromesa = (async () => {
    for (let intento = 0; intento < 3; intento++) {
      if (prefetchCancelado) return null;
      const sig = proveedorSiguiente();
      if (!sig) return null;
      pistaPrefetch = {
        id: sig.id || null,
        titulo: sig.titulo || "Tema K-Pop",
        artista: sig.artista || "",
        cancion: sig.cancion || "",
        origen: sig.origen || "dj"
      };
      const res = await prepararPistaEnMemoria(sig);
      if (prefetchCancelado) {
        pistaPrefetch = null;
        return null;
      }
      if (res && res.ok && res.buffer) {
        return res;
      }
      pistaPrefetch = null;
    }
    return null;
  })().catch(() => {
    pistaPrefetch = null;
    return null;
  });
}

// ── Bucle principal 24/7 con pre-buffer encadenado (1 tema adelante siempre listo) ──
async function bucleWorker() {
  if (workerActivo) return;
  workerActivo = true;
  iniciarIcecastSiConfigurado();

  while (workerActivo) {
    const hayIcecast = Boolean(process.env.RADIO_ICECAST_URL);

    // 1. Si ya teníamos el próximo tema precargado en memoria, lo usamos al instante (0 ms gap)
    let preparado = null;
    if (prefetchPromesa) {
      const p = prefetchPromesa;
      prefetchPromesa = null;
      preparado = await p;
      pistaPrefetch = null;
    }

    // 2. Si no había nada precargado, pedimos el siguiente tema de la cola/DJ y lo pre-cargamos completo
    if (!preparado || !preparado.ok) {
      const pista = typeof proveedorSiguiente === "function" ? proveedorSiguiente() : null;
      if (!pista && oyentes.size === 0 && !hayIcecast) {
        estadoActual = "esperando";
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      if (pista) {
        estadoActual = "buffering";
        if (typeof onCambioPista === "function") {
          onCambioPista({ ...pista, estado: "buffering" });
        }
        // Mientras se pre-carga el primer tema, emitimos 1s de silencio MP3 válido si hay oyentes
        // para que la conexión HTTP no haga timeout ni se desconecte
        preparado = await prepararPistaEnMemoria(pista);
        if (preparado && preparado.abortado) continue;
      }
    }

    // 3. Reproducción 100% fluida desde RAM + prefetch simultáneo del tema siguiente
    if (preparado && preparado.ok && preparado.buffer) {
      estadoActual = "sonando";
      // Apenas arranca a sonar este tema, ya empezamos a descargar el siguiente en segundo plano
      lanzarPrefetchSiguiente();
      if (typeof onCambioPista === "function") {
        onCambioPista({ ...preparado.pista, fuente: preparado.fuente, estado: "sonando" });
      }
      await reproducirBufferPaced(preparado.buffer);
      continue;
    }

    // 4. Plan C: Colchón de respaldo local 24/7 (MP3 en data/radio-fallback/)
    const mp3 = elegirMp3Respaldo();
    if (mp3) {
      estadoActual = "sonando";
      const info = parsearTituloDesdeArchivo(mp3.nombre);
      if (typeof onCambioPista === "function") {
        onCambioPista({
          titulo: info.completo,
          artista: info.artista,
          cancion: info.titulo,
          portada: "",
          origen: "respaldo",
          fuente: "MP3 Local",
          estado: "sonando"
        });
      }
      await reproducirArchivoLocal(mp3.ruta);
    } else {
      estadoActual = "esperando";
      if (typeof onCambioPista === "function") {
        onCambioPista({
          titulo: "K-Nation Radio · Esperando temas o MP3 de respaldo",
          artista: "K-Nation Radio",
          cancion: "Esperando temas",
          portada: "",
          origen: "respaldo",
          fuente: "En espera",
          estado: "esperando"
        });
      }
      await reproducirArchivoLocal(null);
    }
  }
}

// ── Lectura rápida de metadata de playlists con yt-dlp --flat-playlist -J (sin bajar audio) ──
function leerPlaylistYtDlp(playlistUrl) {
  return new Promise((resolve, reject) => {
    const args = ["--flat-playlist", "-J", "--no-warnings", "--playlist-end", "40"];
    if (cookiesPath) args.push("--cookies", cookiesPath);
    args.push(playlistUrl);
    const p = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      matarProceso(p);
      reject(new Error("Timeout leyendo metadata de playlist con yt-dlp."));
    }, 18_000);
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

// ── Conexión de oyente HTTP continuo (audio/mpeg 128 kbps) ──
function conectarOyenteHttp(req, res) {
  if (oyentes.size >= MAX_OYENTES) {
    return res.status(503).send("Radio llena por el momento.");
  }
  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("icy-name", "K-Nation Radio");
  res.setHeader("icy-genre", "K-Pop");
  res.setHeader("icy-br", "128");
  if (res.flushHeaders) res.flushHeaders();

  for (const ch of ringChunks) {
    try { res.write(ch); } catch { return; }
  }
  oyentes.add(res);
  req.on("close", () => oyentes.delete(res));
}

function configurar({ obtenerSiguiente, alCambiarPista }) {
  proveedorSiguiente = obtenerSiguiente;
  onCambioPista = alCambiarPista;
  bucleWorker().catch((err) => console.error("[Radio Audio] Error fatal en worker:", err));
}

function estadoMotor() {
  return {
    oyentesAudio: oyentes.size,
    maxOyentes: MAX_OYENTES,
    estado: estadoActual,
    prefetchActivo: Boolean(prefetchPromesa),
    proximaPrecargada: pistaPrefetch,
    youtubeEnCooldown: Date.now() < ytBloqueadoHasta,
    cookiesYoutube: Boolean(cookiesPath),
    icecastActivo: Boolean(icecastProc),
    icecastConfigurado: Boolean(process.env.RADIO_ICECAST_URL),
    mp3Respaldo: listarMp3Respaldo().length,
    carpetaRespaldo: CARPETA_FALLBACK_DATA
  };
}

function asegurarPrefetch() {
  if (estadoActual === "sonando" && !prefetchPromesa && !preparacionActual) {
    lanzarPrefetchSiguiente();
  }
}

module.exports = {
  configurar,
  conectarOyenteHttp,
  detenerActual,
  asegurarPrefetch,
  leerPlaylistYtDlp,
  estadoMotor,
  listarMp3Respaldo
};
