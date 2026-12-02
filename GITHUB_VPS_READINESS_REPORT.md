# GitHub Readiness & VPS Live-Test Deployment Report

**Target Domain:** `afterhoursfm.app`  
**Target Public Application URL:** `https://afterhoursfm.app:8443`  
**Host Port Mapping:** `8443:443` (Caddy container HTTPS `443`)  
**Compose Project Name:** `afterhours-live-test`  
**Protected Ports (x-ui Untouched):** `80`, `443`, `8080`

---

## 1. Summary & Acceptance Status

| Criterion | Status | Notes |
| :--- | :--- | :--- |
| Existing local development preserved | **PASS** | `deploy/docker-compose.yml` and `server/Dockerfile` untouched; `docker compose -f deploy/docker-compose.yml config` exits `0`. |
| Backend build (`nest build`) | **PASS** | Compiled cleanly (`exit 0`). |
| Frontend build (`tsc -b && vite build`) | **PASS** | Built cleanly (`1708 modules`, `exit 0`). |
| Backend unit tests (`jest`) | **PASS** | `70 passed, 70 total` suites; `497 passed, 497 total` tests. |
| Frontend unit tests (`vitest run`) | **PASS** | `25 passed (25)` files; `145 passed (145)` tests. |
| Deployment Compose validation | **PASS** | `docker compose --project-name afterhours-live-test --env-file deploy/.env.vps.example -f deploy/docker-compose.vps.yml config` exits `0`. |
| Docker images build (`server` & `gateway`) | **PASS** | `afterhours-live-test-server:latest` and `afterhours-live-test-gateway:latest` (Caddy `2.10.0` + `github.com/caddy-dns/cloudflare` + Vite SPA) built cleanly. |
| Caddy configuration validation | **PASS** | `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` inside `afterhours-live-test-gateway:latest` returned `Valid configuration` (`exit 0`). |
| Host port `8443` only public port; `80`/`443`/`8080` untouched | **PASS** | Verified in rendered `docker compose config`: only `published: "8443", target: 443` is exposed; `db`, `redis`, `server`, `bgutil-pot` are internal-only. |
| Secret & GitHub readiness audit | **PASS WITH GAPS** | `server/.env.example` sanitized; `.gitignore` and `.dockerignore` hardened. Local `git init` and credential rotation (if `server/.env.example` was previously shared) remain manual. |
| External HTTPS / port `8443` reachability / live browser playback | **NOT VERIFIED** | Requires manual GitHub push, VPS deployment, DNS/firewall check, and live browser testing. |

---

## 2. Files Added & Updated

### Repository & Secret Hygiene
- [`.gitignore`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/.gitignore) — Excludes `.env`, `.env.*` (except `*.example`), `secrets/`, `deploy/secrets/`, cookie files, private keys/certs, DB dumps, `server/data/`, `dist/`, `coverage/`, `*.tsbuildinfo`, and local agent/scratch dirs.
- [`.dockerignore`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/.dockerignore) — Excludes `.git/`, `node_modules/`, `dist/`, `.env*`, `secrets/`, cookie files, certs/keys, dumps, `server/data/`, and `docs/` from Docker build contexts.
- [`server/.dockerignore`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/.dockerignore) — Updated to also exclude `*.tsbuildinfo`, `*.session`, `*.pem`, `*.key`, `*.crt`, `test-data/`, `backups/`, `*.sql`, `*.dump`.
- [`.env.example`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/.env.example) — Added root placeholder template.
- [`server/.env.example`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/.env.example) — Sanitized previously hardcoded Telegram bot token, API ID/hash, vault chat ID, vault string session, and admin ID to placeholders.
- [`deploy/.env.vps.example`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/.env.vps.example) — Complete VPS live-test environment template with placeholders only.

### VPS Deployment & Caddy HTTPS
- [`deploy/docker-compose.vps.yml`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/docker-compose.vps.yml) — Isolated `afterhours-live-test` stack publishing only `8443:443`.
- [`deploy/Caddyfile.vps`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Caddyfile.vps) — `afterhoursfm.app` HTTPS site block using Cloudflare ACME DNS-01 (`{env.CF_API_TOKEN}`), `auto_https disable_redirects`, `/api/*` and `/ws*` reverse proxy to `server:3000`, and `/srv/client/dist` SPA fallback.
- [`deploy/Dockerfile.caddy`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Dockerfile.caddy) — Multi-stage build: Vite SPA (`node:22-alpine`) + `caddy:2.10.0-builder-alpine` with `github.com/caddy-dns/cloudflare` + `caddy:2.10.0-alpine`.
- [`deploy/Dockerfile.server`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Dockerfile.server) — Multi-stage NestJS build + runtime with `ffmpeg`, `postgresql16-client`, `yt-dlp==2026.11.23`, `bgutil-ytdlp-pot-provider==2.0.2`.

