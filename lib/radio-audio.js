/**
 * Motor de audio continuo 24/7 para K-Nation Radio (/replicaradio).
 * Diseñado para Railway Hobby ($5/mes):
 *  - Máximo 1 par de procesos (yt-dlp + ffmpeg) activo a la vez.
 *  - Cero descargas en disco para pedidos en vivo (piping en memoria yt-dlp -> stdout -> stdin ffmpeg).
 *  - Stream HTTP continuo audio/mpeg a 128 kbps (44.1 kHz, stereo) compartido por todos los oyentes.
 *  - Protección de backpressure por oyente (un cliente lento no traba ni acumula RAM).
 *  - Cascada automática: Plan A (YouTube) -> Plan B (SoundCloud duration > 60s) -> Plan C (MP3 locales).
 *  - Kill ordenado (SIGTERM -> SIGKILL 800ms) en ⏭ / Al aire ya sin cortar la conexión HTTP de los oyentes.
 *  - Salida opcional a Icecast/Shoutcast externo vía RADIO_ICECAST_URL con reconexión automática (backoff 2-5s).
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const cfg = require("./config");
const watchdog = require("./radio-watchdog");

const MAX_OYENTES = Math.max(10, Number(process.env.RADIO_MAX_OYENTES) || 120);
const MAX_BACKPRESSURE_BYTES = 64 * 1024; // 64 KB por cliente lento
const TIMEOUT_ARRANQUE_MS = 22_000;       // Si no produce audio en 22s, aborta y pasa a fallback
const TIMEOUT_PISTA_MS = 12 * 60_000;     // Máximo 12 min por pista para evitar procesos colgados
const MAX_BUFFER_RING = 32 * 1024;        // Últimos 32 KB (~2s) para arranque rápido de nuevos oyentes

const CARPETA_FALLBACK_DATA = path.join(cfg.DATA_DIR, "radio-fallback");
const CARPETA_FALLBACK_REPO = path.join(__dirname, "..", "data", "radio-fallback");

try { fs.mkdirSync(CARPETA_FALLBACK_DATA, { recursive: true }); } catch { /* ok */ }

const oyentes = new Set();
let ringChunks = [];
let ringBytes = 0;

let workerActivo = false;
let proveedorSiguiente = null; // callback () => pista | null
let onCambioPista = null;      // callback (nowPlaying) => void
let procesoActual = null;      // { yt, ff, timers, abortado, motivoAborto }
let icecastProc = null;
let icecastRetryMs = 2000;
let ultimoFallback = "";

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
    } catch { /* ignorar error de lectura */ }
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
  const base = String(nombreArchivo || "").replace(/\.mp3$/i, "").replace(/[_]+/g, " ").trim();
  const partes = base.split(/\s*[-–—]\s*/);
  if (partes.length >= 2) {
    return { artista: partes[0].trim(), titulo: partes.slice(1).join(" - ").trim(), completo: `${partes[0].trim()} — ${partes.slice(1).join(" - ").trim()}` };
  }
  return { artista: "K-Nation Radio", titulo: base || "K-Pop 24/7", completo: base || "K-Pop 24/7" };
}

// ── Broadcaster MP3 en memoria (cero bloqueo por clientes lentos) ──
function difundirChunk(chunk) {
  if (!chunk || !chunk.length) return;

  // Ring buffer pequeño (~2s) para que los oyentes que se conectan empiecen a sonar al instante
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
    // Protección anti-OOM: si un oyente tiene señal muy mala, descartamos su chunk
    if (res.writableLength > MAX_BACKPRESSURE_BYTES) continue;
    try { res.write(chunk); } catch { oyentes.delete(res); }
  }

  // Reenvío opcional a servidor Icecast/Shoutcast externo (si RADIO_ICECAST_URL está configurada)
  if (icecastProc && icecastProc.stdin && !icecastProc.stdin.destroyed && icecastProc.stdin.writableLength < MAX_BACKPRESSURE_BYTES * 2) {
    try { icecastProc.stdin.write(chunk); } catch { /* se reconecta solo */ }
  }
}

// ── Conector opcional a Icecast/Shoutcast externo (reconexión automática 2-5s) ──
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

// ── Limpieza ordenada y garantizada de procesos hijos (sin zombis) ──
function matarProceso(proc) {
  if (!proc || proc.killed) return;
  try { proc.kill("SIGTERM"); } catch { /* ya murió */ }
  const t = setTimeout(() => {
    try { if (proc.exitCode === null && !proc.killed) proc.kill("SIGKILL"); } catch { /* ya murió */ }
  }, 800);
  if (t.unref) t.unref();
}

function detenerActual(motivo = "skip") {
  const act = procesoActual;
  if (!act) return;
  act.abortado = true;
  act.motivoAborto = motivo;
  for (const t of act.timers) clearTimeout(t);
  act.timers.length = 0;
  if (act.yt) {
    try { act.yt.stdout?.unpipe(); } catch {}
    matarProceso(act.yt);
  }
  if (act.ff) {
    try { act.ff.stdin?.end(); } catch {}
    matarProceso(act.ff);
  }
}

