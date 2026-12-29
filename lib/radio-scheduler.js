/**
 * Programador semanal por playlists de YouTube + Locuciones/Separadores para K-Nation Radio.
 *
 * Reglas clave:
 *  - Calendario semanal (Lun–Dom, hora Argentina America/Argentina/Buenos_Aires).
 *  - NUNCA corta una canción que ya está sonando: cuando termina el tema actual, consulta el reloj
 *    y decide si sigue el mismo bloque, arranca uno nuevo (con su locución de entrada si tiene),
 *    dispara un separador periódico, o vuelve al aleatorio de la biblioteca MP3 local.
 *  - Soporta bloques que cruzan medianoche (ej. 22:00 a 02:00).
 *  - Las locuciones subidas se normalizan a MP3 CBR 128 kbps 44.1 kHz stereo (sin Xing/ID3) en DATA_DIR/radio-locuciones/.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const store = require("./radio-store");
const { ErrorValidacion, limpiarTituloKpop } = require("./util");

const CACHE_PLAYLIST_TTL_MS = 6 * 3600_000; // refresca metadata cada 6 horas
const MAX_BLOQUES = 80;
const MAX_LOCUCIONES = 60;

// Estado en RAM de reproducción programada y locuciones
let bloqueEnCursoId = null;
let indicePorBloque = new Map(); // bloqueId -> { ordenIds: [], cursor: 0 }
let cancionesDesdeLocucion = 0;
let ultimaLocucionTs = Date.now();
let indiceLocucionGeneral = 0;
let locucionForzada = null; // { id, nombre, rutaLocal, ... }
let lectorPlaylistFn = null; // inyectado desde radio-demo.js (yt-dlp + fallback RSS)

function configurar({ leerPlaylist }) {
  lectorPlaylistFn = leerPlaylist;
}

const HOSTS_YOUTUBE_VALIDOS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be"
]);

function extraerPlaylistId(input) {
  const s = String(input || "").trim();
  if (!s || s.startsWith("-")) return "";
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (!HOSTS_YOUTUBE_VALIDOS.has(u.hostname.toLowerCase())) return "";
    const list = String(u.searchParams.get("list") || "").trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(list) ? list : "";
  } catch {
    return "";
  }
}

function limpiarTexto(s, max) {
  return String(s || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function diaAnterior(d) {
  return (d + 6) % 7;
}

/** Determina si un bloque está activo en la fecha/hora Argentina dada. */
function bloqueEstaActivoEn(bloque, reloj) {
  if (!bloque || !bloque.activo) return false;
  const dias = Array.isArray(bloque.dias) ? bloque.dias : [];
  const ini = store.parsearHoraAMinutos(bloque.horaInicio);
  const fin = store.parsearHoraAMinutos(bloque.horaFin);
  if (ini === null || fin === null || ini === fin) return false;
  const m = reloj.minutosDelDia;

  if (ini < fin) {
    // Bloque dentro del mismo día (ej. 18:00 -> 20:00)
    return dias.includes(reloj.dia) && m >= ini && m < fin;
  }
  // Bloque que cruza medianoche (ej. 22:00 -> 02:00)
  if (m >= ini && dias.includes(reloj.dia)) return true;
  if (m < fin && dias.includes(diaAnterior(reloj.dia))) return true;
  return false;
}

function bloqueActivoAhora(fecha = new Date()) {
  const db = store.cargarDb();
  const reloj = store.relojArgentina(fecha);
  return db.bloques.find((b) => bloqueEstaActivoEn(b, reloj)) || null;
}

// ── CRUD Bloques del calendario semanal ──
function listarBloques() {
  const db = store.cargarDb();
  const reloj = store.relojArgentina();
  const activo = bloqueActivoAhora();
  return {
    reloj,
    bloqueActivoId: activo ? activo.id : null,
    bloqueEnCursoId,
    bloques: db.bloques.map((b) => ({
      id: b.id,
      titulo: b.titulo,
      dias: b.dias,
      horaInicio: b.horaInicio,
      horaFin: b.horaFin,
      youtubeUrl: b.youtubeUrl,
      playlistId: b.playlistId,
      orden: b.orden || "aleatorio",
      locucionInicioId: b.locucionInicioId || "",
      activo: b.activo !== false,
      cantidadTemas: Array.isArray(b.cacheTemas) ? b.cacheTemas.length : 0,
      cacheTs: b.cacheTs || 0,
      enVivoAhora: Boolean(activo && activo.id === b.id)
    }))
  };
}

