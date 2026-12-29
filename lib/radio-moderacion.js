/**
 * Moderación automática del chat público para K-Nation Radio.
 *  - Filtro de insultos, discurso de odio, acoso y contenido explícito (ES-AR + EN) en apodo y mensaje.
 *  - Lista personalizada de palabras/frases bloqueadas configurable desde /dj.
 *  - Anti-spam: modo lento configurable, flood rápido, mensajes repetidos y lluvia de caracteres.
 *  - Anti-mayúsculas abusivas (permite gritos cortos de fans como "BTS!!!" o "STRAY KIDS").
 *  - Bloqueo opcional de teléfonos y redes (@usuario, WhatsApp, IG, Telegram).
 *  - Sistema de strikes con silencio automático temporal por IP + silencio manual desde /dj.
 *  - Registro en RAM de los últimos mensajes bloqueados para auditoría en cabina.
 */
const crypto = require("crypto");
const store = require("./radio-store");
const { ErrorValidacion } = require("./util");

const MAX_PALABRAS_CUSTOM = 200;
const MAX_HISTORIAL_BLOQUEOS = 50;
const VENTANA_STRIKES_MS = 10 * 60_000;
const VENTANA_DUP_MS = 60_000;
const VENTANA_FLOOD_MS = 20_000;
const MAX_MSGS_FLOOD = 5;

// Estado en RAM por IP (con poda automática)
const historialIp = new Map();   // ip -> { ultimoTs, recientesTs: [], ultimoNorm, ultimoNormTs }
const strikesIp = new Map();     // ip -> { count, ultimoTs }
const silenciadosIp = new Map(); // ip -> { id, apodo, motivo, hastaTs, creadoTs, auto }
const bloqueosRecientes = [];    // [{ id, hora, apodo, motivo, texto, silenciado }]
let seqBloqueo = 1;

function horaAr() {
  return store.fechaArgentina().textoHora;
}

function normalizarBase(s) {
  return String(s || "")
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "") // invisibles / bidi
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/@/g, "a")
    .replace(/\$/g, "s");
}

function colapsarLetras(s) {
  // "puuuutaaa" -> "puta", manteniendo espacios y palabras
  return s.replace(/([a-z])\1+/g, "$1");
}

