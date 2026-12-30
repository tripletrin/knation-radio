/**
 * Creadores de K-Nation (Twitch / TikTok Live) + Integración nativa con Discord Slash Commands (/envivo, /terminar, /radio).
 *
 * Usa el endpoint HTTP oficial de Discord Interactions (POST /api/discord/interactions)
 * con verificación criptográfica Ed25519 nativa de Node.js (cero librerías extra).
 */
const crypto = require("crypto");
const store = require("./radio-store");
const { ErrorValidacion } = require("./util");

const MAX_CREADORES = 50;

function limpiarTexto(s, max) {
  return String(s || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function limpiarUsuarioPlataforma(raw, plataforma) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (plataforma === "twitch") {
    s = s.replace(/^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\//i, "").split(/[/?#]/)[0];
  } else if (plataforma === "tiktok") {
    s = s.replace(/^(?:https?:\/\/)?(?:www\.|m\.)?tiktok\.com\/@?/i, "").split(/[/?#]/)[0];
  }
  return s.replace(/^@+/, "").replace(/[^a-zA-Z0-9._-]/g, "").replace(/^[._-]+/, "").slice(0, 50);
}

function urlStreamDeCreador(creador, plataforma) {
  const plat = String(plataforma || "").toLowerCase();
  if (plat === "twitch") {
    if (!creador.twitchUsuario) throw new ErrorValidacion(`${creador.nombre} no tiene usuario de Twitch configurado.`);
    return `https://www.twitch.tv/${creador.twitchUsuario}`;
  }
  if (plat === "tiktok") {
    if (!creador.tiktokUsuario) throw new ErrorValidacion(`${creador.nombre} no tiene usuario de TikTok configurado.`);
    return `https://www.tiktok.com/@${creador.tiktokUsuario}/live`;
  }
  throw new ErrorValidacion("Elegí una plataforma válida: twitch o tiktok.");
}

// ── CRUD Creadores ──
function listarCreadores() {
  const db = store.cargarDb();
  return {
    creadores: db.creadores,
    discordConfig: {
      publicKeyConfigurada: Boolean(String(process.env.DISCORD_PUBLIC_KEY || "").trim()),
      botTokenConfigurado: Boolean(String(process.env.DISCORD_BOT_TOKEN || "").trim()),
      appIdConfigurado: Boolean(String(process.env.DISCORD_APP_ID || "").trim()),
      guildIdConfigurado: Boolean(String(process.env.DISCORD_GUILD_ID || "").trim()),
      webhookLiveConfigurado: Boolean(String(process.env.DISCORD_LIVE_WEBHOOK_URL || process.env.RADIO_WATCHDOG_DISCORD_WEBHOOK || "").trim()),
      tiktokCookiesCargadas: Boolean(String(process.env.RADIO_TIKTOK_COOKIES_B64 || "").trim())
    }
  };
}

function guardarCreador(body = {}, idExistente = null) {
  const db = store.cargarDb();
  const nombre = limpiarTexto(body.nombre, 50);
  if (!nombre) throw new ErrorValidacion("Escribí el nombre del creador.");

  const discordUserId = String(body.discordUserId || "").replace(/\D/g, "").slice(0, 30);
  const twitchUsuario = limpiarUsuarioPlataforma(body.twitchUsuario, "twitch");
  const tiktokUsuario = limpiarUsuarioPlataforma(body.tiktokUsuario, "tiktok");
  if (!twitchUsuario && !tiktokUsuario) {
    throw new ErrorValidacion("Cargá al menos un usuario de Twitch o de TikTok.");
  }
  const activo = body.activo !== false;

  if (discordUserId) {
    const dup = db.creadores.find((x) => x.discordUserId === discordUserId && x.id !== idExistente);
    if (dup) {
      throw new ErrorValidacion(`Ese Discord User ID ya está asignado a "${dup.nombre}". Editá ese creador en lugar de duplicarlo.`);
    }
  }

  const ahora = Date.now();
  if (idExistente) {
    const c = db.creadores.find((x) => x.id === idExistente);
    if (!c) throw new ErrorValidacion("Ese creador no existe.", 404);
    Object.assign(c, { nombre, discordUserId, twitchUsuario, tiktokUsuario, activo, actualizadoEn: ahora });
  } else {
    if (db.creadores.length >= MAX_CREADORES) throw new ErrorValidacion(`Máximo ${MAX_CREADORES} creadores.`);
    db.creadores.push({
      id: store.uuid(),
      nombre,
      discordUserId,
      twitchUsuario,
      tiktokUsuario,
      activo,
      actualizadoEn: ahora
    });
  }
  store.guardarDb();
  return listarCreadores();
}

function borrarCreador(id) {
  const db = store.cargarDb();
  const antes = db.creadores.length;
  db.creadores = db.creadores.filter((c) => c.id !== id);
  if (db.creadores.length === antes) throw new ErrorValidacion("Ese creador no existe.", 404);
  store.guardarDb();
  return listarCreadores();
}

function buscarCreadorPorId(id) {
  return store.cargarDb().creadores.find((c) => c.id === id) || null;
}

function buscarCreadorPorDiscord(discordUserId) {
  const id = String(discordUserId || "").replace(/\D/g, "");
  if (!id) return null;
  const coincidencias = store.cargarDb().creadores.filter((c) => c.activo && c.discordUserId === id);
  if (!coincidencias.length) return null;
  // Si existieran duplicados previos en disco, priorizar siempre el actualizado más recientemente
  coincidencias.sort((a, b) => (Number(b.actualizadoEn) || 0) - (Number(a.actualizadoEn) || 0));
  return coincidencias[0];
}

// ── Notificación opcional por Webhook de Discord cuando un creador sale al aire ──
async function notificarWebhookLive(texto) {
  const url = String(process.env.DISCORD_LIVE_WEBHOOK_URL || process.env.RADIO_WATCHDOG_DISCORD_WEBHOOK || "").trim();
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: texto }),
      signal: AbortSignal.timeout(6000)
    });
  } catch { /* no bloquear la radio */ }
}

