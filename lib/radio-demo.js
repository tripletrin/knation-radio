/**
 * Cerebro de K-Nation Radio 24/7 (tienda www.knation.com.ar y portal /dj).
 * Coordina:
 *  - Jerarquía de prioridades:
 *      0. Live en vivo de Creador (Twitch / TikTok vía Discord /envivo o Portal DJ — corte inmediato)
 *      1. Pista forzada DJ
 *      2. Cola manual DJ
 *      3. Locuciones (entrada de bloque / separadores periódicos) + Calendario semanal de playlists YouTube
 *      4. Colchón MP3 local aleatorio (/data/radio-fallback/)
 *  - Motor de audio continuo (lib/radio-audio.js) + Watchdog (lib/radio-watchdog.js)
 *  - Chat en vivo con bloqueo de links/apodos reservados, moderación desde /dj,
 *    topes de SSE por IP y separación estricta entre estado público sanitizado y estado interno DJ.
 */
const { ErrorValidacion, limpiarTituloKpop } = require("./util");
const radioAudio = require("./radio-audio");
const watchdog = require("./radio-watchdog");
const radioStore = require("./radio-store");
const radioScheduler = require("./radio-scheduler");
const radioDiscord = require("./radio-discord");
const radioReportes = require("./radio-reportes");
const radioModeracion = require("./radio-moderacion");

const MAX_MENSAJES = 60;
const MAX_COLA = 40;
const MAX_SSE = Math.max(10, Number(process.env.RADIO_MAX_SSE) || 1500);
const MAX_SSE_POR_IP = Math.max(1, Number(process.env.RADIO_MAX_SSE_IP) || 5);
const CACHE_ESTADO_PUBLICO_MS = 2500;
const COLORES_APODO = ["#c2255c", "#2b7bb9", "#9c36b5", "#0c8599", "#d63384", "#3b5bdb"];

const HOSTS_YOUTUBE_VALIDOS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be"
]);

function horaAhora() {
  return new Date().toLocaleTimeString("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Argentina/Buenos_Aires"
  });
}

const mensajes = [
  {
    id: 1,
    tipo: "sistema",
    apodo: "K-Nation Radio",
    color: "#2b7bb9",
    texto: "¡Bienvenidos a K-Nation Radio 24/7! Cambiá tu apodo y sumate al chat en vivo.",
    hora: horaAhora()
  }
];
const cola = [];
let pistaForzadaDj = null;
let liveActivo = null;
let programaManualDj = "";
let chatPausado = false;

let seqMsg = 2;
let seqCola = 1;
const clientesSsePublico = new Set();
const clientesSseDj = new Set();
const ssePorIp = new Map();
const ipPorMensaje = new Map(); // privado en RAM (nunca se expone a clientes)

let cacheEstadoPublico = { ts: 0, payload: null };

function invalidarCachePublico() {
  cacheEstadoPublico.ts = 0;
  cacheEstadoPublico.payload = null;
}

const alAire = {
  programa: "K-Nation Radio 24/7",
  titulo: "K-Nation Radio · En vivo",
  artista: "K-Nation Radio",
  cancion: "En vivo 24/7",
  portada: "",
  origen: "respaldo", // "live" | "dj" | "programado" | "locucion" | "respaldo"
  youtubeId: "",
  query: "",
  inicioTs: Date.now(),
  estado: "sonando",
  botActivo: false
};

function limpiarTexto(s, max) {
  return String(s || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function normClave(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0000-\u001f\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function colorParaApodo(apodo) {
  let h = 0;
  for (let i = 0; i < apodo.length; i++) h = (h * 31 + apodo.charCodeAt(i)) >>> 0;
  return COLORES_APODO[h % COLORES_APODO.length];
}

function parsearUrlYoutubeSegura(input) {
  const s = String(input || "").trim();
  if (!s || s.startsWith("-")) return { videoId: "", playlistId: "", esUrlValida: false };
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) {
    return { videoId: s, playlistId: "", esUrlValida: true };
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      return { videoId: "", playlistId: "", esUrlValida: false };
    }
    const host = u.hostname.toLowerCase();
    if (!HOSTS_YOUTUBE_VALIDOS.has(host)) {
      return { videoId: "", playlistId: "", esUrlValida: false };
    }
    const listRaw = String(u.searchParams.get("list") || "").trim();
    const playlistId = /^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(listRaw) ? listRaw : "";

    let videoId = "";
    if (host === "youtu.be") {
      const seg = u.pathname.replace(/^\/+/, "").split("/")[0] || "";
      if (/^[a-zA-Z0-9_-]{11}$/.test(seg)) videoId = seg;
    } else {
      const vParam = String(u.searchParams.get("v") || "").trim();
      if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
        videoId = vParam;
      } else {
        const mPath = u.pathname.match(/^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/);
        if (mPath) videoId = mPath[1];
      }
    }
    return {
      videoId,
      playlistId,
      esPlaylistRuta: /^\/playlist\b/i.test(u.pathname),
      esUrlValida: Boolean(videoId || playlistId)
    };
  } catch {
    return { videoId: "", playlistId: "", esUrlValida: false };
  }
}

