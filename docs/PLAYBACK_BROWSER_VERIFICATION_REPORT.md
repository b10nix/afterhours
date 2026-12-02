# Playback & Browser Verification Report (M8.0 + M6.9D/E Stabilization)

**Date:** 2026-11-30  
**Target Stack:** Running Docker Compose stack (`afterhours-server` -> `localhost:3000`, Caddy `afterhours-gateway` -> `http://localhost:8080`, `afterhours-db`, `afterhours-redis`, `afterhours-pot`)

---

## 1. Environment & Authentication Notes

1. **Unauthenticated Production Bundle Check (`http://localhost:8080`)**:
   - Loaded `http://localhost:8080/` (`HTTP 200`), rendered `Guest Listener`, `GET /api/auth/me` returned `HTTP 401 Unauthorized`, and clicking playback opened the Telegram Mini App Sign In modal (`Connect to Afterhours`). Because production `vite build` sets `import.meta.env.DEV = false`, no Dev Login UI button is exposed on `:8080` and real Telegram user login is not automated in the sandboxed browser (`webview_browser` also disallows `page.evaluate`).
2. **Authenticated Live Browser Verification Setup (`VITE_ENABLE_DEV_LOGIN=true` on `:5173`)**:
   - Started Vite dev server proxying `/api` and `/ws` directly to `http://localhost:8080` (`afterhours-gateway` + `afterhours-server` with `NODE_ENV=development`), enabling the built-in Settings **Developer Personas** switcher (`AliceHost` / `BobDJ`).
   - For Two-Participant Private Jam isolation, Host used origin `http://localhost:5173` (`AliceHost`) and Guest used origin `http://127.0.0.1:5173` (`BobDJ`) so browser cookies and `localStorage` remained isolated across sessions while both connected to the same live `afterhours-server`.
   - *Sandbox note*: `webview_browser` does not support `page.evaluate`, so DOM inspection confirmed `page.locator('audio').count() === 1` (`src=""`, consistent with WebSocket + MSE audio feeding), while playback state, progression, pause freeze, and seek jumps were verified via live player controls, visible `MM:SS` timers, range slider `aria-valuenow`/`inputValue()`, `200 OK` HTTP APIs, and `200 OK` WS ticket creation (`/api/auth/ws-ticket`).

---

## 2. Personal Playback Verification (Hot Cache Hit — `youtube:dX3k_QDnzHE`)

- **Authenticated As**: `AliceHost` (`POST /api/auth/dev` -> `200 OK`)
- **Track**: `M83 'Midnight City' Official video` (`02134301-a614-4fb1-969e-e6486d985a86`, `4:04`, Hot Cache `local_disk`)
- **Start & Timer Progression**: `POST /api/me/playback/play` -> `200 OK`; `POST /api/auth/ws-ticket` -> `200 OK`. MiniPlayer showed `Playing` advancing `00:55 -> 00:59` over ~3.65s; FullPlayer displayed `01:03 / 04:04` with active synced lyrics.
- **Pause & Freeze Check**: Clicked `Pause` (`POST /api/me/playback/pause` -> `200 OK`); timer stayed frozen at `01:17 / 04:04` (`77.024972` -> `77.024972`) over ~2.25s.
- **Resume**: Clicked `Play` (`POST /api/me/playback/resume` -> `200 OK`); timer resumed advancing `01:19 -> 01:21` (`79.6` -> `81.890667`) over ~2.25s.
- **Seek Forward & Backward**: `POST /api/me/playback/seek` -> `200 OK` jumped cleanly `01:34 -> 02:39`, then backward `02:39 -> 00:30` and continued advancing (`00:30 -> 00:32`).
- **Database Confirmation**: `hot_cache_entries` hit count for `youtube:dX3k_QDnzHE` incremented to `7`.
- **Console Errors**: `0` console errors observed.
- **Status**: **PASS**

---

## 3. Telegram Vault Playback Verification (`Love Me Not` — Ravyn Lenae)

- **Track**: `Love Me Not` (`88440ccb-7eee-4588-a35c-484877fe16e8`, `3:33` / `213499ms`, `provider: "telegram_vault"`, `storageBackend: "local_disk"`, `storageKey: "/app/data/vault/25f3286a-a0c5-40d8-ad61-f7367319bc0d_standard.m4a"`).
- **Start & Timer Progression**: `POST /api/me/playback/play` -> `200 OK`; MiniPlayer advanced `00:28 -> 00:31` (`03:33`), FullPlayer synced lyrics loaded (`GET /api/tracks/88440ccb-.../lyrics` -> `200 OK`).
- **Pause / Resume**: `POST /api/me/playback/pause` -> `200 OK` froze timer at `00:44 / 03:33` over 2.5s; `POST /api/me/playback/resume` -> `200 OK` resumed `00:45 -> 00:48`.
- **Seek Forward & Backward**: `00:57 -> 01:37` forward, `01:37 -> 00:32` backward, then advancing `00:32 -> 00:35` (`200 OK`). *(When the track auto-completed after an idle gap and smart-queued `Love Me Not (feat. Rex Orange County)`, rapid concurrent seeks yielded expected HTTP 400 `"Seek superseded by a newer track selection"` protection).*
- **Hot Cache Isolation Verified**: `hot_cache_entries` contained **0** `telegram_vault` rows after Vault playback.
- **Console Errors**: `0` console errors observed.
- **Status**: **PASS**

