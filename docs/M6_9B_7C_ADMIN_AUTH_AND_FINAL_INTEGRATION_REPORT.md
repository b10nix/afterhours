# M6.9B-7C — Admin Web Authentication, Full Integration & Security Verification Report

**Date:** 2026-11-29  
**Milestone:** M6.9B-7C — Admin Web Authentication, Full Integration & Security Verification  
**Status:** Complete & Verified  
**Readiness Assessment:** Ready for **M6.9B-8** (or **M7 — Production Operations**)

---

## 1. Admin Web Authentication Architecture

### 1.1 `BENTENNYSON` Jam Invite UI Trigger
- Implemented `isAdminLoginTrigger()` in `client/src/pages/RoomsListPage.tsx` (case-insensitive, trimmed check for `BENTENNYSON`).
- When submitted in `#jam-invite-input`, it navigates directly to `/admin/login` without calling `/api/rooms/join` and without requiring Telegram authentication.
- **Security Guarantee:** `BENTENNYSON` is strictly a UI navigation trigger; it is never treated as a password, token, or authorization bypass. All other Jam invite codes continue through `extractInviteCode()` and `roomsApi.joinByInvite()` unchanged.

### 1.2 Argon2id Password Storage & Bootstrap
- Added `AdminWebCredential` (`admin_web_credentials`) and `AdminWebSession` (`admin_web_sessions`) entities and migration `1700000000016-AdminWebAuthAndSessions.ts` (applied in Docker PostgreSQL).
- Passwords are hashed with **Argon2id** (`memoryCost: 65536`, `timeCost: 3`, `parallelism: 1`). No default password is hardcoded; no plaintext password or hash is ever logged or returned by any API.
- Initial setup (`POST /api/admin/auth/bootstrap`) is gated behind `JwtAuthGuard` + `RolesGuard` (`@Roles(GlobalRole.Admin)`) and returns `409 Conflict` once configured.

### 1.3 Browser Session, Rate Limiting, Lockout & CSRF Protection
- `POST /api/admin/auth/login` applies NestJS `@Throttle` (10 req/min) plus DB-backed progressive lockout (`5` failed attempts → `15m` `429` lockout) with generic error messages.
- On success, issues a rotated `AdminWebSession` storing only SHA-256 hashes of the session secret and per-session CSRF token.
- Sets `ah_admin_session` (`HttpOnly: true`, `SameSite: 'lax'`, `Path: '/api'`, `Secure: isProduction`) and `ah_admin_csrf` (`HttpOnly: false`, `SameSite: 'lax'`, `Path: '/'`).
- `JwtAuthGuard` accepts both existing **Telegram Admin JWT** (`authMethod: 'telegram'`) and **Browser Web Admin** cookies (`authMethod: 'web_admin'`, strictly scoped to `/api/admin/*` routes), enforcing `X-Admin-CSRF` + Origin validation on mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`).
- Changing the password (`POST /api/admin/auth/change-password`) revokes all active `admin_web_sessions` and requires a fresh login.

---

## 2. Storage Inventory Reconciliation Findings

Detailed findings are recorded in [M6_9B_7C_STORAGE_RECONCILIATION_REPORT.md](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/M6_9B_7C_STORAGE_RECONCILIATION_REPORT.md).
- **Root Cause of 9 Reported `missing` Objects:** All 9 were false positives caused by legacy pre-M6.9B-1 absolute `storage_key` values (`/app/data/vault/...`) on `local_disk` `MediaAsset` rows not matching relative Local SSD scan keys (`vault/...`). Every file physically exists on disk.
- **Root Cause of `orphan` Overcount:** 9 were those same legacy-path active files, 6–7 were `*_raw.*` retained lossless/MP3 source files paired with active `*_standard.m4a` assets, 4 were `vault/artwork/*` files, and 6 were legacy/temp test files.
- **Corrected Live Docker Inventory (`GET /api/admin/storage/inventory`):**
  - **Total Objects:** `37` (`32` Local SSD + `5` Cloudflare R2)
  - **Active DB Refs:** `15`
  - **Retained Sources:** `12`
  - **Missing Objects:** `0`
  - **Orphan Files:** `10`
- No real user files were deleted or modified.

---

## 3. Automated Build & Test Results

- **Frontend Build (`tsc -b && vite build`):** **PASS** (`1701` modules, `0` errors).
- **Frontend Tests (`vitest run`):** **19/19 files passed, 124/124 tests passed** (including `admin-auth.api.spec.ts`, `admin-storage.api.spec.ts`, `admin-ops.api.spec.ts`, `telegram-invite-flow.spec.tsx`).
- **Backend Build (`nest build`):** **PASS** (`0` errors).
- **Backend Admin Jest Suites (`npx jest src/admin/`):** **4/4 suites passed, 26/26 tests passed** (`admin.service.spec.ts`, `admin-web-auth.spec.ts`, `storage-inventory.spec.ts`, `admin-operations.spec.ts`). Prior full backend run passed 55/57 before the 3-line unused-variable fix in `storage-inventory.service.ts`.

---

## 4. Authenticated Browser E2E Verification (`http://localhost:8080`)

Verified end-to-end in a real Chrome browser without Telegram authentication:
1. `/jam` → entered `BENTENNYSON` → redirected to `/admin/login` without calling `/api/rooms/join`.
2. Invalid password on `/admin/login` → `401 Unauthorized` alert displayed, access denied.
3. Valid temporary test password → `200 OK` → redirected to `/admin` (`authMethod: "web_admin"`).
4. **All 11 Admin Sections Verified:** Overview Dashboard (Local SSD, R2 Vault, R2 Hot Cache Healthy), Storage, Hot Cache, Migrations (detail panel showed real sizes `4.6 MB`, `4.9 MB`, `8.4 MB` and `Verified` status), Storage Inventory (`0 Missing Objects`, `15 Active DB Refs`, `12 Retained Sources`), Providers & Cookies (`bgutil-pot v2.0.2`), Live Operations, Emergency Controls, Audit Logs (`admin.auth.login.failed` / `success`), Lyrics Management, System Settings, and Admin Security.
5. Page reload on `/admin` preserved the authenticated web session (`GET /api/admin/auth/me` -> `200 OK`).
6. Mobile (`390x844`) bottom clearance check on Storage Inventory confirmed the last table row (`y=445.5..507.5`) and pagination (`y=525.9..551.5`) sit cleanly above the floating Afterhours Player (`y=712..766`).
7. Password rotation on Admin Security → `200 OK`, revoked all web sessions, redirected to `/admin/login`, rejected old password (`401`), accepted rotated password (`200`), and **Logout** → `200 OK`, after which `/admin` returned `Sign In Required` (`401`).
8. Temporary test credentials, sessions, and test auth audit records were cleaned up after verification.