function limpiarPalabras(s) {
  return normalizarBase(s).replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

// Expresiones con límites de palabra para evitar falsos positivos (ej. "computadora", "estafeta", etc.)
const PATRONES_OFENSIVOS = [
  // Insultos, agresiones y obscenidades (ES-AR / ES)
  /\bput[oa]s?\b/,
  /\bputit[oa]s?\b/,
  /\bputaz[oa]s?\b/,
  /\bhdp\b/,
  /\bhij[oa]s?\s+de\s+puta\b/,
  /\bla\s+concha\b/,
  /\bconchud[oa]s?\b/,
  /\bpelotud[oa]s?\b/,
  /\bforr[oa]s?\b/,
  /\bsoretes?\b/,
  /\bcagon(?:es|a|as)?\b/,
  /\btarad[oa]s?\b/,
  /\bimbecil(?:es)?\b/,
  /\bestupid[oa]s?\b/,
  /\bmogolic[oa]s?\b/,
  /\bretrasad[oa]s?\b/,
  /\bmierdas?\b/,
  /\bchupapijas?\b/,
  /\bchupame\b/,
  /\bpijas?\b/,
  /\bvergas?\b/,
  /\bporongas?\b/,
  /\bpajer[oa]s?\b/,
  /\bculiad[oa]s?\b/,
  /\bpendej[oa]s?\b/,
  /\bcabron(?:es|a|as)?\b/,
  /\bmaricon(?:es|a|as)?\b/,
  /\btrol[oa]s?\b/,
  /\btrolaz[oa]s?\b/,
  /\bmalparid[oa]s?\b/,
  /\bgonorreas?\b/,
  /\bzorras?\b/,
  /\bperras?\b/,
  // Odio, acoso extremo, autolesión, explícito
  /\bnazis?\b/,
  /\bhitler\b/,
  /\bmatate\b/,
  /\bsuicidate\b/,
  /\bmorite\b/,
  /\bojala\s+te\s+mueras\b/,
  /\bviolad[oa]r(?:es|as)?\b/,
  /\bpedofil[oa]s?\b/,
  /\bporno(?:grafia)?\b/,
  /\bxxx\b/,
  /\bonlyfans\b/,
  // Inglés (profanidad fuerte y odio)
  /\bfuck(?:ing|er|ers|ed|off)?\b/,
  /\bmotherfucker(?:s)?\b/,
  /\bshit(?:ty|s)?\b/,
  /\bbitch(?:es)?\b/,
  /\bassholes?\b/,
  /\bwhores?\b/,
  /\bsluts?\b/,
  /\bcunts?\b/,
  /\bfaggots?\b/,
  /\bnigg(?:er|ers|a|as)\b/,
  /\bkys\b/,
  /\bkill\s+yourself\b/,
  /\brap(?:e|ist|ing)\b/
];

const REGEX_TELEFONO = /(?:\+?\d[\s().-]*){8,15}/;
const REGEX_REDES = /(?:^|\s)@[a-z0-9._]{3,30}\b|\b(?:whatsapp|wsp|wasap|telegram|insta(?:gram)?|ig\s*:|tik\s*tok\s*:|md\s+por|mandame\s+dm)\b/i;

function escaparRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function obtenerConfigChat() {
  const db = store.cargarDb();
  const c = db.configChat || {};
  return {
    automodActiva: c.automodActiva !== false,
    bloquearInsultos: c.bloquearInsultos !== false,
    bloquearSpam: c.bloquearSpam !== false,
    bloquearMayusculas: c.bloquearMayusculas !== false,
    bloquearTelefonosRedes: Boolean(c.bloquearTelefonosRedes),
    modoLentoSeg: Math.max(1, Math.min(60, Math.floor(Number(c.modoLentoSeg) || 3))),
    autoSilenciarStrikes: Math.max(0, Math.min(10, Math.floor(Number(c.autoSilenciarStrikes ?? 3)))),
    duracionSilencioMin: Math.max(1, Math.min(1440, Math.floor(Number(c.duracionSilencioMin) || 10))),
    palabrasBloqueadas: Array.isArray(c.palabrasBloqueadas) ? [...c.palabrasBloqueadas] : []
  };
}

function actualizarConfigChat(body = {}) {
  const db = store.cargarDb();
  if (!db.configChat) db.configChat = obtenerConfigChat();
  const c = db.configChat;

  if (body.automodActiva !== undefined) c.automodActiva = Boolean(body.automodActiva);
  if (body.bloquearInsultos !== undefined) c.bloquearInsultos = Boolean(body.bloquearInsultos);
  if (body.bloquearSpam !== undefined) c.bloquearSpam = Boolean(body.bloquearSpam);
  if (body.bloquearMayusculas !== undefined) c.bloquearMayusculas = Boolean(body.bloquearMayusculas);
  if (body.bloquearTelefonosRedes !== undefined) c.bloquearTelefonosRedes = Boolean(body.bloquearTelefonosRedes);

  if (body.modoLentoSeg !== undefined) {
    const n = Math.floor(Number(body.modoLentoSeg));
    if (Number.isFinite(n) && n >= 1 && n <= 60) c.modoLentoSeg = n;
  }
  if (body.autoSilenciarStrikes !== undefined) {
    const n = Math.floor(Number(body.autoSilenciarStrikes));
    if (Number.isFinite(n) && n >= 0 && n <= 10) c.autoSilenciarStrikes = n;
  }
  if (body.duracionSilencioMin !== undefined) {
    const n = Math.floor(Number(body.duracionSilencioMin));
    if (Number.isFinite(n) && n >= 1 && n <= 1440) c.duracionSilencioMin = n;
  }
  if (Array.isArray(body.palabrasBloqueadas)) {
    const set = new Set();
    for (const raw of body.palabrasBloqueadas) {
      const limpia = String(raw || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
      if (limpia.length >= 2) set.add(limpia.toLowerCase());
      if (set.size >= MAX_PALABRAS_CUSTOM) break;
    }
    c.palabrasBloqueadas = [...set];
  }

  store.guardarDb();
  return estadoModeracion();
}

function contieneOfensa(textoRaw) {
  const plano = limpiarPalabras(textoRaw);
  if (!plano) return false;
  const colapsado = colapsarLetras(plano);
  for (const rx of PATRONES_OFENSIVOS) {
    if (rx.test(plano) || rx.test(colapsado)) return true;
  }
  return false;
}

function contienePalabraPersonalizada(textoRaw, lista) {
  if (!Array.isArray(lista) || !lista.length) return "";
  const plano = limpiarPalabras(textoRaw);
  const colapsado = colapsarLetras(plano);
  if (!plano) return "";
  for (const palabra of lista) {
    const pNorm = limpiarPalabras(palabra);
    if (!pNorm) continue;
    const rx = new RegExp(`(?:^|\\s)${escaparRegex(pNorm)}(?:\\s|$)`);
    if (rx.test(plano) || rx.test(colapsado)) return palabra;
  }
  return "";
}

function esExcesoMayusculas(textoRaw) {
  const letras = String(textoRaw || "").match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g);
  if (!letras || letras.length < 14) return false;
  let mayus = 0;
  for (const ch of letras) {
    if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) mayus++;
  }
  return (mayus / letras.length) >= 0.78;
}