// ── Verificación Ed25519 oficial de Discord Interactions (sin librerías externas) ──
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const VENTANA_REPLAY_DISCORD_SEG = 300; // ±5 minutos

function verificarFirmaDiscord(rawBodyBuf, signatureHex, timestamp) {
  const pubKeyHex = String(process.env.DISCORD_PUBLIC_KEY || "").trim();
  if (!pubKeyHex || !/^[0-9a-f]{64}$/i.test(pubKeyHex)) return false;
  const tsStr = String(timestamp || "").trim();
  if (!signatureHex || !/^[0-9a-f]{128}$/i.test(signatureHex) || !/^\d{9,12}$/.test(tsStr)) return false;
  const tsSec = Number(tsStr);
  const ahoraSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(ahoraSec - tsSec) > VENTANA_REPLAY_DISCORD_SEG) {
    return false;
  }
  try {
    const keyObj = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pubKeyHex, "hex")]),
      format: "der",
      type: "spki"
    });
    const msg = Buffer.concat([Buffer.from(tsStr, "utf8"), rawBodyBuf]);
    const sig = Buffer.from(signatureHex, "hex");
    return crypto.verify(null, msg, keyObj, sig);
  } catch {
    return false;
  }
}

/** Registra los comandos /envivo, /terminar y /radio en Discord usando la REST API oficial. */
async function registrarComandosDiscord() {
  const appId = String(process.env.DISCORD_APP_ID || "").trim();
  const botToken = String(process.env.DISCORD_BOT_TOKEN || "").trim();
  const guildId = String(process.env.DISCORD_GUILD_ID || "").trim();
  if (!appId || !botToken) {
    throw new ErrorValidacion("Faltan las variables DISCORD_APP_ID y DISCORD_BOT_TOKEN en Railway.");
  }

  const comandos = [
    {
      name: "envivo",
      description: "Retransmití el audio de tu live (Twitch o TikTok) en K-Nation Radio",
      options: [
        {
          name: "plataforma",
          description: "En qué plataforma estás transmitiendo",
          type: 3, // STRING
          required: true,
          choices: [
            { name: "Twitch", value: "twitch" },
            { name: "TikTok Live", value: "tiktok" }
          ]
        },
        {
          name: "titulo",
          description: "Título opcional para mostrar en la radio",
          type: 3,
          required: false
        }
      ]
    },
    {
      name: "terminar",
      description: "Cortá tu retransmisión en vivo y devolvé la radio a la programación normal"
    },
    {
      name: "radio",
      description: "Mirá qué está sonando ahora en K-Nation Radio"
    }
  ];

  const endpoint = guildId
    ? `https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/guilds/${encodeURIComponent(guildId)}/commands`
    : `https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/commands`;

  const r = await fetch(endpoint, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(comandos),
    signal: AbortSignal.timeout(10_000)
  });
  const txt = await r.text();
  if (!r.ok) {
    throw new ErrorValidacion(`Discord rechazó el registro (${r.status}): ${txt.slice(0, 200)}`);
  }
  return { ok: true, alcance: guildId ? `servidor (${guildId})` : "global", registrados: comandos.map((c) => `/${c.name}`) };
}

