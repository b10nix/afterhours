# Afterhours V2 — Complete Admin Control Panel Specification & Feature Checklist

**Status Legend:**
- **Implemented** — Both backend API and Admin UI (or full specified scope) are complete and verified.
- **Partially implemented** — Backend API exists (e.g., M6.9B-6) or partial UI exists (e.g., M6.8/M6.12), remaining scope tracked below.
- **Not implemented** — Planned in an upcoming milestone (`M6.9B-7A`, `M6.9B-7B`, etc.) and not yet built.
- **Deferred to a later milestone** — Explicitly assigned to `M7`, `M7.5`, `M8`, or `Post-Launch`.
- **Blocked by missing backend functionality** — Requires prerequisite milestone (e.g., M6.9B-3.5 Direct R2 Personal Playback) before UI/control can be activated.

---

## 1. Admin Dashboard
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Application status & backend health | Partially implemented | M6.9B-7A | Storage & core overview integrated in `AdminStorageDashboardSection.tsx`; full `/api/health` card in M6.9B-7B |
| PostgreSQL & Redis connectivity | Partially implemented | M6.9B-7A | Exposed via `/api/health`; full connectivity card in M6.9B-7B |
| Cloudflare R2 & Local SSD health | Implemented | M6.9B-7A | Live health cards + latency in `AdminStorageDashboardSection.tsx` & `AdminStorageConfigSection.tsx` |
| `bgutil-pot` status | Implemented | M6.9B-7B | `AdminProvidersCookiesSection.tsx` + `GET /api/admin/ops/pot-health` |
| YouTube & SoundCloud provider status | Implemented | M6.9B-7B | `AdminProvidersCookiesSection.tsx` + `GET/PUT/POST /api/admin/ops/cookies/*` |
| FFmpeg status, app version, last restart, uptime | Implemented | M6.9B-7B | `AdminLiveOpsSection.tsx` + `/api/admin/ops/streams` & `/api/admin/ops/telemetry` |
| Live CPU, RAM, cgroup telemetry | Implemented | M6.9B-7B | `AdminLiveOpsSection.tsx` with explicit process/container/host scope labels |
| Disk usage & available space | Implemented | M6.9B-7A | Local SSD free/total bytes & latency displayed in Dashboard & Storage tab |
| R2 storage usage & network traffic | Not implemented | M7 | Needs R2 usage/traffic metrics endpoint if available |
| Active WS connections, streams, FFmpeg, Jam rooms, migration jobs | Partially implemented | M6.9B-7B | FFmpeg streams, migration jobs, active Jam count live; WS connection count in M7 |
| Platform stats (users, tracks, Vault, Hot Cache, playlists, sessions, search, cache hit/miss, provider rates) | Partially implemented | M6.9B-7A / M7 | Users, tracks, lyrics, active Jams, Hot Cache total/size/pinned live in Dashboard; hit/miss & provider rates in M7 |

## 2. Storage Management
### A. Telegram Vault
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| List/search Vault assets, metadata, format, size, duration | Partially implemented | M6.9B-7A | `AdminVaultSection.tsx` exists; expand with full storage backend/status columns |
| View Local SSD / R2 backend, verification status, import/access dates, usage | Partially implemented | M6.9B-7A | Schema/entities ready; expose in Vault Manager UI |
| Upload/import new Vault assets | Implemented | M6.9B-7A | `AdminVaultSection.tsx` + `VaultController` |
| Manual delete with confirmation & object integrity verification | Not implemented | M6.9B-7A | Needs explicit admin delete + integrity check endpoint/UI |
| Inspect Vault migration history | Partially implemented | M6.9B-7A | Migration APIs ready (M6.9B-6); wire into UI |

