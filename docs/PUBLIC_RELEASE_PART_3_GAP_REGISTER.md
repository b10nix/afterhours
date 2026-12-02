# Afterhours V2 — Public Release Part 3: Gap Register

**Date:** 2026-12-01  
**Environment:** Local Development (`C:\Users\ASUS\Documents\Afterhours\afterhours-v2`)

| ID | Component | Finding | Priority | Status | Notes / Production Gate |
|---|---|---|---|---|---|
| **M7-01** | PostgreSQL Backups | `pg_dump -Fc`, R2 upload, SHA-256 & `pg_restore --list`, isolated restore drill | **P1** | **IMPLEMENTED & VERIFIED (Local)** | Production scheduled cron & dedicated R2 backup bucket optional in Prod Deploy |
| **M7-02** | Docker Logging & Health | Added `local` log rotation (`10m` x `3`) & `gateway` healthcheck | **P2** | **IMPLEMENTED & VERIFIED (Local)** | Prod `.env` hardening (`NODE_ENV`, `JWT_SECRET`, `COOKIE_SECURE`, DB port binding) remains Prod Deploy Gate |
| **M7-03** | API Rate Limiting | Global Redis-backed `RateLimitGuard` with in-memory fallback & fail-open | **P1** | **IMPLEMENTED & VERIFIED** | Tunable via `/api/admin/ops/rate-limits` |
| **M7-04** | Monitoring & Telegram Alerts | Unified monitoring endpoint + opt-in deduplicated Telegram alerts | **P2** | **IMPLEMENTED & VERIFIED** | Alerts disabled by default in local dev; requires `TELEGRAM_ALERT_CHAT_ID` & opt-in in Prod |
| **GAP-02** | Production Deploy Config | Prod `.env`, DB `5432` localhost/internal binding, Caddy TLS | **Prod Gate** | **DEFERRED TO VPS DEPLOY** | Out of scope for local Part 3 |
| **GAP-08** | Staging Browser Sign-Off | Telegram Mini App `initData` authenticated browser flow on `:8080` | **P2** | **OPEN (Staging Gate)** | Verify in Part 4 / Staging |
| **GAP-12** | Production Ops Deferred | VPS host alerts, prod DB connection, prod backup cron, prod retention activation, prod recovery drill | **Prod Gate** | **DEFERRED TO PROD** | Explicitly deferred per Section 7 |
