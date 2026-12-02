# Afterhours V2 — Deezer ARL Admin UI Integration Fix Report

**Date:** 2026-11-30  
**Scope:** Focused bugfix for Deezer ARL credential management UI in **Admin → Music Sources**  

---

## 1. Root Cause of the Missing / Incomplete UI

1. **Separated ARL Action & Top Card Visibility:** In `AdminMusicSourcesSection.tsx`, the top **Deezer** toggle card only rendered the Enable/Disable toggle and a static note, while ARL controls lived in a separate card below (`cred-card-deezer`) without a status indicator or shortcut on the top Deezer card.
2. **Stale Status After Verify:** `handleVerifyDeezer()` updated local `deezerVerify` state without calling `loadAll()`, leaving the card's backend-derived `credentialStatus` badge (`Configured` vs `Authentication Verified` / `Expired or Unavailable`) stale until manual refresh.
3. **Input Hygiene & Validation:** `handleSaveArl()` and `Cancel` did not reset `showArl` visibility state back to masked (`password`), and empty submissions relied only on button `disabled` state without an inline validation message.

---

## 2. Files Changed

- `client/src/components/admin/AdminMusicSourcesSection.tsx`:
  - Added live ARL status indicator (`Configured` / `Not Configured`) and quick `Add ARL` / `Manage ARL` action directly inside the top **Deezer** source card (`scrollIntoView` + opens editor).
  - Added explicit **Deezer Source** (`Enabled` / `Disabled`), **ARL Credential** 6-state badge, **Public Catalog Search**, and **Premium Audio Auth** rows inside `cred-card-deezer`.
  - Updated `handleSaveArl()` to validate non-empty input with inline `arlError`, clear `arlInput` and reset `showArl` on save/cancel, and refresh via `await loadAll()`.
  - Updated `handleVerifyDeezer()` to call `await loadAll()` after verification so backend status and timestamp refresh immediately.
  - Added `autoComplete="off"`, `spellCheck={false}`, and `aria-label` to the password-style ARL input.
- `docs/DEEZER_ARL_ADMIN_UI_FIX_REPORT.md` *(added)* — This report.

---

## 3. Existing APIs Reused (Zero Duplicate Endpoints)

- `GET /api/admin/sources`
- `PUT /api/admin/sources/deezer/arl`
- `DELETE /api/admin/sources/deezer/arl`
- `POST /api/admin/sources/deezer/verify`

---

## 4. Credential Storage & Security Checks

- **Encrypted at Rest:** Stored via existing `DeezerProvider` AES-256-GCM encryption at `<DATA_DIR>/secrets/deezer.arl.enc` (`/app/data/secrets/deezer.arl.enc` in Docker, backed by persistent `afterhours-data` volume) with `0600` file permissions.
- **No Plaintext Exposure:** Confirmed via live Docker verification that the submitted fake ARL (`fake_test_arl_token_0123456789abcdef`) did not appear in `deezer.arl.enc`, PostgreSQL `audit_logs`, or `PUT` / `GET` / `POST` HTTP responses.
- **Key Separation:** Derived via `scryptSync` from `DATA_ENCRYPTION_KEY` / `JWT_SECRET` in runtime memory; never stored beside `deezer.arl.enc`.
- **Persistence Across Container Recreation:** Recreated `afterhours-server` (`docker compose up -d --no-deps --force-recreate server`); `GET /api/admin/sources/deezer/arl` still reported `configured: true` (`sha256Prefix: e295df36`) after restart.
- **Isolation:** Deleting the ARL via `DELETE /api/admin/sources/deezer/arl` kept `deezerEnabled: true`, left `/run/secrets/sc_cookies.txt` and `/run/secrets/youtube-cookies.txt` intact, and left all `16` `vault_inventory_items` untouched.

---

## 5. Build & Test Results

- **Frontend Build (`cd client && npm run build`):** Passed (`tsc -b && vite build`, `1703` modules, `dist/assets/index-gXVIYDq5.js`).
- **Frontend Vitest (`cd client && npm test`):** **20/20 test files passed, 125/125 tests passed** (including `src/api/admin-music-sources.api.spec.ts`).
- **Backend Build (`cd server && npm run build`):** Passed (`0` errors).
- **Backend Jest (`cd server && npx jest src/admin/admin-music-sources.spec.ts`):** **5/5 tests passed** (RBAC, policy persistence, provider enforcement, AES-256-GCM ARL encryption/deletion, cookie deletion).

---

## 6. Live Verification & Remaining Regional/Provider Limitations

- **Gateway Bundle Verification:** Confirmed `http://localhost:8080/` serves the updated `index-gXVIYDq5.js` bundle.
- **Live Docker API Verification:** Verified encrypted save (`0600`), masked `GET`, `POST /verify`, container recreation persistence, and `DELETE` cleanup using a synthetic non-production ARL.
- **Interactive Authenticated Browser Session:** Because `admin_web_credentials` already holds your configured `/admin/login` password (which was intentionally preserved), live authenticated clicks inside `/admin?tab=sources` await your sign-in in the browser.
- **Regional / Provider Limitation:** In the current host egress region (`IN`), `https://api.deezer.com/infos` reports `open: false`, so `POST /api/admin/sources/deezer/verify` accurately reports `providerReachable: true`, `searchFunctional: false`, and `authVerified: false` for a fake ARL (not falsely marked healthy).