function esSpamCaracteres(textoRaw) {
  const s = String(textoRaw || "");
  if (/(.)\1{11,}/u.test(s)) return true; // 12+ caracteres idénticos seguidos
  if (s.length >= 25) {
    const utiles = (s.match(/[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ\p{Extended_Pictographic}]/gu) || []).length;
    if (utiles / s.length < 0.25) return true;
  }
  return false;
}

function podarMapasSiNecesario(ahora) {
  for (const [ip, s] of silenciadosIp.entries()) {
    if (s.hastaTs <= ahora) silenciadosIp.delete(ip);
  }
  if (historialIp.size > 4000) {
    for (const [ip, h] of historialIp.entries()) {
      if (ahora - h.ultimoTs > 15 * 60_000) historialIp.delete(ip);
    }
  }
  if (strikesIp.size > 4000) {
    for (const [ip, st] of strikesIp.entries()) {
      if (ahora - st.ultimoTs > VENTANA_STRIKES_MS) strikesIp.delete(ip);
    }
  }
}

function registrarBloqueo({ ip, apodo, texto, motivo, cfg, sumarStrike = true }) {
  const ahora = Date.now();
  let autoSilenciado = false;
  let minutosSilencio = 0;

  if (sumarStrike && cfg.autoSilenciarStrikes > 0 && ip && ip !== "anon") {
    const prev = strikesIp.get(ip);
    const count = (prev && ahora - prev.ultimoTs < VENTANA_STRIKES_MS) ? prev.count + 1 : 1;
    strikesIp.set(ip, { count, ultimoTs: ahora });
    if (count >= cfg.autoSilenciarStrikes) {
      minutosSilencio = cfg.duracionSilencioMin || 10;
      silenciarIp({ ip, apodo, motivo: `Auto-mod: ${motivo}`, minutos: minutosSilencio, auto: true });
      strikesIp.delete(ip);
      autoSilenciado = true;
    }
  }

  bloqueosRecientes.unshift({
    id: seqBloqueo++,
    hora: horaAr(),
    apodo: String(apodo || "Anónimo").slice(0, 24),
    motivo,
    texto: String(texto || "").slice(0, 140),
    silenciado: autoSilenciado
  });
  if (bloqueosRecientes.length > MAX_HISTORIAL_BLOQUEOS) {
    bloqueosRecientes.length = MAX_HISTORIAL_BLOQUEOS;
  }

  return { autoSilenciado, minutosSilencio };
}

function silenciarIp({ ip, apodo = "Oyente", motivo = "Moderación DJ", minutos = 10, auto = false }) {
  const ipLimpia = String(ip || "").replace(/^::ffff:/, "").trim();
  if (!ipLimpia || ipLimpia === "anon") {
    throw new ErrorValidacion("No se pudo identificar al usuario para silenciar.");
  }
  const mins = Math.max(1, Math.min(1440, Math.floor(Number(minutos) || 10)));
  const ahora = Date.now();
  const existente = silenciadosIp.get(ipLimpia);
  const id = (existente && existente.id) || crypto.randomBytes(6).toString("hex");
  silenciadosIp.set(ipLimpia, {
    id,
    apodo: String(apodo || "Oyente").slice(0, 24),
    motivo: String(motivo || "Moderación").slice(0, 80),
    hastaTs: ahora + mins * 60_000,
    creadoTs: ahora,
    auto: Boolean(auto)
  });
  return estadoModeracion();
}

function quitarSilencioPorId(muteId) {
  const id = String(muteId || "").trim();
  for (const [ip, s] of silenciadosIp.entries()) {
    if (s.id === id) {
      silenciadosIp.delete(ip);
      strikesIp.delete(ip);
      return estadoModeracion();
    }
  }
  throw new ErrorValidacion("Ese silencio ya venció o no existe.", 404);
}

function limpiarSilencios() {
  silenciadosIp.clear();
  strikesIp.clear();
  return estadoModeracion();
}

/**
 * Evalúa un mensaje antes de publicarlo en el chat.
 * Lanza ErrorValidacion (400 / 403 / 429) si corresponde bloquearlo.
 */
