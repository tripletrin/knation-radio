FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    curl \
    ca-certificates \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp_linux -o /usr/local/bin/yt-dlp \
  && chown root:root /usr/local/bin/yt-dlp \
  && chmod 0755 /usr/local/bin/yt-dlp \
  && mkdir -p /data /tmp/yt-dlp-cache \
  && chown -R node:node /data /tmp/yt-dlp-cache \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chown=node:node package*.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node . .
RUN mkdir -p /app/data && chown -R node:node /app

ENV NODE_ENV=production
ENV HOME=/home/node

EXPOSE 3000
# El volumen de Railway se monta como root: se corrigen permisos y se baja a "node".
CMD ["sh", "-c", "mkdir -p /data && chown -R node:node /data 2>/dev/null; exec setpriv --reuid=node --regid=node --init-groups node server.js"]
