/**
 * Cerebro de K-Nation Radio 24/7 (/replicaradio y /dj).
 * Coordina:
 *  - Jerarquía de prioridades:
 *      0. Live en vivo de Creador (Twitch / TikTok vía Discord /envivo o Portal DJ — corte inmediato)
 *      1. Pista forzada DJ
 *      2. Cola manual DJ / Pedidos del Chat
 *      3. Locuciones (entrada de bloque / separadores periódicos) + Calendario semanal de playlists YouTube
 *      4. Colchón MP3 local aleatorio (/data/radio-fallback/)
 *  - Motor de audio continuo (lib/radio-audio.js) + Watchdog (lib/radio-watchdog.js)
 *  - Chat en vivo + Song Requests + SSE (nowPlaying, chat, pedido, online, aire)
 */
const { ErrorValidacion, limpiarTituloKpop } = require("./util");
const radioAudio = require("./radio-audio");
const watchdog = require("./radio-watchdog");
const radioStore = require("./radio-store");
const radioScheduler = require("./radio-scheduler");
const radioDiscord = require("./radio-discord");

const MAX_MENSAJES = 60;
const MAX_PEDIDOS = 30;
const MAX_COLA = 40;
const MAX_SSE = 120;
const COLORES_APODO = ["#c2255c", "#2b7bb9", "#9c36b5", "#0c8599", "#d63384", "#3b5bdb"];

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
const pedidos = [];
const cola = [];
let pistaForzadaDj = null;
let liveActivo = null;
let programaManualDj = "";

let seqMsg = 2;
let seqPed = 1;
let seqCola = 1;
const clientesSse = new Set();
const rateChat = new Map();
const ratePedido = new Map();

const alAire = {
  programa: "K-Nation Radio 24/7",
  titulo: "K-Nation Radio · En vivo",
  artista: "K-Nation Radio",
  cancion: "En vivo 24/7",
  portada: "",
  origen: "respaldo", // "live" | "dj" | "pedido" | "programado" | "locucion" | "respaldo"
  youtubeId: "",
  query: "",
  inicioTs: Date.now(),
  estado: "sonando",
  botActivo: true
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

function extraerYoutubeId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/|music\.youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : "";
}

function extraerPlaylistId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const m = s.match(/[?&]list=([a-zA-Z0-9_-]{10,80})/);
  return m ? m[1] : "";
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

