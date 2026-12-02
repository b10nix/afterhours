# VPS Live-Test & Performance Measurement Checklist

Target URL: `https://afterhoursfm.app:8443`

## 1. Pre-Test Infrastructure Checks

- [ ] `x-ui` still running and unaffected on ports `80`, `443`, `8080`
- [ ] `./deploy/scripts/vps-health-check.sh` passes all checks
- [ ] External `curl -I https://afterhoursfm.app:8443/api/health/live` returns `200 OK` with valid TLS cert
- [ ] Browser opens `https://afterhoursfm.app:8443` with no mixed-content or CORS errors
- [ ] Telegram Mini App opens `https://afterhoursfm.app:8443` and authenticates via `initData` (no dev bypass)

---

## 2. M8.2 Artist & Album Live Verification

- [ ] Search for an artist (record latency)
- [ ] Open Artist Profile; verify artwork, bio/metadata, top tracks, and albums
- [ ] Open Album Details; verify tracklist, artwork, pagination, and navigation

---

## 3. M8.2.1 Full-Track Resolution Live Verification

- [ ] Select a previously preview-only track (Deezer catalog)
- [ ] Verify canonical resolution & provider matching
- [ ] Start playback and verify audio continues **past 30 seconds** (genuine full track, not preview)
- [ ] Test SoundCloud resolution & playback
- [ ] Test YouTube resolution & playback (via `bgutil-pot`)
- [ ] Test **Play All**, **Shuffle**, and **unavailable-track** graceful handling

---

## 4. Existing Playback Regression

- [ ] Personal Playback (start, pause/resume, seek, track switch)
- [ ] Private Jam (create room, invite link, host + listener sync, seek, track switch)
- [ ] Lyrics display & sync
- [ ] EQ presets & adjustments
- [ ] Vault & Hot Cache / R2 playback (verify existing pipeline `Local SSD / R2 → FFmpeg → fMP4 → WebSocket → MSE`)
- [ ] WebSocket disconnect/reconnect recovery

---

## 5. Performance Measurement Procedure & Baseline Table

Capture measurements using Browser DevTools (Network + Console) and VPS `docker stats` / logs. Do **not** run high-volume stress tests during initial live testing.

| Metric | Layer | Measured Value | Notes |
| :--- | :--- | :--- | :--- |
| Initial page load (DOMContentLoaded / Load) | Browser | _TBD_ ms | |
| API `/api/health/ready` latency | Browser → VPS | _TBD_ ms | |
| Artist search latency | Browser / Server | _TBD_ ms | |
| Album detail latency | Browser / Server | _TBD_ ms | |
| Full-track resolution latency | Provider extraction | _TBD_ ms | Separate from FFmpeg |
| Time to First Audio (TTFA) | Browser + VPS | _TBD_ ms | Click play → first audio frame |
| FFmpeg startup time | VPS internal | _TBD_ ms | From server logs |
| Seek response time | Browser + VPS | _TBD_ ms | |
| WebSocket reconnect time | Browser | _TBD_ ms | |
| Audio continuity (glitches/stalls) | Browser | _TBD_ | |
| VPS CPU & RAM (`docker stats --no-stream`) | VPS | _TBD_ | |
| Disk usage (`df -h`) | VPS | _TBD_ | |
| Network throughput (down/up) | VPS | _TBD_ | |