function evaluarMensaje({ ip, apodo, texto }) {
  const cfg = obtenerConfigChat();
  const ahora = Date.now();
  podarMapasSiNecesario(ahora);

  // 1. Verificar si la IP está silenciada (manual o automáticamente)
  const sil = silenciadosIp.get(ip);
  if (sil && sil.hastaTs > ahora) {
    const minsRest = Math.max(1, Math.ceil((sil.hastaTs - ahora) / 60_000));
    throw new ErrorValidacion(`Estás silenciado en el chat (${minsRest} min restantes).`, 403);
  }

  // 2. Modo lento por IP (siempre activo con el intervalo configurado, mínimo 1s)
  const hist = historialIp.get(ip) || { ultimoTs: 0, recientesTs: [], ultimoNorm: "", ultimoNormTs: 0 };
  const cooldownMs = (cfg.automodActiva ? cfg.modoLentoSeg : 2) * 1000;
  if (ahora - hist.ultimoTs < cooldownMs) {
    const faltanSeg = Math.max(1, Math.ceil((cooldownMs - (ahora - hist.ultimoTs)) / 1000));
    throw new ErrorValidacion(`Esperá ${faltanSeg}s antes de mandar otro mensaje.`, 429);
  }

  if (!cfg.automodActiva) {
    hist.ultimoTs = ahora;
    historialIp.set(ip, hist);
    return;
  }

  const rechazar = (motivoInterno, mensajeUsuario, status = 400, sumarStrike = true) => {
    const { autoSilenciado, minutosSilencio } = registrarBloqueo({
      ip,
      apodo,
      texto,
      motivo: motivoInterno,
      cfg,
      sumarStrike
    });
    if (autoSilenciado) {
      throw new ErrorValidacion(
        `Fuiste silenciado automáticamente por ${minutosSilencio} min por infringir las reglas del chat.`,
        403
      );
    }
    throw new ErrorValidacion(mensajeUsuario, status);
  };

  // 3. Lista personalizada de palabras bloqueadas (revisa apodo y mensaje)
  const customHit = contienePalabraPersonalizada(`${apodo} ${texto}`, cfg.palabrasBloqueadas);
  if (customHit) {
    rechazar(`Palabra bloqueada ("${customHit}")`, "Tu mensaje contiene una palabra no permitida en este chat.");
  }

  // 4. Filtro de insultos / agresiones / discurso de odio (apodo y mensaje)
  if (cfg.bloquearInsultos) {
    if (contieneOfensa(apodo)) {
      rechazar("Apodo ofensivo", "Elegí un apodo respetuoso para participar en el chat.");
    }
    if (contieneOfensa(texto)) {
      rechazar("Lenguaje ofensivo", "Mantené el respeto en el chat. Ese mensaje fue bloqueado.");
    }
  }

  // 5. Bloqueo opcional de teléfonos y redes
  if (cfg.bloquearTelefonosRedes && (REGEX_TELEFONO.test(texto) || REGEX_REDES.test(texto))) {
    rechazar("Teléfono o red social", "No se permite compartir teléfonos ni redes sociales en el chat.");
  }

  // 6. Anti-mayúsculas abusivas
  if (cfg.bloquearMayusculas && esExcesoMayusculas(texto)) {
    rechazar("Exceso de mayúsculas", "Por favor escribí sin abusar de las mayúsculas.", 400, false);
  }

  // 7. Anti-spam (caracteres repetidos, flood rápido y mensajes duplicados)
  if (cfg.bloquearSpam) {
    if (esSpamCaracteres(texto)) {
      rechazar("Spam de caracteres", "Evitá repetir tantos caracteres o símbolos seguidos.");
    }
    const recientes = hist.recientesTs.filter((t) => ahora - t < VENTANA_FLOOD_MS);
    if (recientes.length >= MAX_MSGS_FLOOD) {
      rechazar("Flood de mensajes", "Estás enviando mensajes demasiado rápido. Esperá unos segundos.", 429);
    }
    const normTx = limpiarPalabras(texto);
    if (normTx && normTx.length >= 4 && normTx === hist.ultimoNorm && (ahora - hist.ultimoNormTs) < VENTANA_DUP_MS) {
      rechazar("Mensaje repetido", "No repitas el mismo mensaje seguido.");
    }
    recientes.push(ahora);
    hist.recientesTs = recientes;
    hist.ultimoNorm = normTx;
    hist.ultimoNormTs = ahora;
  }

  hist.ultimoTs = ahora;
  historialIp.set(ip, hist);
}

function registrarBloqueoExterno({ ip, apodo, texto, motivo }) {
  const cfg = obtenerConfigChat();
  return registrarBloqueo({ ip, apodo, texto, motivo, cfg, sumarStrike: cfg.automodActiva });
}

function estadoModeracion() {
  const ahora = Date.now();
  podarMapasSiNecesario(ahora);
  const silenciados = [];
  for (const s of silenciadosIp.values()) {
    if (s.hastaTs <= ahora) continue;
    silenciados.push({
      id: s.id,
      apodo: s.apodo,
      motivo: s.motivo,
      auto: s.auto,
      minutosRestantes: Math.max(1, Math.ceil((s.hastaTs - ahora) / 60_000))
    });
  }
  return {
    config: obtenerConfigChat(),
    silenciados,
    bloqueos: [...bloqueosRecientes]
  };
}

module.exports = {
  obtenerConfigChat,
  actualizarConfigChat,
  evaluarMensaje,
  registrarBloqueoExterno,
  silenciarIp,
  quitarSilencioPorId,
  limpiarSilencios,
  estadoModeracion
};
