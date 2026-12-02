# Afterhours V2 — M6.9B-7C.1: Admin UI Corrections Report

**Milestone:** M6.9B-7C.1 (Stage A — Admin UI Corrections)  
**Date:** 2026-11-30  
**Status:** Implemented; backend/frontend builds, unit tests, and live API checks passed; authenticated browser UI screenshots require user `/admin/login` credential (unauthenticated `/admin` mini-player hiding verified in browser)

---

## 1. Root Causes

1. **A1 (Deezer Visibility & Credential Status):**
   - `AdminProvidersCookiesSection.tsx` (`Providers` tab) only displayed YouTube, SoundCloud, and `bgutil-pot`, with no Deezer health summary, while `AdminMusicSourcesSection.tsx` (`Music Sources` tab) only displayed binary `Configured` / `Not configured` ARL status without distinguishing the 6 ARL states or separating public catalog search status from premium audio auth status.
   - `DeezerProvider.verifyConnectionAndArl()` reported `"public catalog search is healthy"` even when `searchFunctional === false` (e.g., regional `open: false`), and did not retain `lastVerification` across tab switches.
2. **A2 (Safe Cookie Inspection):**
   - `CookieOperationsService` only exposed aggregate `CookieStatusView` (`validCookieLines`, `sha256Prefix`, `source`) and skipped `#HttpOnly_` Netscape cookie lines, with no sanitized per-cookie metadata endpoint or expandable **Cookie Details** UI.
   - `verifyProviderHealth` did not surface separated `authVerified`, `searchWorks`, and `playbackWorks` stages.
3. **A3 (Bottom Player Overlaying Admin Pages):**
   - `RootLayout.tsx` rendered `<MiniPlayer />` unconditionally on all routes including `/admin`, and `<main>` applied `pb-36 md:pb-28` even when on Admin routes.

---

## 2. Files Changed

- `server/src/providers/adapters/deezer.provider.ts` — Added `DeezerCredentialState` (6 states), `lastVerification` retention (cleared on ARL save/delete), and accurate regional empty-search reporting.
- `server/src/admin/controllers/admin-music-sources.controller.ts` — Exposed `credentialStatus` (6-state), `lastHealthCheckAt`, and `lastVerification` on `GET /api/admin/sources`.
- `server/src/admin/services/cookie-operations.service.ts` — Added `getCookieDetails(provider)` with safe Netscape parsing (including `#HttpOnly_` prefix, `fileSizeBytes`, `totalLines`, `parsedCookieCount`, `uniqueDomainCount`, `readOnlyMount`, `verificationStages`, and sanitized `cookies[]` without values) plus `authVerified`/`searchWorks`/`playbackWorks` tracking in `verifyProviderHealth`.
- `server/src/admin/controllers/admin-operations.controller.ts` — Added `GET /api/admin/ops/cookies/:provider/details`.
- `server/src/admin/admin-operations.spec.ts` — Added regression test verifying `getCookieDetails` parses `#HttpOnly_` and session/persistent cookies without ever returning cookie values.
- `client/src/api/admin-music-sources.api.ts` — Added `DeezerCredentialState` and `lastVerification` DTO fields.
- `client/src/api/admin-ops.api.ts` — Added `CookieDetailsViewDto`, `SanitizedCookieEntryDto`, `CookieVerificationStagesDto`, and `getCookieDetails(provider)`.
- `client/src/components/admin/AdminMusicSourcesSection.tsx` — Updated Deezer ARL card with 6-state badge, separated Public Catalog Search vs. Premium Audio Auth rows, and verification timestamp/result display.
- `client/src/components/admin/AdminProvidersCookiesSection.tsx` — Added expandable **Cookie Details** panel (file metadata, 6-stage verification badges, sanitized cookie table) and read-only **Deezer Health Summary** card.
- `client/src/components/layout/RootLayout.tsx` — Hid `<MiniPlayer />` when `isAdminRoute` is true (preserving mounted `audioEngine` / `roomSocket` / `playbackService`) and adjusted `<main>` bottom padding with `env(safe-area-inset-bottom)`.

---

## 3. API Changes

- `GET /api/admin/ops/cookies/:provider/details` (`youtube` | `soundcloud`, Admin-only): Returns `CookieDetailsView` containing file metadata, `verificationStages`, and `cookies[]` (`domain`, `name`, `expiresAt`, `persistence`, `secure`, `httpOnly`, `sameSite`, `status`) — never cookie values.
- `GET /api/admin/sources`: Deezer card now returns 6-state `credentialStatus` and `lastVerification`.

---

## 4. Database Migrations

- None required.

---

## 5. Security Considerations

- Cookie values and raw Netscape lines are never returned by `/api/admin/ops/cookies/:provider/details`, stored in DB/Redis/logs, or rendered in the frontend. No reveal/copy/export/download cookie actions exist.
- Deezer ARL remains encrypted at rest with AES-256-GCM (`0600`) and is never exposed.
- Read-only `/run/secrets/*` mounts remain immutable (`readOnlyMount: true`).

---

## 6. Tests & Build Results

- **Backend Build (`cd server && npm run build`):** Passed (`0` errors).
- **Backend Admin Jest (`cd server && npx jest src/admin/`):** **5/5 suites passed, 32/32 tests passed** (including new `getCookieDetails` secret-redaction test).
- **Frontend Build (`cd client && npm run build`):** Passed (`tsc -b && vite build`, `1703` modules).
- **Frontend Vitest (`cd client && npm test`):** **20/20 files passed, 125/125 tests passed**.

---

## 7. Live Verification & Desktop/Mobile Status

- **Live Docker API:**
  - `GET /api/admin/ops/cookies/youtube/details` -> `200 OK` (`source=admin_managed`, `parsed=1`, `domains=1`, `readOnly=false`, `value` absent).
  - `GET /api/admin/ops/cookies/soundcloud/details` -> `200 OK` (`source=mounted_secret`, `parsed=57`, `domains=2`, `readOnly=true`, `value` absent).
- **Browser (`http://localhost:8080`):**
  - Verified `<MiniPlayer />` is visible on `/` and hidden on `/admin?tab=sources`.
  - Authenticated browser screenshots of `Music Sources` and `Providers` tabs are pending user sign-in at `/admin/login` because `admin_web_credentials` already holds the user's configured Admin password (which was intentionally not reset).

---

## 8. Known Limitations & Remaining Work

- User sign-in via `/admin/login` is needed to visually inspect the updated authenticated `Music Sources` and `Providers` tabs in the browser.
