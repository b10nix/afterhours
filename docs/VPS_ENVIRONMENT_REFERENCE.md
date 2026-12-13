# VPS Environment Reference

Template file: `deploy/.env.vps.example` → Copy to `.env.vps` on the VPS (`chmod 600 .env.vps`).

| Variable | Required | Live-Test Value / Guidance |
| :--- | :--- | :--- |
| `COMPOSE_PROJECT_NAME` | Yes | `afterhours-live-test` (isolates containers & volumes) |
| `PUBLIC_HTTPS_PORT` | Yes | `443` (controls the host-side published port; Caddy always listens internally on container port `443`) |
| `DOMAIN` | Yes | `afterhoursfm.app` |
| `PUBLIC_ORIGIN` | Yes | `https://afterhoursfm.app` |
| `CF_API_TOKEN` | Yes | Scoped Cloudflare `Zone:DNS:Edit` token for `afterhoursfm.app` |
| `ACME_EMAIL` | Yes | Email for Let's Encrypt ACME registration |
| `NODE_ENV` | Yes | `production` (disables `/api/auth/dev` bypass and dev login UI) |
| `ENABLE_SWAGGER` | No | `false` (keep disabled in live test / production) |
| `CORS_ORIGINS` | Yes | `https://afterhoursfm.app` (exact origin without default port `443`; never `*`) |
| `COOKIE_DOMAIN` | No | Leave empty so cookies bind to exact host `afterhoursfm.app` |
| `COOKIE_SECURE` | Yes | `true` (required for `SameSite=None` in Telegram WebApp iframes) |
| `POSTGRES_DB` | Yes | `afterhours_v2_live_test` |
| `POSTGRES_USER` | Yes | `afterhours` |
| `POSTGRES_PASSWORD` | Yes | Strong random secret |
| `JWT_SECRET` | Yes | 64-char hex secret (`openssl rand -hex 32`) |
| `TELEGRAM_BOT_TOKEN` | Yes | Bot token from `@BotFather` |
| `TELEGRAM_BOT_USERNAME` | Yes | Bare username without `@` |
| `ADMIN_TELEGRAM_USER_IDS` | Yes | Comma-separated numeric Telegram user IDs |
| `VITE_TELEGRAM_BOT_NAME` | No | Public build-time bot username (no secrets!) |
| `TELEGRAM_API_ID` | Optional | Numeric Telegram API ID for Vault MTProto |
| `TELEGRAM_API_HASH` | Optional | Telegram API Hash for Vault MTProto |
| `TELEGRAM_VAULT_CHAT_ID` | Optional | Numeric channel ID (e.g. `-100...`) |
| `TELEGRAM_VAULT_STRING_SESSION` | Optional | Dedicated V2 user MTProto string session |
| `REDIS_ENABLED` | Yes | `true` |
| `REDIS_URL` | Yes | `redis://redis:6379` |
| `YTDLP_PO_TOKEN_ENABLED` | Yes | `true` |
| `YTDLP_POT_PROVIDER_URL` | Yes | `http://bgutil-pot:4416` |
| `R2_*` | Optional | Leave blank for local-disk testing, or configure R2; **never delete/modify Vault bucket** |
