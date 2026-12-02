# Afterhours V2 — Deployment & Infrastructure Guide

This directory contains the production-ready containerization and orchestration configuration for Afterhours V2.

---

## Architecture Overview

```
                      Internet / Telegram Clients
                                   │
                                   ▼
             ┌───────────────────────────────────────────┐
             │       Caddy 2 Gateway (Port 8080/80)      │
             │   Reverse Proxy + TLS + WebSocket Support │
             └─────────────────────┬─────────────────────┘
                                   │
                     ┌─────────────┴─────────────┐
                     │                           │
          /api/* and /ws (Proxy)       Static Client SPA
                     │                 (Vite React Dist)
                     ▼
       ┌───────────────────────────┐
       │ Afterhours V2 Server      │
       │ NestJS 11 + Fastify 5     │
       │ Port 3000                 │
       └─────────────┬─────────────┘
                     │
                     ▼
       ┌───────────────────────────┐
       │ PostgreSQL 16 Alpine      │
       │ Port 5432                 │
       └───────────────────────────┘
```

### Services

| Service | Image | Description | Ports |
| :--- | :--- | :--- | :--- |
| `gateway` | `caddy:2-alpine` | Reverse proxy routing `/api/*` and `/ws*` to server, serving static frontend SPA from `/srv/client/dist` | `8080:80` |
| `server` | Custom (`Dockerfile`) | NestJS 11 + Fastify backend application | Internal `3000` |
| `db` | `postgres:16-alpine` | Primary transactional relational database | `5432:5432` |

---

## Quickstart

### 1. Environment Configuration

Copy the example environment file:

```bash
cp deploy/.env.example deploy/.env
```

Review and adjust variables in `deploy/.env` as needed:
- `POSTGRES_PASSWORD`: Use a strong secret in production.
- `NODE_ENV`: Set to `production` for production deployments.

### 2. Launch the Stack

Start all services in detached mode:

```bash
docker compose -f deploy/docker-compose.yml up -d
```

### 3. Verify Health

Check container status:

```bash
docker compose -f deploy/docker-compose.yml ps
```

Verify backend health endpoints via Gateway:

```bash
# Liveness probe (process up)
curl -i http://localhost:8080/api/health/live

# Readiness probe (process up & database connected)
curl -i http://localhost:8080/api/health/ready

# Full system health check
curl -i http://localhost:8080/api/health
```

Expected health response (`200 OK`):
```json
{
  "status": "ok",
  "data": {
    "status": "ok",
    "timestamp": "2026-11-21T12:00:00.000Z",
    "uptime": 12.34,
    "version": "2.0.0",
    "services": {
      "database": {
        "status": "up",
        "latencyMs": 3
      }
    }
  }
}
```

### 4. Interactive API Documentation

When `ENABLE_SWAGGER=true`, Swagger OpenAPI documentation is available at:

```
http://localhost:8080/api/docs
```

---

## Volume Persistence & Storage

Two named Docker volumes persist data across container restarts:

- `afterhours-pgdata`: Houses PostgreSQL 16 cluster data (`/var/lib/postgresql/data`).
- `afterhours-data`: Houses application audio files and cache directories (`/app/data`):
  - `/app/data/hot-cache`: Transcoded Opus / WebM fragments.
  - `/app/data/flac`: Master lossless FLAC archive.
  - `/app/data/temp`: Temporary worker scratch space.

---

## Database Migrations

TypeORM is strictly configured with `synchronize: false` across all environments. Schema migrations must be applied explicitly:

```bash
# Run pending migrations inside the server container
docker compose -f deploy/docker-compose.yml exec server npm run migration:run

# Revert the latest migration
docker compose -f deploy/docker-compose.yml exec server npm run migration:revert
```

---

## Security Guidelines

1. **Database Secrets:** Never use default passwords (`afterhours_secret_dev`) in staging or production.
2. **Reverse Proxy TLS:** In production, replace `Caddyfile.example` with a production `Caddyfile` specifying your fully qualified domain name (FQDN) for automated Let's Encrypt certificates.
3. **Log Sanitization:** Sensitive values (bot tokens, database URLs, JWT tokens, cookie headers) are automatically redacted by the application logger.

---

## YouTube Burner Cookies (Fallback Only)

Afterhours V2 uses **PO Token via `bgutil-pot`** as its primary YouTube extraction mechanism. User-supplied Netscape-format cookies are supported strictly as a **single controlled fallback** when YouTube returns an authentication, consent, or player challenge.

- **Host-side cookie placement:** Place your Netscape-format cookie file at `deploy/secrets/youtube-cookies.txt` (or the directory configured via `YOUTUBE_COOKIES_HOST_DIR`, default `./secrets`).
- **Docker mount:** `deploy/docker-compose.yml` mounts `${YOUTUBE_COOKIES_HOST_DIR:-./secrets}:/run/secrets:ro` read-only into `afterhours-server` (the container that runs `yt-dlp`).
- **Container path:** `YOUTUBE_COOKIES_FILE=/run/secrets/youtube-cookies.txt`
- **Replacing expired cookies:** Overwrite `deploy/secrets/youtube-cookies.txt` on the host and restart the server container safely without touching volumes:
  ```bash
  docker compose -f deploy/docker-compose.yml restart server
  ```
- **Missing cookies:** If `youtube-cookies.txt` does not exist, the server starts normally and uses PO Token extraction.

---

## Telegram Jam Invite Deep Links (Main Mini App)

Jam invite links use Telegram Main Mini App deep links (`https://t.me/<TELEGRAM_BOT_USERNAME>?startapp=jam_<INVITE_CODE>`).

1. Set `TELEGRAM_BOT_USERNAME` in `deploy/.env` (bare username without `@`, `https://t.me/`, paths, or query strings).
2. **External BotFather prerequisite:** Open `@BotFather`, select your Afterhours bot, and configure the **Main Mini App** URL to point to your deployed Afterhours Mini App URL. Without this BotFather setup, Telegram will not launch the Mini App when opening `https://t.me/<TELEGRAM_BOT_USERNAME>?startapp=...`.
