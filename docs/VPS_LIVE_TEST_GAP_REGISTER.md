# VPS Live-Test Gap Register

| ID | Area | Description | Status / Mitigation |
| :--- | :--- | :--- | :--- |
| GAP-01 | GitHub Repository | `afterhours-v2` is not yet initialized as a Git repo locally. | User must run `git init -b main` and push to a **private** GitHub repo per `docs/GITHUB_PUBLICATION_CHECKLIST.md`. |
| GAP-02 | Exposed Secrets in History/Local | `server/.env.example` previously contained real Telegram credentials. | Sanitized to placeholders in working tree; user should rotate credentials if `server/.env.example` was ever shared. |
| GAP-03 | External Port 8443 Reachability | Local `docker compose config` and Windows Docker build cannot verify VPS ISP/cloud firewall for `8443/tcp`. | Must be verified from an external network on the actual VPS before live browser testing. |
| GAP-04 | Cloudflare DNS & Proxy Mode | `afterhoursfm.app` uses Cloudflare NS (`adel.ns.cloudflare.com`, `mark.ns.cloudflare.com`), but DNS A record / proxy state was not modified. | User must verify A record and DNS-only (or Full Strict) mode manually in Cloudflare. |
| GAP-05 | Live Browser & Playback Verification | M8.2, M8.2.1, Personal Playback, Private Jam, and performance baselines require live VPS deployment. | Tracked in `docs/VPS_LIVE_TEST_CHECKLIST.md`; status is `NOT VERIFIED` until executed on VPS. |
| GAP-06 | BotFather Domain Configuration | Telegram Mini App URL in `@BotFather` must point to `https://afterhoursfm.app:8443`. | Manual step required in `@BotFather` before TMA testing. |
