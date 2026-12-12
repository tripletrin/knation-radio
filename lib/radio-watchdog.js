/**
 * Watchdog de K-Nation Radio 24/7.
 * Diferencia fallos puntuales (un video caído) de fallos críticos:
 *  - 3 fallos consecutivos de yt-dlp
 *  - Error de binario / actualización requerida
 *  - Bloqueo repetido de IP de datacenter / red
 * Envía alertas a Discord Webhook y/o Telegram Bot con cooldown anti-spam (15-30 min).
 */

const COOLDOWN_MIN = Math.max(15, Math.min(60, Number(process.env.RADIO_WATCHDOG_COOLDOWN_MIN) || 20));
const COOLDOWN_MS = COOLDOWN_MIN * 60 * 1000;

const RE_ERROR_BINARIO = /\b(ENOENT|not found|not recognized|cannot execute|segmentation fault|please update yt-dlp|unsupported version)\b/i;
const RE_BLOQUEO_IP = /\b(sign in to confirm|not a bot|http error 429|too many requests|403 forbidden|blocked|captcha|rate limit)\b/i;

const st = {
  fallosConsecutivos: 0,
  totalFallos: 0,
  totalAlertas: 0,
  ultimaAlertaTs: 0,
  ultimoError: null,
  ultimoExitoTs: null
};

function horaArgentina() {
  return new Date().toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Argentina/Buenos_Aires"
  });
}

function clasificarError(msg) {
  const s = String(msg || "");
  return {
    esBinario: RE_ERROR_BINARIO.test(s),
    esBloqueoIp: RE_BLOQUEO_IP.test(s)
  };
}

async function enviarDiscord(payload) {
  const url = String(process.env.RADIO_DISCORD_WEBHOOK || "").trim();
  if (!url) return false;
  const body = {
    username: "Watchdog · K-Nation Radio",
    embeds: [
      {
        title: payload.titulo,
        color: payload.esPrueba ? 0x2b7bb9 : 0xe64980,
        fields: [
          { name: "🕒 Hora (AR)", value: payload.hora, inline: true },
          { name: "🔁 Fallos seguidos", value: String(payload.fallosConsecutivos), inline: true },
          { name: "🎯 Fuente", value: payload.fuente || "yt-dlp", inline: true },
          { name: "🎵 Tema afectado", value: payload.tema || "(sin especificar)", inline: false },
          { name: "⚠️ Error exacto", value: "```\n" + String(payload.error || "Desconocido").slice(0, 900) + "\n```", inline: false }
        ],
        footer: { text: `K-Nation Radio Watchdog · Cooldown ${COOLDOWN_MIN} min` }
      }
    ]
  };
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  });
  return r.ok;
}

async function enviarTelegram(payload) {
  const token = String(process.env.RADIO_TELEGRAM_TOKEN || "").trim();
  const chatId = String(process.env.RADIO_TELEGRAM_CHAT_ID || "").trim();
  if (!token || !chatId) return false;
  const texto = [
    `🚨 ${payload.titulo}`,
    `🕒 Hora (AR): ${payload.hora}`,
    `🔁 Fallos seguidos: ${payload.fallosConsecutivos}`,
    `🎯 Fuente: ${payload.fuente || "yt-dlp"}`,
    `🎵 Tema: ${payload.tema || "(sin especificar)"}`,
    `⚠️ Error: ${String(payload.error || "Desconocido").slice(0, 500)}`
  ].join("\n");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: texto }),
    signal: AbortSignal.timeout(8000)
  });
  return r.ok;
}