### Operational Scripts & CI
- [`deploy/scripts/vps-preflight.sh`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-preflight.sh)
- [`deploy/scripts/vps-deploy.sh`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-deploy.sh)
- [`deploy/scripts/vps-update.sh`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-update.sh)
- [`deploy/scripts/vps-health-check.sh`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-health-check.sh)
- [`deploy/scripts/vps-backup.sh`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-backup.sh)
- [`.github/workflows/ci.yml`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/.github/workflows/ci.yml) — Builds and tests `server` and `client`, validates `deploy/docker-compose.vps.yml`, verifies forbidden ports (`80`, `443`, `8080`) are absent, and builds VPS Docker images.

### Documentation
- [`docs/GITHUB_PUBLICATION_CHECKLIST.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/GITHUB_PUBLICATION_CHECKLIST.md)
- [`docs/VPS_LIVE_TEST_DEPLOYMENT.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_LIVE_TEST_DEPLOYMENT.md)
- [`docs/VPS_PORT_AND_CADDY_CONFIGURATION.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_PORT_AND_CADDY_CONFIGURATION.md)
- [`docs/VPS_ENVIRONMENT_REFERENCE.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_ENVIRONMENT_REFERENCE.md)
- [`docs/VPS_UPDATE_AND_ROLLBACK.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_UPDATE_AND_ROLLBACK.md)
- [`docs/VPS_LIVE_TEST_CHECKLIST.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_LIVE_TEST_CHECKLIST.md)
- [`docs/VPS_LIVE_TEST_GAP_REGISTER.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_LIVE_TEST_GAP_REGISTER.md)

---

## 3. Secret Scan & Application Origin Verification

- **Secret Scan:**
  - `server/.env.example` previously contained real Telegram credentials (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_VAULT_CHAT_ID`, `TELEGRAM_VAULT_STRING_SESSION`, `ADMIN_TELEGRAM_USER_IDS`). Replaced with placeholders. Recommend rotating if `server/.env.example` was ever shared.
  - `deploy/.env`, `server/.env`, `deploy/secrets/*`, `secrets/*`, and `client/.env.development.local` contain local secrets/cookies and are now excluded by `.gitignore` and `.dockerignore`.
- **Origin, CORS, Cookies & Auth:**
  - Frontend [`client/src/api/client.ts`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/api/client.ts) uses same-origin `/api/...` requests.
  - Frontend [`client/src/realtime/room-socket.ts`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/realtime/room-socket.ts) uses `wss://${window.location.host}/ws` over HTTPS (automatically preserving `:8443`).
  - Frontend [`TelegramLoginModal.tsx`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/components/telegram/TelegramLoginModal.tsx) strips `DevLoginPanel` when `import.meta.env.DEV === false`.
  - Backend [`server/src/main.ts`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/main.ts) enforces `CORS_ORIGINS` (set to `https://afterhoursfm.app:8443` in `.env.vps.example`) and `trustProxy: true`.
  - Backend [`auth.controller.ts`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/auth/auth.controller.ts) sets `sat` cookie with `secure: isProduction` and `sameSite: 'none'` in production for Telegram WebApp compatibility.

---

## 4. Exact Manual Steps to Publish & Deploy

1. **Publish to a Private GitHub Repository:** Follow [`docs/GITHUB_PUBLICATION_CHECKLIST.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/GITHUB_PUBLICATION_CHECKLIST.md) (`git init -b main`, verify ignored files, commit, push to private repo).
2. **Verify DNS & Firewall:** Confirm `afterhoursfm.app` A record in Cloudflare (DNS-only recommended for initial 8443 testing, or Proxied + Full Strict) and ensure VPS + cloud firewall allow `8443/tcp` inbound.
3. **Clone & Deploy on VPS:** Follow [`docs/VPS_LIVE_TEST_DEPLOYMENT.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_LIVE_TEST_DEPLOYMENT.md):
   ```bash
   git clone <PRIVATE_REPO_URL>
   cd afterhours-v2
   cp deploy/.env.vps.example .env.vps
   chmod 600 .env.vps
   # Edit .env.vps with real values (CF_API_TOKEN, POSTGRES_PASSWORD, JWT_SECRET, Telegram tokens)
   chmod +x deploy/scripts/*.sh
   ./deploy/scripts/vps-deploy.sh
   ```
4. **Update `@BotFather`:** Set the Main Mini App URL to `https://afterhoursfm.app:8443`.
5. **Run Live & Performance Tests:** Follow [`docs/VPS_LIVE_TEST_CHECKLIST.md`](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_LIVE_TEST_CHECKLIST.md).
