# K-Nation Radio 24/7

Servicio independiente de streaming de audio 24/7 para `www.knation.com.ar` (optimizado para alta concurrencia en Railway y 100% compatible con pantalla bloqueada en iOS y Android).

## Variables de entorno en Railway
- `RADIO_DJ_PASSWORD`: **Obligatoria** (mínimo 10 caracteres). Protege `/dj` en modo *fail-closed* con cookie `HttpOnly; SameSite=Strict`, revocación en servidor, protección CSRF y límite contra fuerza bruta.
- `ENABLE_REPLICA_DEMO`: `false` en producción (desactiva el clon/proxy de prueba y redirige `/` a `https://www.knation.com.ar/`).
- `DATA_DIR`: `/data` (opcional, volumen persistente para biblioteca MP3, grilla semanal y locuciones).
- `RADIO_BITRATE_KBPS`: `96` por defecto (MP3 96 kbps CBR, ~42 MB/hora por oyente).
- `RADIO_MAX_OYENTES` / `RADIO_MAX_SSE`: `1500` por defecto (con tope simultáneo de `5` por IP).
- `RADIO_DISCORD_WEBHOOK`: URL del Webhook de Discord para alertas críticas del Watchdog.
- `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, `DISCORD_BOT_TOKEN`: credenciales para slash commands `/envivo`, `/terminar` y `/radio` (verificación Ed25519 + ventana anti-replay de ±5 min).

## Rutas principales
- `/dj`: Cabina autenticada del DJ (Al Aire, moderación de chat en vivo, grilla semanal, locuciones, creadores y biblioteca MP3).
- `/replicaradio/radio-replica.js`: Widget embebible para Tiendanube (`.tpl`) con *Lazy SSE* (0 conexiones abiertas para compradores pasivos).
- `/api/public/replicaradio/audio`: Stream continuo `audio/mpeg` 96 kbps CBR con *burst* inicial instantáneo y *packet batching* cada 350 ms.
- `/api/public/replicaradio/estado`: JSON público sanitizado y micro-cacheado para lectura liviana de canción actual.
- `/health`: Healthcheck minimalista (`{ "ok": true, "servicio": "knation-radio" }`).