// ── Ejecución de 1 pista vía pipe en memoria: yt-dlp -> stdout -> stdin ffmpeg ──
function reproducirPipeYtDlp(target, metaLabel) {
  return new Promise((resolve) => {
    const act = { yt: null, ff: null, timers: [], abortado: false, motivoAborto: "" };
    procesoActual = act;

    let bytesAudio = 0;
    let errYt = "";
    let errFf = "";
    let resuelto = false;

    const finalizar = (resultado) => {
      if (resuelto) return;
      resuelto = true;
      for (const t of act.timers) clearTimeout(t);
      act.timers.length = 0;
      if (act.yt) matarProceso(act.yt);
      if (act.ff) matarProceso(act.ff);
      if (procesoActual === act) procesoActual = null;
      resolve(resultado);
    };

    const argsYt = [
      "--no-playlist",
      "--no-part",
      "--no-cache-dir",
      "--no-warnings",
      "--quiet",
      "-f", "bestaudio[ext=m4a]/bestaudio/best"
    ];
    if (target.startsWith("scsearch")) {
      // Filtro obligatorio para descartar previews de 30s de SoundCloud Go+
      argsYt.push("--match-filter", "duration > 60");
    }
    argsYt.push("-o", "-", target);

    const yt = spawn("yt-dlp", argsYt, { stdio: ["ignore", "pipe", "pipe"] });
    const ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-re",
      "-i", "pipe:0",
      "-vn",
      "-c:a", "libmp3lame",
      "-b:a", "128k",
      "-ar", "44100",
      "-ac", "2",
      "-f", "mp3",
      "pipe:1"
    ], { stdio: ["pipe", "pipe", "pipe"] });

    act.yt = yt;
    act.ff = ff;

    yt.stdout.pipe(ff.stdin);
    yt.stdout.on("error", () => {});
    ff.stdin.on("error", () => {});

    yt.stderr.on("data", (d) => { if (errYt.length < 1000) errYt += String(d); });
    ff.stderr.on("data", (d) => { if (errFf.length < 1000) errFf += String(d); });

    // Timeout de arranque: si en 22s no generó audio, abortamos y caemos al Plan B / respaldo
    const tArranque = setTimeout(() => {
      if (bytesAudio === 0 && !act.abortado) {
        finalizar({ ok: false, abortado: false, error: `Timeout de arranque (${metaLabel}): ${errYt.trim() || "sin datos de audio"}` });
      }
    }, TIMEOUT_ARRANQUE_MS);
    const tMax = setTimeout(() => {
      if (!act.abortado) finalizar({ ok: bytesAudio > 0, abortado: false, error: "" });
    }, TIMEOUT_PISTA_MS);
    act.timers.push(tArranque, tMax);

    ff.stdout.on("data", (chunk) => {
      if (act.abortado) return;
      bytesAudio += chunk.length;
      difundirChunk(chunk);
    });

    yt.on("error", (err) => {
      finalizar({ ok: false, abortado: act.abortado, error: `yt-dlp spawn error: ${err.code || err.message}` });
    });
    ff.on("error", (err) => {
      finalizar({ ok: false, abortado: act.abortado, error: `ffmpeg spawn error: ${err.code || err.message}` });
    });

    ff.on("close", (code) => {
      if (act.abortado) return finalizar({ ok: true, abortado: true, motivo: act.motivoAborto });
      if (bytesAudio > 8192) return finalizar({ ok: true, abortado: false });
      const detalle = errYt.trim() || errFf.trim() || `Exit code ${code}`;
      finalizar({ ok: false, abortado: false, error: detalle });
    });
  });
}

// ── Reproducción de MP3 local de respaldo (o silencio válido si la carpeta está vacía) ──
function reproducirArchivoLocal(rutaMp3) {
  return new Promise((resolve) => {
    const act = { yt: null, ff: null, timers: [], abortado: false, motivoAborto: "" };
    procesoActual = act;
    let resuelto = false;

    const finalizar = (res) => {
      if (resuelto) return;
      resuelto = true;
      for (const t of act.timers) clearTimeout(t);
      act.timers.length = 0;
      if (act.ff) matarProceso(act.ff);
      if (procesoActual === act) procesoActual = null;
      resolve(res);
    };

    const args = rutaMp3
      ? ["-hide_banner", "-loglevel", "error", "-re", "-i", rutaMp3, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-ac", "2", "-f", "mp3", "pipe:1"]
      : ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "8", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "pipe:1"];

    const ff = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    act.ff = ff;

    const tMax = setTimeout(() => { if (!act.abortado) finalizar({ ok: true, abortado: false }); }, TIMEOUT_PISTA_MS);
    act.timers.push(tMax);

    ff.stdout.on("data", (chunk) => {
      if (!act.abortado) difundirChunk(chunk);
    });
    let huboError = false;
    ff.on("error", (err) => {
      huboError = true;
      console.error("[Radio Audio] Error ffmpeg local:", err.message);
      setTimeout(() => finalizar({ ok: false, abortado: act.abortado, error: err.message }), 3000);
    });
    ff.on("close", () => {
      if (!huboError) finalizar({ ok: true, abortado: act.abortado, motivo: act.motivoAborto });
    });
  });
}

