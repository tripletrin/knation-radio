"use strict";
/* ═══════════════ K-Nation Radio 24/7 (Widget Tiendanube .tpl) ═══════════════
 * - <audio> nativo sobre stream HTTP continuo (audio/mpeg 96 kbps CBR) -> pantalla apagada y 2° plano en Android/iOS
 * - Media Session API (pantalla de bloqueo con título, artista, portada y play/pause)
 * - Lazy SSE: 0 conexiones abiertas mientras el cliente solo compra en la tienda; conecta SSE recién al dar Play o abrir Chat
 * - Sin parámetros ?dj=1 ni ?stream=, y sin PJAX en www.knation.com.ar para preservar variantes, envíos y píxeles de Tiendanube
 */
(function () {
  if (window.__KN_REPLICA_RADIO__) return;
  window.__KN_REPLICA_RADIO__ = true;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const css = `
    .kn-rr-head-wrap *, .kn-rr-drawer * { box-sizing: border-box; }

    /* ── 1. Header Desktop: distribución simétrica ── */
    @media (min-width: 768px) {
      .js-head-row.head-row {
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        gap: 18px !important;
      }
      .js-head-row.head-row .search-container {
        order: 1 !important;
        flex: 0 1 255px !important;
        max-width: 255px !important;
        width: 100% !important;
        margin: 0 !important;
      }
      .js-head-row.head-row .logo-container {
        order: 2 !important;
        flex: 0 0 auto !important;
        margin: 0 auto 0 10px !important;
        padding: 0 !important;
      }
      .js-head-row.head-row .kn-rr-head-wrap {
        order: 3 !important;
        flex: 0 0 auto !important;
        margin: 0 auto 0 0 !important;
      }
      .js-head-row.head-row .utilities-container {
        order: 4 !important;
        flex: 0 0 auto !important;
        margin: 0 !important;
      }
    }

    /* ── 2. Mini Reproductor Minimalista en Header ── */
    .kn-rr-mini {
      background: rgba(15, 58, 96, 0.34);
      border: 1.5px solid rgba(249, 88, 136, 0.72);
      border-radius: 13px;
      padding: 6px 10px 7px;
      box-shadow: 0 3px 12px rgba(10, 42, 71, 0.16);
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 248px;
      font-family: inherit;
    }
    .kn-rr-mini-top {
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.06em;
      color: rgba(255, 255, 255, 0.94);
      text-transform: uppercase;
      line-height: 1.1;
      padding-bottom: 4px;
      border-bottom: 1.5px solid rgba(249, 88, 136, 0.85);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .kn-rr-dot {
      width: 6px; height: 6px; border-radius: 50%; background: #ff8ab0;
      display: inline-block; opacity: 0.45; transition: opacity .2s;
    }
    .kn-rr-playing .kn-rr-dot {
      opacity: 1; box-shadow: 0 0 8px #ff8ab0; animation: knrrpulse 1.3s infinite;
    }
    @keyframes knrrpulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(.7); opacity: .45; } }

    .kn-rr-pill {
      display: flex; align-items: center; gap: 8px;
      background: rgba(255, 255, 255, 0.11);
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 999px;
      padding: 3px 5px 3px 4px;
    }
    .kn-rr-play-sm {
      width: 27px; height: 27px; border-radius: 50%; border: 0;
      background: #f95888; color: #ffffff;
      display: grid; place-items: center; cursor: pointer; flex: none;
      box-shadow: 0 2px 6px rgba(15, 58, 96, 0.25);
      transition: background .15s, transform .15s;
    }
    .kn-rr-play-sm:hover { background: #e64980; transform: scale(1.05); }
    .kn-rr-play-sm svg { width: 11px; height: 11px; fill: #ffffff; }

    .kn-rr-time {
      font-size: 12px; font-weight: 750; color: #ffffff;
      font-variant-numeric: tabular-nums; letter-spacing: 0.02em; min-width: 37px;
    }
    .kn-rr-badge {
      font-size: 10.5px; font-weight: 700; color: rgba(255, 255, 255, 0.94);
      background: rgba(255, 255, 255, 0.10);
      border: 1px solid rgba(255, 255, 255, 0.26);
      border-radius: 999px; padding: 2px 9px;
      white-space: nowrap; overflow: hidden;
      width: 148px; max-width: 148px; margin-left: auto;
      display: inline-flex; align-items: center;
    }
    .kn-rr-marquee-track { display: inline-block; white-space: nowrap; will-change: transform; }
    .kn-rr-badge.scroll .kn-rr-marquee-track { padding-left: 100%; animation: knrrmarquee 11s linear infinite; }
    .kn-rr-badge.scroll:hover .kn-rr-marquee-track { animation-play-state: paused; }
    @keyframes knrrmarquee { 0% { transform: translateX(0); } 100% { transform: translateX(-100%); } }

    .kn-rr-expand {
      width: 26px; height: 26px; border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.28);
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff; display: grid; place-items: center; cursor: pointer; flex: none;
      transition: background .15s;
    }
    .kn-rr-expand:hover { background: rgba(249, 88, 136, 0.55); border-color: rgba(255, 255, 255, 0.5); }
    .kn-rr-expand svg {
      width: 14px; height: 14px; fill: none; stroke: #ffffff; stroke-width: 2.4;
      stroke-linecap: round; stroke-linejoin: round; transition: transform .22s ease;
    }
    .kn-rr-expand[aria-expanded="true"] svg { transform: rotate(180deg); }

    @media (max-width: 767px) {
      .kn-rr-head-wrap { grid-column: 1 / -1 !important; width: 100%; padding: 8px 2px 2px; }
      .kn-rr-mini { min-width: 0; width: 100%; padding: 7px 10px; }
      .kn-rr-badge { flex: 1; min-width: 0; width: auto; max-width: none; margin-left: 0; }
    }

    /* ── 3. Panel Desplegable Completo ── */
    .kn-rr-drawer {
      max-height: 0; opacity: 0; overflow: hidden;
      transition: max-height .32s ease, opacity .24s ease, padding .28s ease;
      background: #ffffff; border-bottom: 0 solid #f4c6d9; padding: 0 14px; font-family: inherit;
    }
    .kn-rr-drawer.open { max-height: 1600px; opacity: 1; padding: 14px 14px 16px; border-bottom-width: 1px; }
    .kn-rr-drawer-in { max-width: 1180px; margin: 0 auto; }
    .kn-rr-card {
      background: linear-gradient(135deg, #ffffff 0%, #fff7fb 62%, #f4f9fd 100%);
      border: 2px solid #e64980; border-radius: 20px; padding: 16px 20px;
      box-shadow: 0 8px 26px rgba(230, 73, 128, 0.11);
      display: grid; grid-template-columns: minmax(210px, 1fr) minmax(260px, 1.35fr) minmax(220px, 0.95fr);
      gap: 18px; align-items: center; position: relative;
    }
    .kn-rr-close {
      position: absolute; top: 10px; right: 12px; width: 28px; height: 28px;
      border-radius: 50%; border: 1px solid #f4c6d9; background: #fff5f9;
      color: #b8256f; font-size: 13px; font-weight: 800; cursor: pointer; display: grid; place-items: center;
    }
    .kn-rr-close:hover { background: #ffe0ee; border-color: #d63384; }

    .kn-rr-id { display: flex; align-items: center; gap: 14px; min-width: 0; }
    .kn-rr-logo-box {
      width: 78px; height: 78px; border-radius: 16px; background: #ffffff;
      border: 1.5px solid #f4c6d9; padding: 6px; display: grid; place-items: center;
      flex: none; box-shadow: 0 5px 14px rgba(214, 51, 132, 0.12); overflow: hidden;
    }
    .kn-rr-logo-box img { width: 100%; height: 100%; object-fit: contain; display: block; border-radius: 10px; }
    .kn-rr-tit { font-size: 15px; font-weight: 850; color: #2b7bb9; line-height: 1.15; }
    .kn-rr-tag { font-size: 12px; color: #6b7280; margin: 3px 0 7px; font-weight: 600; }
    .kn-rr-badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .kn-rr-live {
      display: inline-flex; align-items: center; gap: 5px;
      font-size: 10.5px; font-weight: 800; color: #b8256f;
      background: #ffe8f2; border: 1px solid #f4b8d1; padding: 2px 8px; border-radius: 99px;
    }
    .kn-rr-live i { width: 6px; height: 6px; border-radius: 50%; background: #e64980; display: inline-block; opacity: 0.4; }
    .kn-rr-playing .kn-rr-live i { opacity: 1; animation: knrrpulse 1.3s infinite; }
    .kn-rr-origin-tag {
      font-size: 10px; font-weight: 750; color: #2b7bb9; background: #eef6fc;
      border: 1px solid #cde2f4; padding: 2px 7px; border-radius: 99px;
    }

    .kn-rr-player {
      background: #ffffff; border: 1px solid #f4c6d9; border-radius: 14px;
      padding: 12px 14px; display: flex; flex-direction: column; gap: 9px;
    }
    .kn-rr-prow { display: flex; align-items: center; gap: 12px; }
    .kn-rr-play-lg {
      width: 46px; height: 46px; border-radius: 50%; border: 0;
      background: #d63384; color: #fff; display: grid; place-items: center; cursor: pointer; flex: none;
      box-shadow: 0 5px 14px rgba(214, 51, 132, 0.28); transition: background .15s, transform .15s;
    }
    .kn-rr-play-lg:hover { background: #b8256f; transform: scale(1.04); }
    .kn-rr-play-lg svg { width: 19px; height: 19px; fill: #fff; }

    .kn-rr-now { flex: 1; min-width: 0; }
    .kn-rr-now-lbl { font-size: 10px; font-weight: 800; letter-spacing: 0.06em; color: #c2255c; text-transform: uppercase; }
    .kn-rr-now-song { font-size: 13.5px; font-weight: 750; color: #1f2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

    .kn-rr-eq { display: flex; align-items: flex-end; gap: 2.5px; height: 24px; flex: none; }
    .kn-rr-eq span { width: 3px; border-radius: 99px; background: #e685ad; height: 4px; opacity: 0.4; }
    .kn-rr-playing .kn-rr-eq span { opacity: 1; animation: knrreq 0.85s ease-in-out infinite alternate; }
    .kn-rr-eq span:nth-child(2n) { background: #d63384; animation-delay: .16s; }
    .kn-rr-eq span:nth-child(3n) { background: #2b7bb9; animation-delay: .32s; }
    .kn-rr-eq span:nth-child(5n) { animation-delay: .48s; }
    @keyframes knrreq { from { height: 5px; } to { height: 22px; } }

    .kn-rr-ctrl {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      border-top: 1px solid #f8dce8; padding-top: 8px;
    }
    .kn-rr-vol { display: inline-flex; align-items: center; gap: 6px; color: #b8256f; }
    .kn-rr-vol svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; }
    .kn-rr-vol input { width: 90px; accent-color: #d63384; cursor: pointer; }

    .kn-rr-sched {
      background: rgba(255, 255, 255, 0.88); border: 1px solid #f4c6d9;
      border-radius: 14px; padding: 10px 34px 10px 13px;
    }
    .kn-rr-sched-t { font-size: 10.5px; font-weight: 800; letter-spacing: 0.05em; color: #2b7bb9; text-transform: uppercase; margin-bottom: 6px; }
    .kn-rr-sched-item { font-size: 12px; color: #374151; padding: 4px 0; border-top: 1px dashed #f3d1e0; display: flex; align-items: center; gap: 6px; min-width: 0; }
    .kn-rr-sched-item:first-of-type { border-top: 0; padding-top: 0; }
    .kn-rr-sched-item b { color: #b8256f; font-variant-numeric: tabular-nums; }
    .kn-rr-sched-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    @media (max-width: 960px) {
      .kn-rr-card { grid-template-columns: 1fr 1fr; }
      .kn-rr-sched { grid-column: 1 / -1; }
    }
    @media (max-width: 767px) {
      .kn-rr-drawer.open { padding: 10px 10px 12px; }
      .kn-rr-card { grid-template-columns: 1fr; padding: 13px 12px; gap: 10px; border-radius: 16px; }
      .kn-rr-logo-box { width: 56px; height: 56px; border-radius: 12px; padding: 5px; }
      .kn-rr-tit { font-size: 14px; }
      .kn-rr-player { padding: 10px 11px; }
      .kn-rr-play-lg { width: 42px; height: 42px; }
      .kn-rr-eq, .kn-rr-vol, .kn-rr-ctrl { display: none; }
      .kn-rr-sched { padding: 9px 11px; }
      .kn-rr-panel-hdr { padding: 8px 10px; gap: 8px; }
      .kn-rr-ptabs { width: 100%; display: flex; gap: 6px; }
      .kn-rr-ptab { text-align: center; padding: 6px 10px; }
      .kn-rr-nick-bar { flex: 1; font-size: 11.5px; }
      .kn-rr-chat-msgs { height: 175px; }
      .kn-rr-chat-form { padding: 8px 10px; }
      .kn-rr-inp { font-size: 16px; }
    }

    /* ── 4. Panel interactivo inferior: Chat en vivo ── */
    .kn-rr-panel {
      grid-column: 1 / -1; margin-top: 2px; background: #ffffff;
      border: 1.5px solid #f4c6d9; border-radius: 15px; overflow: hidden; display: block;
    }
    .kn-rr-panel-hdr {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 8px 12px; background: #fff5f9; border-bottom: 1px solid transparent; flex-wrap: wrap;
    }
    .kn-rr-panel.open .kn-rr-panel-hdr { border-bottom-color: #f4c6d9; }
    .kn-rr-panel:not(.open) .kn-rr-panel-body { display: none; }
    .kn-rr-panel:not(.open) #kn-rr-panel-close { display: none; }
    .kn-rr-ptabs { display: inline-flex; gap: 6px; }
    .kn-rr-ptab {
      border: 1px solid #e6a3c0; background: #ffffff; color: #a61e5c;
      font-size: 12px; font-weight: 750; padding: 5px 12px; border-radius: 999px; cursor: pointer;
    }
    .kn-rr-ptab.act { background: #d63384; border-color: #d63384; color: #ffffff; }
    .kn-rr-nick-bar { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: #4b5563; flex-wrap: wrap; }
    .kn-rr-nick-bar strong { color: #2b7bb9; font-weight: 800; }
    .kn-rr-nick-edit {
      border: 1px solid #e6a3c0; background: #ffffff; color: #b8256f;
      font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; cursor: pointer;
    }
    .kn-rr-nick-edit:hover { background: #ffe3ee; }
    .kn-rr-nick-inp { height: 28px; padding: 0 9px; border: 1.5px solid #d63384; border-radius: 999px; font-size: 12px; width: 130px; outline: none; }
    .kn-rr-online { font-size: 11px; font-weight: 700; color: #059669; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 8px; border-radius: 99px; }

    .kn-rr-chat-body { display: flex; flex-direction: column; }
    .kn-rr-chat-msgs { height: 195px; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 7px; background: #ffffff; }
    .kn-rr-msg { font-size: 12.5px; line-height: 1.38; color: #1f2937; word-break: break-word; }
    .kn-rr-msg-h { font-size: 10.5px; color: #9ca3af; margin-right: 5px; font-variant-numeric: tabular-nums; }
    .kn-rr-msg-a { font-weight: 800; margin-right: 5px; }
    .kn-rr-msg.sistema { color: #2b7bb9; font-weight: 600; background: #f0f7fc; border-radius: 9px; padding: 5px 9px; }
    .kn-rr-chat-err {
      display: none; font-size: 11.5px; font-weight: 650; color: #dc2626;
      background: #fef2f2; border-top: 1px solid #fecaca; padding: 5px 12px;
    }
    .kn-rr-chat-err.vis { display: block; }
    .kn-rr-chat-form { display: flex; gap: 8px; padding: 9px 12px; border-top: 1px solid #f4c6d9; background: #fffafc; }
    .kn-rr-inp { flex: 1; min-width: 0; height: 36px; padding: 0 12px; border: 1.5px solid #e5e7eb; border-radius: 999px; font-size: 13px; outline: none; background: #ffffff; }
    .kn-rr-inp:focus { border-color: #d63384; }
    .kn-rr-inp:disabled { background: #f3f4f6; color: #6b7280; cursor: not-allowed; }
    .kn-rr-send { height: 36px; padding: 0 16px; border: 0; border-radius: 999px; background: #d63384; color: #ffffff; font-size: 12.5px; font-weight: 750; cursor: pointer; flex: none; }
    .kn-rr-send:hover { background: #b8256f; }
    .kn-rr-send:disabled { opacity: 0.55; cursor: not-allowed; }

    .kn-rr-pjax-bar {
      position: fixed; top: 0; left: 0; height: 3px; width: 0; background: #f95888;
      z-index: 10001; transition: width .25s ease, opacity .2s ease; opacity: 0;
    }
    .kn-rr-pjax-bar.cargando { width: 78%; opacity: 1; }
  `;

  function formatearTiempo(seg) {
    const m = Math.floor(seg / 60);
    const s = seg % 60;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  function montar() {
    const headRow = document.querySelector(".js-head-row.head-row");
    const header = document.querySelector("header.js-head-main, header[data-store='head']");
    if (!headRow || !header) return;
    if (document.getElementById("kn-rr-head-wrap")) return;

    const stEl = document.createElement("style");
    stEl.textContent = css;
    document.head.appendChild(stEl);

    const rrOrigin = String(window.__KN_RR_ORIGIN__ || window.location.origin).replace(/\/+$/, "");
    const logoRadioUrl = `${rrOrigin}/replicaradio/logo-knation-radio.webp`;
    // URL de audio fija al origen oficial de la radio (sin override por ?stream=)
    const streamAudioUrl = `${rrOrigin}/api/public/replicaradio/audio`;
    const modoTienda = /(^|\.)knation\.com\.ar$/i.test(window.location.hostname);
    // En knation.com.ar NUNCA interceptamos el DOM ni descartamos <script> de Tiendanube (variantes, envío, píxeles)
    const pjaxDemoHabilitado = !modoTienda && window.__KN_RR_PJAX_DEMO__ === true;

    // Preferencias persistidas
    const KEY_NICK = "kn_radio_apodo_v1";
    const KEY_VOL = "kn_radio_vol_v1";
    const KEY_OPEN = "kn_radio_open_v1";
    let apodo = "";
    let volInicial = 80;
    let abiertoInicial = false;
    try {
      apodo = localStorage.getItem(KEY_NICK) || "";
      const v = Number(localStorage.getItem(KEY_VOL));
      if (!Number.isNaN(v) && v >= 0 && v <= 100) volInicial = v;
      abiertoInicial = sessionStorage.getItem(KEY_OPEN) === "1";
    } catch {}
    if (!apodo) {
      apodo = "Fan" + String(Math.floor(100 + Math.random() * 900));
      try { localStorage.setItem(KEY_NICK, apodo); } catch {}
    }

    // 1. Mini reproductor minimalista en el header azul
    const headWrap = document.createElement("div");
    headWrap.id = "kn-rr-head-wrap";
    headWrap.className = "kn-rr-head-wrap";
    headWrap.innerHTML = `
      <div class="kn-rr-mini" id="kn-rr-mini">
        <div class="kn-rr-mini-top">
          <span>¡ESCÚCHANOS EN DIRECTO!</span>
          <span class="kn-rr-dot" aria-hidden="true"></span>
        </div>
        <div class="kn-rr-pill">
          <button type="button" class="kn-rr-play-sm" data-rr-toggle-play="1" aria-label="Reproducir o pausar radio">
            <svg viewBox="0 0 24 24" class="kn-rr-play-ic"><polygon points="7,5 20,12 7,19"/></svg>
          </button>
          <span class="kn-rr-time" id="kn-rr-time">00:00</span>
          <span class="kn-rr-badge" id="kn-rr-prog-mini"><span class="kn-rr-marquee-track" id="kn-rr-prog-mini-txt">K-Nation Radio 24/7</span></span>
          <button type="button" class="kn-rr-expand" id="kn-rr-expand" aria-expanded="${abiertoInicial ? "true" : "false"}" aria-controls="kn-rr-drawer" title="Desplegar reproductor completo">
            <svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
        </div>
      </div>
    `;
    const utilities = headRow.querySelector(".utilities-container");
    if (utilities) headRow.insertBefore(headWrap, utilities);
    else headRow.appendChild(headWrap);

    // 2. Panel desplegable completo
    const drawer = document.createElement("div");
    drawer.id = "kn-rr-drawer";
    drawer.className = `kn-rr-drawer${abiertoInicial ? " open" : ""}`;
    drawer.innerHTML = `
      <div class="kn-rr-drawer-in">
        <div class="kn-rr-card" id="kn-rr-card">
          <button type="button" class="kn-rr-close" id="kn-rr-close" title="Plegar reproductor" aria-label="Plegar reproductor">✕</button>
          <div class="kn-rr-id">
            <div class="kn-rr-logo-box"><img id="kn-rr-cover-img" src="${logoRadioUrl}" alt="K-Nation Radio"></div>
            <div>
              <div class="kn-rr-tit">K-NATION RADIO</div>
              <div class="kn-rr-tag" id="kn-rr-prog-full">K-Nation Radio 24/7</div>
              <div class="kn-rr-badges">
                <span class="kn-rr-live"><i></i>EN VIVO</span>
                <span class="kn-rr-origin-tag" id="kn-rr-origin-tag">24/7</span>
              </div>
            </div>
          </div>

          <div class="kn-rr-player">
            <div class="kn-rr-prow">
              <button type="button" class="kn-rr-play-lg" data-rr-toggle-play="1" aria-label="Reproducir o pausar">
                <svg viewBox="0 0 24 24" class="kn-rr-play-ic"><polygon points="7,5 20,12 7,19"/></svg>
              </button>
              <div class="kn-rr-now">
                <div class="kn-rr-now-lbl" id="kn-rr-now-lbl">Ahora sonando</div>
                <div class="kn-rr-now-song" id="kn-rr-song">K-Nation Radio · En vivo</div>
              </div>
              <div class="kn-rr-eq" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>
            </div>
            <div class="kn-rr-ctrl">
              <div class="kn-rr-vol" style="flex:1">
                <svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>
                <input type="range" id="kn-rr-vol" min="0" max="100" value="${volInicial}" aria-label="Volumen">
              </div>
            </div>
          </div>

          <div class="kn-rr-sched">
            <div class="kn-rr-sched-t">A continuación</div>
            <div id="kn-rr-next-list">
              <div class="kn-rr-sched-item"><b>♪</b> <span>K-Pop 24/7 en vivo</span></div>
            </div>
          </div>

          <div class="kn-rr-panel" id="kn-rr-panel">
            <div class="kn-rr-panel-hdr">
              <div class="kn-rr-ptabs">
                <button type="button" class="kn-rr-ptab" data-rr-tab="chat">💬 Chat en vivo</button>
              </div>
              <div class="kn-rr-nick-bar" id="kn-rr-nick-bar"></div>
              <button type="button" class="kn-rr-nick-edit" id="kn-rr-panel-close" title="Minimizar panel" aria-label="Minimizar panel">✕</button>
            </div>

            <div class="kn-rr-panel-body">
              <div class="kn-rr-chat-body" id="kn-rr-tab-chat">
                <div class="kn-rr-chat-msgs" id="kn-rr-chat-msgs"></div>
                <div class="kn-rr-chat-err" id="kn-rr-chat-err" role="alert"></div>
                <form class="kn-rr-chat-form" id="kn-rr-chat-form">
                  <input type="text" class="kn-rr-inp" id="kn-rr-chat-inp" maxlength="220" placeholder="Escribí un mensaje para la radio…" autocomplete="off">
                  <button type="submit" class="kn-rr-send" id="kn-rr-chat-send">Enviar</button>
                </form>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    header.insertAdjacentElement("afterend", drawer);

    // ── 3. Motor <audio> nativo en DOM + Media Session API ──
    const audioEl = document.createElement("audio");
    audioEl.id = "kn-rr-audio-el";
    audioEl.preload = "none";
    audioEl.setAttribute("playsinline", "");
    audioEl.setAttribute("webkit-playsinline", "");
    audioEl.style.display = "none";
    try { audioEl.volume = (volInicial > 0 ? volInicial : 80) / 100; } catch { /* iOS controla volumen por hardware */ }
    headWrap.appendChild(audioEl);

    const miniEl = document.getElementById("kn-rr-mini");
    const cardEl = document.getElementById("kn-rr-card");
    const timeEl = document.getElementById("kn-rr-time");
    const expandBtn = document.getElementById("kn-rr-expand");
    const volInp = document.getElementById("kn-rr-vol");
    const progMiniEl = document.getElementById("kn-rr-prog-mini");
    const progMiniTxtEl = document.getElementById("kn-rr-prog-mini-txt");
    const progFullEl = document.getElementById("kn-rr-prog-full");
    const originTagEl = document.getElementById("kn-rr-origin-tag");
    const songEl = document.getElementById("kn-rr-song");
    const nowLblEl = document.getElementById("kn-rr-now-lbl");
    const coverImgEl = document.getElementById("kn-rr-cover-img");
    const panelEl = document.getElementById("kn-rr-panel");
    const tabChat = document.getElementById("kn-rr-tab-chat");
    const msgsEl = document.getElementById("kn-rr-chat-msgs");
    const nickBar = document.getElementById("kn-rr-nick-bar");
    const chatInp = document.getElementById("kn-rr-chat-inp");
    const chatSend = document.getElementById("kn-rr-chat-send");
    const chatErrEl = document.getElementById("kn-rr-chat-err");

    const KEY_BIENV_SESION = "kn_radio_bienv_v1";
    let reproduciendo = false;
    let audioSonandoReal = false;
    let reproduciendoBienvenida = false;
    let esperandoEstadoFresco = false;
    let reconectTimer = null;
    let timerBienvenida = null;
    let timerReloj = null;
    let timerWatchdogAudio = null;
    let ultimoCurrentTime = 0;
    let ultimoAvanceTs = 0;
    let ultimoResyncTs = 0;
    let sseActual = null;
    let ultimoFetchEstadoTs = 0;
    let chatPausadoActual = false;
    let chatErrTimer = null;

    let aireActual = {
      programa: "K-Nation Radio 24/7",
      titulo: "K-Nation Radio · En vivo",
      artista: "K-Nation Radio",
      cancion: "En vivo 24/7",
      portada: "",
      origen: "respaldo",
      inicioTs: Date.now(),
      desfaseMs: 0,
      bienvenida: null,
      proximas: []
    };

    function mostrarErrorChat(msg) {
      clearTimeout(chatErrTimer);
      if (!msg) {
        chatErrEl.textContent = "";
        chatErrEl.classList.remove("vis");
        return;
      }
      chatErrEl.textContent = msg;
      chatErrEl.classList.add("vis");
      chatErrTimer = setTimeout(() => {
        chatErrEl.classList.remove("vis");
      }, 4500);
    }

    function aplicarEstadoChat(pausado) {
      chatPausadoActual = Boolean(pausado);
      chatInp.disabled = chatPausadoActual;
      chatSend.disabled = chatPausadoActual;
      chatInp.placeholder = chatPausadoActual
        ? "El chat está pausado temporalmente por el DJ."
        : "Escribí un mensaje para la radio…";
    }

    function segundosAlAire() {
      const ahoraSrv = Date.now() + (aireActual.desfaseMs || 0);
      return Math.max(0, Math.floor((ahoraSrv - (aireActual.inicioTs || ahoraSrv)) / 1000));
    }

    function actualizarRelojPantalla() {
      if (!reproduciendo) {
        timeEl.textContent = "00:00";
        return;
      }
      if (esperandoEstadoFresco || reproduciendoBienvenida) {
        timeEl.textContent = "00:00";
        return;
      }
      const seg = segundosAlAire();
      // Salvaguarda: si un tema musical común supera 15 min por desfase/desconexión, resincronizar estado
      if (aireActual.origen !== "live" && seg > 900) {
        if (Date.now() - ultimoResyncTs > 15_000) {
          ultimoResyncTs = Date.now();
          cargarEstadoLigero(true);
        }
        timeEl.textContent = "00:00";
        return;
      }
      timeEl.textContent = formatearTiempo(seg);
    }

    function actualizarPillCancion(texto) {
      const t = texto || "K-Nation Radio 24/7";
      progMiniEl.classList.remove("scroll");
      progMiniTxtEl.textContent = t;
      progMiniEl.title = t;
      requestAnimationFrame(() => {
        const ancho = progMiniEl.clientWidth - 18;
        if (progMiniTxtEl.scrollWidth > ancho && ancho > 20) {
          const dur = Math.max(8, Math.min(20, Math.round(t.length * 0.28)));
          progMiniTxtEl.style.animationDuration = `${dur}s`;
          progMiniEl.classList.add("scroll");
        }
      });
    }

    function actualizarMediaSession() {
      if (!("mediaSession" in navigator)) return;
      try {
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: aireActual.cancion || aireActual.titulo || "K-Nation Radio",
          artist: aireActual.artista || "K-Nation Radio",
          album: aireActual.programa || "K-Nation Radio 24/7",
          artwork: [
            { src: logoRadioUrl, sizes: "512x512" },
            { src: logoRadioUrl, sizes: "406x420", type: "image/webp" }
          ]
        });
        navigator.mediaSession.playbackState = (reproduciendo && audioSonandoReal) ? "playing" : "paused";
      } catch { /* navegador sin MediaMetadata completo */ }
    }

    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.setActionHandler("play", () => { if (!reproduciendo) iniciarAudio(); });
        navigator.mediaSession.setActionHandler("pause", () => { if (reproduciendo) pausarAudio(); });
        navigator.mediaSession.setActionHandler("stop", () => { if (reproduciendo) pausarAudio(); });
      } catch { /* ok */ }
    }

    function actualizarPlayUI() {
      miniEl.classList.toggle("kn-rr-playing", reproduciendo);
      cardEl.classList.toggle("kn-rr-playing", reproduciendo);
      const svg = reproduciendo
        ? '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'
        : '<polygon points="7,5 20,12 7,19"/>';
      document.querySelectorAll(".kn-rr-play-ic").forEach((el) => { el.innerHTML = svg; });
      actualizarMediaSession();
    }

    function prepararVolumenAudio() {
      audioEl.muted = false;
      const vActual = Number(volInp.value);
      const vSeguro = (!Number.isNaN(vActual) && vActual > 0) ? vActual : 80;
      if (vActual === 0) {
        volInp.value = "80";
        try { localStorage.setItem(KEY_VOL, "80"); } catch {}
      }
      try { audioEl.volume = vSeguro / 100; } catch { /* iOS */ }
    }

    function conectarStreamFresco() {
      reproduciendoBienvenida = false;
      if (timerBienvenida) { clearTimeout(timerBienvenida); timerBienvenida = null; }
      audioSonandoReal = false;
      ultimoCurrentTime = 0;
      ultimoAvanceTs = Date.now();
      try { audioEl.pause(); } catch {}
      prepararVolumenAudio();
      audioEl.src = `${streamAudioUrl}?live=${Date.now()}`;
      try { audioEl.load(); } catch {}
      const p = audioEl.play();
      if (p && typeof p.catch === "function") {
        p.catch((err) => {
          if (err && err.name === "NotAllowedError") {
            reproduciendo = false;
            nowLblEl.textContent = "Tocá ▶ para activar audio";
            actualizarRelojPantalla();
            actualizarPlayUI();
            sincronizarSse();
            return;
          }
          if (reproduciendo) programarReconexion();
        });
      }
    }

    function debeReproducirBienvenida() {
      const b = aireActual.bienvenida;
      if (!b || !b.activa || !b.url) return false;
      if (b.frecuencia === "sesion") {
        try {
          if (sessionStorage.getItem(KEY_BIENV_SESION) === String(b.version || "1")) return false;
        } catch {}
      }
      return true;
    }

    function reproducirBienvenidaYLuegoVivo() {
      const b = aireActual.bienvenida;
      reproduciendoBienvenida = true;
      audioSonandoReal = false;
      ultimoCurrentTime = 0;
      ultimoAvanceTs = Date.now();
      try { audioEl.pause(); } catch {}
      prepararVolumenAudio();
      const ver = encodeURIComponent(b.version || "1");
      audioEl.src = `${rrOrigin}${b.url}?v=${ver}&t=${Date.now()}`;
      try { audioEl.load(); } catch {}
      if (b.frecuencia === "sesion") {
        try { sessionStorage.setItem(KEY_BIENV_SESION, String(b.version || "1")); } catch {}
      }
      if (timerBienvenida) clearTimeout(timerBienvenida);
      timerBienvenida = setTimeout(() => {
        timerBienvenida = null;
        if (reproduciendo && reproduciendoBienvenida) conectarStreamFresco();
      }, 25_000);
      const p = audioEl.play();
      if (p && typeof p.catch === "function") {
        p.catch((err) => {
          if (err && err.name === "NotAllowedError") {
            reproduciendoBienvenida = false;
            reproduciendo = false;
            nowLblEl.textContent = "Tocá ▶ para activar audio";
            actualizarRelojPantalla();
            actualizarPlayUI();
            sincronizarSse();
            return;
          }
          if (reproduciendo) conectarStreamFresco();
        });
      }
    }

    function programarReconexion() {
      if (!reproduciendo || reconectTimer) return;
      audioSonandoReal = false;
      nowLblEl.textContent = "Reconectando señal…";
      reconectTimer = setTimeout(() => {
        reconectTimer = null;
        if (reproduciendo) conectarStreamFresco();
      }, 2500);
    }

    audioEl.addEventListener("playing", () => {
      audioSonandoReal = true;
      ultimoAvanceTs = Date.now();
      nowLblEl.textContent = "Ahora sonando";
      if (reconectTimer) { clearTimeout(reconectTimer); reconectTimer = null; }
      actualizarRelojPantalla();
      actualizarMediaSession();
    });
    audioEl.addEventListener("timeupdate", () => {
      if (audioEl.currentTime > ultimoCurrentTime) {
        ultimoCurrentTime = audioEl.currentTime;
        ultimoAvanceTs = Date.now();
        if (!audioSonandoReal && reproduciendo) {
          audioSonandoReal = true;
          nowLblEl.textContent = "Ahora sonando";
        }
      }
    });
    audioEl.addEventListener("waiting", () => {
      if (reproduciendo && !audioSonandoReal) nowLblEl.textContent = "Conectando…";
    });
    audioEl.addEventListener("stalled", () => {
      if (reproduciendo && !reproduciendoBienvenida && Date.now() - ultimoAvanceTs > 10_000) programarReconexion();
    });
    audioEl.addEventListener("error", () => {
      if (!reproduciendo) return;
      if (reproduciendoBienvenida) { conectarStreamFresco(); return; }
      programarReconexion();
    });
    audioEl.addEventListener("ended", () => {
      if (!reproduciendo) return;
      if (reproduciendoBienvenida) { conectarStreamFresco(); return; }
      programarReconexion();
    });

    function iniciarAudio() {
      reproduciendo = true;
      esperandoEstadoFresco = true;
      timeEl.textContent = "00:00";
      nowLblEl.textContent = "Conectando…";
      cargarEstadoLigero(true);
      sincronizarSse();
      if (debeReproducirBienvenida()) {
        reproducirBienvenidaYLuegoVivo();
      } else {
        conectarStreamFresco();
      }
      if (!timerReloj) {
        timerReloj = setInterval(actualizarRelojPantalla, 1000);
      }
      if (!timerWatchdogAudio) {
        timerWatchdogAudio = setInterval(() => {
          if (!reproduciendo || reconectTimer || reproduciendoBienvenida) return;
          if (audioEl.currentTime > ultimoCurrentTime) {
            ultimoCurrentTime = audioEl.currentTime;
            ultimoAvanceTs = Date.now();
            return;
          }
          if (Date.now() - ultimoAvanceTs > 12_000) {
            programarReconexion();
          }
        }, 2500);
      }
      actualizarPlayUI();
    }

    function pausarAudio() {
      reproduciendo = false;
      audioSonandoReal = false;
      reproduciendoBienvenida = false;
      esperandoEstadoFresco = false;
      if (reconectTimer) { clearTimeout(reconectTimer); reconectTimer = null; }
      if (timerBienvenida) { clearTimeout(timerBienvenida); timerBienvenida = null; }
      if (timerReloj) { clearInterval(timerReloj); timerReloj = null; }
      if (timerWatchdogAudio) { clearInterval(timerWatchdogAudio); timerWatchdogAudio = null; }
      try {
        audioEl.pause();
        audioEl.removeAttribute("src");
        audioEl.load(); // Cierra el socket HTTP para no gastar egress en pausa
      } catch {}
      timeEl.textContent = "00:00";
      nowLblEl.textContent = "Ahora sonando";
      actualizarPlayUI();
      sincronizarSse();
    }

    // ── 4. Estado al aire + Lazy SSE (0 sockets abiertos para visitantes que solo compran) ──
    const etiquetasOrigen = {
      live: "EN VIVO",
      dj: "DJ en vivo",
      programado: "Programación",
      locucion: "K-Nation Radio",
      respaldo: "Rotación 24/7"
    };

    function aplicarEstadoAire(nuevo) {
      if (!nuevo) return;
      const desfaseMs = nuevo.servidorTs ? (nuevo.servidorTs - Date.now()) : 0;
      aireActual = { ...aireActual, ...nuevo, desfaseMs };
      esperandoEstadoFresco = false;
      if (nuevo.chatPausado !== undefined) aplicarEstadoChat(nuevo.chatPausado);

      actualizarPillCancion(aireActual.titulo);
      progFullEl.textContent = aireActual.programa || "K-Nation Radio 24/7";
      songEl.textContent = aireActual.titulo || "K-Nation Radio · En vivo";
      originTagEl.textContent = etiquetasOrigen[aireActual.origen] || "24/7";
      coverImgEl.src = logoRadioUrl;

      const nextListEl = document.getElementById("kn-rr-next-list");
      if (nextListEl) {
        const proximas = [];
        const agregar = (item) => {
          if (!item) return;
          const tit = typeof item === "string" ? item : item.titulo;
          const ori = typeof item === "object" ? item.origen : "";
          if (!tit || ori === "locucion") return;
          if (proximas.length < 3 && !proximas.includes(tit)) proximas.push(tit);
        };
        if (Array.isArray(aireActual.proximas)) aireActual.proximas.forEach(agregar);
        if (Array.isArray(aireActual.cola)) aireActual.cola.forEach(agregar);
        if (Array.isArray(aireActual.proximasProgramadas)) aireActual.proximasProgramadas.forEach(agregar);
        nextListEl.innerHTML = proximas.length
          ? proximas.map((t, i) => `<div class="kn-rr-sched-item" title="${esc(t)}"><b>${i + 1}.</b> <span>${esc(t)}</span></div>`).join("")
          : '<div class="kn-rr-sched-item"><b>♪</b> <span>K-Pop 24/7 en vivo</span></div>';
      }
      actualizarRelojPantalla();
      actualizarMediaSession();
    }

    // ── 5. Chat en vivo + Apodo editable ──
    const mensajesMem = [];
    let conectadosTxt = "● 1 en vivo";
    let tabActual = "";

    function pintarNickBar(editando) {
      if (editando) {
        nickBar.innerHTML = `
          <span class="kn-rr-online" id="kn-rr-online">${esc(conectadosTxt)}</span>
          <input type="text" class="kn-rr-nick-inp" id="kn-rr-nick-inp" maxlength="24" value="${esc(apodo)}" placeholder="Tu apodo">
          <button type="button" class="kn-rr-nick-edit" id="kn-rr-nick-save">Guardar</button>
        `;
        const inp = document.getElementById("kn-rr-nick-inp");
        inp.focus(); inp.select();
        const guardar = () => {
          const nuevo = inp.value.replace(/\s+/g, " ").trim().slice(0, 24);
          if (nuevo) { apodo = nuevo; try { localStorage.setItem(KEY_NICK, apodo); } catch {} }
          pintarNickBar(false);
        };
        document.getElementById("kn-rr-nick-save").addEventListener("click", guardar);
        inp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); guardar(); }
          if (ev.key === "Escape") pintarNickBar(false);
        });
      } else {
        nickBar.innerHTML = `
          <span class="kn-rr-online" id="kn-rr-online">${esc(conectadosTxt)}</span>
          <span>Apodo: <strong>${esc(apodo)}</strong></span>
          <button type="button" class="kn-rr-nick-edit" id="kn-rr-nick-btn">Cambiar</button>
        `;
        document.getElementById("kn-rr-nick-btn").addEventListener("click", () => pintarNickBar(true));
      }
    }
    pintarNickBar(false);

    function pintarMensajes() {
      msgsEl.innerHTML = mensajesMem.map((m) => {
        const cls = m.tipo === "sistema" ? "sistema" : "";
        return `<div class="kn-rr-msg ${cls}"><span class="kn-rr-msg-h">${esc(m.hora || "")}</span><span class="kn-rr-msg-a" style="color:${esc(m.color || "#2b7bb9")}">${esc(m.apodo)}</span><span>${esc(m.texto)}</span></div>`;
      }).join("");
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }

    function actualizarConectados(n) {
      conectadosTxt = `● ${Math.max(1, Number(n) || 1)} en vivo`;
      const el = document.getElementById("kn-rr-online");
      if (el) el.textContent = conectadosTxt;
    }

    async function cargarEstadoLigero(forzar = false) {
      const ahora = Date.now();
      if (!forzar && ahora - ultimoFetchEstadoTs < 3000) return;
      ultimoFetchEstadoTs = ahora;
      try {
        const qs = forzar ? `?_=${ahora}` : "";
        const r = await fetch(`${rrOrigin}/api/public/replicaradio/estado${qs}`, { credentials: "omit", cache: forzar ? "no-store" : "default" });
        if (!r.ok) return;
        const d = await r.json();
        if (Array.isArray(d.mensajes)) {
          mensajesMem.length = 0;
          mensajesMem.push(...d.mensajes);
          pintarMensajes();
        }
        if (d.conectados !== undefined) actualizarConectados(d.conectados);
        if (d.chatPausado !== undefined) aplicarEstadoChat(d.chatPausado);
        if (d.alAire) aplicarEstadoAire(d.alAire);
      } catch { /* fallo de red silencioso para no afectar la tienda */ }
    }

    function necesitaSseActivo() {
      const chatVisible = drawer.classList.contains("open") && panelEl.classList.contains("open");
      return Boolean(reproduciendo || chatVisible);
    }

    function cerrarSse() {
      if (!sseActual) return;
      try { sseActual.close(); } catch {}
      sseActual = null;
    }

    function abrirSse() {
      if (sseActual || !("EventSource" in window)) return;
      const es = new EventSource(`${rrOrigin}/api/public/replicaradio/stream`);
      sseActual = es;
      es.addEventListener("init", (ev) => {
        try {
          const d = JSON.parse(ev.data || "{}");
          mensajesMem.length = 0;
          if (Array.isArray(d.mensajes)) mensajesMem.push(...d.mensajes);
          pintarMensajes();
          actualizarConectados(d.conectados);
          if (d.chatPausado !== undefined) aplicarEstadoChat(d.chatPausado);
          if (d.alAire) aplicarEstadoAire(d.alAire);
        } catch {}
      });
      es.addEventListener("aire", (ev) => {
        try { aplicarEstadoAire(JSON.parse(ev.data || "{}")); } catch {}
      });
      es.addEventListener("chat", (ev) => {
        try {
          const m = JSON.parse(ev.data || "{}");
          if (m && m.id && !mensajesMem.some((x) => x.id === m.id)) {
            mensajesMem.push(m);
            if (mensajesMem.length > 60) mensajesMem.shift();
            pintarMensajes();
          }
        } catch {}
      });
      es.addEventListener("chat_borrado", (ev) => {
        try {
          const d = JSON.parse(ev.data || "{}");
          const idx = mensajesMem.findIndex((x) => x.id === Number(d.id));
          if (idx !== -1) {
            mensajesMem.splice(idx, 1);
            pintarMensajes();
          }
        } catch {}
      });
      es.addEventListener("chat_limpio", (ev) => {
        try {
          const d = JSON.parse(ev.data || "{}");
          mensajesMem.length = 0;
          if (Array.isArray(d.mensajes)) mensajesMem.push(...d.mensajes);
          pintarMensajes();
        } catch {}
      });
      es.addEventListener("chat_estado", (ev) => {
        try {
          const d = JSON.parse(ev.data || "{}");
          aplicarEstadoChat(d.chatPausado);
        } catch {}
      });
      es.addEventListener("online", (ev) => {
        try { actualizarConectados(JSON.parse(ev.data || "{}").conectados); } catch {}
      });
    }

    function sincronizarSse() {
      if (necesitaSseActivo()) abrirSse();
      else cerrarSse();
    }

    // Al entrar a la tienda: 0 conexiones SSE abiertas, solo 1 lectura JSON liviana cacheada
    cargarEstadoLigero();

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && (reproduciendo || drawer.classList.contains("open"))) {
        cargarEstadoLigero(true);
      }
    });

    function abrirPanel(tab, permitirToggle = false) {
      if (permitirToggle && panelEl.classList.contains("open") && tabActual === tab) {
        panelEl.classList.remove("open");
        tabActual = "";
        panelEl.querySelectorAll("[data-rr-tab]").forEach((b) => b.classList.remove("act"));
        sincronizarSse();
        return;
      }
      tabActual = tab;
      panelEl.classList.add("open");
      tabChat.style.display = "flex";
      panelEl.querySelectorAll("[data-rr-tab]").forEach((b) => b.classList.toggle("act", b.dataset.rrTab === tab));
      sincronizarSse();
      setTimeout(() => { msgsEl.scrollTop = msgsEl.scrollHeight; }, 40);
    }

    function setAbierto(abrir) {
      drawer.classList.toggle("open", abrir);
      expandBtn.setAttribute("aria-expanded", abrir ? "true" : "false");
      try { sessionStorage.setItem(KEY_OPEN, abrir ? "1" : "0"); } catch {}
      if (abrir) cargarEstadoLigero(true);
      sincronizarSse();
    }

    let navegarPjax = null;

    document.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-rr-toggle-play]")) {
        if (reproduciendo) pausarAudio(); else iniciarAudio();
        return;
      }
      if (ev.target.closest("#kn-rr-expand")) { setAbierto(!drawer.classList.contains("open")); return; }
      if (ev.target.closest("#kn-rr-close")) { setAbierto(false); return; }
      if (ev.target.closest("#kn-rr-panel-close")) {
        panelEl.classList.remove("open");
        tabActual = "";
        panelEl.querySelectorAll("[data-rr-tab]").forEach((b) => b.classList.remove("act"));
        sincronizarSse();
        return;
      }
      const tabBtn = ev.target.closest("[data-rr-tab]");
      if (tabBtn) { abrirPanel(tabBtn.dataset.rrTab, true); return; }

      if (pjaxDemoHabilitado && typeof navegarPjax === "function") {
        const link = ev.target.closest("a[href]");
        if (link && !ev.defaultPrevented && ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && link.target !== "_blank" && !link.hasAttribute("download") && !link.closest(".kn-rr-drawer")) {
          const href = link.getAttribute("href") || "";
          if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:") || href.startsWith("https://wa.me") || href.startsWith("whatsapp:")) return;
          let urlObj;
          try { urlObj = new URL(link.href); } catch { return; }
          const esTienda = /(^|\.)knation\.com\.ar$/i.test(urlObj.hostname);
          const esCheckoutOAuth = /^\/(checkout|account|cart|comprar|ingresar)/i.test(urlObj.pathname);
          if (esTienda && !esCheckoutOAuth) {
            ev.preventDefault();
            navegarPjax(urlObj.pathname + urlObj.search);
          }
        }
      }
    });

    volInp.addEventListener("input", () => {
      const v = Number(volInp.value) || 0;
      try { audioEl.volume = v / 100; } catch {}
      try { localStorage.setItem(KEY_VOL, String(v)); } catch {}
    });

    document.getElementById("kn-rr-chat-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (chatPausadoActual) return;
      const texto = chatInp.value.trim();
      if (!texto) return;
      mostrarErrorChat("");
      chatSend.disabled = true;
      try {
        const r = await fetch(`${rrOrigin}/api/public/replicaradio/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apodo, texto })
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.error || "No se pudo enviar el mensaje.");
        chatInp.value = "";
      } catch (err) {
        mostrarErrorChat(err.message);
      } finally {
        chatSend.disabled = chatPausadoActual;
        if (!chatPausadoActual) chatInp.focus();
      }
    });

    // Si el navegador restaura la página desde bfcache, retomamos la señal si estaba encendida
    window.addEventListener("pageshow", (ev) => {
      if (ev.persisted && reproduciendo && audioEl.paused) conectarStreamFresco();
    });

    // ── 6. PJAX opcional ÚNICAMENTE en modo demo fuera de knation.com.ar ──
    if (pjaxDemoHabilitado) {
      const pjaxBar = document.createElement("div");
      pjaxBar.className = "kn-rr-pjax-bar";
      document.body.appendChild(pjaxBar);

      const pjaxMain = document.createElement("div");
      pjaxMain.id = "kn-rr-pjax-main";
      const footerEl = document.querySelector("footer, .js-footer");
      let cursor = drawer.nextSibling;
      const nodosMover = [];
      while (cursor && cursor !== footerEl) {
        const sig = cursor.nextSibling;
        if (cursor.nodeType === 1 && !cursor.classList.contains("kn-rr-pjax-bar") && cursor.tagName !== "SCRIPT") {
          nodosMover.push(cursor);
        }
        cursor = sig;
      }
      drawer.insertAdjacentElement("afterend", pjaxMain);
      for (const n of nodosMover) pjaxMain.appendChild(n);

      let seqNav = 0;
      navegarPjax = async function (ruta) {
        const miNav = ++seqNav;
        pjaxBar.classList.add("cargando");
        try {
          const r = await fetch(`${rrOrigin}/api/public/replicaradio/pagina?ruta=${encodeURIComponent(ruta)}`, { credentials: "omit" });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const html = await r.text();
          if (miNav !== seqNav) return;
          const doc = new DOMParser().parseFromString(html, "text/html");
          const hDoc = doc.querySelector("header.js-head-main, header[data-store='head']");
          const fDoc = doc.querySelector("footer, .js-footer");
          const nodos = [];
          let cur = hDoc ? hDoc.nextSibling : doc.body.firstChild;
          while (cur && cur !== fDoc) {
            const next = cur.nextSibling;
            if (cur.nodeType === 1 && cur.tagName !== "SCRIPT") nodos.push(document.adoptNode(cur));
            cur = next;
          }
          pjaxMain.replaceChildren(...nodos);
          if (doc.title) document.title = doc.title;
          window.scrollTo(0, 0);
        } catch { /* ignorar en demo */ }
        finally {
          if (miNav === seqNav) pjaxBar.classList.remove("cargando");
        }
      };
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", montar);
  else montar();
  setTimeout(montar, 800);
})();