/**
 * Procesa una interacción HTTP de Discord (PING + /envivo + /terminar + /radio).
 * Recibe callbacks de radio-demo para iniciar/cortar live y leer el estado.
 */
async function manejarInteraccionDiscord(body, { iniciarLiveCreador, detenerLive, obtenerEstado }) {
  // Type 1: PING de verificación de Discord
  if (body && body.type === 1) {
    return { type: 1 };
  }

  // Type 2: APPLICATION_COMMAND
  if (!body || body.type !== 2 || !body.data) {
    return { type: 4, data: { content: "Comando no reconocido.", flags: 64 } };
  }

  const cmd = String(body.data.name || "").toLowerCase();
  const userObj = (body.member && body.member.user) || body.user || {};
  const discordUserId = String(userObj.id || "");
  const opts = Object.fromEntries((body.data.options || []).map((o) => [o.name, o.value]));

  if (cmd === "radio") {
    const est = obtenerEstado();
    const aire = est.alAire || {};
    const oy = (aire.motor && aire.motor.oyentesAudio) || 0;
    const msg = aire.origen === "live"
      ? `🔴 **EN VIVO AHORA**: ${aire.titulo} (${aire.programa}) · ${oy} oyente(s) escuchando.`
      : `📻 **K-Nation Radio** · Programa: **${aire.programa}**\n🎧 Sonando: ${aire.titulo} · ${oy} oyente(s).`;
    return { type: 4, data: { content: msg } };
  }

  if (cmd === "envivo") {
    const creador = buscarCreadorPorDiscord(discordUserId);
    if (!creador) {
      return {
        type: 4,
        data: {
          content: `Tu usuario de Discord (\`${discordUserId}\`) todavía no está cargado como creador en el Portal del DJ de K-Nation Radio. Pedile al DJ que agregue tu Discord ID en **/dj → Creadores**.`,
          flags: 64
        }
      };
    }
    const plataforma = String(opts.plataforma || "").toLowerCase();
    const tituloExtra = limpiarTexto(opts.titulo || "", 60);
    try {
      const url = urlStreamDeCreador(creador, plataforma);
      const handleTxt = plataforma === "twitch" ? `Twitch (${creador.twitchUsuario})` : `TikTok Live (@${creador.tiktokUsuario})`;
      iniciarLiveCreador({ creador, plataforma, url, tituloExtra });
      return {
        type: 4,
        data: {
          content: `🔴 **¡Al aire en K-Nation Radio!** Conectando el audio de **${creador.nombre}** desde **${handleTxt}**${tituloExtra ? ` — *${tituloExtra}*` : ""}.\nCuando termines, tirá \`/terminar\` para devolver la radio a la música.`
        }
      };
    } catch (e) {
      return { type: 4, data: { content: `No se pudo iniciar el live: ${e.message}`, flags: 64 } };
    }
  }

  if (cmd === "terminar") {
    const creador = buscarCreadorPorDiscord(discordUserId);
    const est = obtenerEstado();
    const live = est.alAire && est.alAire.liveActivo;
    if (!live) {
      return { type: 4, data: { content: "No hay ningún live de creador sonando en este momento.", flags: 64 } };
    }
    if (creador && live.creadorId && live.creadorId !== creador.id) {
      return { type: 4, data: { content: `Ahora está al aire **${live.creadorNombre}**. Solo ese creador o el DJ pueden cortar su transmisión.`, flags: 64 } };
    }
    if (!creador) {
      return { type: 4, data: { content: "Solo un creador registrado o el DJ pueden cortar la transmisión.", flags: 64 } };
    }
    detenerLive("discord_terminar");
    return {
      type: 4,
      data: {
        content: `⏹️ **Live finalizado** (${live.creadorNombre}). K-Nation Radio vuelve a la programación musical.`
      }
    };
  }

  return { type: 4, data: { content: "Comando desconocido.", flags: 64 } };
}

module.exports = {
  listarCreadores,
  guardarCreador,
  borrarCreador,
  buscarCreadorPorId,
  buscarCreadorPorDiscord,
  urlStreamDeCreador,
  notificarWebhookLive,
  verificarFirmaDiscord,
  registrarComandosDiscord,
  manejarInteraccionDiscord
};