// ── Bucle principal 24/7 del Worker ──
async function bucleWorker() {
  if (workerActivo) return;
  workerActivo = true;
  iniciarIcecastSiConfigurado();

  while (workerActivo) {
    // Si no hay oyentes HTTP, ni Icecast configurado, ni pista pendiente en cola/DJ, descansamos para ahorrar CPU/RAM en Railway
    const pista = typeof proveedorSiguiente === "function" ? proveedorSiguiente() : null;
    const hayIcecast = Boolean(process.env.RADIO_ICECAST_URL);

    if (!pista && oyentes.size === 0 && !hayIcecast) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }

    if (pista) {
      if (typeof onCambioPista === "function") onCambioPista(pista);

      // Plan A: YouTube (URL directa o ytsearch1:)
      const targetYt = pista.youtubeId
        ? `https://www.youtube.com/watch?v=${pista.youtubeId}`
        : `ytsearch1:${pista.query || pista.titulo} official audio`;
      const resA = await reproducirPipeYtDlp(targetYt, "YouTube");

      if (resA.abortado) continue;
      if (resA.ok) {
        watchdog.registrarExito();
        continue;
      }

      // Falló Plan A -> Registrar en Watchdog e intentar Plan B: SoundCloud (>60s)
      console.warn(`[Radio Audio] Plan A (YT) falló para "${pista.titulo}": ${resA.error}`);
      await watchdog.registrarFallo({ fuente: "yt-dlp (YouTube)", tema: pista.titulo, error: resA.error });

      const querySc = pista.query || pista.titulo;
      if (querySc) {
        const resB = await reproducirPipeYtDlp(`scsearch1:${querySc}`, "SoundCloud");
        if (resB.abortado) continue;
        if (resB.ok) {
          watchdog.registrarExito();
          continue;
        }
        console.warn(`[Radio Audio] Plan B (SoundCloud) también falló para "${pista.titulo}": ${resB.error}`);
        await watchdog.registrarFallo({ fuente: "yt-dlp (SoundCloud)", tema: pista.titulo, error: resB.error });
      }
      // Si ambos fallaron, cae inmediatamente al Plan C (respaldo local) para nunca quedar en silencio
    }

    // Plan C: Colchón de respaldo local 24/7 (MP3 en data/radio-fallback/)
    const mp3 = elegirMp3Respaldo();
    if (mp3) {
      const info = parsearTituloDesdeArchivo(mp3.nombre);
      if (typeof onCambioPista === "function") {
        onCambioPista({
          titulo: info.completo,
          artista: info.artista,
          cancion: info.titulo,
          portada: "",
          origen: "respaldo",
          fuente: "MP3 Local"
        });
      }
      await reproducirArchivoLocal(mp3.ruta);
    } else {
      if (typeof onCambioPista === "function") {
        onCambioPista({
          titulo: "K-Nation Radio · Esperando temas o MP3 de respaldo",
          artista: "K-Nation Radio",
          cancion: "Esperando temas",
          portada: "",
          origen: "respaldo",
          fuente: "En espera"
        });
      }
      await reproducirArchivoLocal(null);
    }
  }
}

// ── Lectura rápida de metadata de playlists con yt-dlp --flat-playlist -J (sin bajar audio) ──
function leerPlaylistYtDlp(playlistUrl) {
  return new Promise((resolve, reject) => {
    const p = spawn("yt-dlp", ["--flat-playlist", "-J", "--no-warnings", "--playlist-end", "40", playlistUrl], {
      stdio: ["ignore", "pipe", "pipe"]
    });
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
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("icy-name", "K-Nation Radio");
  res.setHeader("icy-br", "128");
  if (res.flushHeaders) res.flushHeaders();

  // Enviar los últimos ~2s del ring buffer para arranque instantáneo en celulares
  for (const c of ringChunks) {
    try { res.write(c); } catch { return; }
  }
  oyentes.add(res);
  // Si el worker estaba en reposo, despertarlo
  if (!workerActivo) bucleWorker().catch((e) => console.error("[Radio Worker]", e));

  req.on("close", () => {
    oyentes.delete(res);
  });
}

function configurar({ obtenerSiguiente, alCambiarPista }) {
  proveedorSiguiente = obtenerSiguiente;
  onCambioPista = alCambiarPista;
  if (!workerActivo) bucleWorker().catch((e) => console.error("[Radio Worker]", e));
}

function estadoMotor() {
  return {
    oyentesAudio: oyentes.size,
    maxOyentes: MAX_OYENTES,
    icecastActivo: Boolean(icecastProc),
    icecastConfigurado: Boolean(process.env.RADIO_ICECAST_URL),
    mp3Respaldo: listarMp3Respaldo().length,
    carpetaRespaldo: CARPETA_FALLBACK_DATA
  };
}

module.exports = {
  configurar,
  conectarOyenteHttp,
  detenerActual,
  leerPlaylistYtDlp,
  listarMp3Respaldo,
  estadoMotor
};
