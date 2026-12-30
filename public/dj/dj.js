(() => {
  const DIAS_CORTO = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const DIAS_LARGO = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const ORDEN_SEMANA = [1, 2, 3, 4, 5, 6, 0]; // Lun -> Dom

  const state = {
    requiereClave: false,
    autenticado: false,
    tabActual: "aire",
    estado: null,
    audioConfig: { fadeActivo: false, fadeSegundos: 4 },
    moderacion: null,
    amPalabrasDraft: [],
    calendario: { bloques: [], bloqueActivoId: null, reloj: null },
    locuciones: { locuciones: [], config: { activo: false, modo: "canciones", cadaCanciones: 4, cadaMinutos: 15 } },
    creadores: { creadores: [], discordConfig: {} },
    biblioteca: [],
    reportes: null,
    repPeriodo: "hoy",
    repDesde: "",
    repHasta: "",
    repChartModo: "hora",
    repTablaModo: "crono",
    filtroDia: "todos",
    monitorSonando: false,
    previewId: null,
    sse: null
  };

  const $ = (id) => document.getElementById(id);

  let toastTimer = null;
  function toast(msg, tipo = "ok") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${tipo === "err" ? "err" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      ...opts,
      headers: {
        ...(opts.body && typeof opts.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(opts.headers || {})
      }
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
    if (res.status === 401 && data.requiereClave) {
      mostrarLogin();
      throw new Error(data.error || "Sesión expirada.");
    }
    if (!res.ok) throw new Error(data.error || `Error HTTP ${res.status}`);
    return data;
  }

  // ── Modales ──
  function abrirModal(id) {
    const el = $(id);
    if (el) el.classList.remove("hidden");
  }
  function cerrarModal(id) {
    const el = $(id);
    if (el) el.classList.add("hidden");
  }

  // ── Vistas / Login ──
  function cerrarTodosLosModales() {
    document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
  }

  function mostrarLogin() {
    cerrarTodosLosModales();
    if (state.sse) {
      try { state.sse.close(); } catch {}
      state.sse = null;
    }
    state.autenticado = false;
    $("appShell").classList.add("hidden");
    $("loginGate").classList.remove("hidden");
    setTimeout(() => { try { $("loginClave").focus(); } catch {} }, 30);
  }

  function mostrarApp() {
    $("loginGate").classList.add("hidden");
    $("appShell").classList.remove("hidden");
    $("btnLogout").classList.toggle("hidden", !state.requiereClave);
    $("btnLogoutMob").classList.toggle("hidden", !state.requiereClave);
    $("discordEndpointUrl").textContent = `${location.origin}/api/discord/interactions`;
  }

  function cambiarTab(tab) {
    state.tabActual = tab;
    document.querySelectorAll(".nav-item, .mnav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("active", v.id === `tab-${tab}`);
    });
    $("miniOnAir").classList.toggle("hidden", tab === "aire");
    if (tab === "reportes") cargarReportes();
    if (tab === "locuciones") refrescarLocuciones();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function cargarResumen() {
    const data = await api("/api/dj/resumen");
    state.estado = data.estado;
    if (data.audioConfig) state.audioConfig = data.audioConfig;
    if (data.moderacion) state.moderacion = data.moderacion;
    state.calendario = data.calendario;
    state.locuciones = data.locuciones;
    state.creadores = data.creadores;
    state.biblioteca = data.biblioteca || [];
    renderTodo();
  }

  async function refrescarLocuciones() {
    try {
      state.locuciones = await api("/api/dj/locuciones");
      renderLocuciones();
    } catch { /* ok */ }
  }

  function conectarSse() {
    if (state.sse) {
      try { state.sse.close(); } catch {}
      state.sse = null;
    }
    const es = new EventSource("/api/dj/stream");
    state.sse = es;
    es.addEventListener("init", (ev) => {
      try {
        state.estado = JSON.parse(ev.data);
        if (state.estado && state.estado.alAire && state.estado.alAire.configAudio) {
          state.audioConfig = state.estado.alAire.configAudio;
          renderAudioConfig();
        }
        renderAire();
        renderChatDj();
      } catch {}
    });
    es.addEventListener("aire", (ev) => {
      try {
        const alAire = JSON.parse(ev.data);
        if (!state.estado) state.estado = { mensajes: [], chatPausado: false, conectados: 0, alAire };
        else state.estado.alAire = alAire;
        if (alAire && alAire.chatPausado !== undefined) state.estado.chatPausado = alAire.chatPausado;
        if (alAire && alAire.configAudio) {
          state.audioConfig = alAire.configAudio;
          renderAudioConfig();
        }
        renderAire();
        renderChatDj();
      } catch {}
    });
    es.addEventListener("chat", (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (!state.estado) state.estado = { mensajes: [], chatPausado: false, conectados: 0, alAire: null };
        if (!Array.isArray(state.estado.mensajes)) state.estado.mensajes = [];
        if (msg && msg.id && !state.estado.mensajes.some((x) => x.id === msg.id)) {
          state.estado.mensajes.push(msg);
          if (state.estado.mensajes.length > 60) state.estado.mensajes.shift();
          renderChatDj();
        }
      } catch {}
    });
    es.addEventListener("chat_borrado", (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (state.estado && Array.isArray(state.estado.mensajes)) {
          state.estado.mensajes = state.estado.mensajes.filter((m) => m.id !== Number(d.id));
          renderChatDj();
        }
      } catch {}
    });
    es.addEventListener("chat_limpio", (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (state.estado) {
          state.estado.mensajes = Array.isArray(d.mensajes) ? d.mensajes : [];
          renderChatDj();
        }
      } catch {}
    });
    es.addEventListener("chat_estado", (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (state.estado) {
          state.estado.chatPausado = Boolean(d.chatPausado);
          renderChatDj();
        }
      } catch {}
    });
  }

  function renderChatDj() {
    const est = state.estado;
    const badge = $("djChatEstado");
    const amBadge = $("djAutomodBadge");
    const btnToggle = $("btnToggleChat");
    const listaEl = $("djChatLista");
    if (!badge || !btnToggle || !listaEl) return;

    const pausado = Boolean(est && (est.chatPausado || (est.alAire && est.alAire.chatPausado)));
    badge.textContent = pausado ? "Pausado" : "Activo";
    badge.className = `tag ${pausado ? "tag-warn" : "tag-ok"}`;
    btnToggle.textContent = pausado ? "Reanudar chat" : "Pausar chat";

    if (amBadge) {
      const amOn = !(state.moderacion && state.moderacion.config && state.moderacion.config.automodActiva === false);
      amBadge.textContent = amOn ? "Auto-mod" : "Auto-mod off";
      amBadge.className = `tag ${amOn ? "tag-accent" : ""}`;
    }

    const mensajes = (est && Array.isArray(est.mensajes)) ? est.mensajes : [];
    if (!mensajes.length) {
      listaEl.innerHTML = '<div class="empty-state">Todavía no hay mensajes en el chat.</div>';
      return;
    }

    listaEl.innerHTML = mensajes.slice().reverse().map((m) => `
      <div class="list-row">
        <div class="list-main">
          <div class="dj-chat-meta">
            <span class="dj-chat-time">${esc(m.hora || "")}</span>
            <span class="dj-chat-nick">${esc(m.apodo || "Oyente")}</span>
            ${m.tipo === "sistema" ? '<span class="tag">Sistema</span>' : ""}
          </div>
          <div class="list-sub">${esc(m.texto || "")}</div>
        </div>
        <div class="list-actions">
          ${m.tipo !== "sistema" ? `<button class="btn btn-xs btn-ghost" type="button" data-mute-chat="${m.id}" title="Borrar y silenciar usuario">Silenciar</button>` : ""}
          <button class="btn btn-xs btn-ghost" type="button" data-del-chat="${m.id}" title="Borrar mensaje">✕</button>
        </div>
      </div>
    `).join("");
  }

  function renderPalabrasChips() {
    const cont = $("amPalabrasChips");
    if (!cont) return;
    const lista = state.amPalabrasDraft || [];
    if (!lista.length) {
      cont.innerHTML = '<span class="muted small">Sin palabras personalizadas todavía.</span>';
      return;
    }
    cont.innerHTML = lista.map((p, idx) => `
      <span class="am-chip">${esc(p)} <button type="button" data-rm-palabra="${idx}" aria-label="Quitar">✕</button></span>
    `).join("");
  }

  function renderModeracion() {
    const mod = state.moderacion;
    if (!mod) return;
    const c = mod.config || {};
    $("amActiva").checked = c.automodActiva !== false;
    $("amInsultos").checked = c.bloquearInsultos !== false;
    $("amSpam").checked = c.bloquearSpam !== false;
    $("amMayus").checked = c.bloquearMayusculas !== false;
    $("amTelRedes").checked = Boolean(c.bloquearTelefonosRedes);
    $("amModoLento").value = String(c.modoLentoSeg || 3);
    $("amStrikes").value = String(c.autoSilenciarStrikes ?? 3);
    $("amDuracion").value = String(c.duracionSilencioMin || 10);

    state.amPalabrasDraft = Array.isArray(c.palabrasBloqueadas) ? [...c.palabrasBloqueadas] : [];
    renderPalabrasChips();

    const sil = Array.isArray(mod.silenciados) ? mod.silenciados : [];
    $("amSilCount").textContent = String(sil.length);
    $("btnAmLimpiarSil").classList.toggle("hidden", sil.length === 0);
    const silCont = $("amSilenciadosLista");
    if (!sil.length) {
      silCont.innerHTML = '<div class="empty-state">No hay usuarios silenciados.</div>';
    } else {
      silCont.innerHTML = sil.map((s) => `
        <div class="list-row">
          <div class="list-main">
            <div class="list-title">${esc(s.apodo)} <span class="tag ${s.auto ? "tag-warn" : "tag-accent"}">${s.auto ? "Auto" : "DJ"}</span></div>
            <div class="list-sub">${esc(s.motivo)} · Quedan ${s.minutosRestantes} min</div>
          </div>
          <div class="list-actions">
            <button class="btn btn-xs btn-secondary" type="button" data-unmute="${esc(s.id)}">Quitar</button>
          </div>
        </div>
      `).join("");
    }

    const bloq = Array.isArray(mod.bloqueos) ? mod.bloqueos : [];
    $("amBloqCount").textContent = String(bloq.length);
    const bloqCont = $("amBloqueosLista");
    if (!bloq.length) {
      bloqCont.innerHTML = '<div class="empty-state">No hubo mensajes bloqueados todavía.</div>';
    } else {
      bloqCont.innerHTML = bloq.map((b) => `
        <div class="list-row">
          <div class="list-main">
            <div class="dj-chat-meta">
              <span class="dj-chat-time">${esc(b.hora || "")}</span>
              <span class="dj-chat-nick">${esc(b.apodo)}</span>
              <span class="tag tag-warn">${esc(b.motivo)}</span>
              ${b.silenciado ? '<span class="tag tag-live">Silenciado</span>' : ""}
            </div>
            <div class="list-sub">${esc(b.texto)}</div>
          </div>
        </div>
      `).join("");
    }
    renderChatDj();
  }

  async function cargarModeracion() {
    try {
      state.moderacion = await api("/api/dj/chat/config");
      renderModeracion();
    } catch (e) { toast(e.message, "err"); }
  }

  function renderAudioConfig() {
    const c = state.audioConfig || { fadeActivo: false, fadeSegundos: 4 };
    const activo = Boolean(c.fadeActivo);
    const seg = Number(c.fadeSegundos) || 4;
    ["fadeActivoAire", "fadeActivoCal"].forEach((id) => {
      const el = $(id);
      if (el) el.checked = activo;
    });
    ["fadeSegAire", "fadeSegCal"].forEach((id) => {
      const el = $(id);
      if (el && document.activeElement !== el) el.value = String(seg);
    });
  }

  async function guardarAudioConfig(cambios) {
    try {
      const r = await api("/api/dj/audio-config", {
        method: "PUT",
        body: JSON.stringify(cambios)
      });
      if (r.config) state.audioConfig = r.config;
      renderAudioConfig();
      const c = state.audioConfig;
      toast(c.fadeActivo ? `Fade activado (${c.fadeSegundos}s)` : "Fade desactivado");
    } catch (e) {
      toast(e.message, "err");
      renderAudioConfig();
    }
  }

  function renderTodo() {
    renderAudioConfig();
    renderAire();
    renderModeracion();
    renderChatDj();
    renderCalendario();
    renderLocuciones();
    renderCreadores();
    renderBiblioteca();
  }

  function origenMeta(origen) {
    const map = {
      live: ["EN VIVO", "tag-live"],
      dj: ["DJ", "tag-accent"],
      programado: ["Calendario", "tag-ok"],
      locucion: ["Locución", "tag-warn"],
      respaldo: ["Aleatorio MP3", ""]
    };
    return map[origen] || ["Radio", ""];
  }

  function actualizarRelojLive() {
    try {
      const ahora = new Date();
      const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Argentina/Buenos_Aires",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      });
      const p = Object.fromEntries(fmt.formatToParts(ahora).map((x) => [x.type, x.value]));
      const mapa = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const dia = mapa[p.weekday] ?? 0;
      const hh = String(Number(p.hour) % 24).padStart(2, "0");
      const mm = String(Number(p.minute) % 60).padStart(2, "0");
      const txt = `${DIAS_CORTO[dia]} ${hh}:${mm}`;
      $("relojAr").textContent = txt;
      $("relojArMob").textContent = txt;
    } catch {}
  }

  function renderAire() {
    const est = state.estado;
    if (!est || !est.alAire) return;
    const aire = est.alAire;
    const motor = aire.motor || {};

    if (aire.relojArgentina && (aire.relojArgentina.textoHora || aire.relojArgentina.horaTexto)) {
      const horaTxt = aire.relojArgentina.textoHora || aire.relojArgentina.horaTexto;
      const txt = `${DIAS_CORTO[aire.relojArgentina.dia]} ${horaTxt}`;
      $("relojAr").textContent = txt;
      $("relojArMob").textContent = txt;
    } else {
      actualizarRelojLive();
    }
    const oy = String(motor.oyentesAudio || 0);
    $("oyentesBadge").textContent = oy;
    $("oyentesMob").textContent = oy;

    // Banner Live
    const live = aire.liveActivo;
    const claveLive = live ? `${live.creadorId}|${live.plataforma}|${live.usuario || ""}` : "";
    if (claveLive !== ultimaClaveLive) { ultimaClaveLive = claveLive; if (state.creadores) renderCreadores(); }
    if (motor.ultimoErrorLive && motor.ultimoErrorLive.ts && motor.ultimoErrorLive.ts !== state.ultimoErrorLiveVistoTs) {
      const yaInicializado = state.ultimoErrorLiveVistoTs !== undefined;
      state.ultimoErrorLiveVistoTs = motor.ultimoErrorLive.ts;
      if (yaInicializado && Date.now() - motor.ultimoErrorLive.ts < 30_000) {
        const ue = motor.ultimoErrorLive;
        toast(`Live falló (${ue.creador || ue.plataforma}): ${String(ue.error || "").slice(0, 140)}`, "err");
      }
    }
    $("liveBanner").classList.toggle("hidden", !live);
    if (live) {
      $("liveBannerTitulo").textContent = live.titulo || `EN VIVO: ${live.creadorNombre}`;
      const ctl = live.control || { volumen: 100, silenciado: false };
      const platTxt = live.plataforma === "twitch"
        ? `Twitch${live.usuario ? ` (${live.usuario})` : ""}`
        : `TikTok Live${live.usuario ? ` (@${live.usuario})` : ""}`;
      $("liveBannerSub").textContent = `${platTxt}${ctl.silenciado ? " · Silenciado" : ""}`;
      $("btnLiveMute").textContent = ctl.silenciado ? "Reactivar sonido" : "Silenciar";
      if (!liveVolArrastrando) {
        $("liveVol").value = ctl.volumen;
        $("liveVolTxt").textContent = `${ctl.volumen}%`;
      }
    }

    const [txtOrigen, clsOrigen] = origenMeta(aire.origen);
    $("nowOrigen").textContent = txtOrigen;
    $("nowOrigen").className = `tag ${clsOrigen}`;
    $("miniOrigen").textContent = txtOrigen;
    $("miniOrigen").className = `tag ${clsOrigen}`;

    $("nowPrograma").textContent = aire.programa || "K-Nation Radio 24/7";
    $("miniPrograma").textContent = aire.programa || "K-Nation Radio 24/7";
    $("nowTitulo").textContent = aire.titulo || "K-Nation Radio";
    $("miniTitulo").textContent = aire.titulo || "K-Nation Radio";

    const sub = [];
    sub.push(aire.estado === "buffering" ? "Conectando audio..." : (aire.artista || "En vivo 24/7"));
    const pre = motor.proximaPrecargada;
    if (pre && pre.titulo && pre.origen !== "locucion") {
      sub.push(`Sigue: ${pre.titulo}`);
    }
    $("nowSub").textContent = sub.join(" · ");

    const img = $("nowPortada");
    const fb = $("nowPortadaFallback");
    if (aire.portada) {
      img.src = aire.portada;
      img.classList.remove("hidden");
      fb.classList.add("hidden");
    } else {
      img.classList.add("hidden");
      fb.classList.remove("hidden");
    }

    const bloqueInfo = $("nowBloqueInfo");
    if (aire.bloqueActivo) {
      bloqueInfo.classList.remove("hidden");
      bloqueInfo.innerHTML = `Bloque activo: <strong>${esc(aire.bloqueActivo.titulo)}</strong> · <span class="mono">${esc(aire.bloqueActivo.horaInicio)}–${esc(aire.bloqueActivo.horaFin)}</span> (${aire.bloqueActivo.cantidadTemas} temas)`;
    } else {
      bloqueInfo.classList.add("hidden");
    }

    // A continuación: Cola manual + Próximas de la playlist programada (ambas 100% reordenables)
    const colaRaw = aire.cola || [];
    const prog = Array.isArray(aire.proximasProgramadas) ? aire.proximasProgramadas : [];
    const preVisible = pre && pre.titulo && pre.origen !== "locucion" ? pre : null;

    // Armar lista manual integrando la precargada si proviene de cola DJ
    const listaCola = [];
    const preEnCola = Boolean(preVisible && preVisible.origen === "dj");
    if (preEnCola) {
      listaCola.push({ ...preVisible, esPrecargada: true });
    }
    for (const item of colaRaw) {
      if (preEnCola && preVisible.id && item.id === preVisible.id) continue;
      listaCola.push({ ...item, esPrecargada: false });
    }

    // Armar lista de playlist integrando la precargada si proviene del calendario
    const listaProg = [];
    const preEnProg = Boolean(preVisible && preVisible.origen === "programado");
    if (preEnProg) {
      listaProg.push({ ...preVisible, esPrecargada: true });
    }
    for (const p of prog) {
      if (!p || !p.titulo) continue;
      if (preEnProg && ((p.youtubeId && p.youtubeId === preVisible.youtubeId) || p.titulo === preVisible.titulo)) continue;
      listaProg.push({ ...p, esPrecargada: false });
    }

    const totalVisibles = listaCola.length + listaProg.length;
    $("colaCount").textContent = String(totalVisibles);
    $("btnVaciarCola").classList.toggle("hidden", listaCola.length === 0);

    const cont = $("colaLista");
    cont.innerHTML = "";

    if (!listaCola.length && !listaProg.length) {
      cont.innerHTML = '<div class="empty-state">Sin temas en cola ni bloque programado. Sonará la biblioteca local en aleatorio.</div>';
      return;
    }

    const conectarDrag = (row, seccion, idx, onDropMove) => {
      row.draggable = true;
      row.addEventListener("dragstart", (ev) => {
        row.classList.add("dragging");
        try { ev.dataTransfer.setData("text/plain", JSON.stringify({ seccion, idx })); } catch {}
        ev.dataTransfer.effectAllowed = "move";
      });
      row.addEventListener("dragend", () => {
        row.classList.remove("dragging");
        cont.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
      });
      row.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        row.classList.add("drag-over");
      });
      row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
      row.addEventListener("drop", (ev) => {
        ev.preventDefault();
        row.classList.remove("drag-over");
        try {
          const d = JSON.parse(ev.dataTransfer.getData("text/plain") || "{}");
          if (d.seccion === seccion && Number.isInteger(d.idx) && d.idx !== idx) {
            onDropMove(d.idx, idx);
          }
        } catch {}
      });
    };

    if (listaCola.length) {
      const lbl = document.createElement("div");
      lbl.className = "queue-divider";
      lbl.textContent = "Cola manual DJ";
      cont.appendChild(lbl);
      listaCola.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "list-row drag-row";
        row.innerHTML = `
          <span class="drag-handle" title="Arrastrar para reordenar">⋮⋮</span>
          <div class="list-main">
            <div class="list-title"><span class="mono muted">${idx + 1}.</span> ${esc(item.titulo)} ${item.esPrecargada ? '<span class="tag tag-ok">Siguiente</span>' : ""}</div>
            <div class="list-sub">${esc(item.origen || "DJ")}</div>
          </div>
          <div class="list-actions">
            <button class="btn btn-xs btn-secondary" data-act="play" type="button" title="Sonar ahora">▶</button>
            <button class="btn btn-xs btn-ghost" data-act="up" type="button" title="Subir" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button class="btn btn-xs btn-ghost" data-act="down" type="button" title="Bajar" ${idx === listaCola.length - 1 ? "disabled" : ""}>↓</button>
            <button class="btn btn-xs btn-ghost" data-act="del" type="button" title="Quitar">✕</button>
          </div>
        `;
        row.querySelector('[data-act="play"]').onclick = () => accionDj({ accion: "poner_desde_cola", colaId: item.id, esPrecargada: item.esPrecargada }, "Poniendo ahora...");
        row.querySelector('[data-act="up"]').onclick = () => accionDj({ accion: "mover_cola", colaId: item.id, esPrecargada: item.esPrecargada, tienePrecargada: preEnCola, direccion: "arriba" });
        row.querySelector('[data-act="down"]').onclick = () => accionDj({ accion: "mover_cola", colaId: item.id, esPrecargada: item.esPrecargada, tienePrecargada: preEnCola, direccion: "abajo" });
        row.querySelector('[data-act="del"]').onclick = () => accionDj({ accion: "quitar_cola", colaId: item.id, esPrecargada: item.esPrecargada });
        conectarDrag(row, "cola", idx, (fromIdx, toIdx) => {
          const mov = listaCola[fromIdx];
          if (!mov) return;
          accionDj({ accion: "mover_cola", colaId: mov.id, esPrecargada: mov.esPrecargada, tienePrecargada: preEnCola, nuevoIndice: toIdx });
        });
        cont.appendChild(row);
      });
    }

    if (listaProg.length) {
      const hdr = document.createElement("div");
      hdr.className = "queue-divider-row";
      hdr.innerHTML = `
        <div class="queue-divider">${esc(aire.bloqueActivo ? `Playlist · ${aire.bloqueActivo.titulo}` : "Programación")}</div>
        <button class="btn btn-xs btn-ghost" type="button" data-act="mezclar">Mezclar</button>
      `;
      hdr.querySelector('[data-act="mezclar"]').onclick = () => accionDj({ accion: "mezclar_programadas" }, "Orden mezclado");
      cont.appendChild(hdr);
      const visiblesProg = listaProg.slice(0, 15);
      visiblesProg.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "list-row drag-row";
        row.innerHTML = `
          <span class="drag-handle" title="Arrastrar para reordenar">⋮⋮</span>
          <div class="list-main">
            <div class="list-title"><span class="mono muted">${idx + 1}.</span> ${esc(item.titulo)} ${item.esPrecargada ? '<span class="tag tag-ok">Siguiente</span>' : ""}</div>
          </div>
          <div class="list-actions">
            <button class="btn btn-xs btn-secondary" data-act="play" type="button" title="Sonar ahora">▶</button>
            <button class="btn btn-xs btn-ghost" data-act="up" type="button" title="Subir" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button class="btn btn-xs btn-ghost" data-act="down" type="button" title="Bajar" ${idx === visiblesProg.length - 1 ? "disabled" : ""}>↓</button>
            <button class="btn btn-xs btn-ghost" data-act="del" type="button" title="Quitar de la cola">✕</button>
          </div>
        `;
        row.querySelector('[data-act="play"]').onclick = () => accionDj({ accion: "poner_programada", posicion: idx, esPrecargada: item.esPrecargada, tienePrecargada: preEnProg }, "Poniendo ahora...");
        row.querySelector('[data-act="up"]').onclick = () => accionDj({ accion: "mover_programada", posicion: idx, esPrecargada: item.esPrecargada, tienePrecargada: preEnProg, direccion: "arriba" });
        row.querySelector('[data-act="down"]').onclick = () => accionDj({ accion: "mover_programada", posicion: idx, esPrecargada: item.esPrecargada, tienePrecargada: preEnProg, direccion: "abajo" });
        row.querySelector('[data-act="del"]').onclick = () => accionDj({ accion: "quitar_programada", posicion: idx, esPrecargada: item.esPrecargada, tienePrecargada: preEnProg });
        conectarDrag(row, "prog", idx, (fromIdx, toIdx) => {
          const mov = visiblesProg[fromIdx];
          if (!mov) return;
          accionDj({ accion: "mover_programada", posicion: fromIdx, esPrecargada: mov.esPrecargada, tienePrecargada: preEnProg, nuevoIndice: toIdx });
        });
        cont.appendChild(row);
      });
    }
  }

  function renderCalendario() {
    const bloques = (state.calendario && state.calendario.bloques) || [];
    const locs = (state.locuciones && state.locuciones.locuciones) || [];
    const locMap = new Map(locs.map((l) => [l.id, l.nombre]));
    const diaHoy = state.calendario && state.calendario.reloj ? state.calendario.reloj.dia : -1;

    // Actualizar select de intro en modal
    const sel = $("bloqueLocucion");
    const valPrev = sel.value;
    sel.innerHTML = '<option value="">Ninguna</option>';
    const etiquetaTipo = (t) => (t === "intro" ? "Intro" : t === "bienvenida" ? "Al dar Play" : "General");
    locs.forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.id;
      opt.textContent = `${l.nombre} (${etiquetaTipo(l.tipo)})`;
      sel.appendChild(opt);
    });
    sel.value = valPrev;

    const diasAMostrar = state.filtroDia === "todos" ? ORDEN_SEMANA : [Number(state.filtroDia)];
    const grid = $("calendarioGrid");
    grid.innerHTML = "";

    diasAMostrar.forEach((dia) => {
      const delDia = bloques
        .filter((b) => (b.dias || []).includes(dia))
        .sort((a, b) => String(a.horaInicio).localeCompare(String(b.horaInicio)));

      const col = document.createElement("div");
      col.className = `cal-day-col${dia === diaHoy ? " is-today" : ""}`;
      col.innerHTML = `
        <div class="cal-day-head">
          <span class="cal-day-name">${DIAS_LARGO[dia]}</span>
          ${dia === diaHoy ? '<span class="tag tag-accent">Hoy</span>' : `<span class="count-badge">${delDia.length}</span>`}
        </div>
      `;

      if (!delDia.length) {
        const emp = document.createElement("div");
        emp.className = "muted small";
        emp.textContent = "Aleatorio MP3";
        col.appendChild(emp);
      } else {
        delDia.forEach((b) => {
          const introNombre = b.locucionInicioId ? locMap.get(b.locucionInicioId) : "";
          const card = document.createElement("div");
          card.className = `cal-block${b.enVivoAhora ? " live-now" : ""}${!b.activo ? " paused" : ""}`;
          card.innerHTML = `
            <div class="cal-time">
              <span>${esc(b.horaInicio)} – ${esc(b.horaFin)}</span>
              ${b.enVivoAhora ? '<span class="tag tag-accent">Al aire</span>' : (!b.activo ? '<span class="tag">Pausado</span>' : "")}
            </div>
            <div class="cal-title">${esc(b.titulo)}</div>
            <div class="cal-meta">${b.cantidadTemas || 0} temas · ${b.orden === "secuencial" ? "En orden" : "Aleatorio"}${introNombre ? ` · Intro: ${esc(introNombre)}` : ""}</div>
            <div class="cal-actions">
              <button class="btn btn-xs btn-secondary" data-act="edit" type="button">Editar</button>
              <button class="btn btn-xs btn-ghost" data-act="refresh" type="button">Refrescar</button>
              <button class="btn btn-xs btn-ghost" data-act="del" type="button">Borrar</button>
            </div>
          `;
          card.querySelector('[data-act="edit"]').onclick = () => abrirFormBloque(b);
          card.querySelector('[data-act="refresh"]').onclick = async () => {
            try {
              toast("Actualizando playlist...");
              state.calendario = await api(`/api/dj/bloques/${encodeURIComponent(b.id)}/refrescar`, { method: "POST" });
              renderCalendario();
              toast("Playlist actualizada");
            } catch (e) { toast(e.message, "err"); }
          };
          card.querySelector('[data-act="del"]').onclick = async () => {
            if (!confirm(`¿Borrar "${b.titulo}"?`)) return;
            try {
              state.calendario = await api(`/api/dj/bloques/${encodeURIComponent(b.id)}`, { method: "DELETE" });
              renderCalendario();
              toast("Bloque eliminado");
            } catch (e) { toast(e.message, "err"); }
          };
          col.appendChild(card);
        });
      }
      grid.appendChild(col);
    });
  }

  function formatearHoraTeclado(raw, completar = false) {
    const digits = String(raw || "").replace(/\D/g, "").slice(0, 4);
    if (!completar) {
      if (digits.length <= 2) return digits;
      return `${digits.slice(0, 2)}:${digits.slice(2)}`;
    }
    if (!digits) return "";
    let h = 0;
    let m = 0;
    if (digits.length <= 2) {
      h = Number(digits);
    } else if (digits.length === 3) {
      h = Number(digits.slice(0, 1));
      m = Number(digits.slice(1));
    } else {
      h = Number(digits.slice(0, 2));
      m = Number(digits.slice(2));
    }
    if (h > 23) h = 23;
    if (m > 59) m = 59;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  function abrirFormBloque(b = null) {
    $("tituloFormBloque").textContent = b ? "Editar bloque" : "Nuevo bloque";
    $("bloqueId").value = b ? b.id : "";
    $("bloqueTitulo").value = b ? b.titulo : "";
    $("bloqueInicio").value = b ? b.horaInicio : "18:00";
    $("bloqueFin").value = b ? b.horaFin : "20:00";
    $("bloqueUrl").value = b ? b.youtubeUrl : "";
    $("bloqueOrden").value = b ? (b.orden || "aleatorio") : "aleatorio";
    $("bloqueLocucion").value = b ? (b.locucionInicioId || "") : "";
    $("bloqueActivo").checked = b ? b.activo !== false : true;
    const diasSet = new Set(b ? (b.dias || []) : [1, 2, 3, 4, 5]);
    $("bloqueDiasPicker").querySelectorAll(".day-toggle").forEach((btn) => {
      btn.classList.toggle("active", diasSet.has(Number(btn.dataset.dia)));
    });
    abrirModal("modalBloque");
  }

  function sincronizarCamposModoLoc() {
    const modo = $("locCfgModo").value;
    const cfg = (state.locuciones && state.locuciones.config) || {};
    $("locCfgValorWrap").classList.toggle("hidden", modo === "manual");
    $("locCfgValorLabel").textContent = modo === "minutos" ? "Minutos" : "Canciones";
    $("locCfgValor").min = modo === "minutos" ? "2" : "1";
    $("locCfgValor").max = modo === "minutos" ? "180" : "50";
    $("locCfgValor").value = modo === "minutos" ? (cfg.cadaMinutos || 15) : (cfg.cadaCanciones || 4);
  }

  function abrirEditLocucion(l) {
    $("editLocId").value = l.id;
    $("editLocNombre").value = l.nombre || "";
    $("editLocTipo").value = l.tipo || "general";
    $("editLocActivo").checked = l.activo !== false;
    abrirModal("modalEditLoc");
  }

  function renderLocuciones() {
    const data = state.locuciones || {};
    const cfg = data.config || {};
    const forzada = data.locucionForzada || null;

    $("locCfgActivo").checked = Boolean(cfg.activo);
    $("locCfgModo").value = (cfg.modo === "minutos" || cfg.modo === "manual") ? cfg.modo : "canciones";
    sincronizarCamposModoLoc();
    $("locCfgOrden").value = cfg.orden === "aleatorio" ? "aleatorio" : "secuencial";
    $("locCfgNoRepetir").checked = cfg.noRepetirSeguidas !== false;
    const vol = Number(cfg.volumenPct) || 100;
    $("locCfgVol").value = String(vol);
    $("locCfgVolTxt").textContent = `${vol}%`;

    $("locEstadoProxima").textContent = data.proximaEstimada || "Solo manual";
    $("locEstadoProxima").className = `tag ${forzada ? "tag-accent" : (cfg.activo && cfg.modo !== "manual" ? "tag-ok" : "")}`;
    $("btnLocCancelarCola").classList.toggle("hidden", !forzada);

    // Panel Al dar Play en la tienda
    const locs = data.locuciones || [];
    $("locPlayActivo").checked = Boolean(cfg.alDarPlay);
    $("locPlayFreq").value = cfg.alDarPlayFrecuencia === "sesion" ? "sesion" : "siempre";
    $("locPlayBadge").textContent = cfg.alDarPlay ? "Activo" : "Apagado";
    $("locPlayBadge").className = `tag ${cfg.alDarPlay ? "tag-ok" : ""}`;

    const selPlay = $("locPlayAudioId");
    const prevPlayVal = cfg.alDarPlayId || "";
    selPlay.innerHTML = '<option value="">Rotar automáticamente</option>';
    locs.forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.id;
      const tipoLbl = l.tipo === "bienvenida" ? "Al dar Play" : l.tipo === "intro" ? "Intro" : "General";
      opt.textContent = `${l.nombre} (${tipoLbl})`;
      selPlay.appendChild(opt);
    });
    selPlay.value = prevPlayVal;

    $("locCount").textContent = String(locs.length);
    const cont = $("locucionesLista");
    cont.innerHTML = "";
    if (!locs.length) {
      cont.innerHTML = '<div class="empty-state">No hay audios cargados todavía. Tocá «+ Subir audio» para agregar el primero.</div>';
      return;
    }

    const metaTipo = (t) => {
      if (t === "intro") return ["Intro", "tag-accent"];
      if (t === "bienvenida") return ["Al dar Play", "tag-ok"];
      return ["General", "tag-warn"];
    };

    locs.forEach((l, idx) => {
      const sonandoPreview = state.previewId === l.id;
      const esForzada = Boolean(forzada && forzada.id === l.id);
      const [lblTipo, clsTipo] = metaTipo(l.tipo);
      const pasadas = Number(l.reproducciones) || 0;
      const row = document.createElement("div");
      row.className = "list-row";
      row.innerHTML = `
        <div class="list-main">
          <div class="list-title"><span class="mono muted">${idx + 1}.</span> ${esc(l.nombre)} ${esForzada ? '<span class="tag tag-accent">Programada</span>' : ""}</div>
          <div class="list-sub">
            <span class="tag ${clsTipo}">${lblTipo}</span>
            <span class="mono">${l.duracionSeg || 0}s</span> · ${l.activo ? "Activa" : "Pausada"} · ${pasadas} ${pasadas === 1 ? "pasada" : "pasadas"}
          </div>
        </div>
        <div class="list-actions">
          <button class="btn btn-xs btn-ghost" data-act="up" type="button" title="Subir" ${idx === 0 ? "disabled" : ""}>↑</button>
          <button class="btn btn-xs btn-ghost" data-act="down" type="button" title="Bajar" ${idx === locs.length - 1 ? "disabled" : ""}>↓</button>
          <button class="btn btn-xs btn-secondary" data-act="play" type="button">${sonandoPreview ? "Parar" : "Oír"}</button>
          <button class="btn btn-xs btn-ghost" data-act="edit" type="button">Editar</button>
          <button class="btn btn-xs btn-secondary" data-act="next" type="button">Próxima</button>
          <button class="btn btn-xs btn-primary" data-act="now" type="button">Ahora</button>
          <button class="btn btn-xs btn-ghost" data-act="toggle" type="button">${l.activo ? "Pausar" : "Activar"}</button>
          <button class="btn btn-xs btn-ghost" data-act="del" type="button" title="Borrar">✕</button>
        </div>
      `;
      row.querySelector('[data-act="up"]').onclick = async () => {
        try {
          state.locuciones = await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/reordenar`, {
            method: "POST", body: JSON.stringify({ direccion: "arriba" })
          });
          renderLocuciones();
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="down"]').onclick = async () => {
        try {
          state.locuciones = await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/reordenar`, {
            method: "POST", body: JSON.stringify({ direccion: "abajo" })
          });
          renderLocuciones();
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="play"]').onclick = () => {
        const audio = $("audioPreview");
        if (state.previewId === l.id) {
          audio.pause();
          state.previewId = null;
          renderLocuciones();
          return;
        }
        state.previewId = l.id;
        audio.src = `${l.audioUrl}?t=${Date.now()}`;
        audio.onended = () => { state.previewId = null; renderLocuciones(); };
        audio.play().catch(() => { state.previewId = null; toast("No se pudo reproducir", "err"); renderLocuciones(); });
        renderLocuciones();
      };
      row.querySelector('[data-act="edit"]').onclick = () => abrirEditLocucion(l);
      row.querySelector('[data-act="next"]').onclick = async () => {
        try {
          const r = await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/disparar`, { method: "POST", body: JSON.stringify({ ahora: false }) });
          if (r.locuciones) { state.locuciones = r.locuciones; renderLocuciones(); }
          toast("Sonará al terminar el tema actual");
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="now"]').onclick = async () => {
        try {
          const r = await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/disparar`, { method: "POST", body: JSON.stringify({ ahora: true }) });
          if (r.locuciones) { state.locuciones = r.locuciones; renderLocuciones(); }
          toast("Disparando locución ahora");
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="toggle"]').onclick = async () => {
        try {
          state.locuciones = await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}`, {
            method: "PUT",
            body: JSON.stringify({ activo: !l.activo })
          });
          renderLocuciones();
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="del"]').onclick = async () => {
        if (!confirm(`¿Borrar "${l.nombre}"?`)) return;
        try {
          state.locuciones = await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}`, { method: "DELETE" });
          renderLocuciones();
          renderCalendario();
          toast("Locución eliminada");
        } catch (e) { toast(e.message, "err"); }
      };
      cont.appendChild(row);
    });
  }

  // ── Reportes de audiencia y SADAIC ──
  function fmtMmSs(seg) {
    const s = Math.max(0, Math.round(Number(seg) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function qsReportes(extra = {}) {
    const p = new URLSearchParams();
    p.set("periodo", state.repPeriodo || "hoy");
    if (state.repPeriodo === "rango" && state.repDesde && state.repHasta) {
      p.set("desde", state.repDesde);
      p.set("hasta", state.repHasta);
    }
    const q = ($("repFiltro") && $("repFiltro").value.trim()) || "";
    if (q) p.set("q", q);
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== "") p.set(k, String(v));
    }
    return p.toString();
  }

  async function cargarReportes() {
    try {
      const data = await api(`/api/dj/reportes?${qsReportes()}`);
      state.reportes = data;
      if (data.rango) {
        $("repDesde").value = data.rango.desde || "";
        $("repHasta").value = data.rango.hasta || "";
        // Auto-ajustar modo de gráfico si es 1 día vs varios días
        if (data.rango.desde === data.rango.hasta && state.repPeriodo !== "rango") {
          state.repChartModo = "hora";
        } else if (data.porDia && data.porDia.length > 1 && state.repPeriodo !== "hoy" && state.repPeriodo !== "ayer") {
          state.repChartModo = "dia";
        }
      }
      renderReportes();
    } catch (e) {
      toast(e.message, "err");
    }
  }

  function renderReportes() {
    const rep = state.reportes;
    if (!rep) return;
    const r = rep.resumen || {};
    $("kpiAhora").textContent = String(r.oyentesAhora || 0);
    $("kpiPico").textContent = String(r.pico || 0);
    $("kpiProm").textContent = String(r.promedio || 0);
    $("kpiConn").textContent = String(r.conexiones || 0);
    $("kpiTemas").textContent = String(r.cancionesEmitidas || 0);
    $("kpiHoras").textContent = `${r.horasMusica || 0}h`;

    $("btnChartHora").className = `btn btn-xs ${state.repChartModo === "hora" ? "btn-primary" : "btn-ghost"}`;
    $("btnChartDia").className = `btn btn-xs ${state.repChartModo === "dia" ? "btn-primary" : "btn-ghost"}`;
    $("btnSadaicCrono").className = `btn btn-xs ${state.repTablaModo === "crono" ? "btn-primary" : "btn-ghost"}`;
    $("btnSadaicRank").className = `btn btn-xs ${state.repTablaModo === "rank" ? "btn-primary" : "btn-ghost"}`;

    // Gráfico de barras de audiencia
    const chart = $("repChart");
    const serie = state.repChartModo === "dia" ? (rep.porDia || []) : (rep.porHora || []);
    $("repChartTitulo").textContent = state.repChartModo === "dia"
      ? `Audiencia por día (${rep.rango.desde} a ${rep.rango.hasta})`
      : `Audiencia por hora (${rep.rango.desde === rep.rango.hasta ? rep.rango.desde : `${rep.rango.desde} a ${rep.rango.hasta}`})`;

    const maxPico = Math.max(1, ...serie.map((x) => x.pico || 0));
    if (!serie.length) {
      chart.innerHTML = '<div class="empty-state" style="width:100%">Sin datos en este período.</div>';
    } else {
      chart.innerHTML = serie.map((item) => {
        const pico = item.pico || 0;
        const pct = Math.max(pico > 0 ? 6 : 2, Math.round((pico / maxPico) * 100));
        const lbl = state.repChartModo === "dia" ? String(item.fecha || "").slice(5) : String(item.hora).padStart(2, "0");
        const tip = state.repChartModo === "dia"
          ? `${item.fecha}: Pico ${pico} · Prom ${item.promedio} · ${item.conexiones} conexiones · ${item.canciones} temas`
          : `${item.etiqueta}: Pico ${pico} · Prom ${item.promedio} · ${item.conexiones} conexiones`;
        return `
          <div class="rep-bar-col" title="${esc(tip)}">
            <span class="rep-bar-val">${pico > 0 ? pico : ""}</span>
            <div class="rep-bar-track"><div class="rep-bar-fill" style="height:${pct}%"></div></div>
            <span class="rep-bar-lbl mono">${esc(lbl)}</span>
          </div>
        `;
      }).join("");
    }

    // Tabla SADAIC (Cronológico o Ranking)
    const head = $("repTablaHead");
    const body = $("repTablaBody");
    if (state.repTablaModo === "rank") {
      const rank = rep.ranking || [];
      $("repCancionesCount").textContent = String(rank.length);
      head.innerHTML = "<tr><th>#</th><th>Intérprete</th><th>Obra / Canción</th><th>Pasadas</th><th>Tiempo total</th><th>Última emisión</th></tr>";
      if (!rank.length) {
        body.innerHTML = '<tr><td colspan="6" class="muted">Todavía no hay canciones registradas en este período.</td></tr>';
      } else {
        body.innerHTML = rank.map((x, i) => `
          <tr>
            <td class="mono muted">${i + 1}</td>
            <td><strong>${esc(x.artista)}</strong></td>
            <td>${esc(x.cancion)}</td>
            <td class="mono">${x.pasadas}</td>
            <td class="mono">${fmtMmSs(x.duracionTotalSeg)}</td>
            <td class="mono muted">${esc(x.ultimaEmision)}</td>
          </tr>
        `).join("");
      }
    } else {
      const list = rep.canciones || [];
      $("repCancionesCount").textContent = String(rep.totalCanciones || list.length);
      head.innerHTML = "<tr><th>Fecha</th><th>Hora</th><th>Intérprete</th><th>Obra / Canción</th><th>Duración</th><th>Programa</th><th>Oyentes</th></tr>";
      if (!list.length) {
        body.innerHTML = '<tr><td colspan="7" class="muted">Todavía no hay canciones registradas en este período.</td></tr>';
      } else {
        body.innerHTML = list.map((c) => `
          <tr>
            <td class="mono muted">${esc(c.fecha)}</td>
            <td class="mono">${esc(c.horaInicio)}</td>
            <td><strong>${esc(c.artista)}</strong></td>
            <td>${esc(c.cancion)} ${c.enCurso ? '<span class="tag tag-ok">Al aire</span>' : ""}</td>
            <td class="mono">${fmtMmSs(c.duracionSeg)}</td>
            <td class="muted">${esc(c.programa)}</td>
            <td class="mono">${c.oyentes || 0}</td>
          </tr>
        `).join("");
      }
    }
  }

  function descargarCsvReporte(tipo) {
    const url = `/api/dj/reportes/csv?${qsReportes({ tipo })}`;
    window.location.href = url;
  }

  let liveVolArrastrando = false;
  let ultimaClaveLive = "";

  function renderCreadores() {
    const lista = (state.creadores && state.creadores.creadores) || [];
    const cfg = (state.creadores && state.creadores.discordConfig) || {};

    const pills = $("discordStatusPills");
    const items = [
      ["Public Key", cfg.publicKeyConfigurada],
      ["App ID", cfg.appIdConfigurado],
      ["Bot Token", cfg.botTokenConfigurado],
      ["Guild ID", cfg.guildIdConfigurado],
      ["Webhook Live", cfg.webhookLiveConfigurado],
      ["Cookies TikTok", cfg.tiktokCookiesCargadas]
    ];
    pills.innerHTML = items.map(([k, ok]) => `<span class="tag ${ok ? "tag-ok" : ""}">${k}: ${ok ? "OK" : "Falta"}</span>`).join("");

    const admInp = $("discordAdminIds");
    if (admInp && document.activeElement !== admInp) {
      const admList = (state.creadores && state.creadores.discordAdminIds) || [];
      admInp.value = admList.join(", ");
    }

    const cont = $("creadoresLista");
    cont.innerHTML = "";
    if (!lista.length) {
      cont.innerHTML = '<div class="panel empty-state">Todavía no cargaste creadores. Tocá «+ Nuevo creador» para vincular sus perfiles.</div>';
      return;
    }

    lista.forEach((c) => {
      const inicial = (c.nombre || "K").slice(0, 1).toUpperCase();
      const card = document.createElement("article");
      const live = state.estado && state.estado.alAire && state.estado.alAire.liveActivo;
      const alAireAhora = live && live.creadorId === c.id;
      card.className = "creator-card" + (alAireAhora ? " al-aire" : "");
      card.innerHTML = `
        <div class="creator-top">
          <div class="creator-avatar">${esc(inicial)}</div>
          <div class="creator-info">
            <div class="creator-name">${esc(c.nombre)} ${alAireAhora ? '<span class="tag tag-ok">AL AIRE</span>' : ""}${!c.activo ? '<span class="tag">Inactivo</span>' : ""}</div>
            <div class="creator-handles">
              ${c.twitchUsuario ? `<span class="handle-chip">Twitch: ${esc(c.twitchUsuario)}</span>` : ""}
              ${c.tiktokUsuario ? `<span class="handle-chip">TikTok: @${esc(c.tiktokUsuario)}</span>` : ""}
              ${c.discordUserId ? `<span class="handle-chip mono">ID ${esc(c.discordUserId)}</span>` : ""}
            </div>
          </div>
        </div>
        <div class="creator-foot">
          <div class="list-actions">
            ${c.twitchUsuario ? '<button class="btn btn-xs btn-danger" data-act="twitch" type="button">Live Twitch</button>' : ""}
            ${c.tiktokUsuario ? '<button class="btn btn-xs btn-danger" data-act="tiktok" type="button">Live TikTok</button>' : ""}
          </div>
          <div class="list-actions">
            <button class="btn btn-xs btn-ghost" data-act="edit" type="button">Editar</button>
            <button class="btn btn-xs btn-ghost" data-act="del" type="button">Borrar</button>
          </div>
        </div>
      `;
      const btnTw = card.querySelector('[data-act="twitch"]');
      if (btnTw) btnTw.onclick = () => iniciarLiveManual(c, "twitch");
      const btnTk = card.querySelector('[data-act="tiktok"]');
      if (btnTk) btnTk.onclick = () => iniciarLiveManual(c, "tiktok");
      card.querySelector('[data-act="edit"]').onclick = () => abrirFormCreador(c);
      card.querySelector('[data-act="del"]').onclick = async () => {
        if (!confirm(`¿Borrar a "${c.nombre}"?`)) return;
        try {
          state.creadores = await api(`/api/dj/creadores/${encodeURIComponent(c.id)}`, { method: "DELETE" });
          if (state.creadores.alAire && state.estado) {
            state.estado.alAire = state.creadores.alAire;
            renderAire();
          }
          renderCreadores();
          toast("Creador eliminado");
        } catch (e) { toast(e.message, "err"); }
      };
      cont.appendChild(card);
    });
  }

  async function iniciarLiveManual(creador, plataforma) {
    const platNombre = plataforma === "twitch" ? "Twitch" : "TikTok Live";
    const l = state.estado && state.estado.alAire && state.estado.alAire.liveActivo;
    const msg = l
      ? `¿Sacar a ${l.creadorNombre} y poner a ${creador.nombre} (${platNombre})?`
      : `¿Cortar la música actual y salir en vivo con ${creador.nombre} (${platNombre})?`;
    if (!confirm(msg)) return;
    try {
      const r = await api(`/api/dj/creadores/${encodeURIComponent(creador.id)}/live`, {
        method: "POST",
        body: JSON.stringify({ plataforma })
      });
      if (state.estado && r.alAire) state.estado.alAire = r.alAire;
      renderAire();
      toast(`Conectando live de ${creador.nombre}...`);
      renderCreadores();
    } catch (e) { toast(e.message, "err"); }
  }

  function abrirFormCreador(c = null) {
    $("tituloFormCreador").textContent = c ? "Editar creador" : "Nuevo creador";
    $("creadorId").value = c ? c.id : "";
    $("creadorNombre").value = c ? c.nombre : "";
    $("creadorDiscordId").value = c ? (c.discordUserId || "") : "";
    $("creadorTwitch").value = c ? (c.twitchUsuario || "") : "";
    $("creadorTiktok").value = c ? (c.tiktokUsuario || "") : "";
    $("creadorActivo").checked = c ? c.activo !== false : true;
    abrirModal("modalCreador");
  }

  function renderBiblioteca() {
    const q = ($("bibFiltro").value || "").trim().toLowerCase();
    const lista = state.biblioteca || [];
    $("bibCount").textContent = String(lista.length);
    const filtrados = q
      ? lista.filter((x) => (x.titulo || x.nombre || "").toLowerCase().includes(q) || (x.nombre || "").toLowerCase().includes(q))
      : lista;
    const cont = $("bibliotecaLista");
    cont.innerHTML = "";
    if (!filtrados.length) {
      cont.innerHTML = '<div class="empty-state">No hay archivos que coincidan con la búsqueda.</div>';
      return;
    }
    filtrados.slice(0, 150).forEach((x) => {
      const row = document.createElement("div");
      row.className = "list-row";
      row.innerHTML = `<div class="list-main"><div class="list-title">${esc(x.titulo || x.nombre.replace(/\.mp3$/i, ""))}</div></div>`;
      cont.appendChild(row);
    });
  }

  let monitorReconnectTimer = null;
  let monitorListenersBound = false;

  function reconectarMonitor() {
    if (!state.monitorSonando || monitorReconnectTimer) return;
    monitorReconnectTimer = setTimeout(() => {
      monitorReconnectTimer = null;
      if (!state.monitorSonando) return;
      const audio = $("audioMonitor");
      audio.src = `/api/public/replicaradio/audio?t=${Date.now()}`;
      audio.play().catch(() => {});
    }, 2500);
  }

  function toggleMonitor() {
    const audio = $("audioMonitor");
    const btnDesk = $("btnMonitor");
    const btnMob = $("btnMonitorMob");
    if (!monitorListenersBound && audio) {
      monitorListenersBound = true;
      audio.addEventListener("error", reconectarMonitor);
      audio.addEventListener("ended", reconectarMonitor);
    }
    if (state.monitorSonando) {
      if (monitorReconnectTimer) { clearTimeout(monitorReconnectTimer); monitorReconnectTimer = null; }
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      state.monitorSonando = false;
      btnDesk.classList.remove("playing");
      btnDesk.querySelector(".ico-play").classList.remove("hidden");
      btnDesk.querySelector(".ico-stop").classList.add("hidden");
      btnDesk.querySelector(".monitor-label").textContent = "Escuchar señal";
      btnMob.classList.remove("playing");
      btnMob.textContent = "Escuchar";
    } else {
      audio.src = `/api/public/replicaradio/audio?t=${Date.now()}`;
      audio.play().then(() => {
        state.monitorSonando = true;
        btnDesk.classList.add("playing");
        btnDesk.querySelector(".ico-play").classList.add("hidden");
        btnDesk.querySelector(".ico-stop").classList.remove("hidden");
        btnDesk.querySelector(".monitor-label").textContent = "Silenciar señal";
        btnMob.classList.add("playing");
        btnMob.textContent = "Silenciar";
      }).catch(() => toast("Tocá de nuevo para activar el audio", "err"));
    }
  }

  async function accionDj(payload, msgOk = "") {
    try {
      const r = await api("/api/dj/accion", { method: "POST", body: JSON.stringify(payload) });
      if (state.estado && r.alAire) state.estado.alAire = r.alAire;
      renderAire();
      if (msgOk) toast(msgOk);
    } catch (e) { toast(e.message, "err"); }
  }

  function bindEventos() {
    // Navegación principal (desktop + mobile)
    document.querySelectorAll(".nav-item, .mnav-item").forEach((btn) => {
      btn.addEventListener("click", () => cambiarTab(btn.dataset.tab));
    });

    // Cerrar modales (botón X, Cancelar o click en fondo)
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => cerrarModal(btn.dataset.close));
    });
    document.querySelectorAll(".modal-backdrop").forEach((bg) => {
      bg.addEventListener("click", (e) => {
        if (e.target === bg) bg.classList.add("hidden");
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
    });

    // Login / Logout
    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("loginError").classList.add("hidden");
      try {
        await api("/api/dj/login", { method: "POST", body: JSON.stringify({ clave: $("loginClave").value }) });
        $("loginClave").value = "";
        state.autenticado = true;
        mostrarApp();
        await cargarResumen();
        conectarSse();
      } catch (err) {
        $("loginError").textContent = err.message;
        $("loginError").classList.remove("hidden");
      }
    });

    const doLogout = async () => {
      if (state.sse) {
        try { state.sse.close(); } catch {}
        state.sse = null;
      }
      await api("/api/dj/logout", { method: "POST" }).catch(() => {});
      state.autenticado = false;
      mostrarLogin();
    };
    $("btnLogout").addEventListener("click", doLogout);
    $("btnLogoutMob").addEventListener("click", doLogout);

    // Moderación de chat público
    $("btnToggleChat").addEventListener("click", async () => {
      try {
        const r = await api("/api/dj/chat", {
          method: "POST",
          body: JSON.stringify({ accion: "toggle_pausa" })
        });
        if (state.estado) state.estado.chatPausado = Boolean(r.chatPausado);
        renderChatDj();
        toast(r.chatPausado ? "Chat pausado" : "Chat reanudado");
      } catch (e) { toast(e.message, "err"); }
    });

    $("btnLimpiarChat").addEventListener("click", async () => {
      if (!confirm("¿Borrar todos los mensajes actuales del chat público?")) return;
      try {
        const r = await api("/api/dj/chat", {
          method: "POST",
          body: JSON.stringify({ accion: "limpiar" })
        });
        if (state.estado) state.estado.mensajes = r.mensajes || [];
        renderChatDj();
        toast("Chat limpiado");
      } catch (e) { toast(e.message, "err"); }
    });

    $("djChatLista").addEventListener("click", async (ev) => {
      const btnMute = ev.target.closest("[data-mute-chat]");
      if (btnMute) {
        const mensajeId = Number(btnMute.dataset.muteChat);
        if (!confirm("¿Borrar este mensaje y silenciar al usuario en el chat?")) return;
        try {
          const r = await api("/api/dj/chat", {
            method: "POST",
            body: JSON.stringify({ accion: "silenciar_mensaje", mensajeId })
          });
          if (state.estado) state.estado.mensajes = r.mensajes || [];
          if (r.moderacion) state.moderacion = r.moderacion;
          renderModeracion();
          toast("Usuario silenciado y mensaje eliminado");
        } catch (e) { toast(e.message, "err"); }
        return;
      }
      const btn = ev.target.closest("[data-del-chat]");
      if (!btn) return;
      const mensajeId = Number(btn.dataset.delChat);
      try {
        const r = await api("/api/dj/chat", {
          method: "POST",
          body: JSON.stringify({ accion: "borrar_mensaje", mensajeId })
        });
        if (state.estado) state.estado.mensajes = r.mensajes || [];
        renderChatDj();
        toast("Mensaje eliminado");
      } catch (e) { toast(e.message, "err"); }
    });

    // Auto-mod modal
    $("btnAbrirAutomod").addEventListener("click", async () => {
      abrirModal("modalAutomod");
      await cargarModeracion();
    });
    const agregarPalabraDraft = () => {
      const inp = $("amNuevaPalabra");
      const partes = String(inp.value || "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 2);
      if (!partes.length) return;
      for (const p of partes) {
        if (!state.amPalabrasDraft.includes(p)) state.amPalabrasDraft.push(p);
      }
      inp.value = "";
      renderPalabrasChips();
    };
    $("btnAmAddPalabra").addEventListener("click", agregarPalabraDraft);
    $("amNuevaPalabra").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); agregarPalabraDraft(); }
    });
    $("amPalabrasChips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-rm-palabra]");
      if (!btn) return;
      const idx = Number(btn.dataset.rmPalabra);
      if (Number.isInteger(idx) && idx >= 0) {
        state.amPalabrasDraft.splice(idx, 1);
        renderPalabrasChips();
      }
    });
    $("formAutomod").addEventListener("submit", async (e) => {
      e.preventDefault();
      if ($("amNuevaPalabra").value.trim()) agregarPalabraDraft();
      try {
        state.moderacion = await api("/api/dj/chat/config", {
          method: "PUT",
          body: JSON.stringify({
            automodActiva: $("amActiva").checked,
            bloquearInsultos: $("amInsultos").checked,
            bloquearSpam: $("amSpam").checked,
            bloquearMayusculas: $("amMayus").checked,
            bloquearTelefonosRedes: $("amTelRedes").checked,
            modoLentoSeg: Number($("amModoLento").value),
            autoSilenciarStrikes: Number($("amStrikes").value),
            duracionSilencioMin: Number($("amDuracion").value),
            palabrasBloqueadas: state.amPalabrasDraft
          })
        });
        renderModeracion();
        toast("Moderación automática guardada");
      } catch (err) { toast(err.message, "err"); }
    });
    $("amSilenciadosLista").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-unmute]");
      if (!btn) return;
      try {
        const r = await api("/api/dj/chat", {
          method: "POST",
          body: JSON.stringify({ accion: "quitar_silencio", muteId: btn.dataset.unmute })
        });
        if (r.moderacion) state.moderacion = r.moderacion;
        renderModeracion();
        toast("Silencio quitado");
      } catch (err) { toast(err.message, "err"); }
    });
    $("btnAmLimpiarSil").addEventListener("click", async () => {
      try {
        const r = await api("/api/dj/chat", {
          method: "POST",
          body: JSON.stringify({ accion: "limpiar_silencios" })
        });
        if (r.moderacion) state.moderacion = r.moderacion;
        renderModeracion();
        toast("Silencios limpiados");
      } catch (err) { toast(err.message, "err"); }
    });
    $("btnAmRefrescar").addEventListener("click", cargarModeracion);

    // Monitor audio
    $("btnMonitor").addEventListener("click", toggleMonitor);
    $("btnMonitorMob").addEventListener("click", toggleMonitor);

    // Live cortar
    const enviarControl = async (cuerpo) => {
      try {
        const r = await api("/api/dj/live/control", { method: "POST", body: JSON.stringify(cuerpo) });
        if (state.estado && r.alAire) state.estado.alAire = r.alAire;
        renderAire();
      } catch (e) { toast(e.message, "err"); }
    };
    $("btnLiveMute").addEventListener("click", () => {
      const l = state.estado && state.estado.alAire && state.estado.alAire.liveActivo;
      enviarControl({ silenciado: !(l && l.control && l.control.silenciado) });
    });
    let timerVol = null;
    $("liveVol").addEventListener("input", (e) => {
      liveVolArrastrando = true;
      $("liveVolTxt").textContent = `${e.target.value}%`;
      clearTimeout(timerVol);
      timerVol = setTimeout(() => enviarControl({ volumen: Number(e.target.value) }), 150);
    });
    $("liveVol").addEventListener("change", () => { setTimeout(() => { liveVolArrastrando = false; }, 600); });
    $("btnCortarLive").addEventListener("click", async () => {
      try {
        const r = await api("/api/dj/live/detener", { method: "POST" });
        if (state.estado && r.alAire) state.estado.alAire = r.alAire;
        renderAire();
        toast("Live finalizado. Volviendo a la música.");
      } catch (e) { toast(e.message, "err"); }
    });

    // Al Aire
    $("btnSiguiente").addEventListener("click", () => accionDj({ accion: "siguiente" }, "Pasando al siguiente tema"));
    $("btnMiniSkip").addEventListener("click", () => accionDj({ accion: "siguiente" }, "Pasando al siguiente tema"));
    $("btnVaciarCola").addEventListener("click", () => {
      if (confirm("¿Vaciar toda la cola manual?")) accionDj({ accion: "limpiar_cola" }, "Cola vaciada");
    });

    $("formControlDj").addEventListener("submit", async (e) => {
      e.preventDefault();
      await accionDj({
        youtubeUrl: $("djYoutubeUrl").value.trim(),
        titulo: $("djTitulo").value.trim()
      }, "Poniendo al aire...");
      $("djYoutubeUrl").value = "";
      $("djTitulo").value = "";
    });

    $("btnEncolar").addEventListener("click", async () => {
      await accionDj({
        accion: "encolar",
        youtubeUrl: $("djYoutubeUrl").value.trim(),
        titulo: $("djTitulo").value.trim()
      }, "Sumado a la cola");
      $("djYoutubeUrl").value = "";
      $("djTitulo").value = "";
    });

    // Inputs de hora por teclado (auto-formatea HH:MM)
    ["bloqueInicio", "bloqueFin"].forEach((id) => {
      const inp = $(id);
      inp.addEventListener("input", () => {
        inp.value = formatearHoraTeclado(inp.value, false);
      });
      inp.addEventListener("blur", () => {
        inp.value = formatearHoraTeclado(inp.value, true);
      });
    });

    // Calendario
    $("filtroDias").addEventListener("click", (e) => {
      const btn = e.target.closest(".day-pill");
      if (!btn) return;
      $("filtroDias").querySelectorAll(".day-pill").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      state.filtroDia = btn.dataset.dia;
      renderCalendario();
    });

    $("bloqueDiasPicker").addEventListener("click", (e) => {
      const btn = e.target.closest(".day-toggle");
      if (btn) btn.classList.toggle("active");
    });

    $("btnNuevoBloque").addEventListener("click", () => abrirFormBloque(null));

    $("formBloque").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("btnGuardarBloque");
      btn.disabled = true;
      btn.textContent = "Cargando playlist...";
      try {
        const id = $("bloqueId").value;
        const dias = [...$("bloqueDiasPicker").querySelectorAll(".day-toggle.active")].map((b) => Number(b.dataset.dia));
        const horaInicio = formatearHoraTeclado($("bloqueInicio").value, true);
        const horaFin = formatearHoraTeclado($("bloqueFin").value, true);
        $("bloqueInicio").value = horaInicio;
        $("bloqueFin").value = horaFin;
        const body = {
          titulo: $("bloqueTitulo").value.trim(),
          dias,
          horaInicio,
          horaFin,
          youtubeUrl: $("bloqueUrl").value.trim(),
          orden: $("bloqueOrden").value,
          locucionInicioId: $("bloqueLocucion").value,
          activo: $("bloqueActivo").checked
        };
        state.calendario = await api(id ? `/api/dj/bloques/${encodeURIComponent(id)}` : "/api/dj/bloques", {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(body)
        });
        cerrarModal("modalBloque");
        renderCalendario();
        toast("Bloque guardado");
      } catch (err) { toast(err.message, "err"); }
      finally {
        btn.disabled = false;
        btn.textContent = "Guardar bloque";
      }
    });

    // Fade in / Fade out (sincronizado entre Al Aire y Calendario)
    const vincularFade = (idChk, idSeg) => {
      const chk = $(idChk);
      const seg = $(idSeg);
      if (chk) {
        chk.addEventListener("change", () => {
          guardarAudioConfig({ fadeActivo: chk.checked, fadeSegundos: Number(seg ? seg.value : 4) });
        });
      }
      if (seg) {
        seg.addEventListener("change", () => {
          const val = Math.max(1, Math.min(15, Number(seg.value) || 4));
          seg.value = String(val);
          guardarAudioConfig({ fadeActivo: chk ? chk.checked : state.audioConfig.fadeActivo, fadeSegundos: val });
        });
      }
    };
    vincularFade("fadeActivoAire", "fadeSegAire");
    vincularFade("fadeActivoCal", "fadeSegCal");

    // Locuciones
    $("btnAbrirSubirLoc").addEventListener("click", () => {
      $("formSubirLoc").reset();
      $("locArchivoLabel").textContent = "Elegir archivo (.mp3, .wav, .m4a, .ogg)";
      abrirModal("modalLocucion");
    });
    $("locArchivo").addEventListener("change", () => {
      const f = $("locArchivo").files && $("locArchivo").files[0];
      $("locArchivoLabel").textContent = f ? f.name : "Elegir archivo (.mp3, .wav, .m4a, .ogg)";
    });
    $("locCfgModo").addEventListener("change", sincronizarCamposModoLoc);
    $("locCfgVol").addEventListener("input", () => {
      $("locCfgVolTxt").textContent = `${$("locCfgVol").value}%`;
    });
    $("formConfigLoc").addEventListener("submit", async (e) => {
      e.preventDefault();
      const modo = $("locCfgModo").value;
      const val = Number($("locCfgValor").value);
      try {
        state.locuciones = await api("/api/dj/locuciones-config", {
          method: "PUT",
          body: JSON.stringify({
            activo: $("locCfgActivo").checked,
            modo,
            ...(modo === "minutos" ? { cadaMinutos: val } : modo === "canciones" ? { cadaCanciones: val } : {}),
            orden: $("locCfgOrden").value,
            noRepetirSeguidas: $("locCfgNoRepetir").checked,
            volumenPct: Number($("locCfgVol").value)
          })
        });
        renderLocuciones();
        toast("Reglas guardadas");
      } catch (err) { toast(err.message, "err"); }
    });
    $("btnLocReiniciar").addEventListener("click", async () => {
      try {
        state.locuciones = await api("/api/dj/locuciones/reiniciar-contador", { method: "POST" });
        renderLocuciones();
        toast("Contador reiniciado");
      } catch (err) { toast(err.message, "err"); }
    });
    $("btnLocCancelarCola").addEventListener("click", async () => {
      try {
        state.locuciones = await api("/api/dj/locuciones/cancelar-cola", { method: "POST" });
        renderLocuciones();
        toast("Locución programada cancelada");
      } catch (err) { toast(err.message, "err"); }
    });
    $("formConfigPlayLoc").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        state.locuciones = await api("/api/dj/locuciones-config", {
          method: "PUT",
          body: JSON.stringify({
            alDarPlay: $("locPlayActivo").checked,
            alDarPlayId: $("locPlayAudioId").value,
            alDarPlayFrecuencia: $("locPlayFreq").value
          })
        });
        renderLocuciones();
        toast($("locPlayActivo").checked ? "Bienvenida al dar Play activada" : "Bienvenida al dar Play apagada");
      } catch (err) { toast(err.message, "err"); }
    });
    $("formEditLoc").addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = $("editLocId").value;
      if (!id) return;
      try {
        state.locuciones = await api(`/api/dj/locuciones/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: JSON.stringify({
            nombre: $("editLocNombre").value.trim(),
            tipo: $("editLocTipo").value,
            activo: $("editLocActivo").checked
          })
        });
        cerrarModal("modalEditLoc");
        renderLocuciones();
        renderCalendario();
        toast("Locución actualizada");
      } catch (err) { toast(err.message, "err"); }
    });
    $("formSubirLoc").addEventListener("submit", async (e) => {
      e.preventDefault();
      const file = $("locArchivo").files && $("locArchivo").files[0];
      if (!file) return toast("Elegí un archivo de audio", "err");
      const btn = $("btnSubirLoc");
      btn.disabled = true;
      btn.textContent = "Procesando...";
      try {
        const buf = await file.arrayBuffer();
        state.locuciones = await api("/api/dj/locuciones", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-nombre": encodeURIComponent($("locNombre").value.trim()),
            "x-tipo": $("locTipo").value,
            "x-filename": encodeURIComponent(file.name)
          },
          body: buf
        });
        cerrarModal("modalLocucion");
        renderLocuciones();
        renderCalendario();
        toast("Locución cargada");
      } catch (err) { toast(err.message, "err"); }
      finally {
        btn.disabled = false;
        btn.textContent = "Subir y normalizar";
      }
    });

    // Creadores + Discord
    $("btnNuevoCreador").addEventListener("click", () => abrirFormCreador(null));
    $("formCreador").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const id = $("creadorId").value;
        const body = {
          nombre: $("creadorNombre").value.trim(),
          discordUserId: $("creadorDiscordId").value.trim(),
          twitchUsuario: $("creadorTwitch").value.trim(),
          tiktokUsuario: $("creadorTiktok").value.trim(),
          activo: $("creadorActivo").checked
        };
        state.creadores = await api(id ? `/api/dj/creadores/${encodeURIComponent(id)}` : "/api/dj/creadores", {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(body)
        });
        cerrarModal("modalCreador");
        renderCreadores();
        toast(state.creadores.alAire ? "Guardado y aplicado al aire" : "Creador guardado");
        if (state.creadores.alAire && state.estado) { state.estado.alAire = state.creadores.alAire; renderAire(); }
      } catch (err) { toast(err.message, "err"); }
    });

    $("btnCopiarEndpoint").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText($("discordEndpointUrl").textContent);
        toast("URL copiada");
      } catch { toast("Copiala manualmente desde el recuadro"); }
    });

    $("btnGuardarAdminsDiscord").addEventListener("click", async () => {
      const btn = $("btnGuardarAdminsDiscord");
      btn.disabled = true;
      try {
        const raw = ($("discordAdminIds").value || "").trim();
        state.creadores = await api("/api/dj/discord/config", {
          method: "PUT",
          body: JSON.stringify({ discordAdminIds: raw })
        });
        renderCreadores();
        toast("Admins de Discord guardados");
      } catch (err) { toast(err.message, "err"); }
      finally { btn.disabled = false; }
    });

    $("btnRegistrarDiscord").addEventListener("click", async () => {
      const btn = $("btnRegistrarDiscord");
      btn.disabled = true;
      try {
        const r = await api("/api/dj/discord/registrar", { method: "POST" });
        toast(`Comandos registrados (${r.alcance})`);
      } catch (err) { toast(err.message, "err"); }
      finally { btn.disabled = false; }
    });

    // Biblioteca MP3 (subida directa al elegir archivo)
    $("bibFiltro").addEventListener("input", renderBiblioteca);
    $("mp3Archivo").addEventListener("change", async () => {
      const file = $("mp3Archivo").files && $("mp3Archivo").files[0];
      if (!file) return;
      const lbl = $("lblSubirMp3");
      lbl.textContent = "Subiendo...";
      try {
        const buf = await file.arrayBuffer();
        const r = await api("/api/dj/biblioteca/subir", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-filename": encodeURIComponent(file.name)
          },
          body: buf
        });
        state.biblioteca = r.archivos || [];
        renderBiblioteca();
        toast(`MP3 cargado: ${r.archivo}`);
      } catch (err) { toast(err.message, "err"); }
      finally {
        $("mp3Archivo").value = "";
        lbl.textContent = "+ Subir MP3";
      }
    });

    // Reportes y SADAIC
    $("repPeriodos").addEventListener("click", (e) => {
      const btn = e.target.closest(".day-pill");
      if (!btn) return;
      $("repPeriodos").querySelectorAll(".day-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.repPeriodo = btn.dataset.periodo || "hoy";
      cargarReportes();
    });
    $("btnRepRango").addEventListener("click", () => {
      const desde = $("repDesde").value;
      const hasta = $("repHasta").value;
      if (!desde || !hasta) return toast("Elegí ambas fechas", "err");
      $("repPeriodos").querySelectorAll(".day-pill").forEach((b) => b.classList.remove("active"));
      state.repPeriodo = "rango";
      state.repDesde = desde;
      state.repHasta = hasta;
      cargarReportes();
    });
    $("btnRepRefrescar").addEventListener("click", cargarReportes);
    $("btnChartHora").addEventListener("click", () => { state.repChartModo = "hora"; renderReportes(); });
    $("btnChartDia").addEventListener("click", () => { state.repChartModo = "dia"; renderReportes(); });
    $("btnSadaicCrono").addEventListener("click", () => { state.repTablaModo = "crono"; renderReportes(); });
    $("btnSadaicRank").addEventListener("click", () => { state.repTablaModo = "rank"; renderReportes(); });
    let repFiltroTimer = null;
    $("repFiltro").addEventListener("input", () => {
      clearTimeout(repFiltroTimer);
      repFiltroTimer = setTimeout(cargarReportes, 250);
    });
    $("btnCsvSadaic").addEventListener("click", () => descargarCsvReporte("cronologico"));
    $("btnCsvRanking").addEventListener("click", () => descargarCsvReporte("ranking"));
    $("btnCsvAudiencia").addEventListener("click", () => descargarCsvReporte("audiencia"));
  }

  async function init() {
    bindEventos();
    actualizarRelojLive();
    setInterval(actualizarRelojLive, 15_000);
    try {
      const ses = await api("/api/dj/sesion");
      state.requiereClave = Boolean(ses.requiereClave);
      state.autenticado = Boolean(ses.autenticado);
      if (ses.configurado === false) {
        mostrarLogin();
        if (ses.errorConfig) {
          $("loginError").textContent = ses.errorConfig;
          $("loginError").classList.remove("hidden");
        }
        return;
      }
      if (state.requiereClave && !state.autenticado) {
        mostrarLogin();
      } else {
        mostrarApp();
        await cargarResumen();
        conectarSse();
      }
    } catch (e) { toast(e.message, "err"); }
  }

  init();
})();