function decodificarXml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function separarArtistaYCancion(tituloCompleto, artistaFallback) {
  const partes = String(tituloCompleto || "").split(/\s*[—–\-]\s*/);
  if (partes.length >= 2) {
    return { artista: partes[0].trim(), cancion: partes.slice(1).join(" - ").trim() };
  }
  return { artista: artistaFallback || "K-Nation Radio", cancion: String(tituloCompleto || "En vivo").trim() };
}

function formatearArtistaYTitulo(tituloRaw, autorRaw) {
  return limpiarTituloKpop(tituloRaw, autorRaw);
}

async function obtenerMetaYoutube(videoId) {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ""))) return null;
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const j = await r.json();
    const fmt = formatearArtistaYTitulo(j.title || "", j.author_name || "");
    return {
      ...fmt,
      portada: j.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
    };
  } catch {
    return null;
  }
}

async function obtenerItemsPlaylistRss(playlistId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(String(playlistId || ""))) {
    throw new ErrorValidacion("ID de playlist de YouTube inválido.");
  }
  const url = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    throw new ErrorValidacion("No se pudo leer esa playlist de YouTube. Asegurate de que sea pública (no privada ni Mix automático).");
  }
  const xml = await r.text();
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
  const items = [];
  for (const m of entries) {
    const bloque = m[1];
    const vidM = bloque.match(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/);
    const titM = bloque.match(/<title>([\s\S]*?)<\/title>/);
    const autM = bloque.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/);
    if (!vidM) continue;
    const fmt = formatearArtistaYTitulo(
      decodificarXml(titM ? titM[1] : ""),
      decodificarXml(autM ? autM[1] : "")
    );
    items.push({
      youtubeId: vidM[1],
      titulo: fmt.completo,
      artista: fmt.artista,
      cancion: fmt.cancion,
      portada: `https://i.ytimg.com/vi/${vidM[1]}/hqdefault.jpg`
    });
  }
  if (!items.length) {
    throw new ErrorValidacion("La playlist no devolvió canciones públicas. Probá con una playlist pública de YouTube.");
  }
  return items;
}

async function obtenerItemsPlaylist(_rawUrl, playlistId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{9,79}$/.test(String(playlistId || ""))) {
    throw new ErrorValidacion("ID de playlist de YouTube inválido.");
  }
  const urlCanonica = `https://www.youtube.com/playlist?list=${playlistId}`;
  // Primero intentar yt-dlp --flat-playlist -J con URL canónica reconstruida y separador --
  try {
    const items = await radioAudio.leerPlaylistYtDlp(urlCanonica);
    if (items && items.length) {
      return items.map((x) => {
        const fmt = formatearArtistaYTitulo(x.titulo, x.artista);
        return {
          youtubeId: x.youtubeId,
          titulo: fmt.completo,
          artista: fmt.artista,
          cancion: fmt.cancion,
          portada: x.portada
        };
      });
    }
  } catch { /* fallback a RSS XML */ }
  return obtenerItemsPlaylistRss(playlistId);
}

// Conectar el lector de playlists YouTube al scheduler semanal
radioScheduler.configurar({ leerPlaylist: obtenerItemsPlaylist });