---

## 4. Two-Participant Private Jam Verification (`AliceHost` + `BobDJ`)

- **Host Context (`http://localhost:5173`, `AliceHost`)** & **Guest Context (`http://127.0.0.1:5173`, `BobDJ`)**
- **Room**: `Stabilization Audit Jam` (`id: 526d6802-5f48-4468-8a87-0294a3552a3b`, invite code `HWVAGFR73SWT7WF`)
- **Join & Sync**: Guest joined with invite code; both Host and Guest showed `2` participants (`Dev ALICEHOST` Host, `Dev BOBDJ` Guest), `Private` and `Synced` badges.
- **Host Synchronized Play**: Host played `M83 'Midnight City'` (`POST /api/rooms/526d6802-.../playback/play` -> `200 OK`), timer advanced (`00:42 -> 00:45`, later `03:32 / 04:04`). Simultaneously, Guest showed `PLAYING` and advanced identically (`03:32 -> 03:44` over ~12.0s real time).
- **Host Seek + Pause Sync**: Host sought (~`01:20`) and paused at `01:23 / 04:04` (`200 OK`). Guest displayed `Paused` frozen at `01:23 / 04:04` across two samples ~13.8s apart (`16:22:09Z` -> `16:22:22Z`).
- **Collaborative Guest Resume**: Guest clicked `Play` (`POST /api/rooms/526d6802-.../playback/resume` -> `200 OK`); Guest advanced `01:25 -> 01:38 / 04:04`, and Host automatically transitioned back to `Playing`, advancing `02:23 -> 02:25 / 04:04`.
- **Host Close & Cleanup**: Host clicked `End Jam` -> `Confirm End Jam` (`DELETE /api/rooms/526d6802-...` -> `200 OK`), resetting Host to `/jam`. Guest automatically exited back to `/jam` with neutral header pill. DB confirmed `rooms.status = 'closed'`. `0` console errors on both Host and Guest.
- **Status**: **PASS**

---

## 5. Deezer Live Provider Check & Preview Safety Verification

- **Live Container Queries (`afterhours-server`)**:
  - `GET https://api.deezer.com/infos` -> `{ country: 'IN', open: false }`
  - `GET https://api.deezer.com/search/track?q=daft+punk&limit=3` -> `data.length = 0`
  - `GET https://api.deezer.com/track/3135556` -> `{ id: 3135556, title: 'Harder, Better, Faster, Stronger', duration: 226, hasPreview: false }`
  - **Live Status**: **BLOCKED BY PROVIDER AVAILABILITY** (regional catalog restriction `open: false` in container network).
- **Code & Unit-Test Safety Verification**: **PASS** — Verified in [hot-cache-fast-playback.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/storage/hot-cache-fast-playback.spec.ts) and [rooms-playback.service.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms-playback.service.spec.ts) that `isPreviewOnly: true` / 30s previews cannot start full-track playback, cannot populate or overwrite full-track Hot Cache entries, are skipped by `findReadyCanonicalEntry`, and are excluded from `scheduleQueuePrewarm`.

---

## 6. Evidence Screenshots (Host Browser Artifacts)

- Personal & Vault Playback (`106c662f-e15d-44b7-9f29-7edf3e38dad9`): [final_step_77.png](file:///C:/Users/ASUS/.gemini/antigravity/brain/f72a2de1-4f0d-4a7d-b72f-b0e72da7737b/browser_evidence/106c662f-e15d-44b7-9f29-7edf3e38dad9/final_step_77.png)
- Private Jam Host (`c027f59e-ca83-431c-8ce0-a59ca3d8db89`): [final_step_77.png](file:///C:/Users/ASUS/.gemini/antigravity/brain/f72a2de1-4f0d-4a7d-b72f-b0e72da7737b/browser_evidence/c027f59e-ca83-431c-8ce0-a59ca3d8db89/final_step_77.png)
- Private Jam Guest (`6209efb6-cdcf-4852-ab1d-184d32f867e3`): [final_step_38.png](file:///C:/Users/ASUS/.gemini/antigravity/brain/f72a2de1-4f0d-4a7d-b72f-b0e72da7737b/browser_evidence/6209efb6-cdcf-4852-ab1d-184d32f867e3/final_step_38.png)
