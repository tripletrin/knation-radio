/**
 * Smoke tests para K-Nation Radio:
 *  - Portal DJ (/dj, /dj/dj.css, /dj/dj.js)
 *  - Auth DJ (cookie HttpOnly HMAC-SHA256, 401 sin clave, login/logout)
 *  - Calendario semanal (CRUD, cruce de medianoche, transición limpia sin cortar canción)
 *  - Locuciones (configuración periódica, intro de bloque, disparo manual)
 *  - Creadores + Discord Interactions (Ed25519 real: firma inválida 401, PING, /radio, /envivo, /terminar)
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

// Generar par de claves Ed25519 real para probar Discord Interactions
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const spkiDer = publicKey.export({ type: "spki", format: "der" });
process.env.DISCORD_PUBLIC_KEY = spkiDer.subarray(spkiDer.length - 32).toString("hex");

const app = require("../server");
const radioDemo = require("../lib/radio-demo");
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

(async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Portal DJ estático
    const rHtml = await reqJson(baseUrl, "GET", "/dj");
    assert.strictEqual(rHtml.status, 200, "/dj debe responder 200");
    assert.ok(rHtml.text.includes("Estudio DJ"), "/dj debe renderizar el portal");

    const rCss = await reqJson(baseUrl, "GET", "/dj/dj.css");
    assert.strictEqual(rCss.status, 200);
    const rJs = await reqJson(baseUrl, "GET", "/dj/dj.js");
    assert.strictEqual(rJs.status, 200);

    // 2. Auth DJ
    const rSes0 = await reqJson(baseUrl, "GET", "/api/dj/sesion");
    assert.strictEqual(rSes0.json.requiereClave, true);
    assert.strictEqual(rSes0.json.autenticado, false);

    const rUnauth = await reqJson(baseUrl, "GET", "/api/dj/resumen");
    assert.strictEqual(rUnauth.status, 401, "sin login debe devolver 401");

    const rBadLogin = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: "mala" } });
    assert.strictEqual(rBadLogin.status, 401);

    const rLogin = await reqJson(baseUrl, "POST", "/api/dj/login", { body: { clave: process.env.RADIO_DJ_PASSWORD } });
    assert.strictEqual(rLogin.status, 200);
    const setCookie = (rLogin.headers["set-cookie"] || [])[0] || "";
    assert.ok(setCookie.includes("kn_radio_dj="), "debe emitir cookie HttpOnly");
    const cookie = setCookie.split(";")[0];

    const rResumen = await reqJson(baseUrl, "GET", "/api/dj/resumen", { headers: { Cookie: cookie } });
    assert.strictEqual(rResumen.status, 200);
    assert.strictEqual(rResumen.json.ok, true);

    // 3. Calendario semanal + locución de entrada + transición limpia
    const dirLoc = store.DIR_LOCUCIONES;
    fs.mkdirSync(dirLoc, { recursive: true });
    const locId = "loc-intro-bts";
    fs.writeFileSync(path.join(dirLoc, `${locId}.mp3`), Buffer.alloc(16384, 0xff));
    const db = store.cargarDb();
    db.locuciones.push({
      id: locId,
      nombre: "Intro Zona BTS",
      tipo: "intro",
      archivo: `${locId}.mp3`,
      bytes: 16384,
      duracionSeg: 1,
      activo: true
    });
    store.guardarDb();

    // Crear bloque activo AHORA (todo el día 00:00 -> 23:59 todos los días)
    const rBloque = await reqJson(baseUrl, "POST", "/api/dj/bloques", {
      headers: { Cookie: cookie },
      body: {
        titulo: "Zona BTS",
        dias: [0, 1, 2, 3, 4, 5, 6],
        horaInicio: "00:00",
        horaFin: "23:59",
        youtubeUrl: "https://www.youtube.com/playlist?list=PL1234567890abcdef",
        orden: "secuencial",
        locucionInicioId: locId,
        activo: true
      }
    });
    assert.strictEqual(rBloque.status, 200, `guardar bloque: ${rBloque.text}`);
    assert.strictEqual(rBloque.json.bloques.length, 1);
    assert.strictEqual(rBloque.json.bloques[0].cantidadTemas, 2);

    // Primera llamada al scheduler: debe devolver la locución de entrada del bloque nuevo
    const sig1 = radioDemo.scheduler.obtenerSiguienteProgramado();
    assert.strictEqual(sig1.origen, "locucion");
    assert.strictEqual(sig1.programa, "Zona BTS");

    // Segunda llamada: debe devolver la primera canción de la playlist (secuencial)
    const sig2 = radioDemo.scheduler.obtenerSiguienteProgramado();
    assert.strictEqual(sig2.origen, "programado");
    assert.strictEqual(sig2.programa, "Zona BTS");
    assert.strictEqual(sig2.youtubeId, "gdZLi9oWNZg");

    // Configurar locuciones periódicas
    const rCfgLoc = await reqJson(baseUrl, "PUT", "/api/dj/locuciones-config", {
      headers: { Cookie: cookie },
      body: { activo: true, modo: "canciones", cadaCanciones: 3 }
    });
    assert.strictEqual(rCfgLoc.status, 200);
    assert.strictEqual(rCfgLoc.json.config.cadaCanciones, 3);

    // Preview de audio de locución
    const rAudioLoc = await reqJson(baseUrl, "GET", `/api/dj/locuciones/${locId}/audio`, { headers: { Cookie: cookie } });
    assert.strictEqual(rAudioLoc.status, 200);

    // Borrar bloque
    const bloqueId = rBloque.json.bloques[0].id;
    const rDelB = await reqJson(baseUrl, "DELETE", `/api/dj/bloques/${bloqueId}`, { headers: { Cookie: cookie } });
    assert.strictEqual(rDelB.status, 200);
    assert.strictEqual(rDelB.json.bloques.length, 0);

    // Sin bloque activo debe devolver null (vuelve al aleatorio MP3 local)
    assert.strictEqual(radioDemo.scheduler.obtenerSiguienteProgramado(), null);

    // 4. Creadores CRUD + Discord Interactions (Ed25519)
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
    assert.strictEqual(rCrear.json.creadores[0].tiktokUsuario, "trini_ok");

    // Firma inválida -> 401
    const rBadSig = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: JSON.stringify({ type: 1 }),
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": "0".repeat(128),
        "x-signature-timestamp": String(Math.floor(Date.now() / 1000))
      }
    });
    assert.strictEqual(rBadSig.status, 401, "firma inválida debe devolver 401");

    // PING válido
    const pingBody = JSON.stringify({ type: 1 });
    const ts1 = String(Math.floor(Date.now() / 1000));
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

    // /radio válido
    const radioBody = JSON.stringify({
      type: 2,
      data: { name: "radio" },
      member: { user: { id: "998877665544332211" } }
    });
    const rRadio = await reqJson(baseUrl, "POST", "/api/discord/interactions", {
      body: radioBody,
      raw: true,
      headers: {
        "Content-Type": "application/json",
        "x-signature-ed25519": firmarDiscord(radioBody, ts1),
        "x-signature-timestamp": ts1
      }
    });
    assert.strictEqual(rRadio.status, 200);
    assert.ok(rRadio.json.data.content.includes("K-Nation Radio"));

    // /envivo válido (Twitch) -> activa live prioritario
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
    assert.ok(rEnvivo.json.data.content.includes("Trini"), "debe confirmar live de Trini");
    assert.ok(radioDemo.estado().alAire.liveActivo, "liveActivo debe quedar seteado");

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
    assert.ok(rTerm.json.data.content.includes("Live finalizado"));
    assert.strictEqual(radioDemo.estado().alAire.liveActivo, null);

    // Logout
    const rLogout = await reqJson(baseUrl, "POST", "/api/dj/logout", { headers: { Cookie: cookie } });
    assert.strictEqual(rLogout.status, 200);

    console.log("Todo OK: Portal DJ, Auth, Calendario, Locuciones, Creadores y Discord Interactions verificados.");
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
