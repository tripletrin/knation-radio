(() => {
  const DIAS_CORTO = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const DIAS_LARGO = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const ORDEN_SEMANA = [1, 2, 3, 4, 5, 6, 0]; // Lun -> Dom

  const state = {
    requiereClave: false,
    autenticado: false,
    tabActual: "aire",
    estado: null,
    calendario: { bloques: [], bloqueActivoId: null, reloj: null },
    locuciones: { locuciones: [], config: { activo: false, modo: "canciones", cadaCanciones: 4, cadaMinutos: 15 } },
    creadores: { creadores: [], discordConfig: {} },
    biblioteca: [],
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
  function mostrarLogin() {
    $("appShell").classList.add("hidden");
    $("loginGate").classList.remove("hidden");
    $("loginClave").focus();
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
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function cargarResumen() {
    const data = await api("/api/dj/resumen");
    state.estado = data.estado;
    state.calendario = data.calendario;
    state.locuciones = data.locuciones;
    state.creadores = data.creadores;
    state.biblioteca = data.biblioteca || [];
    renderTodo();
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
    const btnToggle = $("btnToggleChat");
    const listaEl = $("djChatLista");
    if (!badge || !btnToggle || !listaEl) return;

    const pausado = Boolean(est && (est.chatPausado || (est.alAire && est.alAire.chatPausado)));
    badge.textContent = pausado ? "Pausado" : "Activo";
    badge.className = `tag ${pausado ? "tag-warn" : "tag-ok"}`;
    btnToggle.textContent = pausado ? "Reanudar chat" : "Pausar chat";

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
          <button class="btn btn-xs btn-ghost" type="button" data-del-chat="${m.id}" title="Borrar mensaje">✕</button>
        </div>
      </div>
    `).join("");
  }

  function renderTodo() {
    renderAire();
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
    $("liveBanner").classList.toggle("hidden", !live);
    if (live) {
      $("liveBannerTitulo").textContent = live.titulo || `EN VIVO: ${live.creadorNombre}`;
      $("liveBannerSub").textContent = `${live.plataforma === "twitch" ? "Twitch" : "TikTok Live"} · Corte prioritario activo`;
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

    // A continuación: Cola manual + Próximas de la playlist programada
    const cola = aire.cola || [];
    const prog = Array.isArray(aire.proximasProgramadas) ? aire.proximasProgramadas : [];
    const preVisible = pre && pre.titulo && pre.origen !== "locucion" ? pre : null;

    // Armar lista de playlist sin duplicar la que ya está precargada
    const listaProg = [];
    if (preVisible && preVisible.origen === "programado") listaProg.push(preVisible);
    for (const p of prog) {
      if (!p || !p.titulo) continue;
      if (listaProg.some((x) => x.titulo === p.titulo)) continue;
      listaProg.push(p);
    }

    const totalVisibles = cola.length + listaProg.length;
    $("colaCount").textContent = String(totalVisibles);
    $("btnVaciarCola").classList.toggle("hidden", cola.length === 0);

    const cont = $("colaLista");
    cont.innerHTML = "";

    if (!cola.length && !listaProg.length) {
      cont.innerHTML = '<div class="empty-state">Sin temas en cola ni bloque programado. Sonará la biblioteca local en aleatorio.</div>';
      return;
    }

    if (cola.length) {
      const lbl = document.createElement("div");
      lbl.className = "queue-divider";
      lbl.textContent = "Cola manual DJ";
      cont.appendChild(lbl);
      cola.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "list-row";
        row.innerHTML = `
          <div class="list-main">
            <div class="list-title"><span class="mono muted">${idx + 1}.</span> ${esc(item.titulo)}</div>
            <div class="list-sub">${esc(item.origen || "DJ")}</div>
          </div>
          <div class="list-actions">
            <button class="btn btn-xs btn-ghost" data-act="up" type="button" title="Subir">↑</button>
            <button class="btn btn-xs btn-ghost" data-act="down" type="button" title="Bajar">↓</button>
            <button class="btn btn-xs btn-ghost" data-act="del" type="button" title="Quitar">✕</button>
          </div>
        `;
        row.querySelector('[data-act="up"]').onclick = () => accionDj({ accion: "mover_cola", colaId: item.id, direccion: "arriba" });
        row.querySelector('[data-act="down"]').onclick = () => accionDj({ accion: "mover_cola", colaId: item.id, direccion: "abajo" });
        row.querySelector('[data-act="del"]').onclick = () => accionDj({ accion: "quitar_cola", colaId: item.id });
        cont.appendChild(row);
      });
    }

    if (listaProg.length) {
      const lbl = document.createElement("div");
      lbl.className = "queue-divider";
      lbl.textContent = aire.bloqueActivo ? `Playlist · ${aire.bloqueActivo.titulo}` : "Programación";
      cont.appendChild(lbl);
      listaProg.slice(0, 10).forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "list-row";
        row.innerHTML = `
          <div class="list-main">
            <div class="list-title"><span class="mono muted">${idx + 1}.</span> ${esc(item.titulo)}</div>
          </div>
        `;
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
    locs.forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.id;
      opt.textContent = `${l.nombre} (${l.tipo === "intro" ? "Intro" : "General"})`;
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

  function renderLocuciones() {
    const cfg = (state.locuciones && state.locuciones.config) || {};
    $("locCfgActivo").checked = Boolean(cfg.activo);
    $("locCfgModo").value = cfg.modo === "minutos" ? "minutos" : "canciones";
    $("locCfgValorLabel").textContent = cfg.modo === "minutos" ? "Minutos" : "Canciones";
    $("locCfgValor").value = cfg.modo === "minutos" ? (cfg.cadaMinutos || 15) : (cfg.cadaCanciones || 4);

    const locs = (state.locuciones && state.locuciones.locuciones) || [];
    $("locCount").textContent = String(locs.length);
    const cont = $("locucionesLista");
    cont.innerHTML = "";
    if (!locs.length) {
      cont.innerHTML = '<div class="empty-state">No hay audios cargados todavía. Tocá «+ Subir audio» para agregar el primero.</div>';
      return;
    }

    locs.forEach((l) => {
      const sonandoPreview = state.previewId === l.id;
      const row = document.createElement("div");
      row.className = "list-row";
      row.innerHTML = `
        <div class="list-main">
          <div class="list-title">${esc(l.nombre)}</div>
          <div class="list-sub">
            <span class="tag ${l.tipo === "intro" ? "tag-accent" : "tag-warn"}">${l.tipo === "intro" ? "Intro" : "General"}</span>
            <span class="mono">${l.duracionSeg || 0}s</span> · ${l.activo ? "Activa" : "Pausada"}
          </div>
        </div>
        <div class="list-actions">
          <button class="btn btn-xs btn-secondary" data-act="play" type="button">${sonandoPreview ? "Parar" : "Oír"}</button>
          <button class="btn btn-xs btn-secondary" data-act="next" type="button">Próxima</button>
          <button class="btn btn-xs btn-primary" data-act="now" type="button">Ahora</button>
          <button class="btn btn-xs btn-ghost" data-act="toggle" type="button">${l.activo ? "Pausar" : "Activar"}</button>
          <button class="btn btn-xs btn-ghost" data-act="del" type="button">✕</button>
        </div>
      `;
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
      row.querySelector('[data-act="next"]').onclick = async () => {
        try {
          await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/disparar`, { method: "POST", body: JSON.stringify({ ahora: false }) });
          toast("Sonará al terminar el tema actual");
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="now"]').onclick = async () => {
        try {
          await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/disparar`, { method: "POST", body: JSON.stringify({ ahora: true }) });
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

  function renderCreadores() {
    const lista = (state.creadores && state.creadores.creadores) || [];
    const cfg = (state.creadores && state.creadores.discordConfig) || {};

    const pills = $("discordStatusPills");
    const items = [
      ["Public Key", cfg.publicKeyConfigurada],
      ["App ID", cfg.appIdConfigurado],
      ["Bot Token", cfg.botTokenConfigurado],
      ["Webhook Live", cfg.webhookLiveConfigurado],
      ["Cookies TikTok", cfg.tiktokCookiesCargadas]
    ];
    pills.innerHTML = items.map(([k, ok]) => `<span class="tag ${ok ? "tag-ok" : ""}">${k}: ${ok ? "OK" : "Falta"}</span>`).join("");

    const cont = $("creadoresLista");
    cont.innerHTML = "";
    if (!lista.length) {
      cont.innerHTML = '<div class="panel empty-state">Todavía no cargaste creadores. Tocá «+ Nuevo creador» para vincular sus perfiles.</div>';
      return;
    }

    lista.forEach((c) => {
      const inicial = (c.nombre || "K").slice(0, 1).toUpperCase();
      const card = document.createElement("article");
      card.className = "creator-card";
      card.innerHTML = `
        <div class="creator-top">
          <div class="creator-avatar">${esc(inicial)}</div>
          <div class="creator-info">
            <div class="creator-name">${esc(c.nombre)} ${!c.activo ? '<span class="tag">Inactivo</span>' : ""}</div>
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
          renderCreadores();
          toast("Creador eliminado");
        } catch (e) { toast(e.message, "err"); }
      };
      cont.appendChild(card);
    });
  }

  async function iniciarLiveManual(creador, plataforma) {
    const platNombre = plataforma === "twitch" ? "Twitch" : "TikTok Live";
    if (!confirm(`¿Cortar la música actual y salir en vivo con ${creador.nombre} (${platNombre})?`)) return;
    try {
      const r = await api(`/api/dj/creadores/${encodeURIComponent(creador.id)}/live`, {
        method: "POST",
        body: JSON.stringify({ plataforma })
      });
      if (state.estado && r.alAire) state.estado.alAire = r.alAire;
      renderAire();
      toast(`Conectando live de ${creador.nombre}...`);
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

  function toggleMonitor() {
    const audio = $("audioMonitor");
    const btnDesk = $("btnMonitor");
    const btnMob = $("btnMonitorMob");
    if (state.monitorSonando) {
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

    // Monitor audio
    $("btnMonitor").addEventListener("click", toggleMonitor);
    $("btnMonitorMob").addEventListener("click", toggleMonitor);

    // Live cortar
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
    $("locCfgModo").addEventListener("change", () => {
      const modo = $("locCfgModo").value;
      const cfg = (state.locuciones && state.locuciones.config) || {};
      $("locCfgValorLabel").textContent = modo === "minutos" ? "Minutos" : "Canciones";
      $("locCfgValor").value = modo === "minutos" ? (cfg.cadaMinutos || 15) : (cfg.cadaCanciones || 4);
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
            ...(modo === "minutos" ? { cadaMinutos: val } : { cadaCanciones: val })
          })
        });
        renderLocuciones();
        toast("Frecuencia guardada");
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
        toast("Creador guardado");
      } catch (err) { toast(err.message, "err"); }
    });

    $("btnCopiarEndpoint").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText($("discordEndpointUrl").textContent);
        toast("URL copiada");
      } catch { toast("Copiala manualmente desde el recuadro"); }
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
