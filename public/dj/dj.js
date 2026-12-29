(() => {
  const DIAS_NOMBRES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

  const state = {
    requiereClave: false,
    autenticado: false,
    estado: null,
    calendario: { bloques: [], bloqueActivoId: null, reloj: null },
    locuciones: { locuciones: [], config: { activo: false, modo: "canciones", cadaCanciones: 4, cadaMinutos: 15 } },
    creadores: { creadores: [], discordConfig: {} },
    biblioteca: [],
    filtroDia: "todos",
    monitorSonando: false,
    sse: null
  };

  const $ = (id) => document.getElementById(id);

  let toastTimer = null;
  function toast(msg, tipo = "ok") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${tipo === "err" ? "err" : "ok"}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3400);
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

  function mostrarLogin() {
    $("appShell").classList.add("hidden");
    $("loginGate").classList.remove("hidden");
    $("loginClave").focus();
  }

  function mostrarApp() {
    $("loginGate").classList.add("hidden");
    $("appShell").classList.remove("hidden");
    $("btnLogout").classList.toggle("hidden", !state.requiereClave);
    $("discordEndpointUrl").textContent = `${location.origin}/api/discord/interactions`;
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
    }
    const es = new EventSource("/api/public/replicaradio/stream");
    state.sse = es;
    es.addEventListener("init", (ev) => {
      try {
        const d = JSON.parse(ev.data);
        state.estado = d;
        renderAire();
      } catch {}
    });
    es.addEventListener("aire", (ev) => {
      try {
        const alAire = JSON.parse(ev.data);
        if (!state.estado) state.estado = { mensajes: [], pedidos: [], conectados: 0, alAire };
        else state.estado.alAire = alAire;
        renderAire();
      } catch {}
    });
    es.addEventListener("pedido", (ev) => {
      try {
        const ped = JSON.parse(ev.data);
        if (state.estado) {
          state.estado.pedidos = [ped, ...(state.estado.pedidos || [])].slice(0, 30);
          renderPedidos();
        }
      } catch {}
    });
  }

  function renderTodo() {
    renderAire();
    renderPedidos();
    renderCalendario();
    renderLocuciones();
    renderCreadores();
    renderBiblioteca();
  }

  function origenLabel(origen) {
    const map = {
      live: ["🔴 LIVE", "pill-live"],
      dj: ["DJ", "pill-accent"],
      pedido: ["Pedido", "pill-accent"],
      programado: ["Calendario", "pill-ok"],
      locucion: ["Locución", "pill-warn"],
      respaldo: ["Aleatorio MP3", "pill-muted"]
    };
    return map[origen] || ["Radio", "pill-muted"];
  }

  function renderAire() {
    const est = state.estado;
    if (!est || !est.alAire) return;
    const aire = est.alAire;
    const motor = aire.motor || {};

    if (aire.relojArgentina && aire.relojArgentina.horaTexto) {
      $("relojAr").textContent = `${DIAS_NOMBRES[aire.relojArgentina.dia]} ${aire.relojArgentina.horaTexto}`;
    }
    $("oyentesBadge").textContent = `${motor.oyentesAudio || 0} oyentes`;

    // Live Banner
    const live = aire.liveActivo;
    const banner = $("liveBanner");
    if (live) {
      banner.classList.remove("hidden");
      $("liveBannerTitulo").textContent = live.titulo || `EN VIVO: ${live.creadorNombre}`;
      $("liveBannerSub").textContent = `Fuente: ${live.plataforma === "twitch" ? "Twitch" : "TikTok Live"} · Corte prioritario activo`;
    } else {
      banner.classList.add("hidden");
    }

    const [txtOrigen, clsOrigen] = origenLabel(aire.origen);
    const pill = $("nowOrigen");
    pill.textContent = txtOrigen;
    pill.className = `pill ${clsOrigen}`;
    $("nowPrograma").textContent = aire.programa || "K-Nation Radio 24/7";
    $("nowTitulo").textContent = aire.titulo || "K-Nation Radio";
    const subPartes = [];
    if (aire.estado === "buffering") subPartes.push("Conectando audio...");
    else subPartes.push(aire.artista || "En vivo 24/7");
    if (motor.proximaPrecargada && motor.proximaPrecargada.titulo) {
      subPartes.push(`Siguiente: ${motor.proximaPrecargada.titulo}`);
    }
    $("nowSub").textContent = subPartes.join(" · ");

    const img = $("nowPortada");
    if (aire.portada) {
      img.src = aire.portada;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
    }

    $("btnToggleBot").textContent = `🤖 Bot pedidos: ${aire.botActivo ? "ON" : "OFF"}`;

    const bloqueInfo = $("nowBloqueInfo");
    if (aire.bloqueActivo) {
      bloqueInfo.classList.remove("hidden");
      bloqueInfo.textContent = `📅 Bloque programado activo: ${aire.bloqueActivo.titulo} (${aire.bloqueActivo.horaInicio} – ${aire.bloqueActivo.horaFin} AR · ${aire.bloqueActivo.cantidadTemas} temas)`;
    } else {
      bloqueInfo.classList.add("hidden");
    }

    // Cola
    const cola = aire.cola || [];
    $("colaCount").textContent = String(cola.length);
    const cont = $("colaLista");
    cont.innerHTML = "";
    if (!cola.length) {
      cont.innerHTML = '<div class="muted small">La cola manual está vacía. Sonará el bloque programado o el aleatorio local.</div>';
    } else {
      cola.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "item-row";
        row.innerHTML = `
          <div class="item-top">
            <div>
              <div class="item-title">${idx + 1}. ${esc(item.titulo)}</div>
              <div class="item-sub">${item.origen === "pedido" ? `Pedido por ${esc(item.pedidoPor || "Oyente")}` : esc(item.origen || "DJ")}</div>
            </div>
          </div>
          <div class="item-actions">
            <button class="btn btn-xs btn-outline" data-act="up" data-id="${item.id}" type="button">↑</button>
            <button class="btn btn-xs btn-outline" data-act="down" data-id="${item.id}" type="button">↓</button>
            <button class="btn btn-xs btn-ghost" data-act="del" data-id="${item.id}" type="button">Quitar</button>
          </div>
        `;
        row.querySelector('[data-act="up"]').onclick = () => accionDj({ accion: "mover_cola", colaId: item.id, direccion: "arriba" });
        row.querySelector('[data-act="down"]').onclick = () => accionDj({ accion: "mover_cola", colaId: item.id, direccion: "abajo" });
        row.querySelector('[data-act="del"]').onclick = () => accionDj({ accion: "quitar_cola", colaId: item.id });
        cont.appendChild(row);
      });
    }
  }

  function renderPedidos() {
    const pedidos = (state.estado && state.estado.pedidos) || [];
    const cont = $("pedidosLista");
    cont.innerHTML = "";
    if (!pedidos.length) {
      cont.innerHTML = '<div class="muted small">Todavía no llegaron pedidos desde el chat.</div>';
      return;
    }
    pedidos.slice(0, 12).forEach((p) => {
      const row = document.createElement("div");
      row.className = "item-row";
      row.innerHTML = `
        <div class="item-top">
          <div>
            <div class="item-title">${esc(p.banda)} — ${esc(p.cancion)}</div>
            <div class="item-sub">Por ${esc(p.apodo)} · ${esc(p.hora || "")}${p.mensaje ? ` · "${esc(p.mensaje)}"` : ""}</div>
          </div>
          <button class="btn btn-xs btn-outline" type="button">＋ Cola</button>
        </div>
      `;
      row.querySelector("button").onclick = () => accionDj({ accion: "encolar", titulo: `${p.banda} - ${p.cancion}` }, "Pedido sumado a la cola");
      cont.appendChild(row);
    });
  }

  function renderCalendario() {
    const bloques = (state.calendario && state.calendario.bloques) || [];
    const locs = (state.locuciones && state.locuciones.locuciones) || [];
    const locMap = new Map(locs.map((l) => [l.id, l.nombre]));

    // Actualizar selector de locución de entrada en el formulario
    const sel = $("bloqueLocucion");
    const valActual = sel.value;
    sel.innerHTML = '<option value="">Sin locución de entrada</option>';
    locs.forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.id;
      opt.textContent = `${l.nombre} (${l.tipo === "intro" ? "Intro" : "General"})`;
      sel.appendChild(opt);
    });
    sel.value = valActual;

    const filtrados = bloques.filter((b) => state.filtroDia === "todos" || (b.dias || []).includes(Number(state.filtroDia)));
    const cont = $("bloquesLista");
    cont.innerHTML = "";
    if (!filtrados.length) {
      cont.innerHTML = '<div class="muted small">No hay bloques programados para este filtro. Tocá «＋ Nuevo bloque» para armar la grilla semanal.</div>';
      return;
    }

    filtrados.forEach((b) => {
      const diasTxt = (b.dias || []).map((d) => DIAS_NOMBRES[d]).join(", ");
      const introNombre = b.locucionInicioId ? locMap.get(b.locucionInicioId) : "";
      const row = document.createElement("div");
      row.className = `item-row${b.enVivoAhora ? " active-now" : ""}`;
      row.innerHTML = `
        <div class="item-top">
          <div>
            <div class="item-title">${esc(b.titulo)} ${b.enVivoAhora ? '<span class="pill pill-accent">AL AIRE</span>' : ""} ${!b.activo ? '<span class="pill pill-muted">Pausado</span>' : ""}</div>
            <div class="item-sub">${esc(diasTxt)} · <strong>${esc(b.horaInicio)} – ${esc(b.horaFin)}</strong> · ${b.cantidadTemas || 0} temas (${b.orden === "secuencial" ? "en orden" : "aleatorio"})</div>
            ${introNombre ? `<div class="item-sub">🎙️ Intro: ${esc(introNombre)}</div>` : ""}
          </div>
        </div>
        <div class="item-actions">
          <button class="btn btn-xs btn-outline" data-act="edit" type="button">Editar</button>
          <button class="btn btn-xs btn-outline" data-act="refresh" type="button">↻ Refrescar temas</button>
          <button class="btn btn-xs btn-ghost" data-act="del" type="button">Borrar</button>
        </div>
      `;
      row.querySelector('[data-act="edit"]').onclick = () => abrirFormBloque(b);
      row.querySelector('[data-act="refresh"]').onclick = async () => {
        try {
          toast("Actualizando playlist de YouTube...");
          state.calendario = await api(`/api/dj/bloques/${encodeURIComponent(b.id)}/refrescar`, { method: "POST" });
          renderCalendario();
          toast("Playlist actualizada");
        } catch (e) { toast(e.message, "err"); }
      };
      row.querySelector('[data-act="del"]').onclick = async () => {
        if (!confirm(`¿Borrar el bloque "${b.titulo}"?`)) return;
        try {
          state.calendario = await api(`/api/dj/bloques/${encodeURIComponent(b.id)}`, { method: "DELETE" });
          renderCalendario();
          toast("Bloque eliminado");
        } catch (e) { toast(e.message, "err"); }
      };
      cont.appendChild(row);
    });
  }

  function abrirFormBloque(b = null) {
    $("cardFormBloque").classList.remove("hidden");
    $("tituloFormBloque").textContent = b ? `Editar: ${b.titulo}` : "Nuevo bloque programado";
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
    $("cardFormBloque").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderLocuciones() {
    const cfg = (state.locuciones && state.locuciones.config) || {};
    $("locCfgActivo").checked = Boolean(cfg.activo);
    $("locCfgModo").value = cfg.modo === "minutos" ? "minutos" : "canciones";
    $("locCfgValorLabel").textContent = cfg.modo === "minutos" ? "Cada cuántos minutos" : "Cada cuántas canciones";
    $("locCfgValor").value = cfg.modo === "minutos" ? (cfg.cadaMinutos || 15) : (cfg.cadaCanciones || 4);

    const locs = (state.locuciones && state.locuciones.locuciones) || [];
    $("locCount").textContent = String(locs.length);
    const cont = $("locucionesLista");
    cont.innerHTML = "";
    if (!locs.length) {
      cont.innerHTML = '<div class="muted small">Todavía no subiste audios de locución.</div>';
      return;
    }

    locs.forEach((l) => {
      const row = document.createElement("div");
      row.className = "item-row";
      row.innerHTML = `
        <div class="item-top">
          <div>
            <div class="item-title">${esc(l.nombre)} <span class="pill ${l.tipo === "intro" ? "pill-accent" : "pill-warn"}">${l.tipo === "intro" ? "Intro" : "Separador"}</span></div>
            <div class="item-sub">${l.duracionSeg || 0}s · ${l.activo ? "Activa" : "Pausada"}</div>
          </div>
        </div>
        <div class="item-actions">
          <button class="btn btn-xs btn-outline" data-act="play" type="button">▶ Escuchar</button>
          <button class="btn btn-xs btn-outline" data-act="next" type="button">🎙️ Próxima</button>
          <button class="btn btn-xs btn-primary" data-act="now" type="button">⚡ Sonar YA</button>
          <button class="btn btn-xs btn-ghost" data-act="toggle" type="button">${l.activo ? "Pausar" : "Activar"}</button>
          <button class="btn btn-xs btn-ghost" data-act="del" type="button">Borrar</button>
        </div>
      `;
      row.querySelector('[data-act="play"]').onclick = () => {
        const audio = $("audioPreview");
        audio.src = `${l.audioUrl}?t=${Date.now()}`;
        audio.play().catch(() => toast("No se pudo reproducir la vista previa", "err"));
      };
      row.querySelector('[data-act="next"]').onclick = async () => {
        try {
          await api(`/api/dj/locuciones/${encodeURIComponent(l.id)}/disparar`, { method: "POST", body: JSON.stringify({ ahora: false }) });
          toast("Locución encolada para sonar al terminar este tema");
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
        if (!confirm(`¿Borrar la locución "${l.nombre}"?`)) return;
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
    pills.innerHTML = items.map(([k, ok]) => `<span class="pill ${ok ? "pill-ok" : "pill-muted"}">${ok ? "✓" : "○"} ${k}</span>`).join("");

    const cont = $("creadoresLista");
    cont.innerHTML = "";
    if (!lista.length) {
      cont.innerHTML = '<div class="muted small">Todavía no cargaste creadores. Tocá «＋ Creador» para agregar sus perfiles de Twitch, TikTok y Discord ID.</div>';
      return;
    }

    lista.forEach((c) => {
      const canales = [];
      if (c.twitchUsuario) canales.push(`Twitch: ${c.twitchUsuario}`);
      if (c.tiktokUsuario) canales.push(`TikTok: @${c.tiktokUsuario}`);
      if (c.discordUserId) canales.push(`Discord ID: ${c.discordUserId}`);
      const row = document.createElement("div");
      row.className = "item-row";
      row.innerHTML = `
        <div class="item-top">
          <div>
            <div class="item-title">${esc(c.nombre)} ${!c.activo ? '<span class="pill pill-muted">Inactivo</span>' : ""}</div>
            <div class="item-sub">${esc(canales.join(" · "))}</div>
          </div>
        </div>
        <div class="item-actions">
          ${c.twitchUsuario ? '<button class="btn btn-xs btn-danger" data-act="twitch" type="button">🔴 Live Twitch</button>' : ""}
          ${c.tiktokUsuario ? '<button class="btn btn-xs btn-danger" data-act="tiktok" type="button">🔴 Live TikTok</button>' : ""}
          <button class="btn btn-xs btn-outline" data-act="edit" type="button">Editar</button>
          <button class="btn btn-xs btn-ghost" data-act="del" type="button">Borrar</button>
        </div>
      `;
      const btnTw = row.querySelector('[data-act="twitch"]');
      if (btnTw) btnTw.onclick = () => iniciarLiveManual(c, "twitch");
      const btnTk = row.querySelector('[data-act="tiktok"]');
      if (btnTk) btnTk.onclick = () => iniciarLiveManual(c, "tiktok");
      row.querySelector('[data-act="edit"]').onclick = () => abrirFormCreador(c);
      row.querySelector('[data-act="del"]').onclick = async () => {
        if (!confirm(`¿Borrar a "${c.nombre}"?`)) return;
        try {
          state.creadores = await api(`/api/dj/creadores/${encodeURIComponent(c.id)}`, { method: "DELETE" });
          renderCreadores();
          toast("Creador eliminado");
        } catch (e) { toast(e.message, "err"); }
      };
      cont.appendChild(row);
    });
  }

  async function iniciarLiveManual(creador, plataforma) {
    const platNombre = plataforma === "twitch" ? "Twitch" : "TikTok Live";
    if (!confirm(`¿Cortar la música actual y salir al aire con el live de ${creador.nombre} en ${platNombre}?`)) return;
    try {
      const r = await api(`/api/dj/creadores/${encodeURIComponent(creador.id)}/live`, {
        method: "POST",
        body: JSON.stringify({ plataforma })
      });
      if (state.estado && r.alAire) state.estado.alAire = r.alAire;
      renderAire();
      toast(`Conectando live de ${creador.nombre} (${platNombre})...`);
    } catch (e) { toast(e.message, "err"); }
  }

  function abrirFormCreador(c = null) {
    $("cardFormCreador").classList.remove("hidden");
    $("tituloFormCreador").textContent = c ? `Editar: ${c.nombre}` : "Nuevo creador";
    $("creadorId").value = c ? c.id : "";
    $("creadorNombre").value = c ? c.nombre : "";
    $("creadorDiscordId").value = c ? (c.discordUserId || "") : "";
    $("creadorTwitch").value = c ? (c.twitchUsuario || "") : "";
    $("creadorTiktok").value = c ? (c.tiktokUsuario || "") : "";
    $("creadorActivo").checked = c ? c.activo !== false : true;
    $("cardFormCreador").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderBiblioteca() {
    const q = ($("bibFiltro").value || "").trim().toLowerCase();
    const lista = state.biblioteca || [];
    $("bibCount").textContent = String(lista.length);
    const filtrados = q ? lista.filter((x) => x.nombre.toLowerCase().includes(q)) : lista;
    const cont = $("bibliotecaLista");
    cont.innerHTML = "";
    if (!filtrados.length) {
      cont.innerHTML = '<div class="muted small">Sin coincidencias en la biblioteca MP3 local.</div>';
      return;
    }
    filtrados.slice(0, 120).forEach((x) => {
      const row = document.createElement("div");
      row.className = "item-row";
      row.innerHTML = `<div class="item-title small">${esc(x.nombre)}</div>`;
      cont.appendChild(row);
    });
  }

  async function accionDj(payload, msgOk = "") {
    try {
      const r = await api("/api/dj/accion", { method: "POST", body: JSON.stringify(payload) });
      if (state.estado && r.alAire) state.estado.alAire = r.alAire;
      renderAire();
      if (msgOk) toast(msgOk);
    } catch (e) {
      toast(e.message, "err");
    }
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ── Eventos UI ──
  function bindEventos() {
    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        const panel = $(`tab-${btn.dataset.tab}`);
        if (panel) panel.classList.add("active");
      });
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

    $("btnLogout").addEventListener("click", async () => {
      await api("/api/dj/logout", { method: "POST" }).catch(() => {});
      mostrarLogin();
    });

    // Monitor de audio en vivo
    $("btnMonitor").addEventListener("click", () => {
      const audio = $("audioMonitor");
      const btn = $("btnMonitor");
      if (state.monitorSonando) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        state.monitorSonando = false;
        btn.textContent = "▶ Escuchar";
        btn.classList.remove("playing");
      } else {
        audio.src = `/api/public/replicaradio/audio?t=${Date.now()}`;
        audio.play().then(() => {
          state.monitorSonando = true;
          btn.textContent = "⏸ Silenciar";
          btn.classList.add("playing");
        }).catch(() => toast("Tocá de nuevo para habilitar el audio", "err"));
      }
    });

    // Live Banner cortar
    $("btnCortarLive").addEventListener("click", async () => {
      try {
        const r = await api("/api/dj/live/detener", { method: "POST" });
        if (state.estado && r.alAire) state.estado.alAire = r.alAire;
        renderAire();
        toast("Live cortado. Volviendo a la música.");
      } catch (e) { toast(e.message, "err"); }
    });

    // Controles Al Aire
    $("btnSiguiente").addEventListener("click", () => accionDj({ accion: "siguiente" }, "Pasando al siguiente tema..."));
    $("btnToggleBot").addEventListener("click", () => accionDj({ accion: "toggle_bot" }));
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

    // Calendario
    $("filtroDias").addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      $("filtroDias").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      state.filtroDia = btn.dataset.dia;
      renderCalendario();
    });

    $("bloqueDiasPicker").addEventListener("click", (e) => {
      const btn = e.target.closest(".day-toggle");
      if (btn) btn.classList.toggle("active");
    });

    $("btnNuevoBloque").addEventListener("click", () => abrirFormBloque(null));
    $("btnCancelarBloque").addEventListener("click", () => $("cardFormBloque").classList.add("hidden"));

    $("formBloque").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("btnGuardarBloque");
      btn.disabled = true;
      btn.textContent = "Cargando playlist de YouTube...";
      try {
        const id = $("bloqueId").value;
        const dias = [...$("bloqueDiasPicker").querySelectorAll(".day-toggle.active")].map((b) => Number(b.dataset.dia));
        const body = {
          titulo: $("bloqueTitulo").value.trim(),
          dias,
          horaInicio: $("bloqueInicio").value,
          horaFin: $("bloqueFin").value,
          youtubeUrl: $("bloqueUrl").value.trim(),
          orden: $("bloqueOrden").value,
          locucionInicioId: $("bloqueLocucion").value,
          activo: $("bloqueActivo").checked
        };
        state.calendario = await api(id ? `/api/dj/bloques/${encodeURIComponent(id)}` : "/api/dj/bloques", {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(body)
        });
        $("cardFormBloque").classList.add("hidden");
        renderCalendario();
        toast("Bloque guardado y playlist cargada");
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Guardar bloque";
      }
    });

    // Locuciones
    $("locCfgModo").addEventListener("change", () => {
      const modo = $("locCfgModo").value;
      const cfg = (state.locuciones && state.locuciones.config) || {};
      $("locCfgValorLabel").textContent = modo === "minutos" ? "Cada cuántos minutos" : "Cada cuántas canciones";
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
        toast("Configuración de separadores guardada");
      } catch (err) { toast(err.message, "err"); }
    });

    $("formSubirLoc").addEventListener("submit", async (e) => {
      e.preventDefault();
      const file = $("locArchivo").files && $("locArchivo").files[0];
      if (!file) return toast("Elegí un archivo de audio", "err");
      const btn = $("btnSubirLoc");
      btn.disabled = true;
      btn.textContent = "Procesando audio...";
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
        $("formSubirLoc").reset();
        renderLocuciones();
        renderCalendario();
        toast("Locución subida y normalizada");
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "⬆ Subir y normalizar audio";
      }
    });

    // Creadores + Discord
    $("btnNuevoCreador").addEventListener("click", () => abrirFormCreador(null));
    $("btnCancelarCreador").addEventListener("click", () => $("cardFormCreador").classList.add("hidden"));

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
        $("cardFormCreador").classList.add("hidden");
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
        toast(`Comandos registrados (${r.alcance}): ${(r.registrados || []).join(", ")}`);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
      }
    });

    // Biblioteca MP3
    $("bibFiltro").addEventListener("input", renderBiblioteca);
    $("formSubirMp3").addEventListener("submit", async (e) => {
      e.preventDefault();
      const file = $("mp3Archivo").files && $("mp3Archivo").files[0];
      if (!file) return toast("Elegí un archivo .mp3", "err");
      const btn = $("btnSubirMp3");
      btn.disabled = true;
      btn.textContent = "Subiendo...";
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
        $("formSubirMp3").reset();
        renderBiblioteca();
        toast(`MP3 cargado: ${r.archivo}`);
      } catch (err) {
        toast(err.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "⬆ Subir MP3";
      }
    });
  }

  async function init() {
    bindEventos();
    try {
      const ses = await api("/api/dj/sesion");
      state.requiereClave = Boolean(ses.requiereClave);
      state.autenticado = Boolean(ses.autenticado);
      if (state.requiereClave && !state.autenticado) {
        mostrarLogin();
      } else {
        mostrarApp();
        await cargarResumen();
        conectarSse();
      }
    } catch (e) {
      toast(e.message, "err");
    }
  }

  init();
})();