function escribirSseSet(setClientes, evento, payload) {
  if (!setClientes.size) return;
  const linea = `event: ${evento}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of [...setClientes]) {
    try { res.write(linea); } catch { setClientes.delete(res); }
  }
}

function emitirComun(evento, payload) {
  escribirSseSet(clientesSsePublico, evento, payload);
  escribirSseSet(clientesSseDj, evento, payload);
}

function emitirEstadoAire() {
  invalidarCachePublico();
  if (clientesSsePublico.size > 0) {
    escribirSseSet(clientesSsePublico, "aire", snapAirePublico());
  }
  if (clientesSseDj.size > 0) {
    escribirSseSet(clientesSseDj, "aire", snapAireCompleto());
  }
}

function publicarChatSistema(apodo, texto, color = "#2b7bb9") {
  const msg = { id: seqMsg++, tipo: "sistema", apodo, color, texto, hora: horaAhora() };
  mensajes.push(msg);
  if (mensajes.length > MAX_MENSAJES) mensajes.shift();
  invalidarCachePublico();
  emitirComun("chat", msg);
}

/**
 * Snapshot completo EXCLUSIVO para el Portal DJ autenticado (/api/dj/* y /api/dj/stream).
 */
function snapAireCompleto() {
  const motor = radioAudio.estadoMotor();
  const bloque = radioScheduler.bloqueActivoAhora();
  return {
    ...alAire,
    chatPausado,
    nowPlaying: {
      titulo: alAire.titulo,
      artista: alAire.artista,
      cancion: alAire.cancion,
      portada: alAire.portada,
      origen: alAire.origen,
      programa: alAire.programa
    },
    liveActivo: (liveActivo || motor.liveEnCurso) ? { ...(liveActivo || motor.liveEnCurso), control: radioAudio.controlLive() } : null,
    bloqueActivo: bloque ? {
      id: bloque.id,
      titulo: bloque.titulo,
      horaInicio: bloque.horaInicio,
      horaFin: bloque.horaFin,
      cantidadTemas: Array.isArray(bloque.cacheTemas) ? bloque.cacheTemas.length : 0
    } : null,
    relojArgentina: radioStore.relojArgentina(),
    configAudio: radioAudio.obtenerConfigAudio(),
    locucionForzada: radioScheduler.obtenerLocucionForzadaInfo(),
    cola: [...cola],
    proximasProgramadas: radioScheduler.obtenerProximasDelBloque(15),
    motor,
    watchdog: watchdog.estado(),
    servidorTs: Date.now()
  };
}

/**
 * Snapshot público sanitizado para oyentes de la tienda (CERO rutas internas, cookies, URLs privadas ni stderr de yt-dlp).
 */
function snapAirePublico() {
  const motor = radioAudio.estadoMotor();
  const pre = motor.proximaPrecargada;
  const prog = radioScheduler.obtenerProximasDelBloque(4);
  const proximas = [];
  const sumarProxima = (item) => {
    if (!item || !item.titulo || item.origen === "locucion") return;
    if (proximas.length < 3 && !proximas.some((x) => x.titulo === item.titulo)) {
      proximas.push({
        titulo: item.titulo,
        artista: item.artista || "",
        cancion: item.cancion || "",
        origen: item.origen || "programado"
      });
    }
  };
  sumarProxima(pre);
  cola.forEach(sumarProxima);
  prog.forEach(sumarProxima);

  return {
    programa: alAire.programa,
    titulo: alAire.titulo,
    artista: alAire.artista,
    cancion: alAire.cancion,
    portada: alAire.portada,
    origen: alAire.origen,
    inicioTs: alAire.inicioTs,
    estado: alAire.estado,
    chatPausado,
    bienvenida: radioScheduler.obtenerInfoBienvenidaPublica(),
    nowPlaying: {
      titulo: alAire.titulo,
      artista: alAire.artista,
      cancion: alAire.cancion,
      portada: alAire.portada,
      origen: alAire.origen,
      programa: alAire.programa
    },
    proximas,
    servidorTs: Date.now()
  };
}

function totalConectadosVisibles() {
  const motor = radioAudio.estadoMotor();
  return Math.max(clientesSsePublico.size, motor.oyentesAudio || 0);
}

function estadoPublico() {
  const ahora = Date.now();
  if (cacheEstadoPublico.payload && ahora - cacheEstadoPublico.ts < CACHE_ESTADO_PUBLICO_MS) {
    return cacheEstadoPublico.payload;
  }
  const payload = {
    chatPausado,
    conectados: totalConectadosVisibles(),
    mensajes: [...mensajes],
    alAire: snapAirePublico()
  };
  cacheEstadoPublico = { ts: ahora, payload };
  return payload;
}

function esDuplicadoEnCola(youtubeId, query) {
  const qn = normClave(query);
  if (youtubeId && alAire.youtubeId === youtubeId && alAire.origen !== "respaldo") return true;
  if (qn && normClave(alAire.titulo) === qn && alAire.origen !== "respaldo") return true;
  const pre = radioAudio.estadoMotor().proximaPrecargada;
  if (pre && qn && normClave(pre.titulo) === qn) return true;
  return cola.some((c) => (youtubeId && c.youtubeId === youtubeId) || (qn && normClave(c.titulo) === qn));
}

// ── Prioridad 0: Retransmisión en vivo de Creador (corte inmediato sin desconectar oyentes) ──
function iniciarLiveCreador({ creador, plataforma, url, tituloExtra = "", silencioso = false }) {
  const platNombre = plataforma === "twitch" ? "Twitch" : "TikTok Live";
  const nombreCreador = (creador && creador.nombre) || "Creador K-Nation";
  const usuario = plataforma === "twitch"
    ? ((creador && creador.twitchUsuario) || "")
    : ((creador && creador.tiktokUsuario) || "");
  const titulo = tituloExtra
    ? `🔴 EN VIVO: ${nombreCreador} — ${tituloExtra}`
    : `🔴 EN VIVO: ${nombreCreador} (${platNombre})`;
  const liveInfo = {
    liveUid: radioStore.uuid(),
    creadorId: (creador && creador.id) || "",
    creadorNombre: nombreCreador,
    usuario,
    plataforma,
    url,
    titulo,
    artista: nombreCreador,
    cancion: tituloExtra || `En vivo en ${platNombre}`,
    programa: `🔴 LIVE · ${nombreCreador}`,
    fuente: platNombre,
    inicioTs: Date.now()
  };
  liveActivo = liveInfo;
  radioAudio.iniciarLive(liveInfo);
  if (!silencioso) {
    publicarChatSistema("🔴 EN VIVO", `${nombreCreador} salió al aire desde ${platNombre}${tituloExtra ? `: ${tituloExtra}` : ""}`, "#e03131");
    radioDiscord.notificarWebhookLive(`🔴 **${nombreCreador}** salió al aire en **K-Nation Radio** desde **${platNombre}**${tituloExtra ? ` — *${tituloExtra}*` : ""}!`);
  }
  emitirEstadoAire();
  return snapAireCompleto();
}

function liveDeCreador(id) {
  const l = liveActivo || radioAudio.estadoMotor().liveEnCurso;
  return l && l.creadorId === id ? l : null;
}

function controlarLive(cambios) {
  radioAudio.ajustarControlLive(cambios || {});
  emitirEstadoAire();
  return snapAireCompleto();
}

function detenerLive(motivo = "dj") {
  const prev = liveActivo;
  liveActivo = null;
  radioAudio.detenerLive(motivo);
  if (prev) {
    publicarChatSistema("📻 K-Nation Radio", `Finalizó el vivo de ${prev.creadorNombre}. Volvemos a la programación musical.`, "#2b7bb9");
  }
  emitirEstadoAire();
  return snapAireCompleto();
}

function dispararLocucion(id, { ahora = false } = {}) {
  radioScheduler.programarLocucionManual(id);
  if (ahora) {
    radioAudio.detenerActual("locucion_dj");
  } else {
    // Si ya había un tema precargado, reintegrarlo y precargar la locución forzada para que suene apenas termina el tema actual
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    if (pre && pre.origen !== "locucion") {
      radioAudio.cancelarPrefetch();
      if (pre.origen === "dj") cola.unshift(pre);
      else if (pre.origen === "programado") radioScheduler.reintegrarTemaAlFrente(pre);
    }
    radioAudio.asegurarPrefetch({ reemplazarRespaldo: true });
  }
  emitirEstadoAire();
  return snapAireCompleto();
}

function cancelarLocucionManual() {
  const pre = radioAudio.obtenerPistaPrefetchCompleta();
  if (pre && pre.origen === "locucion") {
    radioAudio.cancelarPrefetch();
    radioAudio.asegurarPrefetch();
  }
  const data = radioScheduler.cancelarLocucionManual();
  emitirEstadoAire();
  return data;
}

function actualizarConfigAudio(cambios) {
  const res = radioAudio.actualizarConfigAudio(cambios || {});
  emitirEstadoAire();
  return res;
}

// ── Conexión con el Worker de Audio 24/7 ──
radioAudio.configurar({
  obtenerSiguiente({ hayOyentes = true } = {}) {
    if (pistaForzadaDj) {
      const p = pistaForzadaDj;
      pistaForzadaDj = null;
      return p;
    }
    if (cola.length > 0) {
      const locAntes = radioScheduler.tomarLocucionPendiente(alAire.programa, { hayOyentes });
      if (locAntes) return locAntes;
      return cola.shift();
    }
    const programada = radioScheduler.obtenerSiguienteProgramado({ hayOyentes });
    if (programada) return programada;
    return null; // radio-audio.js reproduce automáticamente el colchón MP3 local
  },
  alCambiarCola() {
    emitirEstadoAire();
  },
  alCambiarOyentes({ evento, ip, actuales }) {
    if (evento === "conectar") {
      radioReportes.registrarConexionOyente({ ip, actuales });
    } else {
      radioReportes.registrarDesconexionOyente({ actuales });
    }
    emitirComun("online", { conectados: totalConectadosVisibles() });
  },
  alEsperarSinOyentes() {
    radioScheduler.pausarRelojLocucion();
    radioReportes.registrarFinPistaActual();
  },
  obtenerVolumenLocucionPct() {
    return radioScheduler.obtenerVolumenLocucionPct();
  },
  alCambiarPista(pista) {
    alAire.titulo = pista.titulo || "K-Nation Radio";
    alAire.artista = pista.artista || "K-Nation Radio";
    alAire.cancion = pista.cancion || pista.titulo || "En vivo";
    alAire.portada = pista.portada || "";
    alAire.origen = pista.origen || "respaldo";
    alAire.youtubeId = pista.youtubeId || "";
    alAire.query = pista.query || "";
    alAire.inicioTs = Date.now();
    alAire.estado = pista.estado || "sonando";

    if (pista.programa) {
      alAire.programa = pista.programa;
    } else {
      const bloque = radioScheduler.bloqueActivoAhora();
      alAire.programa = (bloque && bloque.titulo) || programaManualDj || "K-Nation Radio 24/7";
    }

    if (alAire.estado === "sonando") {
      radioScheduler.registrarCancionReproducida(pista);
      const oyentesAhora = radioAudio.estadoMotor().oyentesAudio || 0;
      radioReportes.registrarInicioPista({ ...pista, programa: alAire.programa }, oyentesAhora);
      if (pista.origen === "dj") {
        publicarChatSistema("DJ K-Nation", `🎧 Ahora al aire: ${alAire.titulo}`, "#d63384");
      }
    }
    emitirEstadoAire();
  },
  alTerminarLive(live, res) {
    const fueReemplazado = Boolean(liveActivo && live && liveActivo.liveUid && live.liveUid && liveActivo.liveUid !== live.liveUid);
    if (!fueReemplazado) {
      liveActivo = null;
      radioReportes.registrarFinPistaActual();
    }
    if (!fueReemplazado && res && !res.ok && !res.abortado) {
      publicarChatSistema("⚠️ Live", `No se pudo mantener la conexión con el vivo de ${live.creadorNombre}. Volvemos a la música.`, "#d97706");
      const detalle = res.error ? ` (${res.error.slice(0, 120)})` : "";
      radioDiscord.notificarWebhookLive(`⚠️ Se cortó o no se pudo conectar el vivo de **${live.creadorNombre}**${detalle}. La radio volvió a la programación musical.`);
    } else if (!fueReemplazado && res && res.ok && !res.abortado) {
      publicarChatSistema("📻 K-Nation Radio", `Finalizó el vivo de ${live.creadorNombre}. Volvemos a la programación musical.`, "#2b7bb9");
    }
    emitirEstadoAire();
  }
});

// ── Validaciones de seguridad del Chat Público (apodos reservados y anti-links/phishing) ──
function esApodoReservado(apodoRaw) {
  const norm = String(apodoRaw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t");
  const compacto = norm.replace(/[^a-z0-9]+/g, "");
  if (/(knation|admin|administrador|moderador|staff|soporte|oficial|sistema|helpdesk)/.test(compacto)) {
    return true;
  }
  const palabras = norm.replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return palabras.some((p) => /^(dj|mod|mods|bot|owner|root|ceo)$/.test(p));
}

const REGEX_LINK_PROTOCOLO = /https?:\/\/|ftp:\/\/|\bwww\.|https?\s*:\s*\/\//i;
const REGEX_LINK_SHORTENERS = /\b(wa\.me|t\.me|bit\.ly|tinyurl\.com|discord\.gg|discordapp\.com|linktr\.ee|goo\.gl|cutt\.ly|is\.gd|youtu\.be)\b/i;
const REGEX_LINK_DOMINIO = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(com|ar|net|org|io|gg|tv|me|app|dev|xyz|info|biz|co|link|shop|store|site|online|club|vip|top|live|ly|gl|ru|cn|tk|ml|ga|cf)(?:\.[a-z]{2,3})?(?:\/\S*)?\b/i;
const REGEX_LINK_OFUSCADO = /\b[a-z0-9-]{2,}\s*(?:\[\.\]|\(\.\))\s*[a-z]{2,10}\b/i;

function contieneLinkProhibido(textoRaw) {
  const s = String(textoRaw || "");
  return (
    REGEX_LINK_PROTOCOLO.test(s) ||
    REGEX_LINK_SHORTENERS.test(s) ||
    REGEX_LINK_DOMINIO.test(s) ||
    REGEX_LINK_OFUSCADO.test(s)
  );
}

// ── Chat en vivo con moderación automática ──
function agregarMensaje({ apodo, texto }, ipRaw) {
  if (chatPausado) {
    throw new ErrorValidacion("El chat está pausado temporalmente por el DJ.", 403);
  }
  const ip = String(ipRaw || "anon").replace(/^::ffff:/, "");
  const ap = limpiarTexto(apodo, 24);
  const tx = limpiarTexto(texto, 220);
  if (!ap) throw new ErrorValidacion("Elegí un apodo para chatear.");
  if (!tx) throw new ErrorValidacion("Escribí un mensaje antes de enviar.");
  if (esApodoReservado(ap)) {
    radioModeracion.registrarBloqueoExterno({ ip, apodo: ap, texto: tx, motivo: "Apodo reservado" });
    throw new ErrorValidacion("Ese apodo está reservado para el equipo de K-Nation. Elegí otro apodo.");
  }
  if (contieneLinkProhibido(ap) || contieneLinkProhibido(tx)) {
    const resBloq = radioModeracion.registrarBloqueoExterno({ ip, apodo: ap, texto: tx, motivo: "Link o dominio" });
    if (resBloq.autoSilenciado) {
      throw new ErrorValidacion(`Fuiste silenciado automáticamente por ${resBloq.minutosSilencio} min por infringir las reglas del chat.`, 403);
    }
    throw new ErrorValidacion("Por seguridad no se permiten links ni dominios web en el chat.");
  }

  // Evaluación completa de moderación automática (silencios, modo lento, insultos, spam, mayúsculas, palabras custom, strikes)
  radioModeracion.evaluarMensaje({ ip, apodo: ap, texto: tx });

  const msg = {
    id: seqMsg++,
    tipo: "chat",
    apodo: ap,
    color: colorParaApodo(ap),
    texto: tx,
    hora: horaAhora()
  };
  ipPorMensaje.set(msg.id, ip);
  if (ipPorMensaje.size > 150) {
    const primero = ipPorMensaje.keys().next().value;
    if (primero !== undefined) ipPorMensaje.delete(primero);
  }

  mensajes.push(msg);
  if (mensajes.length > MAX_MENSAJES) mensajes.shift();
  invalidarCachePublico();
  emitirComun("chat", msg);
  return msg;
}

// ── Moderación del Chat desde Portal DJ (/api/dj/chat) ──
function moderarChat({ accion, mensajeId, muteId, minutos } = {}) {
  const act = String(accion || "").trim();
  if (act === "pausar") {
    chatPausado = true;
    invalidarCachePublico();
    emitirComun("chat_estado", { chatPausado });
    emitirEstadoAire();
  } else if (act === "reanudar") {
    chatPausado = false;
    invalidarCachePublico();
    emitirComun("chat_estado", { chatPausado });
    emitirEstadoAire();
  } else if (act === "toggle_pausa") {
    chatPausado = !chatPausado;
    invalidarCachePublico();
    emitirComun("chat_estado", { chatPausado });
    emitirEstadoAire();
  } else if (act === "borrar_mensaje") {
    const idNum = Number(mensajeId);
    const idx = mensajes.findIndex((m) => m.id === idNum);
    if (idx === -1) throw new ErrorValidacion("Ese mensaje ya no existe.", 404);
    mensajes.splice(idx, 1);
    invalidarCachePublico();
    emitirComun("chat_borrado", { id: idNum });
  } else if (act === "silenciar_mensaje") {
    const idNum = Number(mensajeId);
    const idx = mensajes.findIndex((m) => m.id === idNum);
    const msg = idx !== -1 ? mensajes[idx] : null;
    const ip = ipPorMensaje.get(idNum);
    if (!ip) throw new ErrorValidacion("No se pudo silenciar a ese usuario (mensaje antiguo o del sistema).", 400);
    const cfg = radioModeracion.obtenerConfigChat();
    radioModeracion.silenciarIp({
      ip,
      apodo: (msg && msg.apodo) || "Oyente",
      motivo: "Silenciado por DJ",
      minutos: minutos || cfg.duracionSilencioMin || 10,
      auto: false
    });
    if (idx !== -1) {
      mensajes.splice(idx, 1);
      invalidarCachePublico();
      emitirComun("chat_borrado", { id: idNum });
    }
  } else if (act === "quitar_silencio") {
    radioModeracion.quitarSilencioPorId(muteId);
  } else if (act === "limpiar_silencios") {
    radioModeracion.limpiarSilencios();
  } else if (act === "limpiar") {
    mensajes.length = 0;
    mensajes.push({
      id: seqMsg++,
      tipo: "sistema",
      apodo: "K-Nation Radio",
      color: "#2b7bb9",
      texto: "El chat fue limpiado por moderación.",
      hora: horaAhora()
    });
    invalidarCachePublico();
    emitirComun("chat_limpio", { mensajes: [...mensajes] });
  } else {
    throw new ErrorValidacion("Acción de moderación no válida.");
  }
  return { ok: true, chatPausado, mensajes: [...mensajes], moderacion: radioModeracion.estadoModeracion() };
}

// ── Prioridad 1: Acciones exclusivas del Portal DJ autenticado (/api/dj/accion) ──
async function actualizarAlAire({
  programa,
  titulo,
  youtubeUrl,
  accion,
  colaId,
  direccion,
  nuevoIndice,
  posicion,
  esPrecargada,
  tienePrecargada
}) {
  if (programa !== undefined) {
    const p = limpiarTexto(programa, 45);
    programaManualDj = p;
    if (p) alAire.programa = p;
  }

  if (accion === "probar_watchdog") {
    const res = await watchdog.probarAlerta("Prueba manual de alerta crítica desde Portal DJ");
    emitirEstadoAire();
    return { ...snapAireCompleto(), pruebaWatchdog: res };
  }

  if (accion === "limpiar_cola") {
    cola.length = 0;
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    if (pre && pre.origen === "dj") {
      radioAudio.cancelarPrefetch();
      radioAudio.asegurarPrefetch();
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "quitar_cola") {
    if (esPrecargada) {
      const pre = radioAudio.obtenerPistaPrefetchCompleta();
      if (pre && pre.origen === "dj") {
        radioAudio.cancelarPrefetch();
        radioAudio.asegurarPrefetch();
      }
    } else {
      const idx = cola.findIndex((x) => x.id === Number(colaId));
      if (idx !== -1) cola.splice(idx, 1);
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "poner_desde_cola") {
    let elegida = null;
    if (esPrecargada) {
      const pre = radioAudio.obtenerPistaPrefetchCompleta();
      if (pre && pre.origen === "dj") {
        elegida = pre;
        radioAudio.cancelarPrefetch();
      }
    } else {
      const idx = cola.findIndex((x) => x.id === Number(colaId));
      if (idx !== -1) elegida = cola.splice(idx, 1)[0];
    }
    if (elegida) {
      pistaForzadaDj = elegida;
      radioAudio.detenerActual("dj_ahora");
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "mover_cola") {
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    const preEsDj = Boolean(pre && pre.origen === "dj");
    const afectaPrefetch = Boolean(esPrecargada) || (preEsDj && (
      (direccion === "arriba" && cola.length > 0 && cola[0].id === Number(colaId)) ||
      (Number.isInteger(Number(nuevoIndice)) && Number(nuevoIndice) === 0)
    ));
    if (afectaPrefetch && preEsDj) {
      radioAudio.cancelarPrefetch();
      if (!cola.some((x) => x.id === pre.id)) cola.unshift(pre);
    }
    const idObjetivo = esPrecargada && preEsDj ? pre.id : Number(colaId);
    const idx = cola.findIndex((x) => x.id === idObjetivo);
    if (idx !== -1) {
      let dest = idx;
      const offsetPre = (!afectaPrefetch && preEsDj && tienePrecargada) ? 1 : 0;
      if (direccion === "arriba") dest = Math.max(0, idx - 1);
      else if (direccion === "abajo") dest = Math.min(cola.length - 1, idx + 1);
      else if (Number.isInteger(Number(nuevoIndice))) {
        const target = Number(nuevoIndice) - offsetPre;
        dest = Math.max(0, Math.min(cola.length - 1, target));
      }
      if (dest !== idx) {
        const [item] = cola.splice(idx, 1);
        cola.splice(dest, 0, item);
      }
    }
    if (afectaPrefetch) radioAudio.asegurarPrefetch();
    emitirEstadoAire();
    return snapAireCompleto();
  }

  // Reordenar / quitar / mezclar / poner ahora en la playlist programada activa
  if (accion === "mover_programada") {
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    const preEsProg = Boolean(pre && pre.origen === "programado");
    const posVis = Number(posicion);
    const destReq = Number.isInteger(Number(nuevoIndice))
      ? Number(nuevoIndice)
      : (direccion === "arriba" ? posVis - 1 : direccion === "abajo" ? posVis + 1 : posVis);

    const afectaPrefetch = preEsProg && Boolean(tienePrecargada) && (Boolean(esPrecargada) || posVis === 0 || destReq <= 0);
    if (afectaPrefetch) {
      radioAudio.cancelarPrefetch();
      radioScheduler.reintegrarTemaAlFrente(pre);
      radioScheduler.moverTemaProgramado(posVis, { direccion, nuevoIndice: destReq });
      radioAudio.asegurarPrefetch();
    } else {
      const offset = preEsProg && Boolean(tienePrecargada) ? 1 : 0;
      const posReal = posVis - offset;
      const destReal = Number.isInteger(Number(nuevoIndice)) ? Number(nuevoIndice) - offset : undefined;
      radioScheduler.moverTemaProgramado(posReal, { direccion, nuevoIndice: destReal });
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "quitar_programada") {
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    const preEsProg = Boolean(pre && pre.origen === "programado");
    if (esPrecargada && preEsProg) {
      radioAudio.cancelarPrefetch();
      radioAudio.asegurarPrefetch();
    } else {
      const offset = preEsProg && Boolean(tienePrecargada) ? 1 : 0;
      radioScheduler.quitarTemaProgramado(Number(posicion) - offset);
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "poner_programada") {
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    const preEsProg = Boolean(pre && pre.origen === "programado");
    let elegida = null;
    if (esPrecargada && preEsProg) {
      elegida = pre;
      radioAudio.cancelarPrefetch();
    } else {
      const offset = preEsProg && Boolean(tienePrecargada) ? 1 : 0;
      elegida = radioScheduler.tomarTemaProgramadoEn(Number(posicion) - offset);
    }
    if (elegida) {
      pistaForzadaDj = elegida;
      radioAudio.detenerActual("dj_ahora");
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "mezclar_programadas") {
    const pre = radioAudio.obtenerPistaPrefetchCompleta();
    if (pre && pre.origen === "programado") {
      radioAudio.cancelarPrefetch();
      radioScheduler.reintegrarTemaAlFrente(pre);
    }
    radioScheduler.mezclarProximasDelBloque();
    radioAudio.asegurarPrefetch();
    emitirEstadoAire();
    return snapAireCompleto();
  }

  if (accion === "siguiente") {
    // Corte limpio sobre yt-dlp + ffmpeg actual sin desconectar oyentes
    radioAudio.detenerActual("skip_dj");
    emitirEstadoAire();
    return snapAireCompleto();
  }

  const rawUrl = String(youtubeUrl || "").trim();
  const parsedYt = rawUrl ? parsearUrlYoutubeSegura(rawUrl) : { videoId: "", playlistId: "", esUrlValida: false };
  if (rawUrl && !parsedYt.esUrlValida) {
    throw new ErrorValidacion("Pegá un link válido de YouTube (video o playlist pública de youtube.com / youtu.be).");
  }
  const { playlistId, videoId: videoIdEnUrl, esPlaylistRuta } = parsedYt;
  const esLinkDePlaylist = Boolean(playlistId && (esPlaylistRuta || !videoIdEnUrl));

  // Carga rápida de playlist pública de YouTube (solo metadata con URL canónica reconstruida)
  if (esLinkDePlaylist) {
    const urlCanonica = `https://www.youtube.com/playlist?list=${playlistId}`;
    const lista = await obtenerItemsPlaylist(urlCanonica, playlistId);
    let importados = 0;
    for (const item of lista) {
      if (cola.length >= MAX_COLA) break;
      if (esDuplicadoEnCola(item.youtubeId, item.titulo)) continue;
      cola.push({
        id: seqCola++,
        titulo: item.titulo,
        artista: item.artista,
        cancion: item.cancion,
        portada: item.portada,
        youtubeId: item.youtubeId,
        query: item.titulo,
        origen: "dj"
      });
      importados++;
    }
    if (importados > 0) {
      if (!accion || alAire.estado === "esperando") {
        radioAudio.detenerActual("playlist_dj");
      } else {
        radioAudio.asegurarPrefetch({ reemplazarRespaldo: true });
      }
    }
    emitirEstadoAire();
    return { ...snapAireCompleto(), importados };
  }

  // Encolar tema puntual (URL YouTube o texto de búsqueda)
  if (accion === "encolar") {
    if (!videoIdEnUrl && !limpiarTexto(titulo, 90)) {
      throw new ErrorValidacion("Pegá un link de YouTube o escribí el tema para sumar a la cola.");
    }
    if (cola.length >= MAX_COLA) throw new ErrorValidacion(`La cola alcanzó el máximo de ${MAX_COLA} canciones.`);

    const meta = videoIdEnUrl ? await obtenerMetaYoutube(videoIdEnUrl) : null;
    const titManual = limpiarTexto(titulo, 90);
    const sepManual = separarArtistaYCancion(titManual, "");
    const pista = {
      id: seqCola++,
      titulo: titManual || (meta && meta.completo) || "Tema K-Pop",
      artista: titManual ? sepManual.artista : ((meta && meta.artista) || "K-Nation Radio"),
      cancion: titManual ? sepManual.cancion : ((meta && meta.cancion) || "Tema K-Pop"),
      portada: (meta && meta.portada) || (videoIdEnUrl ? `https://i.ytimg.com/vi/${videoIdEnUrl}/hqdefault.jpg` : ""),
      youtubeId: videoIdEnUrl || "",
      query: titManual || (meta && meta.completo) || "",
      origen: "dj"
    };
    cola.push(pista);
    if (alAire.estado === "esperando") {
      radioAudio.detenerActual("encolar_dj");
    } else {
      radioAudio.asegurarPrefetch({ reemplazarRespaldo: true });
    }
    emitirEstadoAire();
    return snapAireCompleto();
  }

  // Poner al aire YA (Prioridad 1: corta pista actual limpiamente)
  if (rawUrl || (titulo !== undefined && limpiarTexto(titulo, 90) && !accion)) {
    const titManual = limpiarTexto(titulo, 90);
    if (videoIdEnUrl) {
      const meta = await obtenerMetaYoutube(videoIdEnUrl);
      const sepManual = separarArtistaYCancion(titManual, "");
      pistaForzadaDj = {
        id: seqCola++,
        titulo: titManual || (meta && meta.completo) || "Tema K-Pop",
        artista: titManual ? sepManual.artista : ((meta && meta.artista) || "K-Nation Radio"),
        cancion: titManual ? sepManual.cancion : ((meta && meta.cancion) || "Tema K-Pop"),
        portada: (meta && meta.portada) || `https://i.ytimg.com/vi/${videoIdEnUrl}/hqdefault.jpg`,
        youtubeId: videoIdEnUrl,
        query: titManual || (meta && meta.completo) || "",
        origen: "dj"
      };
      radioAudio.detenerActual("dj_ahora");
    } else if (titManual) {
      alAire.titulo = titManual;
      const sep = separarArtistaYCancion(titManual, "");
      alAire.artista = sep.artista;
      alAire.cancion = sep.cancion;
    }
  }

  emitirEstadoAire();
  return snapAireCompleto();
}