async function refrescarPlaylistBloque(bloque) {
  if (typeof lectorPlaylistFn !== "function") return bloque.cacheTemas || [];
  const playlistId = extraerPlaylistId(bloque.playlistId || bloque.youtubeUrl);
  if (!playlistId) throw new ErrorValidacion("Playlist de YouTube inválida.");
  const urlCanonica = `https://www.youtube.com/playlist?list=${playlistId}`;
  bloque.playlistId = playlistId;
  bloque.youtubeUrl = urlCanonica;
  const items = await lectorPlaylistFn(urlCanonica, playlistId);
  bloque.cacheTemas = items.slice(0, 60);
  bloque.cacheTs = Date.now();
  store.guardarDb();
  indicePorBloque.delete(bloque.id);
  return bloque.cacheTemas;
}

async function guardarBloque(body = {}, idExistente = null) {
  const db = store.cargarDb();
  const titulo = limpiarTexto(body.titulo, 60);
  if (!titulo) throw new ErrorValidacion("Poné un título para el bloque (ej. «Zona BTS», «Sección Boy Groups»).");

  const diasRaw = Array.isArray(body.dias) ? body.dias : [];
  const dias = [...new Set(diasRaw.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  if (!dias.length) throw new ErrorValidacion("Elegí al menos un día de la semana.");

  const horaInicio = store.normalizarHora(body.horaInicio);
  const horaFin = store.normalizarHora(body.horaFin);
  if (!horaInicio || !horaFin) throw new ErrorValidacion("Indicá hora de inicio y fin válidas (HH:MM).");
  if (horaInicio === horaFin) throw new ErrorValidacion("La hora de inicio y de fin no pueden ser iguales.");

  const rawUrl = String(body.youtubeUrl || "").trim();
  const playlistId = extraerPlaylistId(rawUrl);
  if (!playlistId) {
    throw new ErrorValidacion("Pegá un link válido de playlist pública de YouTube (https://www.youtube.com/playlist?list=...).");
  }
  const youtubeUrl = `https://www.youtube.com/playlist?list=${playlistId}`;

  const orden = body.orden === "secuencial" ? "secuencial" : "aleatorio";
  const locucionInicioId = String(body.locucionInicioId || "").trim();
  if (locucionInicioId && !db.locuciones.some((l) => l.id === locucionInicioId)) {
    throw new ErrorValidacion("La locución de entrada elegida no existe.");
  }
  const activo = body.activo !== false;

  let bloque;
  let cambioUrl = true;
  if (idExistente) {
    bloque = db.bloques.find((b) => b.id === idExistente);
    if (!bloque) throw new ErrorValidacion("Ese bloque no existe.", 404);
    cambioUrl = bloque.playlistId !== playlistId || !Array.isArray(bloque.cacheTemas) || !bloque.cacheTemas.length;
    Object.assign(bloque, { titulo, dias, horaInicio, horaFin, youtubeUrl, playlistId, orden, locucionInicioId, activo });
  } else {
    if (db.bloques.length >= MAX_BLOQUES) throw new ErrorValidacion(`Máximo ${MAX_BLOQUES} bloques programados.`);
    bloque = {
      id: store.uuid(),
      titulo,
      dias,
      horaInicio,
      horaFin,
      youtubeUrl,
      playlistId,
      orden,
      locucionInicioId,
      activo,
      cacheTemas: [],
      cacheTs: 0
    };
    db.bloques.push(bloque);
  }

  // Cargar/validar temas de YouTube al guardar usando siempre la URL canónica reconstruida
  if (cambioUrl && typeof lectorPlaylistFn === "function") {
    const items = await lectorPlaylistFn(youtubeUrl, playlistId);
    bloque.cacheTemas = items.slice(0, 60);
    bloque.cacheTs = Date.now();
    indicePorBloque.delete(bloque.id);
  }

  store.guardarDb();
  return listarBloques();
}

function borrarBloque(id) {
  const db = store.cargarDb();
  const antes = db.bloques.length;
  db.bloques = db.bloques.filter((b) => b.id !== id);
  if (db.bloques.length === antes) throw new ErrorValidacion("Ese bloque no existe.", 404);
  indicePorBloque.delete(id);
  if (bloqueEnCursoId === id) bloqueEnCursoId = null;
  store.guardarDb();
  return listarBloques();
}

async function recargarBloquePorId(id) {
  const db = store.cargarDb();
  const bloque = db.bloques.find((b) => b.id === id);
  if (!bloque) throw new ErrorValidacion("Ese bloque no existe.", 404);
  await refrescarPlaylistBloque(bloque);
  return listarBloques();
}

const BITRATES_LOC_PERMITIDOS = new Set([64, 80, 96, 112, 128]);
const BITRATE_LOC_RAW = Number(process.env.RADIO_BITRATE_KBPS) || 96;
const BITRATE_LOC_KBPS = BITRATES_LOC_PERMITIDOS.has(BITRATE_LOC_RAW) ? BITRATE_LOC_RAW : 96;
const BYTES_SEG_LOC = (BITRATE_LOC_KBPS * 1000) / 8;

// ── Locuciones / Separadores (subida, normalización MP3 y configuración de frecuencia) ──
function normalizarAudioAMp3(rutaEntrada, rutaSalida) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-i", rutaEntrada,
      "-vn",
      "-c:a", "libmp3lame", "-b:a", `${BITRATE_LOC_KBPS}k`, "-ar", "44100", "-ac", "2",
      "-write_xing", "0", "-id3v2_version", "0", "-reservoir", "0",
      "-f", "mp3",
      rutaSalida
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => {
      try { ff.kill("SIGKILL"); } catch {}
      reject(new Error("Timeout procesando el audio de locución."));
    }, 30_000);
    ff.stderr.on("data", (d) => { if (err.length < 500) err += String(d); });
    ff.on("error", (e) => { clearTimeout(timer); reject(e); });
    ff.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || !fs.existsSync(rutaSalida)) {
        return reject(new ErrorValidacion(`No se pudo procesar ese audio${err ? `: ${err.trim()}` : "."}`));
      }
      const stat = fs.statSync(rutaSalida);
      if (stat.size < 3072) {
        try { fs.unlinkSync(rutaSalida); } catch {}
        return reject(new ErrorValidacion("El archivo de locución quedó vacío o es demasiado corto."));
      }
      const duracionSeg = Math.max(1, Math.round(stat.size / BYTES_SEG_LOC));
      resolve({ bytes: stat.size, duracionSeg });
    });
  });
}

