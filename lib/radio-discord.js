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

function normalizarListaDiscordIds(input) {
  const arr = Array.isArray(input) ? input : String(input || "").split(/[\s,;]+/);
  const vistos = new Set();
  const out = [];
  for (const item of arr) {
    const id = String(item || "").replace(/\D/g, "").slice(0, 30);
    if (id.length >= 15 && !vistos.has(id)) {
      vistos.add(id);
      out.push(id);
    }
  }
  return out.slice(0, 20);
}

function obtenerDiscordAdminIds() {
  const db = store.cargarDb();
  const envIds = normalizarListaDiscordIds(process.env.DISCORD_ADMIN_IDS || "");
  const dbIds = normalizarListaDiscordIds(db.discordAdminIds || []);
  return [...new Set([...dbIds, ...envIds])];
}

function esAdminDiscord(discordUserId) {
  const id = String(discordUserId || "").replace(/\D/g, "");
  if (!id) return false;
  return obtenerDiscordAdminIds().includes(id);
}

function guardarDiscordAdminIds(input) {
  const db = store.cargarDb();
  db.discordAdminIds = normalizarListaDiscordIds(input);
  store.guardarDb();
  return listarCreadores();
}

// ── CRUD Creadores ──
function listarCreadores() {
  const db = store.cargarDb();
  return {
    creadores: db.creadores,
    discordAdminIds: normalizarListaDiscordIds(db.discordAdminIds || []),
    discordConfig: {
      publicKeyConfigurada: Boolean(String(process.env.DISCORD_PUBLIC_KEY || "").trim()),
      botTokenConfigurado: Boolean(String(process.env.DISCORD_BOT_TOKEN || "").trim()),
      appIdConfigurado: Boolean(String(process.env.DISCORD_APP_ID || "").trim()),
      guildIdConfigurado: Boolean(String(process.env.DISCORD_GUILD_ID || "").trim()),
      webhookLiveConfigurado: Boolean(String(process.env.DISCORD_LIVE_WEBHOOK_URL || process.env.RADIO_WATCHDOG_DISCORD_WEBHOOK || "").trim()),
      tiktokCookiesCargadas: Boolean(String(process.env.RADIO_TIKTOK_COOKIES_B64 || "").trim()),
      adminIds: obtenerDiscordAdminIds()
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

function obtenerCreadoresPermitidosParaDiscord(discordUserId) {
  const id = String(discordUserId || "").replace(/\D/g, "");
  if (!id) return [];
  const activos = store.cargarDb().creadores.filter((c) => c.activo);
  if (esAdminDiscord(id)) return activos;
  return activos.filter((c) => c.discordUserId === id);
}

function buscarCreadorPorDiscord(discordUserId) {
  const coincidencias = obtenerCreadoresPermitidosParaDiscord(discordUserId);
  if (!coincidencias.length) return null;
  const ordenados = [...coincidencias].sort((a, b) => (Number(b.actualizadoEn) || 0) - (Number(a.actualizadoEn) || 0));
  return ordenados[0];
}

function resolverCreadorPorQuery(lista, queryRaw) {
  const q = String(queryRaw || "").trim();
  if (!q || !lista.length) return null;
  const porId = lista.find((c) => c.id === q);
  if (porId) return porId;
  const ql = q.toLowerCase();
  const exacto = lista.find((c) =>
    (c.nombre || "").toLowerCase() === ql ||
    (c.twitchUsuario || "").toLowerCase() === ql ||
    (c.tiktokUsuario || "").toLowerCase() === ql
  );
  if (exacto) return exacto;
  return lista.find((c) =>
    (c.nombre || "").toLowerCase().includes(ql) ||
    (c.twitchUsuario || "").toLowerCase().includes(ql) ||
    (c.tiktokUsuario || "").toLowerCase().includes(ql)
  ) || null;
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

/** Registra los comandos /envivo, /terminar, /streams y /radio en Discord usando la REST API oficial. */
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
      description: "Poné al aire un live (Twitch o TikTok) en K-Nation Radio y avisá en el canal",
      options: [
        {
          name: "plataforma",
          description: "En qué plataforma está el live",
          type: 3, // STRING
          required: true,
          choices: [
            { name: "Twitch", value: "twitch" },
            { name: "TikTok Live", value: "tiktok" }
          ]
        },
        {
          name: "creador",
          description: "Elegí qué creador poner al aire (si controlás varios)",
          type: 3,
          required: false,
          autocomplete: true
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
      description: "Cortá la transmisión en vivo actual y devolvé la radio a la música"
    },
    {
      name: "streams",
      description: "Panel con botones ON / OFF para prender, apagar y avisar tus streams"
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

function etiquetaStream(creador, plataforma) {
  return plataforma === "twitch"
    ? `Twitch (${creador.twitchUsuario})`
    : `TikTok Live (@${creador.tiktokUsuario})`;
}

function textoAvisoPublicoLive(live, tituloExtra = "") {
  const platNombre = live.plataforma === "twitch" ? "Twitch" : "TikTok Live";
  const handle = live.usuario
    ? (live.plataforma === "twitch" ? ` (${live.usuario})` : ` (@${live.usuario})`)
    : "";
  const extra = tituloExtra || (live.cancion && !/^En vivo en /i.test(live.cancion) ? live.cancion : "");
  return `🔴 **¡EN VIVO AHORA en K-Nation Radio!**\nEscuchá a **${live.creadorNombre}** desde **${platNombre}${handle}**${extra ? ` — *${extra}*` : ""} en **www.knation.com.ar** 📻`;
}

function construirPanelStreams(permitidos, liveActivo, notaEstado = "") {
  const lineas = [];
  if (notaEstado) lineas.push(notaEstado);
  if (liveActivo) {
    const platTxt = liveActivo.plataforma === "twitch"
      ? `Twitch${liveActivo.usuario ? ` (${liveActivo.usuario})` : ""}`
      : `TikTok Live${liveActivo.usuario ? ` (@${liveActivo.usuario})` : ""}`;
    lineas.push(`🔴 **AL AIRE AHORA:** ${liveActivo.creadorNombre} · ${platTxt}`);
  } else {
    lineas.push("📻 **Ahora:** Programación musical 24/7 (sin live activo).");
  }
  lineas.push("Tocá un botón para prender (**ON**), apagar (**OFF**) o mandar el aviso en este canal:");

  const botones = [];
  const limiteStreamBtns = 20; // Reservar la última fila para OFF / Avisar / Actualizar (máx 5 filas x 5 botones)
  for (const c of permitidos) {
    if (c.twitchUsuario && botones.length < limiteStreamBtns) {
      const activo = Boolean(liveActivo && liveActivo.creadorId === c.id && liveActivo.plataforma === "twitch");
      botones.push({
        type: 2,
        style: activo ? 3 : 2,
        label: `${activo ? "🟢 ON" : "▶"} ${c.nombre} (Twitch)`.slice(0, 80),
        custom_id: `kn_on:${c.id}:twitch`
      });
    }
    if (c.tiktokUsuario && botones.length < limiteStreamBtns) {
      const activo = Boolean(liveActivo && liveActivo.creadorId === c.id && liveActivo.plataforma === "tiktok");
      botones.push({
        type: 2,
        style: activo ? 3 : 2,
        label: `${activo ? "🟢 ON" : "▶"} ${c.nombre} (TikTok)`.slice(0, 80),
        custom_id: `kn_on:${c.id}:tiktok`
      });
    }
  }

  const rows = [];
  for (let i = 0; i < botones.length; i += 5) {
    rows.push({ type: 1, components: botones.slice(i, i + 5) });
  }

  const acciones = [];
  if (liveActivo) {
    acciones.push({ type: 2, style: 4, label: "⏹ OFF · Cortar live", custom_id: "kn_off" });
    const annCid = liveActivo.creadorId && liveActivo.plataforma
      ? `kn_announce:${liveActivo.creadorId}:${liveActivo.plataforma}`
      : "kn_announce";
    acciones.push({ type: 2, style: 1, label: "📢 Mandar aviso en este canal", custom_id: annCid });
  }
  acciones.push({ type: 2, style: 2, label: "🔄 Actualizar", custom_id: "kn_refresh" });
  rows.push({ type: 1, components: acciones });

  return {
    content: lineas.join("\n"),
    components: rows.slice(0, 5)
  };
}

/**
 * Procesa una interacción HTTP de Discord:
 *  - Type 1: PING de verificación
 *  - Type 2: Slash commands (/envivo, /terminar, /streams, /radio)
 *  - Type 3: Botones ON / OFF / Avisar del panel /streams
 *  - Type 4: Autocomplete de creadores en /envivo
 */
async function manejarInteraccionDiscord(body, { iniciarLiveCreador, detenerLive, obtenerEstado }) {
  // Type 1: PING de verificación de Discord
  if (body && body.type === 1) {
    return { type: 1 };
  }

  const userObj = (body && ((body.member && body.member.user) || body.user)) || {};
  const discordUserId = String(userObj.id || "");

  // Type 4: APPLICATION_COMMAND_AUTOCOMPLETE (selector en vivo de creadores en /envivo)
  if (body && body.type === 4 && body.data) {
    const opciones = Array.isArray(body.data.options) ? body.data.options : [];
    const platOpt = opciones.find((o) => o.name === "plataforma");
    const platSel = platOpt ? String(platOpt.value || "").toLowerCase() : "";
    const focused = opciones.find((o) => o.focused);
    const q = String((focused && focused.value) || "").trim().toLowerCase();

    const permitidos = obtenerCreadoresPermitidosParaDiscord(discordUserId);
    const filtrados = permitidos.filter((c) => {
      if (platSel === "twitch" && !c.twitchUsuario) return false;
      if (platSel === "tiktok" && !c.tiktokUsuario) return false;
      if (!q) return true;
      return (
        (c.nombre || "").toLowerCase().includes(q) ||
        (c.twitchUsuario || "").toLowerCase().includes(q) ||
        (c.tiktokUsuario || "").toLowerCase().includes(q)
      );
    });
    const choices = filtrados.slice(0, 25).map((c) => {
      const handles = [];
      if (c.twitchUsuario) handles.push(`Twitch: ${c.twitchUsuario}`);
      if (c.tiktokUsuario) handles.push(`TikTok: @${c.tiktokUsuario}`);
      const label = handles.length ? `${c.nombre} (${handles.join(" · ")})` : c.nombre;
      return { name: label.slice(0, 100), value: c.id };
    });
    return { type: 8, data: { choices } };
  }

  // Type 3: MESSAGE_COMPONENT (botones ON / OFF / Mandar aviso)
  if (body && body.type === 3 && body.data && body.data.custom_id) {
    const cid = String(body.data.custom_id);
    const permitidos = obtenerCreadoresPermitidosParaDiscord(discordUserId);
    const esAdmin = esAdminDiscord(discordUserId);
    if (!permitidos.length && !esAdmin) {
      return {
        type: 4,
        data: { content: "No tenés permisos para controlar los streams de K-Nation Radio.", flags: 64 }
      };
    }

    if (cid === "kn_refresh") {
      const live = obtenerEstado().alAire?.liveActivo || null;
      return { type: 7, data: construirPanelStreams(permitidos, live) };
    }

    if (cid === "kn_off") {
      const live = obtenerEstado().alAire?.liveActivo || null;
      if (!live) {
        return { type: 7, data: construirPanelStreams(permitidos, null, "ℹ️ No había ningún live activo.") };
      }
      const puedeCortar = esAdmin || !live.creadorId || permitidos.some((c) => c.id === live.creadorId);
      if (!puedeCortar) {
        return {
          type: 4,
          data: { content: `Ahora está al aire **${live.creadorNombre}**. No tenés permiso para cortar ese stream.`, flags: 64 }
        };
      }
      detenerLive("discord_terminar");
      return {
        type: 7,
        data: construirPanelStreams(permitidos, null, `⏹️ **Live apagado** (${live.creadorNombre}). Volvió la música.`)
      };
    }

    if (cid === "kn_announce" || cid.startsWith("kn_announce:")) {
      const [, creadorIdBtn, platBtn] = cid.split(":");
      let live = obtenerEstado().alAire?.liveActivo || null;
      if (!live && creadorIdBtn) {
        const cObj = permitidos.find((c) => c.id === creadorIdBtn);
        if (cObj) {
          const plat = platBtn === "tiktok" ? "tiktok" : "twitch";
          live = {
            creadorId: cObj.id,
            creadorNombre: cObj.nombre,
            plataforma: plat,
            usuario: plat === "twitch" ? cObj.twitchUsuario : cObj.tiktokUsuario
          };
        }
      }
      if (!live) {
        return { type: 4, data: { content: "No hay ningún live activo para anunciar ahora.", flags: 64 } };
      }
      const puedeAvisar = esAdmin || !live.creadorId || permitidos.some((c) => c.id === live.creadorId);
      if (!puedeAvisar) {
        return { type: 4, data: { content: "No tenés permiso para anunciar ese stream.", flags: 64 } };
      }
      return { type: 4, data: { content: textoAvisoPublicoLive(live) } };
    }

    if (cid.startsWith("kn_on:")) {
      const [, creadorId, plataforma] = cid.split(":");
      const creador = permitidos.find((c) => c.id === creadorId);
      if (!creador) {
        return { type: 4, data: { content: "No tenés permiso para activar ese creador o ya no está habilitado.", flags: 64 } };
      }
      try {
        const url = urlStreamDeCreador(creador, plataforma);
        const snap = iniciarLiveCreador({ creador, plataforma, url });
        const live = (snap && snap.liveActivo) || obtenerEstado().alAire?.liveActivo || null;
        return {
          type: 7,
          data: construirPanelStreams(
            permitidos,
            live,
            `✅ **Conectado:** ${creador.nombre} (${etiquetaStream(creador, plataforma)})`
          )
        };
      } catch (e) {
        return { type: 4, data: { content: `No se pudo iniciar el live: ${e.message}`, flags: 64 } };
      }
    }

    return { type: 4, data: { content: "Acción no reconocida.", flags: 64 } };
  }

  // Type 2: APPLICATION_COMMAND
  if (!body || body.type !== 2 || !body.data) {
    return { type: 4, data: { content: "Comando no reconocido.", flags: 64 } };
  }

  const cmd = String(body.data.name || "").toLowerCase();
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

  if (cmd === "streams") {
    const permitidos = obtenerCreadoresPermitidosParaDiscord(discordUserId);
    if (!permitidos.length) {
      return {
        type: 4,
        data: {
          content: `Tu usuario de Discord (\`${discordUserId}\`) no tiene streams asignados ni permisos de admin en **/dj → Creadores**.`,
          flags: 64
        }
      };
    }
    const live = obtenerEstado().alAire?.liveActivo || null;
    return {
      type: 4,
      data: {
        ...construirPanelStreams(permitidos, live),
        flags: 64
      }
    };
  }

  if (cmd === "envivo") {
    const permitidos = obtenerCreadoresPermitidosParaDiscord(discordUserId);
    if (!permitidos.length) {
      return {
        type: 4,
        data: {
          content: `Tu usuario de Discord (\`${discordUserId}\`) todavía no está cargado en **/dj → Creadores** (ni como Admin de Discord).`,
          flags: 64
        }
      };
    }
    const plataforma = String(opts.plataforma || "").toLowerCase();
    const tituloExtra = limpiarTexto(opts.titulo || "", 60);
    const creadorQuery = String(opts.creador || "").trim();

    let creador = null;
    if (creadorQuery) {
      creador = resolverCreadorPorQuery(permitidos, creadorQuery);
      if (!creador) {
        return {
          type: 4,
          data: { content: `No encontré un creador habilitado que coincida con "${creadorQuery}" dentro de tus streams.`, flags: 64 }
        };
      }
    } else if (permitidos.length === 1) {
      creador = permitidos[0];
    } else {
      const conPlat = permitidos.filter((c) => (plataforma === "twitch" ? Boolean(c.twitchUsuario) : Boolean(c.tiktokUsuario)));
      if (conPlat.length === 1) {
        creador = conPlat[0];
      } else {
        const live = obtenerEstado().alAire?.liveActivo || null;
        return {
          type: 4,
          data: {
            ...construirPanelStreams(
              conPlat.length ? conPlat : permitidos,
              live,
              "Tenés varios streams asignados. Elegí cuál querés prender (o usá la opción `creador` en `/envivo`):"
            ),
            flags: 64
          }
        };
      }
    }

    try {
      const url = urlStreamDeCreador(creador, plataforma);
      const handleTxt = etiquetaStream(creador, plataforma);
      iniciarLiveCreador({ creador, plataforma, url, tituloExtra });
      return {
        type: 4,
        data: {
          content: `🔴 **¡Al aire en K-Nation Radio!** Conectando el audio de **${creador.nombre}** desde **${handleTxt}**${tituloExtra ? ` — *${tituloExtra}*` : ""}.\nEscuchalo en **www.knation.com.ar** · Cuando termine, tirá \`/terminar\`.`
        }
      };
    } catch (e) {
      return { type: 4, data: { content: `No se pudo iniciar el live: ${e.message}`, flags: 64 } };
    }
  }

  if (cmd === "terminar") {
    const permitidos = obtenerCreadoresPermitidosParaDiscord(discordUserId);
    const esAdmin = esAdminDiscord(discordUserId);
    const est = obtenerEstado();
    const live = est.alAire && est.alAire.liveActivo;
    if (!live) {
      return { type: 4, data: { content: "No hay ningún live de creador sonando en este momento.", flags: 64 } };
    }
    if (!permitidos.length && !esAdmin) {
      return { type: 4, data: { content: "Solo un creador registrado o un admin pueden cortar la transmisión.", flags: 64 } };
    }
    const puedeCortar = esAdmin || !live.creadorId || permitidos.some((c) => c.id === live.creadorId);
    if (!puedeCortar) {
      return { type: 4, data: { content: `Ahora está al aire **${live.creadorNombre}**. Solo ese creador o un admin pueden cortar su transmisión.`, flags: 64 } };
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
  obtenerCreadoresPermitidosParaDiscord,
  obtenerDiscordAdminIds,
  guardarDiscordAdminIds,
  esAdminDiscord,
  urlStreamDeCreador,
  notificarWebhookLive,
  verificarFirmaDiscord,
  registrarComandosDiscord,
  manejarInteraccionDiscord
};
