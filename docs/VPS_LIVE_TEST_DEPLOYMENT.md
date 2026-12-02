# VPS Live-Test Deployment Guide

- **Target Domain:** `afterhoursfm.app`
- **Public Application URL:** `https://afterhoursfm.app:8443`
- **Host Port:** `8443/tcp` → Container HTTPS `443/tcp`
- **Compose Project Name:** `afterhours-live-test`
- **Protected Ports (Untouched x-ui):** `80`, `443`, `8080`

> [!WARNING]
> Do **NOT** run `docker compose down -v`, `docker volume prune`, `docker system prune`, or modify/restart `x-ui`.

---

## 1. Prerequisites on the VPS

1. Docker Engine + Docker Compose v2 (`docker compose version`).
2. `git`, `ss`, `openssl`, `curl`.
3. Cloudflare DNS configured for `afterhoursfm.app` (see [VPS_PORT_AND_CADDY_CONFIGURATION.md](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_PORT_AND_CADDY_CONFIGURATION.md)).
4. Scoped Cloudflare API Token (`Zone:DNS:Edit` for `afterhoursfm.app` only).

---

## 2. Check Host Ports & Firewall Before Cloning

```bash
# Verify port 8443 is free (and observe x-ui on 80/443/8080 untouched)
ss -lntp | grep -E ":(80|443|8080|8443)\b" || true

# Check current firewall status (read-only)
sudo ufw status || sudo firewall-cmd --list-ports || true
```

If a host firewall (`ufw`) is active and `8443/tcp` is not allowed yet, allow **only** `8443/tcp`:

```bash
sudo ufw allow 8443/tcp comment "Afterhours V2 live test HTTPS"
```

Also ensure your VPS hosting provider's cloud firewall / security group permits inbound `8443/tcp`, and verify external ISP reachability from another network (see [VPS_PORT_AND_CADDY_CONFIGURATION.md](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_PORT_AND_CADDY_CONFIGURATION.md)).

---

## 3. Clone Repository & Configure Environment

```bash
git clone git@github-afterhours:<YOUR_ORG_OR_USER>/afterhours-v2.git
cd afterhours-v2

# Create .env.vps outside Git
cp deploy/.env.vps.example .env.vps
chmod 600 .env.vps

# Generate a strong JWT secret and Postgres password
openssl rand -hex 32
```

Edit `.env.vps` and fill in real values (see [VPS_ENVIRONMENT_REFERENCE.md](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_ENVIRONMENT_REFERENCE.md)).

If using YouTube/SoundCloud fallback cookies, place them in `deploy/secrets/` (never in Git):

```bash
chmod 700 deploy/secrets
chmod 600 deploy/secrets/*.txt 2>/dev/null || true
```

---

## 4. Preflight, Build, Start & Migrate

Make scripts executable and run the deployment script:

```bash
chmod +x deploy/scripts/*.sh
./deploy/scripts/vps-deploy.sh
```

Or run the exact steps manually:

```bash
# 1. Preflight (checks port 8443, .env.vps, and forbids ports 80/443/8080)
./deploy/scripts/vps-preflight.sh

# 2. Validate rendered Compose config
docker compose \
  --project-name afterhours-live-test \
  --env-file .env.vps \
  -f deploy/docker-compose.vps.yml \
  config >/dev/null

# 3. Build and start isolated stack
docker compose \
  --project-name afterhours-live-test \
  --env-file .env.vps \
  -f deploy/docker-compose.vps.yml \
  up -d --build

# 4. Apply pending TypeORM migrations safely
docker compose \
  --project-name afterhours-live-test \
  --env-file .env.vps \
  -f deploy/docker-compose.vps.yml \
  exec -T server npx typeorm migration:run -d dist/database/data-source.js

# 5. Health & TLS certificate verification
./deploy/scripts/vps-health-check.sh
```

---

## 5. BotFather Configuration

In `@BotFather`:
1. Set your bot's **Web App / Main Mini App URL** to `https://afterhoursfm.app:8443`.
2. Set the **Menu Button URL** (if used) to `https://afterhoursfm.app:8443`.
3. Ensure `TELEGRAM_BOT_TOKEN` and `TELEGRAM_BOT_USERNAME` in `.env.vps` match that bot.

---

## 6. External Reachability & Live Verification

From an external machine (not the VPS):

```bash
curl -I https://afterhoursfm.app:8443/api/health/live
```

Then open `https://afterhoursfm.app:8443` in a desktop/mobile browser and Telegram Mini App and execute [VPS_LIVE_TEST_CHECKLIST.md](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_LIVE_TEST_CHECKLIST.md).