### B. Hot Cache
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| List/filter/search YouTube & SoundCloud Hot Cache entries | Implemented | M6.9B-7A | `AdminHotCacheSection.tsx` + `GET /api/admin/storage/hot-cache` with `provider`, `status`, `search`, pagination |
| View status, backend, size, format, last accessed, download time, hit stats | Implemented | M6.9B-7A | Displayed in `AdminHotCacheSection.tsx` with summary KPIs |
| Pin/unpin entries & active playback protection | Implemented | M6.9B-7A | `PUT /api/admin/storage/hot-cache/:entryId/pin` + `isActivelyPlaying` badge |
| Manual remove entry & retry failed downloads | Not implemented | M6.9B-7B | Deferred; manual LRU quota enforcement implemented via `enforce-quota` |

### C. Independent Storage Targets
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Vault target (`local_disk` / `cloudflare_r2`) | Implemented | M6.9B-7A | `AdminStorageConfigSection.tsx` + `expectedVersion` conflict check + confirmation dialog |
| Shared Hot Cache target (`local_disk` / `cloudflare_r2`) | Implemented | M6.9B-7A | `AdminStorageConfigSection.tsx` + `expectedVersion` conflict check + confirmation dialog |
| Independent YouTube vs SoundCloud Hot Cache targets | Deferred to a later milestone | Post-Launch | Shared target used unless independent policy is justified |

### D. Storage Health and Performance
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Local SSD capacity, free/used, latency (ms), R2 bucket latency & health | Implemented | M6.9B-7A | Live health & latency cards in Dashboard & Storage tab (`GET /api/admin/storage/health`) |
| Failed read/write counters & verification errors | Not implemented | M7 | Needs storage error counter instrumentation |

### E. Storage Migration Manager
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Create/list/detail/items/retry/cancel migrations (Local ↔ R2, Vault/Hot Cache) | Implemented | M6.9B-7A / 7B | `AdminMigrationsSection.tsx` + real item `bytesSize` & `verificationStatus` fix (M6.9B-7B) |
| Explicit source purge (separate privileged operation with strong confirmation) | Deferred to a later milestone | M7 | Source preservation warning displayed; no auto-delete or purge exposed |

### F. Storage Inventory Explorer (M6.9B-7B / M6.9B-7C)
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Local SSD & Cloudflare R2 physical inventory (`GET /api/admin/storage/inventory`) | Implemented | M6.9B-7B / 7C | `StorageInventoryService` + `CloudflareR2Provider.listObjects` + `AdminStorageInventorySection.tsx` |
| Active DB ref vs Retained Source vs Missing vs Orphan reconciliation | Implemented | M6.9B-7C | Reconciled legacy `/app/data/` paths & `*_raw.*` sources (`37` total: `15` active, `12` retained, `0` missing, `10` orphan) |

## 3. Cache Management
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Manual quota enforcement (`POST /api/admin/storage/hot-cache/enforce-quota`) | Implemented | M6.9B-7A | `AdminHotCacheSection.tsx` with confirmation dialog & actual eviction result banner |
| Max cache size, disk usage, min free reserve, eviction threshold, pinned/active exclusions, cleanup history | Not implemented | M6.9B-7A | Expose `VpsSettingsService` hot_cache config & eviction queue UI |
| Cache policies (auto download toggle, retention, concurrency, max size) & pause/resume downloads | Not implemented | M6.9B-7A / M6.9B-7B | Wire to durable settings |

