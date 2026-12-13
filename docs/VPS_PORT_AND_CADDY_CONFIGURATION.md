# VPS Port 443 & Caddy HTTPS Configuration

## 1. Port Allocation & Host-Port Semantics

| Port | Owner | Status in Afterhours VPS Compose |
| :--- | :--- | :--- |
| `80/tcp` | System / unused by Afterhours | **Untouched — NOT published** |
| `443/tcp` | Afterhours Caddy (`gateway`) | **Published as `${PUBLIC_HTTPS_PORT:-443}:443`** |
| `8080/tcp` | System / unused by Afterhours | **Untouched — NOT published** |
| `5432/tcp` | PostgreSQL (`db`) | Internal Docker network only |
| `6379/tcp` | Redis (`redis`) | Internal Docker network only |
| `3000/tcp` | NestJS (`server`) | Internal Docker network only |
| `4416/tcp` | `bgutil-pot` | Internal Docker network only |

`PUBLIC_HTTPS_PORT` controls only the **host-side published port** (default `443`). Inside the `gateway` container, Caddy always listens on container port `443` for `{$DOMAIN:afterhoursfm.app}` with `auto_https disable_redirects` so it never binds port `80`. (Historical note: the earlier multi-tenant test VPS published `8443:443` to avoid colliding with `x-ui` on `443`.)

---

## 2. ACME DNS-01 Certificate Strategy (Cloudflare)

Using DNS-01 avoids relying on HTTP-01 port `80` challenges even with `auto_https disable_redirects`:

`afterhoursfm.app` uses Cloudflare DNS (`adel.ns.cloudflare.com`, `mark.ns.cloudflare.com`). Therefore:
1. `deploy/Dockerfile.caddy` builds Caddy `2.10.0` with `github.com/caddy-dns/cloudflare` using `xcaddy`.
2. `deploy/Caddyfile.vps` configures:
   ```caddyfile
   tls {
       dns cloudflare {env.CF_API_TOKEN}
   }
   ```
3. `CF_API_TOKEN` is passed at runtime via `.env.vps` (never baked into the image or `Caddyfile.vps`).
4. Scope the Cloudflare API token strictly to:
   - **Permissions:** `Zone` → `DNS` → `Edit`
   - **Zone Resources:** `Include` → `Specific zone` → `afterhoursfm.app`
5. Certificates are persisted in named volumes `caddy-data` and `caddy-config` (scoped under `afterhours-live-test_caddy-data` / `afterhours-live-test_caddy-config`).

---

## 3. Cloudflare Proxy Compatibility (Important)

- **Standard HTTPS Access (`https://afterhoursfm.app`):**
  - Works with **DNS-only (grey-cloud)** pointing directly to the VPS public IPv4 on port `443`.
  - Also works with **Cloudflare Proxy (orange-cloud)** on standard port `443` when Cloudflare SSL/TLS mode is set to **Full (strict)** (since Caddy holds a valid Let's Encrypt certificate via DNS-01).

> [!NOTE]
> Do not change DNS records or Cloudflare proxy settings until you have verified the record in the Cloudflare dashboard.

---

## 4. Connectivity Verification Matrix

Distinguish all five layers before concluding standard HTTPS (`443`) works:

1. **Local port available:** `ss -lntp | grep :443` shows nothing before initial deploy (or `docker-proxy` for `afterhours-live-test-gateway-1` on redeploy).
2. **Docker port published:** `docker compose ... ps` shows `0.0.0.0:443->443/tcp`.
3. **VPS host firewall permits `443/tcp`:** `sudo ufw status` / `iptables -L -n`.
4. **Hosting-provider firewall permits `443/tcp`:** Check VPS provider control panel security group.
5. **External reachability on `443/tcp`:** Test from an external network (mobile/home PC):
   ```bash
   curl -Iv https://afterhoursfm.app/api/health/live
   ```