async function obtenerItemsPlaylist(rawUrl, playlistId) {
  // Primero intentar yt-dlp --flat-playlist -J (rápido, solo metadata, soporta hasta 60 temas)
  try {
    const items = await radioAudio.leerPlaylistYtDlp(rawUrl);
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

function emitir(evento, payload) {
  const linea = `event: ${evento}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of [...clientesSse]) {
    try { res.write(linea); } catch { clientesSse.delete(res); }
  }
}

function publicarChatSistema(apodo, texto, color = "#2b7bb9") {
  const msg = { id: seqMsg++, tipo: "sistema", apodo, color, texto, hora: horaAhora() };
  mensajes.push(msg);
  if (mensajes.length > MAX_MENSAJES) mensajes.shift();
  emitir("chat", msg);
}

function snapAire() {
  const motor = radioAudio.estadoMotor();
  const bloque = radioScheduler.bloqueActivoAhora();
  return {
    ...alAire,
    nowPlaying: {
      titulo: alAire.titulo,
      artista: alAire.artista,
      cancion: alAire.cancion,
      portada: alAire.portada,
      origen: alAire.origen,
      programa: alAire.programa
    },
    liveActivo: liveActivo || motor.liveEnCurso || null,
    bloqueActivo: bloque ? {
      id: bloque.id,
      titulo: bloque.titulo,
      horaInicio: bloque.horaInicio,
      horaFin: bloque.horaFin,
      cantidadTemas: Array.isArray(bloque.cacheTemas) ? bloque.cacheTemas.length : 0
    } : null,
    relojArgentina: radioStore.relojArgentina(),
    cola: [...cola],
    proximasProgramadas: radioScheduler.obtenerProximasDelBloque(10),
    motor,
    watchdog: watchdog.estado(),
    servidorTs: Date.now()
  };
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
function iniciarLiveCreador({ creador, plataforma, url, tituloExtra = "" }) {
  const platNombre = plataforma === "twitch" ? "Twitch" : "TikTok Live";
  const nombreCreador = (creador && creador.nombre) || "Creador K-Nation";
  const titulo = tituloExtra
    ? `🔴 EN VIVO: ${nombreCreador} — ${tituloExtra}`
    : `🔴 EN VIVO: ${nombreCreador} (${platNombre})`;
  const liveInfo = {
    creadorId: (creador && creador.id) || "",
    creadorNombre: nombreCreador,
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
  publicarChatSistema("🔴 EN VIVO", `${nombreCreador} salió al aire desde ${platNombre}${tituloExtra ? `: ${tituloExtra}` : ""}`, "#e03131");
  radioDiscord.notificarWebhookLive(`🔴 **${nombreCreador}** salió al aire en **K-Nation Radio** desde **${platNombre}**${tituloExtra ? ` — *${tituloExtra}*` : ""}!`);
  const snap = snapAire();
  emitir("aire", snap);
  return snap;
}

function detenerLive(motivo = "dj") {
  const prev = liveActivo;
  liveActivo = null;
  radioAudio.detenerLive(motivo);
  if (prev) {
    publicarChatSistema("📻 K-Nation Radio", `Finalizó el vivo de ${prev.creadorNombre}. Volvemos a la programación musical.`, "#2b7bb9");
  }
  const snap = snapAire();
  emitir("aire", snap);
  return snap;
}

function dispararLocucion(id, { ahora = false } = {}) {
  radioScheduler.programarLocucionManual(id);
  if (ahora) {
    radioAudio.detenerActual("locucion_dj");
  } else {
    radioAudio.asegurarPrefetch({ reemplazarRespaldo: true });
  }
  const snap = snapAire();
  emitir("aire", snap);
  return snap;
}

// ── Conexión con el Worker de Audio 24/7 ──
radioAudio.configurar({
  obtenerSiguiente() {
    if (pistaForzadaDj) {
      const p = pistaForzadaDj;
      pistaForzadaDj = null;
      return p;
    }
    if (cola.length > 0) {
      const locAntes = radioScheduler.tomarLocucionPendiente(alAire.programa);
      if (locAntes) return locAntes;
      return cola.shift();
    }
    const programada = radioScheduler.obtenerSiguienteProgramado();
    if (programada) return programada;
    return null; // radio-audio.js reproduce automáticamente el colchón MP3 local
  },
  alCambiarCola() {
    emitir("aire", snapAire());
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
      if (pista.origen === "dj" || pista.origen === "pedido") {
        const tagFuente = pista.fuente ? ` (${pista.fuente})` : "";
        publicarChatSistema("DJ K-Nation", `🎧 Ahora al aire: ${alAire.titulo}${tagFuente}`, "#d63384");
      }
    }
    emitir("aire", snapAire());
  },
  alTerminarLive(live, res) {
    liveActivo = null;
    if (res && !res.ok && !res.abortado) {
      const detalle = res.error ? ` (${res.error.slice(0, 120)})` : "";
      publicarChatSistema("⚠️ Live", `No se pudo mantener la conexión con el vivo de ${live.creadorNombre}${detalle}. Volvemos a la música.`, "#d97706");
      radioDiscord.notificarWebhookLive(`⚠️ Se cortó o no se pudo conectar el vivo de **${live.creadorNombre}**${detalle}. La radio volvió a la programación musical.`);
    } else if (res && res.ok && !res.abortado) {
      publicarChatSistema("📻 K-Nation Radio", `Finalizó el vivo de ${live.creadorNombre}. Volvemos a la programación musical.`, "#2b7bb9");
    }
    emitir("aire", snapAire());
  }
});

// ── Chat en vivo ──
function agregarMensaje({ apodo, texto }, ip) {
  const ahora = Date.now();
  const prev = rateChat.get(ip) || 0;
  if (ahora - prev < 1200) {
    const e = new ErrorValidacion("Esperá un segundito antes de mandar otro mensaje.");
    e.status = 429;
    throw e;
  }
  const ap = limpiarTexto(apodo, 24);
  const tx = limpiarTexto(texto, 220);
  if (!ap) throw new ErrorValidacion("Elegí un apodo para chatear.");
  if (!tx) throw new ErrorValidacion("Escribí un mensaje antes de enviar.");

  rateChat.set(ip, ahora);
  const msg = {
    id: seqMsg++,
    tipo: "chat",
    apodo: ap,
    color: colorParaApodo(ap),
    texto: tx,
    hora: horaAhora()
  };
  mensajes.push(msg);
  if (mensajes.length > MAX_MENSAJES) mensajes.shift();
  emitir("chat", msg);
  return msg;
}

// ── Prioridad 2: Pedidos del Chat (anti-duplicados + encolado automático si Bot ON) ──
function agregarPedido({ apodo, banda, cancion, mensaje }, ip) {
  const ahora = Date.now();
  const prev = ratePedido.get(ip) || 0;
  if (ahora - prev < 5000) {
    const e = new ErrorValidacion("Esperá unos segundos antes de enviar otro pedido.");
    e.status = 429;
    throw e;
  }
  const ap = limpiarTexto(apodo, 24) || "Oyente";
  const bd = limpiarTexto(banda, 45);
  const cn = limpiarTexto(cancion, 65);
  const ms = limpiarTexto(mensaje, 120);
  if (!bd) throw new ErrorValidacion("Escribí la banda o artista.");
  if (!cn) throw new ErrorValidacion("Escribí el nombre de la canción.");

  ratePedido.set(ip, ahora);
  const ped = { id: seqPed++, apodo: ap, banda: bd, cancion: cn, mensaje: ms, hora: horaAhora() };
  pedidos.unshift(ped);
  if (pedidos.length > MAX_PEDIDOS) pedidos.pop();
  emitir("pedido", ped);

  const avisoChat = {
    id: seqMsg++,
    tipo: "pedido",
    apodo: ap,
    color: "#d63384",
    texto: `pidió ${bd} — ${cn}${ms ? ` ("${ms}")` : ""}`,
    hora: ped.hora
  };
  mensajes.push(avisoChat);
  if (mensajes.length > MAX_MENSAJES) mensajes.shift();
  emitir("chat", avisoChat);

  // Si el Auto-Bot está prendido, inserta los pedidos en estricto orden FIFO (el primero que pidió suena primero),
  // dejando siempre 2 canciones de colchón después de la que está sonando para que yt-dlp y el pre-buffer trabajen con tiempo
  if (alAire.botActivo) {
    const limpioPed = limpiarTituloKpop(`${bd} — ${cn}`, bd);
    const tituloPedido = limpioPed.completo;
    if (esDuplicadoEnCola("", tituloPedido)) {
      publicarChatSistema("🤖 Bot K-Nation", `"${tituloPedido}" ya está sonando o en la cola.`);
    } else if (cola.length < MAX_COLA) {
      const nuevoItem = {
        id: seqCola++,
        titulo: tituloPedido,
        artista: limpioPed.artista || bd,
        cancion: limpioPed.cancion || cn,
        portada: "",
        query: `${limpioPed.artista || bd} ${limpioPed.cancion || cn}`,
        youtubeId: "",
        origen: "pedido",
        pedidoPor: ap
      };

      const motor = radioAudio.estadoMotor();
      const enBuffer = motor.prefetchActivo ? 1 : 0;

      // Garantizar al menos 2 canciones antes del primer pedido (rellenando con MP3 locales instantáneos si la cola estaba vacía)
      const rutasUsadas = new Set(cola.map((c) => c.rutaLocal).filter(Boolean));
      while (enBuffer + cola.length < 2 && cola.length < MAX_COLA - 1) {
        const pad = radioAudio.crearPistaRespaldo(rutasUsadas);
        if (!pad) break;
        rutasUsadas.add(pad.rutaLocal);
        cola.push({ id: seqCola++, ...pad });
      }

      const pisoMinimo = Math.max(0, 2 - enBuffer);
      let ultimoPedidoIdx = -1;
      for (let i = cola.length - 1; i >= 0; i--) {
        if (cola[i].origen === "pedido") {
          ultimoPedidoIdx = i;
          break;
        }
      }

      // FIFO estricto: si ya había pedidos anteriores en la cola, el nuevo va DESPUÉS del último pedido
      const idxInsert = ultimoPedidoIdx !== -1
        ? Math.min(cola.length, Math.max(pisoMinimo, ultimoPedidoIdx + 1))
        : Math.min(pisoMinimo, cola.length);

      cola.splice(idxInsert, 0, nuevoItem);
      publicarChatSistema("🤖 Bot K-Nation", `sumó a la cola: ${tituloPedido} (pedido por ${ap})`);
      // Nunca cortamos la canción que está sonando; aseguramos que el prefetcher esté corriendo en segundo plano
      radioAudio.asegurarPrefetch();
      emitir("aire", snapAire());
    }
  }

  return ped;
}

// ── Prioridad 1: Acciones de la Consola DJ (/dj y ?dj=1) ──
async function actualizarAlAire({ programa, titulo, youtubeUrl, accion, colaId, direccion, nuevoIndice }) {
  if (programa !== undefined) {
    const p = limpiarTexto(programa, 45);
    programaManualDj = p;
    if (p) alAire.programa = p;
  }

  if (accion === "toggle_bot") {
    alAire.botActivo = !alAire.botActivo;
    const snap = snapAire();
    emitir("aire", snap);
    return snap;
  }

  if (accion === "probar_watchdog") {
    const res = await watchdog.probarAlerta("Prueba manual de alerta crítica desde Portal DJ");
    const snap = { ...snapAire(), pruebaWatchdog: res };
    emitir("aire", snap);
    return snap;
  }

  if (accion === "limpiar_cola") {
    cola.length = 0;
    const snap = snapAire();
    emitir("aire", snap);
    return snap;
  }

  if (accion === "quitar_cola") {
    const idx = cola.findIndex((x) => x.id === Number(colaId));
    if (idx !== -1) cola.splice(idx, 1);
    const snap = snapAire();
    emitir("aire", snap);
    return snap;
  }

  if (accion === "mover_cola") {
    // Reordena la cola pendiente SIN tocar el tema ya precargado en buffer (transición 100% fluida)
    const idx = cola.findIndex((x) => x.id === Number(colaId));
    if (idx !== -1) {
      let dest = idx;
      if (direccion === "arriba") dest = Math.max(0, idx - 1);
      else if (direccion === "abajo") dest = Math.min(cola.length - 1, idx + 1);
      else if (Number.isInteger(Number(nuevoIndice))) dest = Math.max(0, Math.min(cola.length - 1, Number(nuevoIndice)));
      if (dest !== idx) {
        const [item] = cola.splice(idx, 1);
        cola.splice(dest, 0, item);
      }
    }
    const snap = snapAire();
    emitir("aire", snap);
    return snap;
  }

  if (accion === "siguiente") {
    // Corte limpio sobre yt-dlp + ffmpeg actual sin desconectar oyentes
    radioAudio.detenerActual("skip_dj");
    const snap = snapAire();
    emitir("aire", snap);
    return snap;
  }

  const rawUrl = String(youtubeUrl || "").trim();
  const playlistId = extraerPlaylistId(rawUrl);
  const videoIdEnUrl = extraerYoutubeId(rawUrl);
  const esLinkDePlaylist = Boolean(playlistId && (/\/playlist\b/i.test(rawUrl) || !videoIdEnUrl));

  // Carga rápida de playlist pública de YouTube (solo metadata con --flat-playlist -J)
  if (esLinkDePlaylist) {
    const lista = await obtenerItemsPlaylist(rawUrl, playlistId);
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
      if (alAire.origen === "respaldo" || !accion) {
        radioAudio.detenerActual("playlist_dj");
      } else {
        radioAudio.asegurarPrefetch({ reemplazarRespaldo: true });
      }
    }
    const snap = { ...snapAire(), importados };
    emitir("aire", snap);
    return snap;
  }

  // Encolar tema puntual (URL YouTube o texto de búsqueda)
  if (accion === "encolar") {
    if (!videoIdEnUrl && !limpiarTexto(titulo, 90)) {
      throw new ErrorValidacion("Pegá un link de YouTube o escribí el tema para sumar a la cola.");
    }
    if (cola.length >= MAX_COLA) throw new ErrorValidacion(`La cola alcanzó el máximo de ${MAX_COLA} canciones.`);

    let meta = videoIdEnUrl ? await obtenerMetaYoutube(videoIdEnUrl) : null;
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
    if (alAire.origen === "respaldo") {
      radioAudio.detenerActual("encolar_dj");
    } else {
      radioAudio.asegurarPrefetch({ reemplazarRespaldo: true });
    }
    const snap = snapAire();
    emitir("aire", snap);
    return snap;
  }

  // Poner al aire YA (Prioridad 1: corta pista actual limpiamente)
  if (rawUrl || (titulo !== undefined && limpiarTexto(titulo, 90) && !accion)) {
    const titManual = limpiarTexto(titulo, 90);
    if (!videoIdEnUrl && rawUrl) {
      throw new ErrorValidacion("Pegá un link válido de YouTube (video o playlist pública).");
    }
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
      // Solo cambió el título/programa o quiere buscar por nombre
      alAire.titulo = titManual;
      const sep = separarArtistaYCancion(titManual, "");
      alAire.artista = sep.artista;
      alAire.cancion = sep.cancion;
    }
  }

  const snap = snapAire();
  emitir("aire", snap);
  return snap;
}

function conectarSse(req, res) {
  if (clientesSse.size >= MAX_SSE) {
    return res.status(503).json({ error: "Chat lleno por el momento." });
  }
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (res.flushHeaders) res.flushHeaders();

  clientesSse.add(res);
  try {
    res.write(`event: init\ndata: ${JSON.stringify({ mensajes, pedidos, conectados: clientesSse.size, alAire: snapAire() })}\n\n`);
  } catch { /* desconectado */ }
  emitir("online", { conectados: clientesSse.size });

  const ping = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { /* desconectado */ }
  }, 25_000);
  if (ping.unref) ping.unref();

  req.on("close", () => {
    clearInterval(ping);
    clientesSse.delete(res);
    emitir("online", { conectados: clientesSse.size });
  });
}

module.exports = {
  estado: () => ({ mensajes, pedidos, conectados: clientesSse.size, alAire: snapAire() }),
  agregarMensaje,
  agregarPedido,
  actualizarAlAire,
  iniciarLiveCreador,
  detenerLive,
  dispararLocucion,
  conectarSse,
  conectarAudio: radioAudio.conectarOyenteHttp,
  listarMp3Respaldo: radioAudio.listarMp3Respaldo,
  scheduler: radioScheduler,
  discord: radioDiscord
};
