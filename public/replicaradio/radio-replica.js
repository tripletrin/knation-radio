"use strict";
/* ═══════════════ K-Nation Radio 24/7 (/replicaradio) ═══════════════
 * - <audio> nativo sobre stream HTTP continuo (audio/mpeg 128 kbps) -> pantalla apagada y 2° plano en Android/iOS
 * - Media Session API (pantalla de bloqueo con título, artista, portada y play/pause)
 * - SSE en tiempo real (chat, pedidos, cola, nowPlaying, watchdog)
 * - Consola DJ (?dj=1) con prioridades, playlists, skip limpio y prueba de alerta Discord
 * - Prototipo PJAX exclusivo de /replicaradio (navegación parcial sin cortar el audio ni el SSE)
 */
(function () {
  if (window.__KN_REPLICA_RADIO__) return;
  window.__KN_REPLICA_RADIO__ = true;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const css = `
    .kn-rr-head-wrap *, .kn-rr-drawer *, .kn-rr-dj * { box-sizing: border-box; }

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
      .kn-rr-demo-pill { display: none !important; }
    }

    /* ── 3. Panel Desplegable Completo (Estilo Modelo 2 Editorial) ── */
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
    .kn-rr-actions { display: flex; gap: 6px; }
    .kn-rr-btn {
      border: 1px solid #e6a3c0; background: #fff5f9; color: #b8256f;
      font-size: 11.5px; font-weight: 700; padding: 5px 11px; border-radius: 999px;
      cursor: pointer; white-space: nowrap; transition: background .15s, border-color .15s;
    }
    .kn-rr-btn:hover { background: #ffe3ee; border-color: #d63384; }

    .kn-rr-sched {
      background: rgba(255, 255, 255, 0.88); border: 1px solid #f4c6d9;
      border-radius: 14px; padding: 10px 34px 10px 13px;
    }
    .kn-rr-sched-t { font-size: 10.5px; font-weight: 800; letter-spacing: 0.05em; color: #2b7bb9; text-transform: uppercase; margin-bottom: 6px; }
    .kn-rr-sched-item { font-size: 12px; color: #374151; padding: 4px 0; border-top: 1px dashed #f3d1e0; display: flex; gap: 6px; }
    .kn-rr-sched-item:first-of-type { border-top: 0; padding-top: 0; }
    .kn-rr-sched-item b { color: #b8256f; font-variant-numeric: tabular-nums; }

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
      .kn-rr-actions { width: 100%; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .kn-rr-btn { text-align: center; padding: 7px 8px; font-size: 12px; }
      .kn-rr-sched { padding: 9px 11px; }
      .kn-rr-panel-hdr { padding: 8px 10px; gap: 8px; }
      .kn-rr-ptabs { width: 100%; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
      .kn-rr-ptab { text-align: center; padding: 6px 8px; }
      .kn-rr-nick-bar { flex: 1; font-size: 11.5px; }
      .kn-rr-chat-msgs { height: 175px; }
      .kn-rr-chat-form { padding: 8px 10px; }
      .kn-rr-inp { font-size: 16px; }
      .kn-rr-dj { left: 8px; right: 8px; bottom: 8px; width: auto; }
    }

    /* ── 4. Panel interactivo inferior: Chat en vivo + Pedí tu tema (única barra sin botones duplicados) ── */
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
    .kn-rr-sched-item { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .kn-rr-sched-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
    .kn-rr-msg.pedido { background: #fff5f9; border: 1px solid #f4c6d9; border-radius: 9px; padding: 5px 9px; color: #831843; }
    .kn-rr-msg.sistema { color: #2b7bb9; font-weight: 600; background: #f0f7fc; border-radius: 9px; padding: 5px 9px; }
    .kn-rr-chat-form { display: flex; gap: 8px; padding: 9px 12px; border-top: 1px solid #f4c6d9; background: #fffafc; }
    .kn-rr-inp { flex: 1; min-width: 0; height: 36px; padding: 0 12px; border: 1.5px solid #e5e7eb; border-radius: 999px; font-size: 13px; outline: none; background: #ffffff; }
    .kn-rr-inp:focus { border-color: #d63384; }
    .kn-rr-send { height: 36px; padding: 0 16px; border: 0; border-radius: 999px; background: #d63384; color: #ffffff; font-size: 12.5px; font-weight: 750; cursor: pointer; flex: none; }
    .kn-rr-send:hover { background: #b8256f; }
    .kn-rr-send:disabled { opacity: 0.55; cursor: not-allowed; }

    .kn-rr-req-grid { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 14px; padding: 12px; }
    .kn-rr-req-form { display: flex; flex-direction: column; gap: 8px; }
    .kn-rr-req-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .kn-rr-req-list { border-left: 1px solid #f4c6d9; padding-left: 14px; max-height: 180px; overflow-y: auto; }
    .kn-rr-req-list-t { font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: #2b7bb9; margin-bottom: 7px; }
    .kn-rr-req-it { font-size: 12px; padding: 6px 0; border-top: 1px dashed #f3d1e0; color: #374151; }
    .kn-rr-req-it:first-of-type { border-top: 0; padding-top: 0; }
    .kn-rr-req-it b { color: #b8256f; }
    .kn-rr-feedback { font-size: 12px; font-weight: 650; min-height: 16px; }
    .kn-rr-feedback.ok { color: #059669; }
    .kn-rr-feedback.err { color: #dc2626; }
    @media (max-width: 767px) {
      .kn-rr-req-grid, .kn-rr-req-row { grid-template-columns: 1fr; }
      .kn-rr-req-list { border-left: 0; border-top: 1px solid #f4c6d9; padding-left: 0; padding-top: 10px; }
    }

    /* ── 5. Aviso de réplica + Consola DJ (?dj=1) + Barra PJAX ── */
    .kn-rr-demo-pill {
      position: fixed; left: 12px; bottom: 12px; z-index: 9999;
      background: rgba(17, 24, 39, 0.86); color: #fff; font-size: 11.5px; font-weight: 600;
      padding: 6px 11px; border-radius: 999px; display: inline-flex; align-items: center; gap: 8px;
      box-shadow: 0 6px 18px rgba(0,0,0,0.22);
    }
    .kn-rr-demo-pill button { border: 0; background: none; color: rgba(255,255,255,0.75); cursor: pointer; font-size: 12px; padding: 0; }
    .kn-rr-pjax-bar {
      position: fixed; top: 0; left: 0; height: 3px; width: 0; background: #f95888;
      z-index: 10001; transition: width .25s ease, opacity .2s ease; opacity: 0;
    }
    .kn-rr-pjax-bar.cargando { width: 78%; opacity: 1; }

    .kn-rr-dj {
      position: fixed; left: 14px; bottom: 14px; z-index: 10000;
      width: min(370px, calc(100vw - 28px)); background: #ffffff;
      border: 2px solid #d63384; border-radius: 18px;
      box-shadow: 0 14px 36px rgba(17, 24, 39, 0.28); font-family: inherit; overflow: hidden;
    }
    .kn-rr-dj-hdr {
      background: linear-gradient(135deg, #2b7bb9 0%, #d63384 100%); color: #fff;
      padding: 9px 12px; display: flex; align-items: center; justify-content: space-between;
      font-size: 12px; font-weight: 800; letter-spacing: 0.03em; gap: 6px;
    }
    .kn-rr-dj-hdr button {
      border: 1px solid rgba(255,255,255,0.4); background: rgba(255,255,255,0.16); color: #fff;
      border-radius: 99px; font-size: 10.5px; font-weight: 700; padding: 2px 8px; cursor: pointer;
    }
    .kn-rr-dj-body { padding: 11px 12px; display: flex; flex-direction: column; gap: 7px; }
    .kn-rr-dj.min .kn-rr-dj-body { display: none; }
    .kn-rr-dj-lbl { font-size: 11px; font-weight: 750; color: #4b5563; margin-bottom: -3px; }
    .kn-rr-dj-btns { display: flex; gap: 6px; margin-top: 2px; }
    .kn-rr-dj-btns .kn-rr-send { flex: 1; }
    .kn-rr-dj-pause {
      height: 36px; padding: 0 10px; border-radius: 999px;
      border: 1.5px solid #e6a3c0; background: #fff5f9; color: #b8256f;
      font-size: 12px; font-weight: 750; cursor: pointer; white-space: nowrap;
    }
    .kn-rr-dj-pause:hover { background: #ffe0ee; }
    .kn-rr-dj-stats {
      font-size: 11px; color: #4b5563; background: #f8fafc; border: 1px solid #e2e8f0;
      border-radius: 9px; padding: 6px 9px; display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap;
    }
    .kn-rr-dj-cola { border-top: 1px solid #f4c6d9; padding-top: 8px; margin-top: 2px; }
    .kn-rr-dj-cola-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 11px; font-weight: 800; color: #2b7bb9; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 5px; }
    .kn-rr-dj-cola-list { max-height: 118px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
    .kn-rr-dj-cola-it {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      font-size: 12px; color: #374151; background: #fff8fb; border: 1px solid #f7d6e5;
      border-radius: 8px; padding: 4px 8px;
    }
    .kn-rr-dj-cola-it.buf { background: #eff6ff; border-color: #bfdbfe; color: #1e40af; }
    .kn-rr-dj-cola-it span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
    .kn-rr-dj-cola-acts { display: inline-flex; align-items: center; gap: 2px; flex: none; }
    .kn-rr-dj-cola-it button { border: 0; background: none; color: #6b7280; font-weight: 800; cursor: pointer; padding: 1px 4px; border-radius: 4px; flex: none; font-size: 12px; line-height: 1; }
    .kn-rr-dj-cola-it button:hover:not(:disabled) { color: #d63384; background: #fce7f3; }
    .kn-rr-dj-cola-it button[data-quitar-cola]:hover { color: #dc2626; background: #fee2e2; }
    .kn-rr-dj-cola-it button:disabled { opacity: 0.28; cursor: default; }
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

    const rrOrigin = window.__KN_RR_ORIGIN__ || window.location.origin;
    const logoRadioUrl = `${rrOrigin}/replicaradio/logo-knation-radio.webp`;
    const params = new URLSearchParams(window.location.search);
    const esDj = params.get("dj") === "1";
    const streamCustom = params.get("stream") || "";
    const streamAudioUrl = streamCustom || `${rrOrigin}/api/public/replicaradio/audio`;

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

    // 2. Panel desplegable completo (fuera del área PJAX, sobrevive a la navegación!)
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
                <button type="button" class="kn-rr-ptab" data-rr-tab="pedidos">🎵 Pedí tu tema</button>
              </div>
              <div class="kn-rr-nick-bar" id="kn-rr-nick-bar"></div>
              <button type="button" class="kn-rr-nick-edit" id="kn-rr-panel-close" title="Minimizar panel" aria-label="Minimizar panel">✕</button>
            </div>

            <div class="kn-rr-panel-body">
            <div class="kn-rr-chat-body" id="kn-rr-tab-chat">
              <div class="kn-rr-chat-msgs" id="kn-rr-chat-msgs"></div>
              <form class="kn-rr-chat-form" id="kn-rr-chat-form">
                <input type="text" class="kn-rr-inp" id="kn-rr-chat-inp" maxlength="220" placeholder="Escribí un mensaje para la radio…" autocomplete="off">
                <button type="submit" class="kn-rr-send" id="kn-rr-chat-send">Enviar</button>
              </form>
            </div>

            <div class="kn-rr-req-grid" id="kn-rr-tab-pedidos" style="display:none">
              <form class="kn-rr-req-form" id="kn-rr-req-form">
                <div class="kn-rr-req-row">
                  <input type="text" class="kn-rr-inp" id="kn-rr-req-banda" maxlength="45" placeholder="Banda / Artista (ej: Stray Kids)" required>
                  <input type="text" class="kn-rr-inp" id="kn-rr-req-cancion" maxlength="65" placeholder="Canción (ej: Chk Chk Boom)" required>
                </div>
                <input type="text" class="kn-rr-inp" id="kn-rr-req-msg" maxlength="120" placeholder="Saludo o dedicatoria (opcional)">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                  <span class="kn-rr-feedback" id="kn-rr-req-fb"></span>
                  <button type="submit" class="kn-rr-send" id="kn-rr-req-send">Enviar pedido</button>
                </div>
              </form>
              <div class="kn-rr-req-list">
                <div class="kn-rr-req-list-t">Últimos pedidos</div>
                <div id="kn-rr-req-items"></div>
              </div>
            </div>
            </div>
          </div>
        </div>
      </div>
    `;
    header.insertAdjacentElement("afterend", drawer);

    // 3. Barra de progreso PJAX y aviso de entorno de prueba
    const pjaxBar = document.createElement("div");
    pjaxBar.className = "kn-rr-pjax-bar";
    document.body.appendChild(pjaxBar);

    const demoPill = document.createElement("div");
    demoPill.className = "kn-rr-demo-pill";
    demoPill.innerHTML = '<span>📻 Réplica 24/7 · Stream MP3 + PJAX activo</span><button type="button" title="Ocultar aviso">✕</button>';
    demoPill.querySelector("button").addEventListener("click", () => demoPill.remove());
    document.body.appendChild(demoPill);

    // 4. Envolver el contenido principal (entre drawer y footer) para navegación PJAX sin cortar el audio
    const pjaxMain = document.createElement("div");
    pjaxMain.id = "kn-rr-pjax-main";
    const footerEl = document.querySelector("footer, .js-footer");
    let cursor = drawer.nextSibling;
    const nodosMover = [];
    while (cursor && cursor !== footerEl) {
      const sig = cursor.nextSibling;
      if (cursor.nodeType === 1 && !cursor.classList.contains("kn-rr-demo-pill") && !cursor.classList.contains("kn-rr-pjax-bar") && cursor.tagName !== "SCRIPT") {
        nodosMover.push(cursor);
      }
      cursor = sig;
    }
    drawer.insertAdjacentElement("afterend", pjaxMain);
    for (const n of nodosMover) pjaxMain.appendChild(n);

    // ── 5. Motor <audio> nativo en DOM (sin crossOrigin para evitar muteo WebKit/Blink en Android/iOS) + Media Session API ──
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

    let reproduciendo = false;
    let audioSonandoReal = false;
    let reconectTimer = null;
    let timerReloj = null;
    let timerWatchdogAudio = null;
    let ultimoCurrentTime = 0;
    let ultimoAvanceTs = 0;
    let aireActual = {
      programa: "K-Nation Radio 24/7",
      titulo: "K-Nation Radio · En vivo",
      artista: "K-Nation Radio",
      cancion: "En vivo 24/7",
      portada: "",
      origen: "respaldo",
      inicioTs: Date.now(),
      desfaseMs: 0,
      botActivo: true,
      cola: [],
      motor: {},
      watchdog: {}
    };

    function segundosAlAire() {
      const ahoraSrv = Date.now() + (aireActual.desfaseMs || 0);
      return Math.max(0, Math.floor((ahoraSrv - (aireActual.inicioTs || ahoraSrv)) / 1000));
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
        const art = logoRadioUrl;
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: aireActual.cancion || aireActual.titulo || "K-Nation Radio",
          artist: aireActual.artista || "K-Nation Radio",
          album: aireActual.programa || "K-Nation Radio 24/7",
          artwork: [
            { src: art, sizes: "512x512" },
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

    function conectarStreamFresco() {
      audioSonandoReal = false;
      ultimoCurrentTime = 0;
      ultimoAvanceTs = Date.now();
      const sep = streamAudioUrl.includes("?") ? "&" : "?";
      try {
        audioEl.pause();
      } catch {}
      audioEl.muted = false;
      const vActual = Number(volInp.value);
      const vSeguro = (!Number.isNaN(vActual) && vActual > 0) ? vActual : 80;
      if (vActual === 0) {
        volInp.value = "80";
        try { localStorage.setItem(KEY_VOL, "80"); } catch {}
      }
      try { audioEl.volume = vSeguro / 100; } catch { /* iOS */ }
      audioEl.src = `${streamAudioUrl}${sep}live=${Date.now()}`;
      try { audioEl.load(); } catch {}
      const p = audioEl.play();
      if (p && typeof p.catch === "function") {
        p.catch((err) => {
          // Si fue bloqueo de gesto o red momentánea, reintentamos o avisamos
          if (err && err.name === "NotAllowedError") {
            reproduciendo = false;
            nowLblEl.textContent = "Tocá ▶ para activar audio";
            actualizarPlayUI();
            return;
          }
          if (reproduciendo) programarReconexion();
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
      if (reproduciendo) nowLblEl.textContent = "Cargando buffer…";
    });
    audioEl.addEventListener("stalled", () => {
      if (reproduciendo && Date.now() - ultimoAvanceTs > 6000) programarReconexion();
    });
    audioEl.addEventListener("error", () => { if (reproduciendo) programarReconexion(); });
    audioEl.addEventListener("ended", () => { if (reproduciendo) programarReconexion(); });

    function iniciarAudio() {
      reproduciendo = true;
      nowLblEl.textContent = "Conectando señal en vivo…";
      conectarStreamFresco();
      if (!timerReloj) {
        timerReloj = setInterval(() => {
          timeEl.textContent = formatearTiempo(segundosAlAire());
        }, 1000);
      }
      if (!timerWatchdogAudio) {
        // Watchdog de audio móvil: si pasan >8s sin que avance currentTime (ej. cambio WiFi/4G o stream congelado), reconecta solo
        timerWatchdogAudio = setInterval(() => {
          if (!reproduciendo || reconectTimer) return;
          if (audioEl.currentTime > ultimoCurrentTime) {
            ultimoCurrentTime = audioEl.currentTime;
            ultimoAvanceTs = Date.now();
            return;
          }
          if (Date.now() - ultimoAvanceTs > 8500) {
            programarReconexion();
          }
        }, 2500);
      }
      timeEl.textContent = formatearTiempo(segundosAlAire());
      actualizarPlayUI();
    }

    function pausarAudio() {
      reproduciendo = false;
      audioSonandoReal = false;
      if (reconectTimer) { clearTimeout(reconectTimer); reconectTimer = null; }
      if (timerReloj) { clearInterval(timerReloj); timerReloj = null; }
      if (timerWatchdogAudio) { clearInterval(timerWatchdogAudio); timerWatchdogAudio = null; }
      try {
        audioEl.pause();
        audioEl.removeAttribute("src");
        audioEl.load(); // Cierra el socket HTTP para no gastar egress en pausa
      } catch {}
      nowLblEl.textContent = "Ahora sonando";
      actualizarPlayUI();
    }

    // ── 6. Estado al aire + SSE en tiempo real ──
    const etiquetasOrigen = { dj: "DJ en vivo", pedido: "Pedido del chat", respaldo: "Rotación 24/7" };
    let pintarColaDj = null;
    let pintarStatsDj = null;

    function aplicarEstadoAire(nuevo) {
      if (!nuevo) return;
      const desfaseMs = nuevo.servidorTs ? (nuevo.servidorTs - Date.now()) : 0;
      aireActual = { ...aireActual, ...nuevo, desfaseMs };

      actualizarPillCancion(aireActual.titulo);
      progFullEl.textContent = aireActual.programa || "K-Nation Radio 24/7";
      songEl.textContent = aireActual.titulo || "K-Nation Radio · En vivo";
      originTagEl.textContent = etiquetasOrigen[aireActual.origen] || "24/7";
      coverImgEl.src = logoRadioUrl;
      const nextListEl = document.getElementById("kn-rr-next-list");
      if (nextListEl) {
        const proximas = [];
        const pre = aireActual.motor && aireActual.motor.proximaPrecargada;
        if (pre && pre.titulo) proximas.push(pre.titulo);
        if (Array.isArray(aireActual.cola)) {
          for (const c of aireActual.cola) {
            if (proximas.length >= 3) break;
            if (c && c.titulo && !proximas.includes(c.titulo)) proximas.push(c.titulo);
          }
        }
        nextListEl.innerHTML = proximas.length
          ? proximas.map((t, i) => `<div class="kn-rr-sched-item" title="${esc(t)}"><b>${i + 1}.</b> <span>${esc(t)}</span></div>`).join("")
          : '<div class="kn-rr-sched-item"><b>♪</b> <span>K-Pop 24/7 en vivo</span></div>';
      }

      const djProg = document.getElementById("kn-rr-dj-prog");
      if (djProg && document.activeElement !== djProg) djProg.value = aireActual.programa || "";
      const botBtn = document.getElementById("kn-rr-dj-bot");
      if (botBtn) {
        const on = aireActual.botActivo !== false;
        botBtn.textContent = on ? "🤖 Bot: ON" : "🤖 Bot: OFF";
        botBtn.style.opacity = on ? "1" : "0.65";
      }
      if (typeof pintarColaDj === "function") pintarColaDj();
      if (typeof pintarStatsDj === "function") pintarStatsDj();
      actualizarMediaSession();
    }

    // ── 7. Chat en vivo + Apodo editable + Pedí tu tema ──
    const panelEl = document.getElementById("kn-rr-panel");
    const tabChat = document.getElementById("kn-rr-tab-chat");
    const tabPedidos = document.getElementById("kn-rr-tab-pedidos");
    const msgsEl = document.getElementById("kn-rr-chat-msgs");
    const reqItemsEl = document.getElementById("kn-rr-req-items");
    const nickBar = document.getElementById("kn-rr-nick-bar");
    const mensajesMem = [];
    const pedidosMem = [];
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
        const cls = m.tipo === "pedido" ? "pedido" : m.tipo === "sistema" ? "sistema" : "";
        const pref = m.tipo === "pedido" ? "🎵 " : "";
        return `<div class="kn-rr-msg ${cls}"><span class="kn-rr-msg-h">${esc(m.hora || "")}</span><span class="kn-rr-msg-a" style="color:${esc(m.color || "#2b7bb9")}">${pref}${esc(m.apodo)}</span><span>${esc(m.texto)}</span></div>`;
      }).join("");
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }

    function pintarPedidos() {
      reqItemsEl.innerHTML = pedidosMem.length
        ? pedidosMem.map((p) => `<div class="kn-rr-req-it"><b>${esc(p.banda)}</b> — ${esc(p.cancion)} <span style="color:#9ca3af">· ${esc(p.apodo)} (${esc(p.hora || "")})</span>${esDj ? ` <button type="button" class="kn-rr-nick-edit" data-dj-cargar="${esc(`${p.banda} — ${p.cancion}`)}">Cargar en DJ</button>` : ""}${p.mensaje ? `<div style="color:#6b7280;font-style:italic">“${esc(p.mensaje)}”</div>` : ""}</div>`).join("")
        : '<div style="font-size:12px;color:#9ca3af">Todavía no hay pedidos. ¡Sé el primero!</div>';
    }

    function actualizarConectados(n) {
      conectadosTxt = `● ${Math.max(1, Number(n) || 1)} en vivo`;
      const el = document.getElementById("kn-rr-online");
      if (el) el.textContent = conectadosTxt;
    }

    function abrirPanel(tab, permitirToggle = false) {
      if (permitirToggle && panelEl.classList.contains("open") && tabActual === tab) {
        panelEl.classList.remove("open");
        tabActual = "";
        panelEl.querySelectorAll("[data-rr-tab]").forEach((b) => b.classList.remove("act"));
        return;
      }
      tabActual = tab;
      panelEl.classList.add("open");
      tabChat.style.display = tab === "chat" ? "flex" : "none";
      tabPedidos.style.display = tab === "pedidos" ? "grid" : "none";
      panelEl.querySelectorAll("[data-rr-tab]").forEach((b) => b.classList.toggle("act", b.dataset.rrTab === tab));
      if (tab === "chat") setTimeout(() => { msgsEl.scrollTop = msgsEl.scrollHeight; }, 40);
    }

    // Conexión SSE con reconexión resiliente
    function iniciarSse() {
      if (!("EventSource" in window)) return;
      const es = new EventSource(`${rrOrigin}/api/public/replicaradio/stream`);
      es.addEventListener("init", (ev) => {
        try {
          const d = JSON.parse(ev.data || "{}");
          mensajesMem.length = 0; pedidosMem.length = 0;
          if (Array.isArray(d.mensajes)) mensajesMem.push(...d.mensajes);
          if (Array.isArray(d.pedidos)) pedidosMem.push(...d.pedidos);
          pintarMensajes(); pintarPedidos(); actualizarConectados(d.conectados);
          if (d.alAire) aplicarEstadoAire(d.alAire);
        } catch {}
      });
      es.addEventListener("aire", (ev) => { try { aplicarEstadoAire(JSON.parse(ev.data || "{}")); } catch {} });
      es.addEventListener("chat", (ev) => {
        try {
          const m = JSON.parse(ev.data || "{}");
          if (m && m.id && !mensajesMem.some((x) => x.id === m.id)) {
            mensajesMem.push(m); if (mensajesMem.length > 60) mensajesMem.shift(); pintarMensajes();
          }
        } catch {}
      });
      es.addEventListener("pedido", (ev) => {
        try {
          const p = JSON.parse(ev.data || "{}");
          if (p && p.id && !pedidosMem.some((x) => x.id === p.id)) {
            pedidosMem.unshift(p); if (pedidosMem.length > 30) pedidosMem.pop(); pintarPedidos();
          }
        } catch {}
      });
      es.addEventListener("online", (ev) => { try { actualizarConectados(JSON.parse(ev.data || "{}").conectados); } catch {} });
    }
    iniciarSse();

    // ── 8. Delegación de eventos en document (resiliente a PJAX) ──
    function setAbierto(abrir) {
      drawer.classList.toggle("open", abrir);
      expandBtn.setAttribute("aria-expanded", abrir ? "true" : "false");
      try { sessionStorage.setItem(KEY_OPEN, abrir ? "1" : "0"); } catch {}
    }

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
        return;
      }
      const tabBtn = ev.target.closest("[data-rr-tab]");
      if (tabBtn) { abrirPanel(tabBtn.dataset.rrTab, true); return; }

      // Prototipo PJAX exclusivo de /replicaradio: intercepta links de categorías/productos sin recargar el <audio>
      const link = ev.target.closest("a[href]");
      if (link && !ev.defaultPrevented && ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && link.target !== "_blank" && !link.hasAttribute("download") && !link.closest(".kn-rr-drawer, .kn-rr-dj")) {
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
    });

    volInp.addEventListener("input", () => {
      const v = Number(volInp.value) || 0;
      audioEl.volume = v / 100;
      try { localStorage.setItem(KEY_VOL, String(v)); } catch {}
    });

    document.getElementById("kn-rr-chat-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = document.getElementById("kn-rr-chat-inp");
      const btn = document.getElementById("kn-rr-chat-send");
      const texto = inp.value.trim();
      if (!texto) return;
      btn.disabled = true;
      try {
        const r = await fetch(`${rrOrigin}/api/public/replicaradio/chat`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apodo, texto })
        });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "No se pudo enviar.");
        inp.value = "";
      } catch (err) { alert(err.message); } finally { btn.disabled = false; inp.focus(); }
    });

    document.getElementById("kn-rr-req-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const bInp = document.getElementById("kn-rr-req-banda");
      const cInp = document.getElementById("kn-rr-req-cancion");
      const mInp = document.getElementById("kn-rr-req-msg");
      const fb = document.getElementById("kn-rr-req-fb");
      const btn = document.getElementById("kn-rr-req-send");
      btn.disabled = true; fb.textContent = ""; fb.className = "kn-rr-feedback";
      try {
        const r = await fetch(`${rrOrigin}/api/public/replicaradio/pedido`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apodo, banda: bInp.value, cancion: cInp.value, mensaje: mInp.value })
        });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || "No se pudo enviar el pedido.");
        bInp.value = ""; cInp.value = ""; mInp.value = "";
        fb.textContent = "✓ ¡Pedido enviado! Ya entró a la cola de K-Nation Radio.";
        fb.className = "kn-rr-feedback ok";
      } catch (err) {
        fb.textContent = err.message; fb.className = "kn-rr-feedback err";
      } finally { btn.disabled = false; }
    });

    // ── 9. Navegación PJAX con historial real ──
    // El botón Atrás/Adelante del celular vuelve a la página anterior (con su scroll exacto) sin cortar el audio.
    // Funciona en la réplica (/replicaradio?pjax=...) y queda lista para knation.com.ar (rutas reales, mismo dominio).
    const modoTienda = /(^|\.)knation\.com\.ar$/i.test(window.location.hostname);
    try { if ("scrollRestoration" in history) history.scrollRestoration = "manual"; } catch {}
    const snapshotsPjax = new Map(); // key -> { nodos, title, scrollY } (nodos reales: conservan sliders y listeners)
    const MAX_SNAPSHOTS = 15;
    let seqNav = 0;
    let seqKey = 0;
    const nuevaKey = () => `k${Date.now().toString(36)}${(++seqKey).toString(36)}`;

    function rutaDesdeUrl() {
      const u = new URL(window.location.href);
      if (modoTienda) return (u.pathname + u.search) || "/";
      return u.searchParams.get("pjax") || "/";
    }
    function urlParaRuta(ruta) {
      if (modoTienda) return new URL(ruta, window.location.origin).href;
      const u = new URL(window.location.href);
      if (!ruta || ruta === "/") u.searchParams.delete("pjax"); else u.searchParams.set("pjax", ruta);
      // URL ABSOLUTA: con <base href="https://www.knation.com.ar/"> una ruta relativa se resolvía contra otro
      // dominio y pushState tiraba SecurityError en silencio (por eso Atrás cerraba la página y cortaba el audio)
      return u.href;
    }

    let keyActual = nuevaKey();
    let contenidoKey = keyActual; // key cuyo contenido está realmente pintado en pjaxMain
    const rutaInicial = rutaDesdeUrl();
    try { history.replaceState({ knPjax: true, ruta: rutaInicial, key: keyActual }, "", window.location.href); } catch {}

    function guardarSnapshotActual() {
      if (!contenidoKey) return;
      snapshotsPjax.delete(contenidoKey);
      snapshotsPjax.set(contenidoKey, {
        nodos: Array.from(pjaxMain.childNodes),
        title: document.title,
        scrollY: window.scrollY
      });
      while (snapshotsPjax.size > MAX_SNAPSHOTS) snapshotsPjax.delete(snapshotsPjax.keys().next().value);
    }

    function scrollA(y) {
      const ir = () => window.scrollTo(0, Math.max(0, y || 0));
      ir();
      requestAnimationFrame(ir);
      setTimeout(ir, 150); // por si las imágenes cambian el alto al terminar de pintar
    }

    function activarImagenesLazy(raiz) {
      try {
        if (window.lazySizes && window.lazySizes.loader) { window.lazySizes.loader.checkElems(); return; }
      } catch {}
      raiz.querySelectorAll("img[data-src]").forEach((img) => {
        const src = img.getAttribute("src") || "";
        if (!src || src.startsWith("data:")) img.src = img.dataset.src;
        if (img.dataset.srcset && !img.getAttribute("srcset")) img.srcset = img.dataset.srcset;
      });
    }

    function extraerContenido(html) {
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
      return { nodos, title: doc.title || "" };
    }

    let toastNavTimer = null;
    function avisoNav(texto) {
      let t = document.getElementById("kn-rr-toast-nav");
      if (!t) {
        t = document.createElement("div");
        t.id = "kn-rr-toast-nav";
        t.style.cssText = "position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:10002;background:rgba(17,24,39,.92);color:#fff;font-size:12.5px;font-weight:600;padding:8px 14px;border-radius:999px;box-shadow:0 6px 18px rgba(0,0,0,.25);max-width:90vw;text-align:center";
        document.body.appendChild(t);
      }
      t.textContent = texto;
      t.style.display = "block";
      clearTimeout(toastNavTimer);
      toastNavTimer = setTimeout(() => { t.style.display = "none"; }, 3200);
    }

    async function cargarRuta(ruta, key, scrollY = 0) {
      const miNav = ++seqNav;
      pjaxBar.classList.add("cargando");
      try {
        const url = modoTienda ? ruta : `${rrOrigin}/api/public/replicaradio/pagina?ruta=${encodeURIComponent(ruta)}`;
        const r = await fetch(url, { credentials: modoTienda ? "same-origin" : "omit" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const html = await r.text();
        if (miNav !== seqNav) return; // el usuario ya navegó a otra parte mientras cargaba
        const { nodos, title } = extraerContenido(html);
        pjaxMain.replaceChildren(...nodos);
        contenidoKey = key;
        if (title) document.title = title;
        activarImagenesLazy(pjaxMain);
        scrollA(scrollY);
      } catch {
        if (miNav !== seqNav) return;
        if (modoTienda) { window.location.assign(ruta); return; } // en la tienda real: navegación normal como último recurso
        avisoNav("No se pudo cargar esa sección. Probá de nuevo.");
      } finally {
        if (miNav === seqNav) pjaxBar.classList.remove("cargando");
      }
    }

    function navegarPjax(ruta) {
      guardarSnapshotActual();
      keyActual = nuevaKey();
      // pushState SINCRÓNICO dentro del toque del usuario: Chrome Android saltea al tocar Atrás
      // las entradas de historial creadas sin gesto (por ejemplo, después de un fetch lento)
      try {
        history.pushState({ knPjax: true, ruta, key: keyActual }, "", urlParaRuta(ruta));
      } catch (err) {
        console.warn("[K-Nation Radio] pushState falló:", err);
      }
      cargarRuta(ruta, keyActual, 0);
    }

    window.addEventListener("popstate", (ev) => {
      const st = ev.state;
      guardarSnapshotActual();
      const ruta = (st && st.knPjax && st.ruta) || rutaDesdeUrl();
      keyActual = (st && st.knPjax && st.key) || nuevaKey();
      if (!st || !st.knPjax) {
        try { history.replaceState({ knPjax: true, ruta, key: keyActual }, "", window.location.href); } catch {}
      }
      const snap = snapshotsPjax.get(keyActual);
      if (snap) {
        // Vuelta instantánea: mismos nodos (sliders, imágenes ya cargadas) y mismo punto de scroll
        ++seqNav;
        pjaxBar.classList.remove("cargando");
        pjaxMain.replaceChildren(...snap.nodos);
        contenidoKey = keyActual;
        if (snap.title) document.title = snap.title;
        scrollA(snap.scrollY);
        return;
      }
      cargarRuta(ruta, keyActual, 0);
    });

    // Buscador de la tienda (formularios GET) también por PJAX para no cortar el audio
    document.addEventListener("submit", (ev) => {
      const form = ev.target;
      if (!(form instanceof HTMLFormElement) || ev.defaultPrevented) return;
      if (form.closest(".kn-rr-drawer, .kn-rr-dj, .kn-rr-head-wrap")) return;
      if ((form.getAttribute("method") || "get").toLowerCase() !== "get") return;
      let accion;
      try { accion = new URL(form.action || window.location.href); } catch { return; }
      if (!/(^|\.)knation\.com\.ar$/i.test(accion.hostname)) return;
      if (/^\/(checkout|account|cart|comprar|ingresar)/i.test(accion.pathname)) return;
      const params = new URLSearchParams(new FormData(form));
      accion.search = params.toString();
      ev.preventDefault();
      navegarPjax(accion.pathname + accion.search);
    });

    // Si recargan la réplica estando en una sección (?pjax=...), la mostramos directamente
    if (!modoTienda && rutaInicial !== "/") {
      contenidoKey = null;
      cargarRuta(rutaInicial, keyActual, 0);
    }

    // Si el navegador restaura la página desde bfcache (ej. volvió del checkout), retomamos la señal
    window.addEventListener("pageshow", (ev) => {
      if (ev.persisted && reproduciendo && audioEl.paused) conectarStreamFresco();
    });

    // ── 10. Consola DJ flotante (solo si ?dj=1) ──
    if (esDj) {
      demoPill.remove();
      const djBox = document.createElement("div");
      djBox.className = "kn-rr-dj";
      djBox.id = "kn-rr-dj";
      djBox.innerHTML = `
        <div class="kn-rr-dj-hdr">
          <span>🎧 CONSOLA DJ 24/7</span>
          <div style="display:flex;gap:4px">
            <button type="button" id="kn-rr-dj-bot">🤖 Bot: ON</button>
            <button type="button" id="kn-rr-dj-wd" title="Enviar alerta de prueba a Discord">🧪 Discord</button>
            <button type="button" id="kn-rr-dj-min">Min</button>
          </div>
        </div>
        <form class="kn-rr-dj-body" id="kn-rr-dj-form">
          <div class="kn-rr-dj-stats" id="kn-rr-dj-stats">Cargando estado del motor…</div>
          <label class="kn-rr-dj-lbl" for="kn-rr-dj-prog">Nombre del programa</label>
          <input type="text" class="kn-rr-inp" id="kn-rr-dj-prog" maxlength="45" value="${esc(aireActual.programa)}" placeholder="Ej: K-Nation Radio 24/7">
          <label class="kn-rr-dj-lbl" for="kn-rr-dj-tit">Canción / Título (opcional: se extrae solo)</label>
          <input type="text" class="kn-rr-inp" id="kn-rr-dj-tit" maxlength="90" value="" placeholder="Vacío = título automático">
          <label class="kn-rr-dj-lbl" for="kn-rr-dj-yt">Link de YouTube o Playlist pública</label>
          <input type="url" class="kn-rr-inp" id="kn-rr-dj-yt" placeholder="Video o playlist (?list=PL...)">
          <span class="kn-rr-feedback" id="kn-rr-dj-fb"></span>
          <div class="kn-rr-dj-btns">
            <button type="submit" class="kn-rr-send" id="kn-rr-dj-go">▶ Al aire</button>
            <button type="button" class="kn-rr-dj-pause" id="kn-rr-dj-queue">+ Cola</button>
            <button type="button" class="kn-rr-dj-pause" id="kn-rr-dj-next" title="Corte limpio al siguiente tema">⏭</button>
          </div>
          <div class="kn-rr-dj-cola">
            <div class="kn-rr-dj-cola-hdr"><span id="kn-rr-dj-cola-tit">Cola (0)</span></div>
            <div class="kn-rr-dj-cola-list" id="kn-rr-dj-cola-list"></div>
          </div>
        </form>
      `;
      document.body.appendChild(djBox);

      const djFb = document.getElementById("kn-rr-dj-fb");
      const colaTitEl = document.getElementById("kn-rr-dj-cola-tit");
      const colaListEl = document.getElementById("kn-rr-dj-cola-list");
      const statsEl = document.getElementById("kn-rr-dj-stats");

      pintarStatsDj = function () {
        const m = aireActual.motor || {};
        const w = aireActual.watchdog || {};
        statsEl.innerHTML = `<span>🔊 Audio: <b>${m.oyentesAudio ?? 0}</b> · 💿 MP3 respaldo: <b>${m.mp3Respaldo ?? 0}</b></span><span>🛡️ Watchdog: <b>${w.fallosConsecutivos ? `${w.fallosConsecutivos} fallo(s)` : "OK"}</b></span>`;
      };
      pintarColaDj = function () {
        const lista = Array.isArray(aireActual.cola) ? aireActual.cola : [];
        const pre = aireActual.motor && aireActual.motor.proximaPrecargada;
        const total = lista.length + (pre ? 1 : 0);
        colaTitEl.textContent = `Cola (${total})`;
        const filas = [];
        if (pre && pre.titulo) {
          filas.push(`<div class="kn-rr-dj-cola-it buf" title="Precargado en buffer para sonar sin cortes al terminar el tema actual"><span><b>⚡</b> ${esc(pre.titulo)}</span></div>`);
        }
        lista.forEach((c, idx) => {
          const num = idx + (pre ? 2 : 1);
          filas.push(
            `<div class="kn-rr-dj-cola-it">` +
              `<span title="${esc(c.titulo)}"><b>${num}.</b> ${esc(c.titulo)}</span>` +
              `<div class="kn-rr-dj-cola-acts">` +
                `<button type="button" data-mover-cola="${c.id}" data-dir="arriba" title="Subir" ${idx === 0 ? "disabled" : ""}>↑</button>` +
                `<button type="button" data-mover-cola="${c.id}" data-dir="abajo" title="Bajar" ${idx === lista.length - 1 ? "disabled" : ""}>↓</button>` +
                `<button type="button" data-quitar-cola="${c.id}" title="Quitar">✕</button>` +
              `</div>` +
            `</div>`
          );
        });
        colaListEl.innerHTML = filas.length
          ? filas.join("")
          : '<div style="font-size:11.5px;color:#9ca3af">Cola vacía → suena respaldo MP3 local 24/7.</div>';
      };
      pintarStatsDj(); pintarColaDj();

      colaListEl.addEventListener("click", async (ev) => {
        const btnMov = ev.target.closest("[data-mover-cola]");
        if (btnMov && !btnMov.disabled) {
          await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accion: "mover_cola", colaId: Number(btnMov.dataset.moverCola), direccion: btnMov.dataset.dir })
          }).catch(() => {});
          return;
        }
        const b = ev.target.closest("[data-quitar-cola]");
        if (!b) return;
        await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accion: "quitar_cola", colaId: Number(b.dataset.quitarCola) })
        }).catch(() => {});
      });

      const minBtn = document.getElementById("kn-rr-dj-min");
      minBtn.addEventListener("click", () => {
        const min = djBox.classList.toggle("min");
        minBtn.textContent = min ? "Abrir" : "Min";
      });

      document.getElementById("kn-rr-dj-bot").addEventListener("click", async () => {
        await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accion: "toggle_bot" })
        }).catch(() => {});
      });

      document.getElementById("kn-rr-dj-wd").addEventListener("click", async () => {
        djFb.textContent = "Enviando alerta de prueba a Discord…"; djFb.className = "kn-rr-feedback";
        try {
          const r = await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accion: "probar_watchdog" })
          });
          const j = await r.json();
          const pr = j.alAire && j.alAire.pruebaWatchdog;
          djFb.textContent = pr && pr.enviada ? `✓ Alerta enviada a ${pr.canales.join(", ")}!` : `⚠️ No enviada (${(pr && pr.motivo) || "revisá webhook"})`;
          djFb.className = pr && pr.enviada ? "kn-rr-feedback ok" : "kn-rr-feedback err";
        } catch (err) { djFb.textContent = err.message; djFb.className = "kn-rr-feedback err"; }
      });

      reqItemsEl.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-dj-cargar]");
        if (!b) return;
        document.getElementById("kn-rr-dj-tit").value = b.dataset.djCargar;
        djBox.classList.remove("min"); minBtn.textContent = "Min";
        document.getElementById("kn-rr-dj-yt")?.focus();
      });

      document.getElementById("kn-rr-dj-form").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const prog = document.getElementById("kn-rr-dj-prog").value;
        const tit = document.getElementById("kn-rr-dj-tit").value;
        const yt = document.getElementById("kn-rr-dj-yt").value;
        djFb.textContent = ""; djFb.className = "kn-rr-feedback";
        try {
          const r = await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ programa: prog, titulo: tit, youtubeUrl: yt })
          });
          const j = await r.json();
          if (!r.ok || !j.ok) throw new Error(j.error || "Error al actualizar.");
          document.getElementById("kn-rr-dj-yt").value = "";
          document.getElementById("kn-rr-dj-tit").value = "";
          const imp = j.alAire && j.alAire.importados;
          djFb.textContent = imp ? `✓ ¡Playlist importada (${imp} temas)!` : yt.trim() ? "✓ ¡Tema forzado al aire!" : "✓ Programa actualizado.";
          djFb.className = "kn-rr-feedback ok";
          if ((yt.trim() || imp) && !reproduciendo) iniciarAudio();
        } catch (err) { djFb.textContent = err.message; djFb.className = "kn-rr-feedback err"; }
      });

      document.getElementById("kn-rr-dj-queue").addEventListener("click", async () => {
        const prog = document.getElementById("kn-rr-dj-prog").value;
        const tit = document.getElementById("kn-rr-dj-tit").value;
        const yt = document.getElementById("kn-rr-dj-yt").value;
        djFb.textContent = ""; djFb.className = "kn-rr-feedback";
        try {
          const r = await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accion: "encolar", programa: prog, titulo: tit, youtubeUrl: yt })
          });
          const j = await r.json();
          if (!r.ok || !j.ok) throw new Error(j.error || "No se pudo encolar.");
          document.getElementById("kn-rr-dj-yt").value = "";
          document.getElementById("kn-rr-dj-tit").value = "";
          const imp = j.alAire && j.alAire.importados;
          djFb.textContent = imp ? `✓ ¡Playlist encolada (${imp} temas)!` : "✓ Sumada a la cola.";
          djFb.className = "kn-rr-feedback ok";
        } catch (err) { djFb.textContent = err.message; djFb.className = "kn-rr-feedback err"; }
      });

      document.getElementById("kn-rr-dj-next").addEventListener("click", async () => {
        djFb.textContent = "";
        try {
          const r = await fetch(`${rrOrigin}/api/public/replicaradio/dj`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accion: "siguiente" })
          });
          const j = await r.json();
          if (!r.ok || !j.ok) throw new Error(j.error || "No se pudo saltar.");
          djFb.textContent = "⏭ Saltando al siguiente tema sin cortar la transmisión…";
          djFb.className = "kn-rr-feedback ok";
        } catch (err) { djFb.textContent = err.message; djFb.className = "kn-rr-feedback err"; }
      });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", montar);
  else montar();
  setTimeout(montar, 800);
})();
