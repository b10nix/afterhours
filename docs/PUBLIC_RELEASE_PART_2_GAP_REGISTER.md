# Afterhours V2 — Public Release Part 2: Updated Gap Register

**Date:** 2026-12-01  
**Environment Context:** Local Development (`C:\Users\ASUS\Documents\Afterhours\afterhours-v2`)

| ID | Component | Finding | Priority | Status | Evidence | Recommended Action | Blocks Part 3 / Release |
|---|---|---|---|---|---|---|---|
| **GAP-04** | Storage / Hot Cache | Active migration (`Copying`/`Verifying`) protection & atomic eviction claim | **P2** | **RESOLVED** | `active-stream.registry.ts`, `hot-cache.service.ts`, `storage-migration.service.ts`; `63/63` server suites passed | None | No |
| **GAP-05** | Server Tests | Timing-sensitive `80ms` sleep in `storage-migration.service.spec.ts` | **P2** | **RESOLVED** | Replaced with deterministic poll; `6/6` passed | None | No |
| **GAP-07** | Admin Audit | `arl`/`deezerArl`/`deezer_arl` & recursive array element redaction | **P2** | **RESOLVED** | `admin-audit.service.ts` + `admin-audit.service.spec.ts` | None | No |
| **GAP-01** | Docker / Redis | Local Redis has no named volume; stores only ephemeral `300s`–`900s` TTL caches (0 sessions/locks/queues) | **P3** *(reclassified)* | **REVIEWED / DEFERRED** | `server/src` Redis usage audit | Optional `afterhours-redisdata` named volume in future prod compose | No |
| **GAP-02** | Production Deploy Config | DB port `5432` binding, prod `.env` overrides (`NODE_ENV`, `JWT_SECRET`, `COOKIE_SECURE`, `ENABLE_SWAGGER`), log rotation | **Prod Gate** | **DEFERRED TO DEPLOY** | `deploy/docker-compose.yml` (local dev intentionally preserved) | Apply in dedicated production deployment milestone | Yes for **VPS Production Deploy** only |
| **GAP-03** | Catalog / Smart Queue | `4` unplayed Smart Queue rows (`canonical_track_id IS NULL`): `Dive` x2 (duration delta / cover), `Thinkin Bout You` (10m alt), `Melting` (`27ms` match) | **P2** | **REVIEWED / SAFE** | `tracks` & `canonical_tracks` SQL audit | Keep lazy linking on playback; optionally wire `CanonicalCatalogService` into `SmartQueueService` later | No |
| **GAP-06** | Storage Inventory | `2` failed `hot_cache_entries` (`0 B`), `4` `vault/artwork/*` files (actively referenced by `tracks.cover_url`), `6` legacy/test local files | **P2** | **REVIEWED / PRESERVED** | `tracks.cover_url` SQL & Storage Inventory API | Update `StorageInventoryService` to recognize `tracks.cover_url` artwork; keep files untouched until approved Admin purge | No |
| **GAP-08** | Staging / Browser | Production Telegram Mini App `initData` UI on `:8080` not yet clicked interactively | **P2** | **OPEN** | Dev proxy `:5173` used in M8.1/M8.2 | Verify Telegram-authenticated UI in Part 3 / Staging | Yes for **Final Staging Sign-off** |
| **GAP-09** | Admin Control Panel | Deferred M7/M7.5/M8 features (`pg_dump` to R2, alerts, user bans/quotas, R2 metrics, telemetry) | **P3** | **DEFERRED** | `ADMIN_CONTROL_PANEL_SPEC_CHECKLIST.md` | Track in M7/M7.5/M8 | No |
| **GAP-10** | Playback Architecture | Hybrid Direct R2 Personal Playback (`M6.9B-3.5`) not implemented | **P3** | **DEFERRED** | `RoomsPlaybackService` | Deferred by architecture | No |
| **GAP-11** | Client Build | `index-*.js` chunk `949.60 kB` (> `500 kB` Vite warning) | **P3** | **DEFERRED** | `vite build` output | Optional route-based code splitting | No |