## 4. Provider & Cookie Management
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| SoundCloud & YouTube cookie upload, atomic rotation, rollback, verification, deletion, safe inspection | Implemented | M6.9B-7B / M6.9B-7C.1 | `AdminProvidersCookiesSection.tsx`, `AdminMusicSourcesSection.tsx` + `AdminOperationsController` (`GET /api/admin/ops/cookies/:provider/details`, `DELETE /api/admin/ops/cookies/:provider`) |
| `bgutil-pot` health status | Implemented | M6.9B-7B | `AdminProvidersCookiesSection.tsx` + `GET /api/admin/ops/pot-health` |
| Independent Music Source Controls (`vaultEnabled`, `deezerEnabled`, `soundcloudEnabled`, `youtubeMode`: `on \| fallback_only \| off`) | Implemented | M6.9B-7C / M6.9B-7C.1 | `AdminMusicSourcesSection.tsx` + `AdminMusicSourcesController` (`GET/PUT /api/admin/sources`) + `MusicSourceConfigService` |
| Deezer provider + AES-256-GCM encrypted ARL credential management (6-state status, add/replace/delete/verify) + Providers health summary | Implemented | M6.9B-7C / M6.9B-7C.1 | `DeezerProvider` + `GET/PUT/DELETE /api/admin/sources/deezer/arl` + `POST /api/admin/sources/deezer/verify` + `AdminProvidersCookiesSection.tsx` summary |
| Provider timeout, concurrency, success rates & dynamic priority overrides | Deferred to a later milestone | M7 | Search priority (SoundCloud primary, Deezer, YouTube secondary) enforced; dynamic tuning in M7 |
| Outbound Proxy & Network Routing (WARP/SOCKS5/HTTP, SSRF validation, latency test, redacted credentials) | Deferred to a later milestone | M7 | Explicitly assigned to M7 |

## 5. Extraction & Download Queue
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Extraction queue & Failed Extraction Queue (403, 429, geo, cookie, DNS, format, preview-only) | Deferred to a later milestone | M7 | Assigned to M7 |
| Bulk Playlist Import Monitor (per-job/per-track progress, cancel, retry, concurrency limits) | Deferred to a later milestone | M7.5 | Assigned to M7.5 |

## 6. Playback & Streaming Control
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Active Personal & Jam streams monitor | Implemented | M6.9B-7B | `AdminLiveOpsSection.tsx` + `GET /api/admin/ops/streams` |
| Private Jam operations (inspect/close ghost rooms, drift, room history) | Deferred to a later milestone | M7.5 / M8 | Assigned to M7.5 / M8 |
| Personal Playback Delivery Mode (MSE vs Direct R2 Presigned URL switch & fallback) | Blocked by missing backend functionality | M7 | Blocked on M6.9B-3.5 (Direct R2 Personal Playback) |
| Playback configuration (concurrency, FFmpeg limits, transcoding, timeouts, fallback) | Deferred to a later milestone | M7 | Assigned to M7 |

## 7. FFmpeg & Process Monitor
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Active FFmpeg process list, PID, room/session, uptime, stuck detection | Implemented | M6.9B-7B | `AdminLiveOpsSection.tsx` + `GET /api/admin/ops/streams` |
| Safe force-stop of confirmed stuck app-owned processes (rejects arbitrary PIDs & healthy streams) | Implemented | M6.9B-7B | `AdminLiveOpsSection.tsx` confirmation dialog + `POST /api/admin/ops/streams/ffmpeg/:pid/force-stop` |

## 8. Emergency Controls
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Vault-Only Mode (durable, server-enforced) | Implemented | M6.9B-7B | `AdminEmergencySection.tsx` + `OperationalSwitchesService` |
| Maintenance Mode (durable switch) | Implemented | M6.9B-7B | `AdminEmergencySection.tsx` + `PUT /api/admin/ops/switches/maintenance` |
| Non-Blocking Announcement Banner (Web + TMA, severity, schedule/expiry, preview) | Deferred to a later milestone | M6.9B-7C | Deferred to M6.9B-7C / M7 |
| Additional emergency switches (disable providers, pause registrations, read-only mode) | Deferred to a later milestone | M7 / M8 | Pause registrations in M8 |

## 9. Telegram Vault Management (Extended)
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Vault ingestion status, history, failure retry, missing object & integrity check | Not implemented | M6.9B-7A / M7.5 | Basic import in `AdminVaultSection.tsx`; extended ops in M7.5 |
| Metadata editor & duplicate candidate review | Deferred to a later milestone | M7.5 | Assigned to M7.5 |