function obtenerIp(req) {
  return String((req && (req.ip || req.socket?.remoteAddress)) || "anon").replace(/^::ffff:/, "");
}

function prepararHeadersSse(res) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (res.flushHeaders) res.flushHeaders();
}

// SSE público para oyentes que tocaron Play o abrieron el chat (con tope global y por IP)
function conectarSse(req, res) {
  if (clientesSsePublico.size >= MAX_SSE) {
    return res.status(503).json({ error: "Chat lleno por el momento." });
  }
  const ip = obtenerIp(req);
  const actualesIp = ssePorIp.get(ip) || 0;
  if (actualesIp >= MAX_SSE_POR_IP) {
    return res.status(429).json({ error: "Demasiadas conexiones simultáneas desde tu red." });
  }

  prepararHeadersSse(res);
  clientesSsePublico.add(res);
  ssePorIp.set(ip, actualesIp + 1);

  try {
    res.write(`event: init\ndata: ${JSON.stringify({
      mensajes,
      chatPausado,
      conectados: totalConectadosVisibles(),
      alAire: snapAirePublico()
    })}\n\n`);
  } catch { /* desconectado */ }
  emitirComun("online", { conectados: totalConectadosVisibles() });

  const ping = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { /* desconectado */ }
  }, 25_000);
  if (ping.unref) ping.unref();

  let cerrado = false;
  const limpiar = () => {
    if (cerrado) return;
    cerrado = true;
    clearInterval(ping);
    clientesSsePublico.delete(res);
    const n = (ssePorIp.get(ip) || 1) - 1;
    if (n <= 0) ssePorIp.delete(ip);
    else ssePorIp.set(ip, n);
    emitirComun("online", { conectados: totalConectadosVisibles() });
  };
  req.on("close", limpiar);
  res.on("close", limpiar);
}

