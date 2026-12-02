# Afterhours V2 — M6.12.2: UI and Profile Bugfix Report

**Milestone:** M6.12.2 (Stage B2 — Embedded Artwork, Overlay Layering & Empty Profile Bio)  
**Date:** 2026-11-30  
**Status:** Implemented and verified (unit tests, builds, live Docker HTTP/DB checks)

---

## 1. Root Causes

1. **Embedded Artwork Extraction & Serving:**
   - `VaultImportService.extractEmbeddedArtwork()` attempted stream copy (`-vcodec copy`) for embedded covers and returned `false` immediately on codec/container errors (e.g., BMP/TIFF or non-standard embedded cover streams) without falling back to `mjpeg` transcoding.
   - `commitArtworkFile()` did not skip redundant re-writes when the content-addressed `storageKey` (`sha256` prefix) already existed on disk.
   - `ArtworkController.getArtwork()` only checked `localDiskProvider` and `DATA_DIR` fallback, without checking `StorageService.getVaultProvider()` if artwork was stored on R2.
2. **Global Bottom Sheet / Overlay Layering & Scroll Lock:**
   - `OverlayPortal.tsx` only locked `document.body.style.overflow` (leaving `document.documentElement` scrollable on mobile/WebView) and defaulted all portals to `z-[80]` without semantic layer tiers (`base` / `sheet` / `modal`).
   - `AdminConfirmDialog.tsx` rendered a standalone `fixed inset-0 z-50` backdrop instead of using `OverlayPortal`, bypassing shared Escape/scroll-lock management.
3. **Empty Profile Bio Save:**
   - `UpdateProfileBodyDto` (`profiles.controller.ts`) used `@IsString() @IsOptional()` without `@ValidateIf((_, v) => v !== undefined && v !== null)`, rejecting explicit `null` bio-clear payloads while `UpdateProfileDto` (`profiles.service.ts`) typed `bio?: string`.

---

## 2. Files Changed

- `server/src/vault/vault-import.service.ts` — Added `mjpeg` transcode fallback when `-vcodec copy` fails in `extractEmbeddedArtwork()`, and skipped duplicate storage writes in `commitArtworkFile()` when identical content-addressed artwork already exists.
- `server/src/vault/artwork.controller.ts` — Added `StorageService.getVaultProvider()` fallback in `GET /api/static/artwork/:filename`.
- `client/src/components/common/OverlayPortal.tsx` — Added semantic `layer?: 'base' | 'sheet' | 'modal'` (`z-[80]`, `z-[90]`, `z-[100]`), locked both `html` and `body` scroll, and added `overscrollBehavior: 'contain'`.
- `client/src/components/common/Modal.tsx` — Updated to `layer="modal"`.
- `client/src/components/admin/AdminConfirmDialog.tsx` — Migrated to `<OverlayPortal layer="modal">`.
- `server/src/profiles/profiles.controller.ts` & `server/src/profiles/profiles.service.ts` — Updated `bio?: string | null` with `@ValidateIf((_, v) => v !== undefined && v !== null)` and `@MaxLength(500)`.
- `server/src/profiles/profiles.service.spec.ts` *(added)* — Regression tests for empty string, whitespace, explicit `null`, omitted `bio`, and `>500` char validation.

---

## 3. API & Database Changes

- **API:** `PATCH /api/profiles/me` accepts `bio: ""` or `bio: null` to clear bio to `null`, while omitting `bio` preserves the existing value.
- **Database Migrations:** None required.

---

## 4. Security Considerations

- `ArtworkController` retains strict path-traversal rejection (`..`, `/`, `\`, encoded variants).
- Profile bio length remains capped at `500` characters on the backend DTO and `160` characters in `SettingsPage.tsx`.

---

## 5. Tests & Build Results

- **Backend Build (`cd server && npm run build`):** Passed (`0` errors).
- **Backend Jest:** `57/58` suites passed in the parallel run (`storage-migration.service.spec.ts` flaked once on `setTimeout(80)` under CPU load and passed **5/5** on immediate rerun), including new `src/profiles/profiles.service.spec.ts` (**4/4 tests passed**).
- **Frontend Build (`cd client && npm run build`):** Passed (`tsc -b && vite build`, `1703` modules).
- **Frontend Vitest (`cd client && npm test`):** **20/20 files passed, 125/125 tests passed**.

---

## 6. Live Verification

- **Embedded Artwork HTTP (`GET /api/static/artwork/-1004414876471_11_001593a1.jpg?v=001593a1`):** Returned `200 OK` (`image/jpeg`) after container recreation.
- **Empty Profile Bio (`PATCH /api/profiles/me` + `GET /api/profiles/me`):** Verified with an isolated temporary user/profile in live Docker (`Initial Bio` -> `PATCH { bio: "" }` -> `200 OK`, `bio: null` -> persisted `bio: null` on reload, then cleaned up).

---

## 7. Known Limitations & Remaining Work

- Interactive desktop/mobile browser walkthrough of `SettingsPage` bio clear and stacked `OverlayPortal` sheets was not re-run in the browser subagent after the existing `/admin/login` credential pause; backend API persistence and build/unit tests passed.
