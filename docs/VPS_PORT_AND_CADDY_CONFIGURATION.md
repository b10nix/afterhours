# VPS Port 8443 & Caddy HTTPS Configuration

## 1. Port Allocation & x-ui Isolation

| Port | Owner | Status in Afterhours VPS Compose |
| :--- | :--- | :--- |
| `80/tcp` | `x-ui` / system | **Untouched — NOT published** |
| `443/tcp` | `x-ui` / system | **Untouched — NOT published** |
| `8080/tcp` | `x-ui` / system | **Untouched — NOT published** |
| `8443/tcp` | Afterhours Caddy (`gateway`) | **Published as `8443:443`** |
| `5432/tcp` | PostgreSQL (`db`) | Internal Docker network only |
| `6379/tcp` | Redis (`redis`) | Internal Docker network only |
| `3000/tcp` | NestJS (`server`) | Internal Docker network only |
| `4416/tcp` | `bgutil-pot` | Internal Docker network only |

Inside the `gateway` container, Caddy listens on container port `443` for `afterhoursfm.app` with `auto_https disable_redirects` so it never attempts to bind port `80`.

---

## 2. ACME DNS-01 Certificate Strategy (Cloudflare)

Because host ports `80` and `443` are occupied by `x-ui`, HTTP-01 and TLS-ALPN-01 challenges cannot be used.

`afterhoursfm.app` uses Cloudflare DNS (`adel.ns.cloudflare.com`, `mark.ns.cloudflare.com`). Therefore:
1. `deploy/Dockerfile.caddy` builds Caddy `2.8.4` with `github.com/caddy-dns/cloudflare` using `xcaddy`.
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

- Cloudflare's standard proxied (orange-cloud) HTTPS ports include `443`, `2053`, `2083`, `2087`, `2096`, and `8443`.
- **Direct 8443 Access (`https://afterhoursfm.app:8443`):**
  - Can work with **DNS-only (grey-cloud)** pointing to the VPS public IPv4. Note: DNS-only exposes the VPS origin IP in public DNS.
  - Can also work with **Cloudflare Proxy (orange-cloud)** on port `8443` **if** Cloudflare SSL/TLS mode is set to **Full (strict)** (because Caddy has a valid Let's Encrypt cert via DNS-01). However, for initial live testing and WebSocket diagnostics, **DNS-only (grey-cloud)** avoids proxy-layer interference and is recommended if you want direct VPS measurements.
- **Alternative if ISP blocks 8443:** Use **Cloudflare Tunnel (`cloudflared`)** pointing to `https://127.0.0.1:8443` (or `http://localhost` on an internal port) to serve on standard `443` without touching `x-ui`.

> [!NOTE]
> Do not change DNS records or Cloudflare proxy settings until you have verified the record in the Cloudflare dashboard.

---

## 4. Connectivity Verification Matrix

Distinguish all five layers before concluding port `8443` works:

1. **Local port available:** `ss -lntp | grep :8443` shows nothing before deploy.
2. **Docker port published:** `docker compose ... ps` shows `0.0.0.0:8443->443/tcp`.
3. **VPS host firewall permits 8443/tcp:** `sudo ufw status` / `iptables -L -n`.
4. **Hosting-provider firewall permits 8443/tcp:** Check VPS provider control panel security group.
5. **ISP permits external inbound 8443/tcp:** Test from an external network (mobile/home PC):
   ```bash
   curl -Iv https://afterhoursfm.app:8443/api/health/live
   ```