function listarLocuciones() {
  const db = store.cargarDb();
  return {
    config: { ...db.configLocucion },
    cancionesDesdeLocucion,
    locuciones: db.locuciones.map((l) => ({
      ...l,
      existe: fs.existsSync(path.join(store.DIR_LOCUCIONES, l.archivo)),
      audioUrl: `/api/dj/locuciones/${encodeURIComponent(l.id)}/audio`
    }))
  };
}

async function subirLocucion({ nombre, tipo = "general", buffer, extension = ".mp3" }) {
  const db = store.cargarDb();
  if (db.locuciones.length >= MAX_LOCUCIONES) throw new ErrorValidacion(`Máximo ${MAX_LOCUCIONES} locuciones guardadas.`);
  if (!Buffer.isBuffer(buffer) || buffer.length < 1024) throw new ErrorValidacion("El archivo de audio está vacío.");
  if (buffer.length > 20 * 1024 * 1024) throw new ErrorValidacion("El audio no puede superar los 20 MB.");

  const nom = limpiarTexto(nombre, 60) || "Locución K-Nation";
  const tp = tipo === "intro" ? "intro" : "general";
  const id = store.uuid();
  const extSegura = /\.(mp3|wav|m4a|ogg|webm|aac|flac)$/i.test(extension) ? extension.toLowerCase() : ".mp3";
  const tmpIn = path.join(os.tmpdir(), `kn-loc-${id}${extSegura}`);
  const archivoFinal = `${id}.mp3`;
  const rutaFinal = path.join(store.DIR_LOCUCIONES, archivoFinal);

  fs.mkdirSync(store.DIR_LOCUCIONES, { recursive: true });
  fs.writeFileSync(tmpIn, buffer);
  try {
    const { bytes, duracionSeg } = await normalizarAudioAMp3(tmpIn, rutaFinal);
    const loc = {
      id,
      nombre: nom,
      tipo: tp,
      archivo: archivoFinal,
      bytes,
      duracionSeg,
      activo: true,
      creadoEn: new Date().toISOString()
    };
    db.locuciones.push(loc);
    store.guardarDb();
    return { locucion: loc, ...listarLocuciones() };
  } finally {
    try { fs.unlinkSync(tmpIn); } catch {}
  }
}

function actualizarLocucion(id, body = {}) {
  const db = store.cargarDb();
  const loc = db.locuciones.find((l) => l.id === id);
  if (!loc) throw new ErrorValidacion("Esa locución no existe.", 404);
  if (body.nombre !== undefined) {
    const n = limpiarTexto(body.nombre, 60);
    if (n) loc.nombre = n;
  }
  if (body.tipo === "general" || body.tipo === "intro") loc.tipo = body.tipo;
  if (body.activo !== undefined) loc.activo = Boolean(body.activo);
  store.guardarDb();
  return listarLocuciones();
}

