/**
 * Suite integral de seguridad, funcionalidad y escalabilidad para K-Nation Radio:
 *  - 14 hallazgos de auditoría (Críticos, Altos, Medios y Bajos)
 *  - 3 optimizaciones de capacidad (Lazy SSE, Packet Batching 350ms, MP3 96 kbps)
 *  - Portal DJ, Calendario semanal, Locuciones, Creadores y Discord Interactions (Ed25519 + anti-replay)
 */
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

// Entorno aislado en /tmp antes de cargar módulos
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "kn-radio-test-"));
process.env.DATA_DIR = TMP_DATA;
process.env.RADIO_DJ_PASSWORD = "clave-super-secreta-test";
delete process.env.ENABLE_REPLICA_DEMO;

// Generar par de claves Ed25519 real para probar Discord Interactions
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const spkiDer = publicKey.export({ type: "spki", format: "der" });
process.env.DISCORD_PUBLIC_KEY = spkiDer.subarray(spkiDer.length - 32).toString("hex");

const app = require("../server");
const radioDemo = require("../lib/radio-demo");
const radioAudio = require("../lib/radio-audio");
const radioAuth = require("../lib/radio-auth");
const store = require("../lib/radio-store");

// Stub de lector de playlist YouTube para tests determinísticos sin red
radioDemo.scheduler.configurar({
  leerPlaylist: async () => [
    { youtubeId: "gdZLi9oWNZg", titulo: "BTS — Dynamite", artista: "BTS", cancion: "Dynamite", portada: "https://i.ytimg.com/vi/gdZLi9oWNZg/hqdefault.jpg" },
    { youtubeId: "WMweEpGlu_U", titulo: "BTS — Butter", artista: "BTS", cancion: "Butter", portada: "https://i.ytimg.com/vi/WMweEpGlu_U/hqdefault.jpg" }
  ]
});

function firmarDiscord(bodyStr, ts) {
  const msg = Buffer.concat([Buffer.from(ts, "utf8"), Buffer.from(bodyStr, "utf8")]);
  return crypto.sign(null, msg, privateKey).toString("hex");
}

/** Genera un Buffer MP3 CBR válido (MPEG-1 Layer III, 96 kbps, 44.1 kHz -> frames de 313 bytes). */
function crearMp3SinteticoValido(numFrames = 20) {
  // 0xFF 0xFB (MPEG-1 Layer III, sin CRC), 0x70 (bitrateIdx=7 -> 96kbps, srIdx=0 -> 44100Hz, padding=0), 0x00
  const frameLen = Math.floor((144 * 96000) / 44100); // 313 bytes
  const frames = [];
  for (let i = 0; i < numFrames; i++) {
    const f = Buffer.alloc(frameLen, 0x00);
    f[0] = 0xff;
    f[1] = 0xfb;
    f[2] = 0x70;
    f[3] = 0x00;
    frames.push(f);
  }
  return Buffer.concat(frames);
}

