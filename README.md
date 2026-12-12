# K-Nation Radio 24/7

Servicio independiente de streaming de audio 24/7 para K-Nation (optimizado para Railway Hobby).

## Variables de entorno en Railway
- `RADIO_DISCORD_WEBHOOK`: URL del Webhook de Discord para alertas críticas del Watchdog.
- `RADIO_WATCHDOG_COOLDOWN_MIN`: `20` (minutos entre alertas).
- `DATA_DIR`: `/data` (opcional, volumen persistente para los `.mp3` de respaldo en `/data/radio-fallback/`).
- `RADIO_ICECAST_URL`: opcional, para empujar el stream a un servidor Icecast/Shoutcast externo.

## Rutas
- `/` o `/replicaradio`: entorno de pruebas con reproductor `<audio>` nativo, Media Session API y PJAX.
- `/?dj=1`: Consola DJ (cola, playlists, skip limpio, Auto-Bot y botón de prueba de Discord).
- `/api/public/replicaradio/audio`: stream MP3 continuo 128 kbps.