async function dispararAlerta(payload, { ignorarCooldown = false } = {}) {
  const ahora = Date.now();
  if (!ignorarCooldown && st.ultimaAlertaTs && (ahora - st.ultimaAlertaTs) < COOLDOWN_MS) {
    return { enviada: false, motivo: "cooldown_activo", restanteMin: Math.ceil((COOLDOWN_MS - (ahora - st.ultimaAlertaTs)) / 60000) };
  }
  const canales = [];
  try {
    if (await enviarDiscord(payload)) canales.push("discord");
  } catch (e) {
    console.error("[Watchdog] Error enviando a Discord:", e.message);
  }
  try {
    if (await enviarTelegram(payload)) canales.push("telegram");
  } catch (e) {
    console.error("[Watchdog] Error enviando a Telegram:", e.message);
  }
  if (canales.length) {
    if (!ignorarCooldown) st.ultimaAlertaTs = ahora;
    st.totalAlertas++;
    return { enviada: true, canales };
  }
  return { enviada: false, motivo: "sin_webhook_configurado" };
}

function registrarExito() {
  st.fallosConsecutivos = 0;
  st.ultimoExitoTs = Date.now();
}

async function registrarFallo({ fuente = "yt-dlp", tema = "", error = "" } = {}) {
  st.fallosConsecutivos++;
  st.totalFallos++;
  const errStr = String(error || "Error desconocido").trim().slice(0, 900);
  const { esBinario, esBloqueoIp } = clasificarError(errStr);
  st.ultimoError = { hora: horaArgentina(), fuente, tema, error: errStr, esBinario, esBloqueoIp };

  const esCritico = esBinario || (esBloqueoIp && st.fallosConsecutivos >= 2) || st.fallosConsecutivos >= 3;
  if (!esCritico) {
    return { critico: false, fallosConsecutivos: st.fallosConsecutivos };
  }

  const titulo = esBinario
    ? "🚨 Fallo crítico: binario yt-dlp/ffmpeg caído o desactualizado"
    : esBloqueoIp
      ? "🚨 Fallo crítico: bloqueo de IP / bot-check repetido en yt-dlp"
      : `🚨 Fallo crítico: ${st.fallosConsecutivos} temas seguidos fallaron en K-Nation Radio`;

  const res = await dispararAlerta({
    titulo,
    hora: horaArgentina(),
    fuente,
    tema,
    error: errStr,
    fallosConsecutivos: st.fallosConsecutivos,
    esPrueba: false
  });
  return { critico: true, fallosConsecutivos: st.fallosConsecutivos, ...res };
}

async function probarAlerta(motivo) {
  const errSim = String(motivo || "Simulación controlada desde Consola DJ: 3 fallos seguidos de yt-dlp (HTTP 429 / bot-check)").slice(0, 400);
  return dispararAlerta({
    titulo: "🧪 Prueba de Watchdog · K-Nation Radio",
    hora: horaArgentina(),
    fuente: "Simulación DJ (?dj=1)",
    tema: "Test de monitoreo Watchdog",
    error: errSim,
    fallosConsecutivos: Math.max(3, st.fallosConsecutivos),
    esPrueba: true
  }, { ignorarCooldown: true });
}

function estado() {
  const ahora = Date.now();
  const cooldownRestanteSeg = st.ultimaAlertaTs
    ? Math.max(0, Math.ceil((COOLDOWN_MS - (ahora - st.ultimaAlertaTs)) / 1000))
    : 0;
  return {
    configurado: Boolean(process.env.RADIO_DISCORD_WEBHOOK || (process.env.RADIO_TELEGRAM_TOKEN && process.env.RADIO_TELEGRAM_CHAT_ID)),
    discord: Boolean(process.env.RADIO_DISCORD_WEBHOOK),
    telegram: Boolean(process.env.RADIO_TELEGRAM_TOKEN && process.env.RADIO_TELEGRAM_CHAT_ID),
    cooldownMin: COOLDOWN_MIN,
    cooldownRestanteSeg,
    fallosConsecutivos: st.fallosConsecutivos,
    totalFallos: st.totalFallos,
    totalAlertas: st.totalAlertas,
    ultimoError: st.ultimoError
  };
}

module.exports = { registrarExito, registrarFallo, probarAlerta, estado };