function borrarLocucion(id) {
  const db = store.cargarDb();
  const idx = db.locuciones.findIndex((l) => l.id === id);
  if (idx === -1) throw new ErrorValidacion("Esa locución no existe.", 404);
  const [loc] = db.locuciones.splice(idx, 1);
  // Quitar referencia en bloques si la usaban como intro
  for (const b of db.bloques) {
    if (b.locucionInicioId === id) b.locucionInicioId = "";
  }
  const ruta = path.join(store.DIR_LOCUCIONES, loc.archivo);
  try { if (fs.existsSync(ruta)) fs.unlinkSync(ruta); } catch {}
  store.guardarDb();
  return listarLocuciones();
}

function rutaAudioLocucion(id) {
  const db = store.cargarDb();
  const loc = db.locuciones.find((l) => l.id === id);
  if (!loc) throw new ErrorValidacion("Esa locución no existe.", 404);
  const ruta = path.join(store.DIR_LOCUCIONES, loc.archivo);
  if (!fs.existsSync(ruta)) throw new ErrorValidacion("El archivo de audio no está disponible en disco.", 404);
  return { loc, ruta };
}

function actualizarConfigLocucion(body = {}) {
  const db = store.cargarDb();
  const c = db.configLocucion;
  if (body.activo !== undefined) c.activo = Boolean(body.activo);
  if (body.modo === "canciones" || body.modo === "minutos") c.modo = body.modo;
  if (body.cadaCanciones !== undefined) {
    const n = Math.floor(Number(body.cadaCanciones));
    if (n >= 1 && n <= 50) c.cadaCanciones = n;
  }
  if (body.cadaMinutos !== undefined) {
    const n = Math.floor(Number(body.cadaMinutos));
    if (n >= 2 && n <= 180) c.cadaMinutos = n;
  }
  store.guardarDb();
  return listarLocuciones();
}

function crearPistaLocucion(loc, programa = "K-Nation Radio 24/7") {
  const ruta = path.join(store.DIR_LOCUCIONES, loc.archivo);
  if (!fs.existsSync(ruta)) return null;
  return {
    titulo: `🎙️ ${loc.nombre}`,
    artista: "K-Nation Radio",
    cancion: loc.nombre,
    portada: "",
    rutaLocal: ruta,
    origen: "locucion",
    fuente: "Locución",
    programa,
    locucionId: loc.id
  };
}

function programarLocucionManual(id) {
  const { loc } = rutaAudioLocucion(id);
  const bloque = bloqueActivoAhora();
  locucionForzada = crearPistaLocucion(loc, bloque ? bloque.titulo : "K-Nation Radio 24/7");
  return locucionForzada;
}

// ── Decisión de siguiente pista (llamado por radio-demo.js al terminar cada canción) ──
function registrarCancionReproducida(pista) {
  if (!pista) return;
  if (pista.origen === "locucion") {
    cancionesDesdeLocucion = 0;
    ultimaLocucionTs = Date.now();
  } else if (pista.origen !== "live") {
    cancionesDesdeLocucion++;
  }
}

function tomarLocucionPendiente(programaActual) {
  if (locucionForzada) {
    const p = locucionForzada;
    locucionForzada = null;
    return p;
  }
  const db = store.cargarDb();
  const cfg = db.configLocucion;
  if (!cfg || !cfg.activo) return null;

  const generales = db.locuciones.filter((l) => l.activo && l.tipo === "general" && fs.existsSync(path.join(store.DIR_LOCUCIONES, l.archivo)));
  if (!generales.length) return null;

  const tocaPorCanciones = cfg.modo === "canciones" && cancionesDesdeLocucion >= (cfg.cadaCanciones || 4);
  const tocaPorMinutos = cfg.modo === "minutos" && (Date.now() - ultimaLocucionTs) >= (cfg.cadaMinutos || 15) * 60_000;
  if (!tocaPorCanciones && !tocaPorMinutos) return null;

  const elegida = generales[indiceLocucionGeneral % generales.length];
  indiceLocucionGeneral++;
  cancionesDesdeLocucion = 0;
  ultimaLocucionTs = Date.now();
  return crearPistaLocucion(elegida, programaActual);
}