// SSE autenticado para el Portal del DJ (/api/dj/stream) con telemetría completa y moderación en vivo
function conectarSseDj(req, res) {
  prepararHeadersSse(res);
  clientesSseDj.add(res);
  try {
    res.write(`event: init\ndata: ${JSON.stringify({
      mensajes,
      chatPausado,
      conectados: totalConectadosVisibles(),
      alAire: snapAireCompleto()
    })}\n\n`);
  } catch { /* desconectado */ }

  const ping = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { /* desconectado */ }
  }, 25_000);
  if (ping.unref) ping.unref();

  let cerrado = false;
  const limpiar = () => {
    if (cerrado) return;
    cerrado = true;
    clearInterval(ping);
    clientesSseDj.delete(res);
  };
  req.on("close", limpiar);
  res.on("close", limpiar);
}

module.exports = {
  MAX_SSE_POR_IP,
  estado: () => ({
    mensajes: [...mensajes],
    chatPausado,
    conectados: totalConectadosVisibles(),
    alAire: snapAireCompleto()
  }),
  estadoPublico,
  emitirEstadoAire,
  agregarMensaje,
  moderarChat,
  actualizarAlAire,
  obtenerConfigAudio: radioAudio.obtenerConfigAudio,
  actualizarConfigAudio,
  iniciarLiveCreador,
  detenerLive,
  liveDeCreador,
  controlarLive,
  dispararLocucion,
  cancelarLocucionManual,
  conectarSse,
  conectarSseDj,
  conectarAudio: radioAudio.conectarOyenteHttp,
  listarMp3Respaldo: radioAudio.listarMp3Respaldo,
  scheduler: radioScheduler,
  discord: radioDiscord,
  reportes: radioReportes,
  moderacion: radioModeracion
};
