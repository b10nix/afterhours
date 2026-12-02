# M6.9B-7C — Storage Inventory Reconciliation Report

**Date:** 2026-11-29  
**Scope:** Investigation of M6.9B-7B runtime inventory counts (`46` total, `9` missing, `26` orphan) without deleting or modifying any real user files.

---

## 1. Original vs. Corrected Inventory Summary

| Metric | M6.9B-7B (Original) | Root Cause Found |
| --- | ---: | --- |
| **Total inventory records** | 46 | 9 DB records were double-counted (once as `missing`, once as `orphan`) |
| **Local SSD physical files** | 32 | Actual files present in `/app/data/vault` (31) + `/app/data/hot-cache` (1) |
| **Cloudflare R2 physical objects** | 5 | Actual objects present in `afterhours-vault` |
| **Active DB references** | 6 | 5 R2 Vault + 1 Local Hot Cache (9 Local Vault assets were missed due to path prefix mismatch) |
| **Retained source copies** | 5 | 5 M6.9B-5 migrated Local copies; 6 `*_raw.*` transcoded source copies were previously labeled `orphan` |
| **Missing objects** | 9 | **0 genuine missing objects** — all 9 were false positives |
| **Orphan objects** | 26 | 9 were legacy-path active files, 6 were `*_raw.*` source copies, 4 were Vault artwork files (`vault/artwork/*`), 7 were genuine old test/temp files |

---

## 2. Exact Root Cause Analysis

### A. Why 9 `media_assets` Were Labeled `missing` (False Positives)
All 9 `media_assets` rows (`local_disk`) store legacy absolute paths from pre-M6.9B-1 (e.g., `/app/data/vault/25f3286a-a0c5-40d8-ad61-f7367319bc0d_standard.m4a`, `/app/data/vault/5127721c-1f2e-4442-a616-32be829a39b9_standard.m4a`, etc.), whereas `StorageInventoryService.scanLocalSsdObjects()` emits relative keys (`vault/25f3286a-a0c5-40d8-ad61-f7367319bc0d_standard.m4a`).
- Every single one of those 9 files **physically exists** on Local SSD with matching byte sizes (`7153008`, `7823749`, `7272174`, `8422443`, `8572021`, `6635663`, `5461228`, `2936270`, `7340032`).
- **Fix:** `StorageInventoryService.normalizeLocalStorageKey()` normalizes `/app/data/` and `localRoot/` prefixes when reconciling `local_disk` `MediaAsset` records, eliminating all 9 false-positive `missing` entries and 9 matching false-positive `orphan` entries.

### B. Breakdown of the Remaining 17 Physical Files Previously Labeled `orphan`
1. **6 Retained Transcoded Source Files (`*_raw.flac` / `*_raw.mp3`):**
   - `vault/25f3286a-a0c5-40d8-ad61-f7367319bc0d_raw.mp3`
   - `vault/5127721c-1f2e-4442-a616-32be829a39b9_raw.flac`
   - `vault/8b4c99b2-e1ee-4369-8169-96b330bc085c_raw.flac`
   - `vault/b7aedc3d-fe3f-4835-b363-d27f0a9c3569_raw.flac`
   - `vault/c378ce4f-840e-4d93-b694-b7089cae8d5a_raw.mp3`
   - `vault/d899f375-b112-43ed-b73d-af4e249c1077_raw.mp3`
   - Each shares the exact track/asset UUID prefix of an active `*_standard.m4a` `MediaAsset` and is now classified as `retained_source`.
2. **4 Vault Artwork Files (`vault/artwork/*`):**
   - `vault/artwork/-1004414876471_11_001593a1.jpg`, `_12_73186535.jpg`, `_13_675fb0d2.png`, `_18_90baf8ef.jpg`.
   - Legitimate artwork assets referenced by imported Vault tracks (not `MediaAsset` audio rows).
3. **7 Genuine Legacy/Temp/Test Files (No Active DB Reference):**
   - `vault/01309240-3d1f-47f4-b03b-16f54083e00a_raw.tmp_7f104541.flac`
   - `vault/39f8df39-b44f-4aec-aa50-257599a6057e_raw.flac`
   - `vault/c5e60503-c3fb-47e3-aea7-c274a697d844_raw.flac` & `_standard.m4a`
   - `vault/dfe34ba0-595b-4a8f-bca8-55fe58edd138_raw.flac`
   - `vault/ee7ef365-678c-4ddc-b1cf-fa03fbb40075_raw.flac`
   - `vault/test_fmp4.m4a`
   - Preserved untouched per safety rules (no automatic deletion).

---

## 3. Recommended Safe Actions
- No emergency recovery is needed: **0** active database references are missing.
- Retain all original/test files as-is until an explicit future Admin Purge workflow is authorized.