function elegirSiguienteTemaDeBloque(bloque) {
  const temas = Array.isArray(bloque.cacheTemas) ? bloque.cacheTemas : [];
  if (!temas.length) return null;

  // Refresco silencioso en segundo plano si el cache expiró
  if (Date.now() - (bloque.cacheTs || 0) > CACHE_PLAYLIST_TTL_MS && typeof lectorPlaylistFn === "function") {
    refrescarPlaylistBloque(bloque).catch(() => {});
  }

  let est = indicePorBloque.get(bloque.id);
  if (!est || est.cursor >= est.orden.length) {
    const orden = temas.map((_, i) => i);
    if (bloque.orden !== "secuencial") {
      for (let i = orden.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [orden[i], orden[j]] = [orden[j], orden[i]];
      }
    }
    est = { orden, cursor: 0 };
    indicePorBloque.set(bloque.id, est);
  }

  const tema = temas[est.orden[est.cursor++]];
  if (!tema) return null;
  const fmt = limpiarTituloKpop(tema.titulo || "", tema.artista || "");
  return {
    titulo: tema.titulo || fmt.completo,
    artista: tema.artista || fmt.artista,
    cancion: tema.cancion || fmt.cancion,
    portada: tema.portada || (tema.youtubeId ? `https://i.ytimg.com/vi/${tema.youtubeId}/hqdefault.jpg` : ""),
    youtubeId: tema.youtubeId || "",
    query: tema.titulo || fmt.completo,
    origen: "programado",
    programa: bloque.titulo,
    bloqueId: bloque.id
  };
}

/**
 * Devuelve la próxima pista programada (locución o tema del bloque semanal activo)
 * o `null` si no hay bloque activo ni locución pendiente (en cuyo caso suena el aleatorio local).
 */
function obtenerSiguienteProgramado() {
  const bloque = bloqueActivoAhora();
  const programaNombre = bloque ? bloque.titulo : "K-Nation Radio 24/7";

  // 1. Si arrancó un bloque nuevo que tiene locución de entrada, dispararla primero (sin cortar la canción previa)
  if (bloque && bloque.id !== bloqueEnCursoId) {
    bloqueEnCursoId = bloque.id;
    if (bloque.locucionInicioId) {
      const db = store.cargarDb();
      const loc = db.locuciones.find((l) => l.id === bloque.locucionInicioId && l.activo);
      if (loc) {
        const pistaIntro = crearPistaLocucion(loc, bloque.titulo);
        if (pistaIntro) {
          cancionesDesdeLocucion = 0;
          ultimaLocucionTs = Date.now();
          return pistaIntro;
        }
      }
    }
  } else if (!bloque && bloqueEnCursoId !== null) {
    bloqueEnCursoId = null;
  }

  // 2. Locución manual forzada o separador general periódico
  const locPend = tomarLocucionPendiente(programaNombre);
  if (locPend) return locPend;

  // 3. Tema del bloque semanal activo (si tiene temas cargados)
  if (bloque) {
    return elegirSiguienteTemaDeBloque(bloque);
  }

  return null;
}

/**
 * Devuelve las próximas canciones que van a sonar en el bloque programado activo
 * (sin consumir el cursor), para mostrarlas tanto en /dj como en "A continuación" de oyentes.
 */
function obtenerProximasDelBloque(limite = 10) {
  const bloque = bloqueActivoAhora();
  if (!bloque) return [];
  const temas = Array.isArray(bloque.cacheTemas) ? bloque.cacheTemas : [];
  if (!temas.length) return [];

  let est = indicePorBloque.get(bloque.id);
  if (!est || est.cursor >= est.orden.length) {
    const orden = temas.map((_, i) => i);
    if (bloque.orden !== "secuencial") {
      for (let i = orden.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [orden[i], orden[j]] = [orden[j], orden[i]];
      }
    }
    est = { orden, cursor: 0 };
    indicePorBloque.set(bloque.id, est);
  }

  const out = [];
  const max = Math.min(limite, temas.length);
  for (let k = 0; k < max; k++) {
    const idx = est.orden[(est.cursor + k) % est.orden.length];
    const tema = temas[idx];
    if (!tema) continue;
    const fmt = limpiarTituloKpop(tema.titulo || "", tema.artista || "");
    out.push({
      titulo: tema.titulo || fmt.completo,
      artista: tema.artista || fmt.artista,
      cancion: tema.cancion || fmt.cancion,
      youtubeId: tema.youtubeId || "",
      programa: bloque.titulo,
      origen: "programado"
    });
  }
  return out;
}

module.exports = {
  configurar,
  bloqueActivoAhora,
  listarBloques,
  guardarBloque,
  borrarBloque,
  recargarBloquePorId,
  listarLocuciones,
  subirLocucion,
  actualizarLocucion,
  borrarLocucion,
  rutaAudioLocucion,
  actualizarConfigLocucion,
  programarLocucionManual,
  registrarCancionReproducida,
  obtenerSiguienteProgramado,
  obtenerProximasDelBloque,
  tomarLocucionPendiente
};