function reqJson(baseUrl, method, ruta, { body, headers = {}, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(ruta, baseUrl);
    const payload = body === undefined ? null : (raw ? body : JSON.stringify(body));
    const req = http.request(u, {
      method,
      headers: {
        ...(payload && !raw ? { "Content-Type": "application/json" } : {}),
        ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Abre una conexión streaming (audio o SSE) y resuelve en cuanto recibe las cabeceras HTTP. */
function abrirStreamHttp(baseUrl, ruta) {
  return new Promise((resolve, reject) => {
    const req = http.get(new URL(ruta, baseUrl), (res) => {
      res.resume();
      resolve({
        status: res.statusCode,
        headers: res.headers,
        cerrar: () => new Promise((r) => {
          res.once("close", r);
          req.destroy();
          setTimeout(r, 30);
        })
      });
    });
    req.on("error", (err) => {
      if (err.code === "ECONNRESET") return;
      reject(err);
    });
  });
}

(async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // ── 1. Estáticos + Cabeceras de Seguridad (#14) + Higiene radio-replica.js (#1, #8, Lazy SSE) ──
    const rHtml = await reqJson(baseUrl, "GET", "/dj");
    assert.strictEqual(rHtml.status, 200, "/dj debe responder 200");
    assert.ok(rHtml.text.includes("Estudio DJ"), "/dj debe renderizar el portal");
    assert.strictEqual(rHtml.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(rHtml.headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert.ok(String(rHtml.headers["strict-transport-security"] || "").includes("max-age=31536000"));
    assert.ok(String(rHtml.headers["permissions-policy"] || "").includes("microphone=()"));

    const rCss = await reqJson(baseUrl, "GET", "/dj/dj.css");
    assert.strictEqual(rCss.status, 200);
    const rJs = await reqJson(baseUrl, "GET", "/dj/dj.js");
    assert.strictEqual(rJs.status, 200);

    const rOgRv = await reqJson(baseUrl, "GET", "/og-bandas/red-velvet.jpg");
    assert.strictEqual(rOgRv.status, 200, "/og-bandas/red-velvet.jpg debe responder 200");
    assert.ok(String(rOgRv.headers["content-type"] || "").includes("image/jpeg"));
    assert.strictEqual(rOgRv.headers["x-robots-tag"], undefined, "/og-bandas no debe llevar noindex para crawlers de WhatsApp/IG");
    const rOgDef = await reqJson(baseUrl, "GET", "/og-bandas/knation-default.jpg");
    assert.strictEqual(rOgDef.status, 200, "/og-bandas/knation-default.jpg debe responder 200");

    const rWidget = await reqJson(baseUrl, "GET", "/replicaradio/radio-replica.js");
    assert.strictEqual(rWidget.status, 200);
    assert.ok(!rWidget.text.includes("/api/public/replicaradio/dj"), "radio-replica.js no debe llamar a ruta DJ pública");
    assert.ok(!rWidget.text.includes('params.get("dj")'), "radio-replica.js no debe tener consola ?dj=1");
    assert.ok(!rWidget.text.includes('params.get("stream")'), "radio-replica.js no debe aceptar ?stream= externo");
    assert.ok(!rWidget.text.includes("Stream MP3 + PJAX activo"), "radio-replica.js no debe mostrar cartel demo");
    assert.ok(rWidget.text.includes("necesitaSseActivo"), "radio-replica.js debe implementar Lazy SSE");

    // ── 2. Rutas públicas peligrosas eliminadas (#1 y #7) y clon apagado por defecto (#11) ──
    const rOldDj = await reqJson(baseUrl, "POST", "/api/public/replicaradio/dj", {
      body: { accion: "siguiente" }
    });
    assert.strictEqual(rOldDj.status, 404, "POST /api/public/replicaradio/dj debe estar eliminado (404)");

    const rOldPedido = await reqJson(baseUrl, "POST", "/api/public/replicaradio/pedido", {
      body: { apodo: "Fan", banda: "BTS", cancion: "Butter" }
    });
    assert.strictEqual(rOldPedido.status, 404, "POST /api/public/replicaradio/pedido debe estar eliminado (404)");

    const rRoot = await reqJson(baseUrl, "GET", "/");
    assert.strictEqual(rRoot.status, 302, "/ debe redirigir a knation.com.ar cuando ENABLE_REPLICA_DEMO != true");
    assert.strictEqual(rRoot.headers.location, "https://www.knation.com.ar/");

    const rPaginaProxy = await reqJson(baseUrl, "GET", "/api/public/replicaradio/pagina?ruta=/productos");
    assert.strictEqual(rPaginaProxy.status, 404, "/pagina debe responder 404 con réplica apagada");

    // ── 3. CORS estricto (#3): rechaza *.up.railway.app ajeno y acepta knation.com.ar ──
    const rCorsOk = await reqJson(baseUrl, "GET", "/api/public/replicaradio/estado", {
      headers: { Origin: "https://www.knation.com.ar" }
    });
    assert.strictEqual(rCorsOk.headers["access-control-allow-origin"], "https://www.knation.com.ar");

    const rCorsRailway = await reqJson(baseUrl, "GET", "/api/public/replicaradio/estado", {
      headers: { Origin: "https://proyecto-atacante.up.railway.app" }
    });
    assert.strictEqual(rCorsRailway.headers["access-control-allow-origin"], undefined, "no debe permitir cualquier *.up.railway.app");

    const rCorsEvil = await reqJson(baseUrl, "GET", "/api/public/replicaradio/estado", {
      headers: { Origin: "https://evil.example.com" }
    });
    assert.strictEqual(rCorsEvil.headers["access-control-allow-origin"], undefined);

    // ── 4. Cero fuga de datos internos en /health y /estado (#13) + Motor 96k/350ms ──
    const rHealth = await reqJson(baseUrl, "GET", "/health");
    assert.strictEqual(rHealth.status, 200);
    assert.deepStrictEqual(Object.keys(rHealth.json).sort(), ["ok", "servicio"]);

    assert.strictEqual(rCorsOk.status, 200);
    assert.ok(String(rCorsOk.headers["cache-control"] || "").includes("max-age=3"), "/estado debe ser cacheable para Lazy SSE");
    assert.strictEqual(rCorsOk.json.alAire.motor, undefined, "/estado público no debe filtrar estado interno del motor");
    assert.strictEqual(rCorsOk.json.alAire.watchdog, undefined, "/estado público no debe filtrar stderr del watchdog");
    assert.strictEqual(rCorsOk.json.alAire.youtubeId, undefined, "/estado público no debe filtrar youtubeId interno");

    assert.strictEqual(radioAudio.BITRATE_KBPS, 96, "Motor debe emitir a 96 kbps por defecto");
    assert.strictEqual(radioAudio.TICK_PACER_MS, 350, "Motor debe agrupar paquetes cada 350 ms");
    const dockerfileTxt = fs.readFileSync(path.join(__dirname, "..", "Dockerfile"), "utf8");
    assert.ok(/setpriv --reuid=node/.test(dockerfileTxt), "Dockerfile debe bajar privilegios a node");
    assert.ok(/yt-dlp-nightly-builds/.test(dockerfileTxt), "Dockerfile debe usar yt-dlp-nightly-builds para fixes de TikTok Live y YouTube");

    // ── 5. Portal DJ Fail-Closed si falta clave o es débil (#2) ──
    const claveGuardada = process.env.RADIO_DJ_PASSWORD;
    process.env.RADIO_DJ_PASSWORD = "";
    const rFailEmpty = await reqJson(baseUrl, "GET", "/api/dj/resumen");
    assert.strictEqual(rFailEmpty.status, 503, "sin RADIO_DJ_PASSWORD debe bloquear (503 Fail-Closed)");
    const rLoginEmpty = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: "" } });
    assert.strictEqual(rLoginEmpty.status, 503);

    process.env.RADIO_DJ_PASSWORD = "corta";
    const rFailShort = await reqJson(baseUrl, "GET", "/api/dj/resumen");
    assert.strictEqual(rFailShort.status, 503, "con RADIO_DJ_PASSWORD < 10 chars debe bloquear (503)");
    process.env.RADIO_DJ_PASSWORD = claveGuardada;

    // ── 6. Auth DJ, Rate Limit fuerza bruta, CSRF Origin y Revocación real en Logout (#5) ──
    const rSes0 = await reqJson(baseUrl, "GET", "/api/dj/sesion");
    assert.strictEqual(rSes0.json.configurado, true);
    assert.strictEqual(rSes0.json.requiereClave, true);
    assert.strictEqual(rSes0.json.autenticado, false);

    const rUnauth = await reqJson(baseUrl, "GET", "/api/dj/resumen");
    assert.strictEqual(rUnauth.status, 401, "sin login debe devolver 401");

    // 5 intentos fallidos -> 401; el 6° intento debe bloquear con 429
    for (let i = 0; i < 5; i++) {
      const rBad = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: `incorrecta-${i}` } });
      assert.strictEqual(rBad.status, 401);
    }
    const rBloq = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: process.env.RADIO_DJ_PASSWORD } });
    assert.strictEqual(rBloq.status, 429, "6° intento tras 5 fallos debe devolver 429 Too Many Requests");
    radioAuth.resetearRateLimitTests();

    // Login válido
    const rLogin1 = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: process.env.RADIO_DJ_PASSWORD } });
    assert.strictEqual(rLogin1.status, 200);
    const setCookie1 = (rLogin1.headers["set-cookie"] || [])[0] || "";
    assert.ok(setCookie1.includes("kn_radio_dj=") && setCookie1.includes("HttpOnly") && setCookie1.includes("SameSite=Lax"), "cookie debe ser HttpOnly + SameSite=Lax");
    const cookie1 = setCookie1.split(";")[0];

    // Persistencia de sesión tras reinicio/deploy: recargar sesiones desde disco debe mantener cookie válida
    radioAuth.cargarSesionesDesdeDisco();
    const rTrasReinicio = await reqJson(baseUrl, "GET", "/api/dj/sesion", { headers: { Cookie: cookie1 } });
    assert.strictEqual(rTrasReinicio.json.autenticado, true, "La sesión DJ debe sobrevivir reinicios y deploys");

    // Protección CSRF: Origin cruzado debe rebotar con 403 aunque tenga cookie válida
    const rCsrf = await reqJson(baseUrl, "POST", "/api/dj/accion", {
      headers: { Cookie: cookie1, Origin: "https://sitio-malicioso.com" },
      body: { accion: "siguiente" }
    });
    assert.strictEqual(rCsrf.status, 403, "escritura con Origin externo debe bloquearse por CSRF (403)");

    // Logout debe revocar la sesión en el servidor (reusar la cookie vieja debe dar 401)
    const rLogout1 = await reqJson(baseUrl, "POST", "/api/dj/logout", { headers: { Cookie: cookie1 } });
    assert.strictEqual(rLogout1.status, 200);
    const rReplayCookie = await reqJson(baseUrl, "GET", "/api/dj/resumen", { headers: { Cookie: cookie1 } });
    assert.strictEqual(rReplayCookie.status, 401, "cookie revocada en logout no debe servir más");

    // Re-login limpio para las pruebas autenticadas restantes
    const rLogin = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: process.env.RADIO_DJ_PASSWORD } });
    assert.strictEqual(rLogin.status, 200);
    const cookie = ((rLogin.headers["set-cookie"] || [])[0] || "").split(";")[0];

    const rResumen = await reqJson(baseUrl, "GET", "/api/dj/resumen", { headers: { Cookie: cookie } });
    assert.strictEqual(rResumen.status, 200);
    assert.strictEqual(rResumen.json.ok, true);
    assert.ok(rResumen.json.estado.alAire.motor, "/api/dj/resumen sí debe incluir telemetría del motor");

    // ── 7. Anti-inyección de argumentos y anti-SSRF en yt-dlp (#4) ──
    assert.strictEqual(radioAudio.validarTargetYtDlp("--exec=id"), false);
    assert.strictEqual(radioAudio.validarTargetYtDlp("http://169.254.169.254/latest/meta-data"), false);
    assert.strictEqual(radioAudio.validarTargetYtDlp("ytsearch5:-o /tmp/pwn"), false);
    assert.strictEqual(radioAudio.validarTargetYtDlp("https://www.youtube.com/watch?v=gdZLi9oWNZg"), true);
    assert.strictEqual(radioAudio.normalizarUrlPlaylistSegura("--exec=id&list=PL1234567890abcdef"), "");
    assert.strictEqual(radioAudio.normalizarUrlPlaylistSegura("http://127.0.0.1:9000/playlist?list=PL1234567890abcdef"), "");
    assert.strictEqual(
      radioAudio.normalizarUrlPlaylistSegura("https://www.youtube.com/playlist?list=PL1234567890abcdef&foo=bar"),
      "https://www.youtube.com/playlist?list=PL1234567890abcdef"
    );

    const rBloqueSsrf = await reqJson(baseUrl, "POST", "/api/dj/bloques", {
      headers: { Cookie: cookie },
      body: {
        titulo: "SSRF Test",
        dias: [1],
        horaInicio: "10:00",
        horaFin: "12:00",
        youtubeUrl: "http://169.254.169.254/playlist?list=PL1234567890abcdef"
      }
    });
    assert.strictEqual(rBloqueSsrf.status, 400, "guardarBloque debe rechazar hosts que no sean YouTube");

    const rAccionSsrf = await reqJson(baseUrl, "POST", "/api/dj/accion", {
      headers: { Cookie: cookie },
      body: { youtubeUrl: "https://atacante.com/watch?v=gdZLi9oWNZg" }
    });
    assert.strictEqual(rAccionSsrf.status, 400, "actualizarAlAire debe rechazar hosts que no sean YouTube");

    // ── 8. Tope de conexiones simultáneas por IP en Audio y SSE (#6) ──
    const maxAudioIp = radioAudio.MAX_OYENTES_POR_IP;
    const streamsAudio = [];
    for (let i = 0; i < maxAudioIp; i++) {
      const st = await abrirStreamHttp(baseUrl, "/api/public/replicaradio/audio");
      assert.strictEqual(st.status, 200);
      streamsAudio.push(st);
    }
    const stAudioExtra = await abrirStreamHttp(baseUrl, "/api/public/replicaradio/audio");
    assert.strictEqual(stAudioExtra.status, 429, "conexión de audio por encima del tope por IP debe dar 429");
    await stAudioExtra.cerrar();
    for (const st of streamsAudio) await st.cerrar();

    const maxSseIp = radioDemo.MAX_SSE_POR_IP;
    const streamsSse = [];
    for (let i = 0; i < maxSseIp; i++) {
      const st = await abrirStreamHttp(baseUrl, "/api/public/replicaradio/stream");
      assert.strictEqual(st.status, 200);
      streamsSse.push(st);
    }
    const stSseExtra = await abrirStreamHttp(baseUrl, "/api/public/replicaradio/stream");
    assert.strictEqual(stSseExtra.status, 429, "conexión SSE por encima del tope por IP debe dar 429");
    await stSseExtra.cerrar();
    for (const st of streamsSse) await st.cerrar();

    // ── 9. Moderación del chat público, apodos reservados y bloqueo de links (#9) ──
    for (const nickReservado of ["K-Nation", "Admin", "Staff", "DJ", "4dm1n", "Moderador"]) {
      const rNick = await reqJson(baseUrl, "POST", "/api/public/replicaradio/chat", {
        body: { apodo: nickReservado, texto: "Hola a todos" }
      });
      assert.strictEqual(rNick.status, 400, `apodo reservado "${nickReservado}" debe rechazarse`);
    }

    for (const textoConLink of [
      "Miren https://phishing-kpop.com/sorteo",
      "Entren a www.tienda-falsa.com.ar",
      "Escriban a wa.me/5491100000000",
      "Unanse a discord.gg/invite123"
    ]) {
      const rLink = await reqJson(baseUrl, "POST", "/api/public/replicaradio/chat", {
        body: { apodo: "FanStay", texto: textoConLink }
      });
      assert.ok(rLink.status === 400 || rLink.status === 403, `link en chat "${textoConLink}" debe bloquearse`);
    }
    radioDemo.moderacion.limpiarSilencios();

    const rChatOk = await reqJson(baseUrl, "POST", "/api/public/replicaradio/chat", {
      body: { apodo: "StayArg", texto: "¡Aguante Stray Kids y K-Nation!" }
    });
    assert.strictEqual(rChatOk.status, 200);
    const msgId = rChatOk.json.msg.id;

    // Borrar mensaje individual desde /api/dj/chat
    const rDelMsg = await reqJson(baseUrl, "POST", "/api/dj/chat", {
      headers: { Cookie: cookie },
      body: { accion: "borrar_mensaje", mensajeId: msgId }
    });
    assert.strictEqual(rDelMsg.status, 200);
    assert.ok(!rDelMsg.json.mensajes.some((m) => m.id === msgId), "mensaje borrado no debe seguir en chat");

    // Pausar y reanudar chat
    const rPause = await reqJson(baseUrl, "POST", "/api/dj/chat", {
      headers: { Cookie: cookie },
      body: { accion: "pausar" }
    });
    assert.strictEqual(rPause.status, 200);
    assert.strictEqual(rPause.json.chatPausado, true);

    const rChatEnPausa = await reqJson(baseUrl, "POST", "/api/public/replicaradio/chat", {
      body: { apodo: "StayArg2", texto: "¿Se puede hablar?" }
    });
    assert.strictEqual(rChatEnPausa.status, 403, "con chat pausado no debe aceptar mensajes públicos");

    const rResume = await reqJson(baseUrl, "POST", "/api/dj/chat", {
      headers: { Cookie: cookie },
      body: { accion: "reanudar" }
    });
    assert.strictEqual(rResume.status, 200);
    assert.strictEqual(rResume.json.chatPausado, false);

    // ── 10. Headers mal formados (%) sin crash + Validación de audio MP3 real (#12) ──
    const rBadPctBib = await reqJson(baseUrl, "POST", "/api/dj/biblioteca/subir", {
      raw: true,
      body: crearMp3SinteticoValido(20),
      headers: { Cookie: cookie, "Content-Type": "application/octet-stream", "x-filename": "%E0%A4%A.mp3" }
    });
    assert.strictEqual(rBadPctBib.status, 400, "% mal formado en x-filename debe devolver 400 limpio");

    const rBadPctLoc = await reqJson(baseUrl, "POST", "/api/dj/locuciones", {
      raw: true,
      body: crearMp3SinteticoValido(20),
      headers: { Cookie: cookie, "Content-Type": "application/octet-stream", "x-nombre": "%ZZ", "x-filename": "loc.mp3" }
    });
    assert.strictEqual(rBadPctLoc.status, 400, "% mal formado en x-nombre debe devolver 400 limpio");

    const basuraFalsaId3 = Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x10"), Buffer.alloc(6000, 0x41)]);
    const rFakeMp3 = await reqJson(baseUrl, "POST", "/api/dj/biblioteca/subir", {
      raw: true,
      body: basuraFalsaId3,
      headers: { Cookie: cookie, "Content-Type": "application/octet-stream", "x-filename": "falso.mp3" }
    });
    assert.strictEqual(rFakeMp3.status, 400, "bytes que no son frames MPEG Layer III deben rechazarse con 400");

    const rRealMp3 = await reqJson(baseUrl, "POST", "/api/dj/biblioteca/subir", {
      raw: true,
      body: crearMp3SinteticoValido(20),
      headers: { Cookie: cookie, "Content-Type": "application/octet-stream", "x-filename": "Stray Kids - Chk Chk Boom.mp3" }
    });
    assert.strictEqual(rRealMp3.status, 200, `MP3 real debe aceptarse: ${rRealMp3.text}`);
    assert.strictEqual(rRealMp3.json.archivo, "Stray Kids - Chk Chk Boom.mp3");

    // ── 11. Calendario semanal + locución de entrada + transición limpia ──
    const dirLoc = store.DIR_LOCUCIONES;
    fs.mkdirSync(dirLoc, { recursive: true });
    const locId = "loc-intro-bts";
    fs.writeFileSync(path.join(dirLoc, `${locId}.mp3`), crearMp3SinteticoValido(20));
    const db = store.cargarDb();
    db.locuciones.push({
      id: locId,
      nombre: "Intro Zona BTS",
      tipo: "intro",
      archivo: `${locId}.mp3`,
      bytes: 6260,
      duracionSeg: 1,
      activo: true
    });
    store.guardarDb();

    const rBloque = await reqJson(baseUrl, "POST", "/api/dj/bloques", {
      headers: { Cookie: cookie },
      body: {
        titulo: "Zona BTS",
        dias: [0, 1, 2, 3, 4, 5, 6],
        horaInicio: "00:00",
        horaFin: "23:59",
        youtubeUrl: "https://www.youtube.com/playlist?list=PL1234567890abcdef&si=tracking",
        orden: "secuencial",
        locucionInicioId: locId,
        activo: true
      }
    });
    assert.strictEqual(rBloque.status, 200, `guardar bloque: ${rBloque.text}`);
    assert.strictEqual(rBloque.json.bloques[0].youtubeUrl, "https://www.youtube.com/playlist?list=PL1234567890abcdef");
    assert.strictEqual(rBloque.json.bloques[0].cantidadTemas, 2);

    const sig1 = radioDemo.scheduler.obtenerSiguienteProgramado();
    assert.strictEqual(sig1.origen, "locucion");
    assert.strictEqual(sig1.programa, "Zona BTS");

    const sig2 = radioDemo.scheduler.obtenerSiguienteProgramado();
    assert.strictEqual(sig2.origen, "programado");
    assert.strictEqual(sig2.youtubeId, "gdZLi9oWNZg");

    const rCfgLoc = await reqJson(baseUrl, "PUT", "/api/dj/locuciones-config", {
      headers: { Cookie: cookie },
      body: { activo: true, modo: "canciones", cadaCanciones: 3 }
    });
    assert.strictEqual(rCfgLoc.status, 200);

    const rAudioLoc = await reqJson(baseUrl, "GET", `/api/dj/locuciones/${locId}/audio`, { headers: { Cookie: cookie } });
    assert.strictEqual(rAudioLoc.status, 200);

    const bloqueId = rBloque.json.bloques[0].id;
    const rDelB = await reqJson(baseUrl, "DELETE", `/api/dj/bloques/${bloqueId}`, { headers: { Cookie: cookie } });
    assert.strictEqual(rDelB.status, 200);
    assert.strictEqual(radioDemo.scheduler.obtenerSiguienteProgramado(), null);

    // ── 12. Creadores + Discord Interactions Ed25519 + Ventana Anti-Replay (#10) ──
    const rCrear = await reqJson(baseUrl, "POST", "/api/dj/creadores", {
      headers: { Cookie: cookie },
      body: {
        nombre: "Trini",
        discordUserId: "998877665544332211",
        twitchUsuario: "https://twitch.tv/trini_knation",
        tiktokUsuario: "@trini_ok",
        activo: true
      }
    });
    assert.strictEqual(rCrear.status, 200);
    assert.strictEqual(rCrear.json.creadores[0].twitchUsuario, "trini_knation");

    // Firma inválida -> 401
    const pingBody = JSON.stringify({ type: 1 });
    const ahoraSec = Math.floor(Date.now() / 1000);
    const rBadSig = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: pingBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": "0".repeat(128),
        "x-signature-timestamp": String(ahoraSec)
      }
    });
    assert.strictEqual(rBadSig.status, 401);

    // Firma Ed25519 criptográficamente válida pero con timestamp viejo (> 5 min) -> 401 (Anti-Replay)
    const tsViejo = String(ahoraSec - 600);
    const rReplayDiscord = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: pingBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(pingBody, tsViejo),
        "x-signature-timestamp": tsViejo
      }
    });
    assert.strictEqual(rReplayDiscord.status, 401, "interacción de Discord fuera de la ventana de ±5 min debe rechazarse");

    // PING válido dentro de ventana
    const ts1 = String(ahoraSec);
    const rPing = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: pingBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(pingBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rPing.status, 200);
    assert.strictEqual(rPing.json.type, 1);

    // /envivo válido -> activa live prioritario
    const envivoBody = JSON.stringify({
      type: 2,
      data: {
        name: "envivo",
        options: [
          { name: "plataforma", value: "twitch" },
          { name: "titulo", value: "Unboxing álbumes" }
        ]
      },
      member: { user: { id: "998877665544332211" } }
    });
    const rEnvivo = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: envivoBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(envivoBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rEnvivo.status, 200);
    assert.ok(rEnvivo.json && rEnvivo.json.data && /Al aire en K-Nation Radio/i.test(rEnvivo.json.data.content), "Discord debe confirmar inicio de live");
    const msgsTrasEnvivo = radioDemo.estado().mensajes || [];
    assert.ok(
      radioDemo.estado().alAire.liveActivo || msgsTrasEnvivo.some((m) => /Trini salió al aire/i.test(m.texto || "")),
      "iniciarLiveCreador debe activarse al recibir /envivo"
    );

    // Verificar que /estado público NO filtre la URL del creador durante el live
    const rEstadoLivePub = await reqJson(baseUrl, "GET", "/api/public/replicaradio/estado");
    assert.strictEqual(rEstadoLivePub.json.alAire.liveActivo, undefined, "API pública no debe exponer liveActivo.url");

    // /terminar válido -> corta live
    const termBody = JSON.stringify({
      type: 2,
      data: { name: "terminar" },
      member: { user: { id: "998877665544332211" } }
    });
    const rTerm = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: termBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(termBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rTerm.status, 200);
    assert.strictEqual(radioDemo.estado().alAire.liveActivo, null);

    // Permitir que el mismo Discord User ID controle múltiples creadores/streams (y respetar _ inicial en TikTok)
    const rCrear2 = await reqJson(baseUrl, "POST", "/api/dj/creadores", {
      headers: { Cookie: cookie },
      body: { nombre: "Mica", discordUserId: "998877665544332211", twitchUsuario: "mica_kpop", tiktokUsuario: "@_mica_kpop", activo: true }
    });
    assert.strictEqual(rCrear2.status, 200, "Debe permitir que el mismo Discord User ID controle múltiples streams");
    const micaObj = rCrear2.json.creadores.find((c) => c.nombre === "Mica");
    assert.strictEqual(micaObj.tiktokUsuario, "_mica_kpop", "No debe borrar el _ inicial en usuarios de TikTok");
    const micaId = micaObj.id;

    // Editar usuario del primer creador (incluso sin https://) -> /envivo especificando creador debe conectar al usuario NUEVO
    const creadorId = rCrear.json.creadores[0].id;
    const rEditCrear = await reqJson(baseUrl, "PUT", `/api/dj/creadores/${creadorId}`, {
      headers: { Cookie: cookie },
      body: {
        nombre: "Trini",
        discordUserId: "998877665544332211",
        twitchUsuario: "twitch.tv/trini_nuevo_user",
        tiktokUsuario: "@trini_ok",
        activo: true
      }
    });
    assert.strictEqual(rEditCrear.status, 200);
    assert.strictEqual(rEditCrear.json.creadores[0].twitchUsuario, "trini_nuevo_user");

    // Autocomplete (type 4) devuelve ambos streams controlados por el mismo usuario
    const autoBody = JSON.stringify({
      type: 4,
      data: {
        name: "envivo",
        options: [
          { name: "plataforma", value: "twitch" },
          { name: "creador", value: "", focused: true }
        ]
      },
      member: { user: { id: "998877665544332211" } }
    });
    const rAuto = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: autoBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(autoBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rAuto.status, 200);
    assert.strictEqual(rAuto.json.type, 8);
    assert.strictEqual(rAuto.json.data.choices.length, 2, "Autocomplete debe listar ambos streams del mismo usuario");

    // /envivo indicando creador específico -> conecta al usuario editado y publica aviso en el canal
    const envivoTriniBody = JSON.stringify({
      type: 2,
      data: {
        name: "envivo",
        options: [
          { name: "plataforma", value: "twitch" },
          { name: "creador", value: creadorId },
          { name: "titulo", value: "Unboxing álbumes" }
        ]
      },
      member: { user: { id: "998877665544332211" } }
    });
    const rEnvivo2 = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: envivoTriniBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(envivoTriniBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rEnvivo2.status, 200);
    assert.ok(rEnvivo2.json.data.content.includes("Twitch (trini_nuevo_user)"), "/envivo debe conectar al usuario editado nuevo");
    assert.strictEqual(rEnvivo2.json.data.flags, undefined, "/envivo debe mandar el aviso público en el canal");
    radioDemo.detenerLive("test");

    // /streams -> devuelve panel interactivo efímero con botones ON para ambos creadores
    const streamsBody = JSON.stringify({
      type: 2,
      data: { name: "streams" },
      member: { user: { id: "998877665544332211" } }
    });
    const rStreams = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: streamsBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(streamsBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rStreams.status, 200);
    assert.strictEqual(rStreams.json.data.flags, 64, "/streams debe ser efímero para quien controla");
    const flatBtns = rStreams.json.data.components.flatMap((r) => r.components);
    assert.ok(flatBtns.some((b) => b.custom_id === `kn_on:${micaId}:twitch`), "Panel /streams debe tener botón ON para Mica");

    // Botón ON (type 3) prende el stream de Mica; botón kn_announce manda aviso público; botón OFF apaga
    const btnOnMica = JSON.stringify({
      type: 3,
      data: { custom_id: `kn_on:${micaId}:twitch`, component_type: 2 },
      member: { user: { id: "998877665544332211" } }
    });
    const rBtnOn = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: btnOnMica,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(btnOnMica, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rBtnOn.status, 200);
    assert.strictEqual(rBtnOn.json.type, 7, "Botón ON debe actualizar el panel in-place");
    assert.ok(rBtnOn.json.data.content.includes("Mica"), "Debe confirmar conexión de Mica");
    const annBtn = rBtnOn.json.data.components.flatMap((r) => r.components).find((b) => String(b.custom_id || "").startsWith("kn_announce"));
    assert.ok(annBtn, "Al prender un stream debe aparecer el botón de mandar aviso");

    const btnAnnounce = JSON.stringify({
      type: 3,
      data: { custom_id: annBtn.custom_id, component_type: 2 },
      member: { user: { id: "998877665544332211" } }
    });
    const rAnn = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: btnAnnounce,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(btnAnnounce, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rAnn.status, 200);
    assert.strictEqual(rAnn.json.type, 4);
    assert.strictEqual(rAnn.json.data.flags, undefined, "Botón avisar debe publicar aviso visible en el canal");
    assert.ok(rAnn.json.data.content.includes("EN VIVO AHORA") && rAnn.json.data.content.includes("Mica"));

    // Usuario no autorizado NO puede usar botones ON/OFF
    const btnIntruso = JSON.stringify({
      type: 3,
      data: { custom_id: "kn_off", component_type: 2 },
      member: { user: { id: "111111111111111111" } }
    });
    const rIntruso = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: btnIntruso,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(btnIntruso, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rIntruso.status, 200);
    assert.strictEqual(rIntruso.json.data.flags, 64);
    assert.ok(/No tenés permisos/i.test(rIntruso.json.data.content));

    // Configurar Admin de Discord -> puede controlar y apagar streams de cualquier creador aunque tenga otro ID
    const rAdmCfg = await reqJson(baseUrl, "PUT", "/api/dj/discord/config", {
      headers: { Cookie: cookie },
      body: { discordAdminIds: "777777777777777777" }
    });
    assert.strictEqual(rAdmCfg.status, 200);
    assert.deepStrictEqual(rAdmCfg.json.discordAdminIds, ["777777777777777777"]);

    const btnOffAdmin = JSON.stringify({
      type: 3,
      data: { custom_id: "kn_off", component_type: 2 },
      member: { user: { id: "777777777777777777" } }
    });
    const rOffAdmin = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: btnOffAdmin,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(btnOffAdmin, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rOffAdmin.status, 200);
    assert.strictEqual(rOffAdmin.json.type, 7);
    assert.strictEqual(radioDemo.estado().alAire.liveActivo, null, "Admin de Discord debe poder apagar cualquier live");

    // ── 13. Fade in / Fade out entre canciones y playlists ──
    const rFadeGet0 = await reqJson(baseUrl, "GET", "/api/dj/audio-config", { headers: { Cookie: cookie } });
    assert.strictEqual(rFadeGet0.status, 200);
    assert.strictEqual(rFadeGet0.json.config.fadeActivo, false);

    const rFadePut = await reqJson(baseUrl, "PUT", "/api/dj/audio-config", {
      headers: { Cookie: cookie },
      body: { fadeActivo: true, fadeSegundos: 6 }
    });
    assert.strictEqual(rFadePut.status, 200);
    assert.strictEqual(rFadePut.json.config.fadeActivo, true);
    assert.strictEqual(rFadePut.json.config.fadeSegundos, 6);

    // ── 14. Control avanzado de Locuciones + Al dar Play + Fix de repetición en reposo ──
    // Con alDarPlay apagado -> /bienvenida devuelve 404 y estado público no expone bienvenida
    const rBienvOff = await reqJson(baseUrl, "GET", "/api/public/replicaradio/bienvenida");
    assert.strictEqual(rBienvOff.status, 404, "Sin alDarPlay activado, bienvenida debe devolver 404");

    // Crear segunda locución sintética en disco para probar reordenamiento y bienvenida
    const locId2 = "loc-smoke-2";
    fs.writeFileSync(path.join(store.DIR_LOCUCIONES, `${locId2}.mp3`), crearMp3SinteticoValido(20));
    const dbLocTest = store.cargarDb();
    dbLocTest.locuciones.push({
      id: locId2,
      nombre: "Bienvenida K-Nation",
      tipo: "bienvenida",
      archivo: `${locId2}.mp3`,
      bytes: 6260,
      duracionSeg: 2,
      activo: true,
      reproducciones: 0
    });
    store.guardarDb();

    // Reordenar locución 2 arriba
    const rReordLoc = await reqJson(baseUrl, "POST", `/api/dj/locuciones/${locId2}/reordenar`, {
      headers: { Cookie: cookie },
      body: { direccion: "arriba" }
    });
    assert.strictEqual(rReordLoc.status, 200);
    assert.strictEqual(rReordLoc.json.locuciones[0].id, locId2, "reordenarLocucion debe subir la locución al índice 0");

    // Programar locución como próxima y luego cancelarla
    const rProgLoc = await reqJson(baseUrl, "POST", `/api/dj/locuciones/${locId2}/disparar`, {
      headers: { Cookie: cookie },
      body: { ahora: false }
    });
    assert.strictEqual(rProgLoc.status, 200);
    assert.strictEqual(rProgLoc.json.locuciones.locucionForzada.id, locId2);

    const rCancelLoc = await reqJson(baseUrl, "POST", "/api/dj/locuciones/cancelar-cola", {
      headers: { Cookie: cookie }
    });
    assert.strictEqual(rCancelLoc.status, 200);
    assert.strictEqual(rCancelLoc.json.locucionForzada, null);

    // Activar alDarPlay + modo canciones + validar que SIN oyentes NO dispare locución automática
    const rCfgLocAv = await reqJson(baseUrl, "PUT", "/api/dj/locuciones-config", {
      headers: { Cookie: cookie },
      body: {
        activo: true,
        modo: "canciones",
        cadaCanciones: 1,
        orden: "aleatorio",
        volumenPct: 115,
        alDarPlay: true,
        alDarPlayId: locId2,
        alDarPlayFrecuencia: "sesion"
      }
    });
    assert.strictEqual(rCfgLocAv.status, 200);
    assert.strictEqual(rCfgLocAv.json.config.alDarPlay, true);
    assert.strictEqual(rCfgLocAv.json.config.volumenPct, 115);

    // Simular 3 canciones reproducidas y verificar que sin oyentes NO dispara locución (fix bug re-entrada)
    radioDemo.scheduler.registrarCancionReproducida({ origen: "programado", titulo: "Tema 1" });
    radioDemo.scheduler.registrarCancionReproducida({ origen: "programado", titulo: "Tema 2" });
    assert.strictEqual(
      radioDemo.scheduler.tomarLocucionPendiente("Test", { hayOyentes: false }),
      null,
      "Sin oyentes NO debe disparar separadores automáticos"
    );

    // Con alDarPlay activado -> /bienvenida devuelve 200 audio/mpeg
    const rBienvOn = await reqJson(baseUrl, "GET", "/api/public/replicaradio/bienvenida");
    assert.strictEqual(rBienvOn.status, 200, "Con alDarPlay activo, bienvenida debe servir audio/mpeg");
    assert.ok(String(rBienvOn.headers["content-type"] || "").includes("audio/mpeg"));

    const rResetCnt = await reqJson(baseUrl, "POST", "/api/dj/locuciones/reiniciar-contador", {
      headers: { Cookie: cookie }
    });
    assert.strictEqual(rResetCnt.status, 200);
    assert.strictEqual(rResetCnt.json.cancionesDesdeLocucion, 0);

    // ── 15. Cola reordenable también en Playlist Programada activa ──
    const rBloqueReord = await reqJson(baseUrl, "POST", "/api/dj/bloques", {
      headers: { Cookie: cookie },
      body: {
        titulo: "Bloque Reordenable",
        dias: [0, 1, 2, 3, 4, 5, 6],
        horaInicio: "00:00",
        horaFin: "23:59",
        youtubeUrl: "https://www.youtube.com/playlist?list=PL1234567890ABCDEF",
        orden: "secuencial",
        activo: true
      }
    });
    assert.strictEqual(rBloqueReord.status, 200);
    const antesProg = radioDemo.scheduler.obtenerProximasDelBloque(5);
    assert.strictEqual(antesProg.length, 2);
    assert.strictEqual(antesProg[0].youtubeId, "gdZLi9oWNZg");

    const rMoverProg = await reqJson(baseUrl, "POST", "/api/dj/accion", {
      headers: { Cookie: cookie },
      body: { accion: "mover_programada", posicion: 1, direccion: "arriba", tienePrecargada: false }
    });
    assert.strictEqual(rMoverProg.status, 200);
    assert.strictEqual(rMoverProg.json.alAire.proximasProgramadas[0].youtubeId, "WMweEpGlu_U", "Debe poder reordenar canciones de la playlist programada");

    const rQuitarProg = await reqJson(baseUrl, "POST", "/api/dj/accion", {
      headers: { Cookie: cookie },
      body: { accion: "quitar_programada", posicion: 1, tienePrecargada: false }
    });
    assert.strictEqual(rQuitarProg.status, 200);
    assert.strictEqual(rQuitarProg.json.alAire.proximasProgramadas.length, 1);

    // ── 16. Reportes de audiencia + Planilla SADAIC y exportación CSV ──
    radioDemo.reportes.registrarConexionOyente({ ip: "190.1.2.3", actuales: 14 });
    radioDemo.reportes.tomarMuestraMinuto(14);
    radioDemo.reportes.registrarInicioPista({
      titulo: "=SUM(1,1) — Dynamite",
      artista: "=BTS",
      cancion: "Dynamite",
      programa: "Bloque Reordenable",
      origen: "programado",
      fuente: "YouTube",
      youtubeId: "gdZLi9oWNZg",
      inicioTs: Date.now() - 185_000
    }, 14);
    radioDemo.reportes.registrarInicioPista({
      titulo: "🎙️ Locución Ignorada",
      artista: "K-Nation Radio",
      cancion: "Locución Ignorada",
      origen: "locucion"
    }, 14);

    const rRep = await reqJson(baseUrl, "GET", "/api/dj/reportes?periodo=hoy", { headers: { Cookie: cookie } });
    assert.strictEqual(rRep.status, 200);
    assert.ok(rRep.json.resumen.pico >= 14, "Pico de oyentes debe reflejar conexiones registradas");
    assert.strictEqual(rRep.json.porHora.length, 24, "Perfil horario debe tener 24 horas");
    assert.ok(rRep.json.canciones.some((c) => c.cancion === "Dynamite"), "Planilla SADAIC debe registrar canciones");
    assert.ok(!rRep.json.canciones.some((c) => c.origen === "locucion"), "Planilla SADAIC NO debe incluir locuciones");

    const rCsvCrono = await reqJson(baseUrl, "GET", "/api/dj/reportes/csv?periodo=hoy&tipo=cronologico", { headers: { Cookie: cookie } });
    assert.strictEqual(rCsvCrono.status, 200);
    assert.ok(String(rCsvCrono.headers["content-type"] || "").includes("text/csv"));
    assert.ok(rCsvCrono.text.startsWith("\uFEFF"), "CSV SADAIC debe llevar BOM UTF-8 para Excel");
    assert.ok(rCsvCrono.text.includes("'=BTS"), "CSV debe neutralizar inyección de fórmulas (=)");

    const rCsvRank = await reqJson(baseUrl, "GET", "/api/dj/reportes/csv?periodo=hoy&tipo=ranking", { headers: { Cookie: cookie } });
    assert.strictEqual(rCsvRank.status, 200);
    assert.ok(rCsvRank.text.includes("Cantidad de Pasadas"));

    const rCsvAud = await reqJson(baseUrl, "GET", "/api/dj/reportes/csv?periodo=hoy&tipo=audiencia", { headers: { Cookie: cookie } });
    assert.strictEqual(rCsvAud.status, 200);
    assert.ok(rCsvAud.text.includes("Pico Simultáneo"));

    // ── 17. Verificación del widget de tienda (fix reloj en pausa + bienvenida opcional) ──
    const jsTienda = fs.readFileSync(path.join(__dirname, "..", "public", "replicaradio", "radio-replica.js"), "utf8");
    assert.ok(jsTienda.includes("esperandoEstadoFresco"), "Widget tienda debe esperar estado fresco al dar Play para evitar reloj viejo (120 min)");
    assert.ok(jsTienda.includes("reproducirBienvenidaYLuegoVivo"), "Widget tienda debe soportar locución opcional Al dar Play");

    // ── 18. Moderación automática del chat (insultos, spam, mayúsculas, palabras custom, strikes y silencio) ──
    const rAmGet = await reqJson(baseUrl, "GET", "/api/dj/chat/config", { headers: { Cookie: cookie } });
    assert.strictEqual(rAmGet.status, 200);
    assert.strictEqual(rAmGet.json.config.automodActiva, true);

    // Configurar palabra custom y modo lento 1s para pruebas rápidas
    const rAmPut = await reqJson(baseUrl, "PUT", "/api/dj/chat/config", {
      headers: { Cookie: cookie },
      body: {
        automodActiva: true,
        bloquearInsultos: true,
        bloquearSpam: true,
        bloquearMayusculas: true,
        bloquearTelefonosRedes: true,
        modoLentoSeg: 1,
        autoSilenciarStrikes: 3,
        duracionSilencioMin: 5,
        palabrasBloqueadas: ["revendo"]
      }
    });
    assert.strictEqual(rAmPut.status, 200);
    assert.deepStrictEqual(rAmPut.json.config.palabrasBloqueadas, ["revendo"]);

    // Mensaje normal con subcadena ("computadora") y grito corto K-Pop ("BTS!!!") deben pasar sin falsos positivos
    const msgOk1 = radioDemo.agregarMensaje({ apodo: "Luli", texto: "Escuchando desde la computadora BTS!!!" }, "10.99.0.1");
    assert.ok(msgOk1.id, "No debe haber falsos positivos en computadora ni BTS!!!");

    // Insultos (con evasión de letras/números) -> bloqueado
    assert.throws(() => radioDemo.agregarMensaje({ apodo: "Troll", texto: "sos un p3lotud0" }, "10.99.0.2"), /respeto/i);
    // Palabra personalizada -> bloqueada (strike 2)
    assert.throws(() => radioDemo.agregarMensaje({ apodo: "Troll", texto: "Hola revendo entradas" }, "10.99.0.2"), /no permitida/i);
    // Spam de caracteres -> strike 3 -> auto-silencio 403!
    assert.throws(() => radioDemo.agregarMensaje({ apodo: "Troll", texto: "aaaaaaaaaaaaaaaaaaaa" }, "10.99.0.2"), /silenciado automáticamente/i);
    // Siguiente mensaje de esa IP aunque sea limpio -> sigue silenciado (403)
    assert.throws(() => radioDemo.agregarMensaje({ apodo: "Troll", texto: "Hola buen día" }, "10.99.0.2"), /silenciado/i);

    // Exceso de mayúsculas largo -> bloqueado
    assert.throws(
      () => radioDemo.agregarMensaje({ apodo: "Griton", texto: "COMPREN TODOS EN MI TIENDA QUE ESTOY GRITANDO" }, "10.99.0.3"),
      /mayúsculas/i
    );
    // Teléfono / red social cuando está activado -> bloqueado
    assert.throws(
      () => radioDemo.agregarMensaje({ apodo: "Promo", texto: "Seguime en @mitienda_fake" }, "10.99.0.4"),
      /redes sociales/i
    );

    // Verificar que el DJ ve silenciados y bloqueos recientes, y puede quitar silencio
    const rAmEst = await reqJson(baseUrl, "GET", "/api/dj/chat/config", { headers: { Cookie: cookie } });
    assert.strictEqual(rAmEst.status, 200);
    assert.ok(rAmEst.json.silenciados.length >= 1, "Debe listar usuarios auto-silenciados");
    assert.ok(rAmEst.json.bloqueos.length >= 3, "Debe registrar historial de bloqueos");
    assert.strictEqual(rAmEst.json.silenciados[0].ip, undefined, "No debe exponer IPs crudas");

    const muteId = rAmEst.json.silenciados[0].id;
    const rUnmute = await reqJson(baseUrl, "POST", "/api/dj/chat", {
      headers: { Cookie: cookie },
      body: { accion: "quitar_silencio", muteId }
    });
    assert.strictEqual(rUnmute.status, 200);
    assert.strictEqual(rUnmute.json.moderacion.silenciados.length, 0);

    // Silencio manual desde /dj sobre un mensaje existente (borra mensaje + silencia IP)
    const rMuteManual = await reqJson(baseUrl, "POST", "/api/dj/chat", {
      headers: { Cookie: cookie },
      body: { accion: "silenciar_mensaje", mensajeId: msgOk1.id }
    });
    assert.strictEqual(rMuteManual.status, 200);
    assert.strictEqual(rMuteManual.json.moderacion.silenciados.length, 1);
    assert.throws(() => radioDemo.agregarMensaje({ apodo: "Luli", texto: "sigo acá" }, "10.99.0.1"), /silenciado/i);

    // ── 19. Estabilidad del motor de audio: sin crash rateChat, pacing completo, ventana gracia 0↔1 y autoreconexión live ──
    const srcRadioDemo = fs.readFileSync(path.join(__dirname, "..", "lib", "radio-demo.js"), "utf8");
    assert.ok(!/\brateChat\b/.test(srcRadioDemo), "lib/radio-demo.js no debe tener referencias muertas a rateChat (causaba crash cada 3 min)");

    assert.ok(radioAudio.IDLE_GRACE_MS >= 30_000, "Debe existir una ventana de gracia >= 30s al bajar a 0 oyentes");
    assert.ok(radioAudio.MAX_REINTENTOS_LIVE >= 2, "Los lives deben reintentar automáticamente ante cortes breves");

    // Verificar que limpiarYAlinearBufferMp3 nunca devuelva offsets=[0] para buffers no vacíos y reproduzca completo
    const mp3Corto = crearMp3SinteticoValido(30); // ~0.78s a 96 kbps
    const alineado = radioAudio.limpiarYAlinearBufferMp3(mp3Corto);
    assert.strictEqual(alineado.buffer.length, mp3Corto.length, "Todos los frames MP3 CBR válidos deben conservarse íntegros");
    assert.strictEqual(alineado.offsets.length, 31, "Debe indexar los 30 frames + offset final");
    const fallbackNoMatch = radioAudio.limpiarYAlinearBufferMp3(Buffer.alloc(500, 0x11));
    assert.strictEqual(fallbackNoMatch.offsets.length, 2, "Fallback sin sync no debe devolver offsets=[0] (causaba skip instantáneo)");

    // Reproducir buffer sintético completo sin corte prematuro
    const t0Paced = Date.now();
    const resPaced = await radioAudio.reproducirBufferPaced(mp3Corto);
    assert.strictEqual(resPaced.ok, true);
    assert.strictEqual(resPaced.abortado, false, "La pista MP3 debe finalizar completa sin corte prematuro");
    assert.ok(Date.now() - t0Paced >= 600, "El pacer debe respetar la duración real del MP3 (~780ms)");

    // Transición 0 -> 1 -> 0 oyentes: al desconectar, debe mantenerse en ventana activa (sin caos ni reinicio inmediato)
    const stGracia = await abrirStreamHttp(baseUrl, "/api/public/replicaradio/audio");
    assert.strictEqual(stGracia.status, 200);
    assert.strictEqual(radioAudio.hayOyentesActivos(), true);
    await stGracia.cerrar();
    assert.strictEqual(radioAudio.enVentanaActiva(), true, "Tras pasar de 1 a 0 oyentes debe mantenerse activo en ventana de gracia");

    console.log("Todo OK: Seguridad + Capacidad + Portal DJ + Fade + Locuciones + Cola Reordenable + Reportes SADAIC + Auto-Mod Chat + Estabilidad Audio verificados.");
    server.close();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
    process.exit(0);
  } catch (err) {
    server.close();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
    throw err;
  }
})().catch((err) => {
  console.error("FALLÓ SMOKE TEST:", err);
  process.exit(1);
});
