# ==========================================
# Production Dockerfile for Afterhours V2
# ==========================================

FROM node:22-alpine3.25

WORKDIR /app

ENV NODE_ENV=production

# Install ffmpeg, postgresql17-client (pg_dump/pg_dumpall/pg_restore/psql/pg_isready), python3, py3-pip, and py3-virtualenv
RUN apk add --no-cache ffmpeg postgresql17-client python3 py3-pip py3-virtualenv && \
    for cmd in pg_dump pg_dumpall pg_restore psql pg_isready; do \
      command -v "$cmd" >/dev/null 2>&1 || { echo "Missing PostgreSQL client binary: $cmd" >&2; exit 1; }; \
      ver="$("$cmd" --version)"; \
      echo "Verified: $ver"; \
      case "$ver" in *" 17."*|*" 17") ;; *) echo "Expected PostgreSQL 17 client for $cmd, got: $ver" >&2; exit 1 ;; esac; \
    done

# Install pinned yt-dlp and bgutil-ytdlp-pot-provider in isolated virtualenv
RUN python3 -m venv /opt/ytdlp-env && \
    /opt/ytdlp-env/bin/pip install --no-cache-dir --retries 5 --timeout 60 yt-dlp==2026.11.23 bgutil-ytdlp-pot-provider==2.0.2 yt-dlp-ejs==0.8.0 && \
    chmod -R 755 /opt/ytdlp-env

ENV PATH="/opt/ytdlp-env/bin:$PATH"

# Configure npm network resilience & socket throttling for Docker NAT
RUN npm config set fetch-retries 5 && \
    npm config set fetch-retry-mintimeout 20000 && \
    npm config set fetch-retry-maxtimeout 120000 && \
    npm config set fetch-timeout 300000 && \
    npm config set maxsockets 3

# Copy dependency definitions
COPY package*.json ./

# Install only production dependencies
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit

# Copy compiled application dist
COPY dist/ ./dist/

# Create storage directories
RUN mkdir -p /app/data/hot-cache /app/data/flac /app/data/temp && \
    chown -R node:node /app/data

# Use unprivileged node user
USER node

EXPOSE 3000

# Start NestJS Fastify server
CMD ["node", "dist/main.js"]