## 10. Music Catalog & Discovery Curation
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Discovery curation (featured tracks/playlists, home pinning) | Partially implemented | M7.5 | `AdminDiscoverySection.tsx` exists; expand in M7.5 |
| Full catalog browser, metadata correction, missing metadata, Hot Cache → Vault promotion | Deferred to a later milestone | M7.5 | Assigned to M7.5 |

## 11. Lyrics Management
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Search tracks, upload/edit/delete LRC & Enhanced LRC, preview, validate, audit | Implemented | M6.8 / M6.9B-7B | Implemented in `AdminPage.tsx` + `AdminController` (M6.8) |
| Sync offset tools (+200ms/-200ms) & version rollback | Deferred to a later milestone | M7.5 | Assigned to M7.5 |

## 12. User Management & Access Control
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| User directory, ban/unban/suspend, role changes, session revocation | Deferred to a later milestone | M8 | Assigned to M8 |
| Invite-only mode, invite codes, Telegram ID whitelist | Deferred to a later milestone | M8 | Assigned to M8 |
| Per-user quotas (search, extraction, playback, playlist import, queue, storage) | Deferred to a later milestone | M8 | Assigned to M8 |

## 13. Database & Backup Management
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| PostgreSQL health, size, migration status, scheduled/manual `pg_dump` to R2, checksum, restore | Deferred to a later milestone | M7 | Assigned to M7 |

## 14. Monitoring & Telegram Alerts
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Alert rules, thresholds, cooldowns, Telegram alert delivery, notification history | Deferred to a later milestone | M7 | Assigned to M7 |
| Client & Telegram Mini App Error Telemetry (sanitized ingestion, filters, MSE/WS/R2 categories) | Deferred to a later milestone | M8 | Assigned to M8 |

## 15. Analytics & Usage Statistics
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Historical DAU/WAU/MAU, search volume, provider distribution, cache hit rate, storage growth | Deferred to a later milestone | Post-Launch / M7 | Basic counts in M6.9B-7A; deep analytics Post-Launch |

## 16. System Configuration
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Central settings editor (storage, cache, timeouts, concurrency, switches) with strict validation | Implemented | M6.9B-7B | `AdminSystemSettingsSection.tsx` separating editable config from read-only telemetry |

## 17. Admin & Security Management
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| RBAC (`Admin` enforced now; schema extensible for `Super Admin`, `Operations Admin`, `Content Manager`, `Read-only Auditor`) | Partially implemented | M6.9B-7B / M8 | `GlobalRole.Admin` enforced on all endpoints for both Telegram & Web Admin sessions |
| `BENTENNYSON` Jam invite UI trigger → `/admin/login` | Implemented | M6.9B-7C | UI-only navigation trigger in `RoomsListPage.tsx`; never bypasses auth |
| Separate Admin password login (`POST /api/admin/auth/login`) with Argon2id & rate-limit/lockout | Implemented | M6.9B-7C | `AdminWebAuthService` + `AdminAuthController` + `AdminLoginPage.tsx` |
| Secure initial password setup (`POST /api/admin/auth/bootstrap`) & change password | Implemented | M6.9B-7C | `AdminAuthSecuritySection.tsx`; password change revokes all active web sessions |
| Web Admin session management, HttpOnly cookie, CSRF (`X-Admin-CSRF`) & Origin protection, logout | Implemented | M6.9B-7C | `admin_web_sessions` hashed tokens + `JwtAuthGuard` + `AdminAuthSecuritySection.tsx` |
| Redacted Audit Logs (`GET /api/admin/ops/audit`) | Implemented | M6.9B-7B / 7C | `AdminAuditLogsSection.tsx` with pagination, `targetType`/`action` filters, `authMethod` tracking, and redacted metadata |

## 18. Admin Panel UX Requirements
| Feature | Status | Target Milestone | Notes |
| --- | --- | --- | --- |
| Dark-first responsive 14-section Admin layout, reusable tables/filters/pagination/confirmations | Implemented | M6.9B-7B | `AdminPage.tsx` with desktop sidebar, mobile pills, and Mini Player bottom-overlap fix |
