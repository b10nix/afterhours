# Canonical Identity Integrity Report (M8.0 Stabilization)

**Date:** 2026-11-30  
**Database:** PostgreSQL `afterhours-db` (`afterhours_v2`)  
**Migration Applied:** `1700000000018-CanonicalIntegrityFixes` (`CanonicalIntegrityFixes1700000000018`)

---

## 1. Initial Audit Findings (Before Remediation)

Live PostgreSQL inspection before applying Migration `018` showed:

| Table | Initial Row Count | Notes |
|---|---:|---|
| `tracks` | 107 | 106 linked (`canonical_track_id` set), **1 unlinked** (`02134301-a614-4fb1-969e-e6486d985a86`, `youtube:dX3k_QDnzHE`) |
| `track_sources` | 107 | Legacy sources intact |
| `media_assets` | 15 | Vault media files intact (`14` local_disk, `1` cloudflare_r2 verified from prior storage work) |
| `hot_cache_entries` | 2 | `1` ready (`youtube:dX3k_QDnzHE`), `1` failed (`soundcloud`) |
| `canonical_tracks` | 124 | `106` `legacy_backfill`, `13` `soundcloud`, `5` `youtube` |
| `track_assets` | 124 | `0` canonical_without_assets, `0` orphan_track_assets, `0` duplicate `(provider, provider_track_id)` |
| `vault_inventory_items` | 16 | Preserved intact |
| `playlist_items` | 6 | Preserved intact |
| `room_queue_items` | 96 | Preserved intact |

### Specific Identity Defects Observed
1. **Unlinked `Track` (`02134301-a614-4fb1-969e-e6486d985a86`)**: `youtube:dX3k_QDnzHE` already existed in `track_assets`, and `CanonicalCatalogService.upsertProviderTrackAsset` did not update `tracks.canonical_track_id` in its `existingAsset` branch.
2. **Legacy Duplicate Canonical Groups (7 rows across 3 recordings)**:
   - `Breakeven` (`The Script`, `261427ms`, `original`): 3 `canonical_tracks` rows (`d4e3a00e-283c-459e-a315-05b265324445`, `03cbe33c-786b-43bb-a4e1-a4fee3512760`, `5dde79ab-00f6-4195-bd19-e81f7417732b`) originating from Vault FLAC, Standard M4A, and Telegram message mappings.
   - `Distraction` (`Nobita`, `167880ms`, `original`): 2 `canonical_tracks` rows (`31cf212d-f415-4e00-8f26-9328c5dbd014`, `1cdb0ef5-60d5-4dbb-bcc0-1278d15f576d`).
   - `Love Me Not` (`Ravyn Lenae`, `213499ms`, `original`): 2 `canonical_tracks` rows (`88440ccb-7eee-4588-a35c-484877fe16e8`, `c88be8d0-7652-4d5f-9e85-f146ca979797`).
3. **Version Type Misclassification (4 rows)**:
   - `5d845062-1848-4915-83e4-81f56958c16c` (`Billie Eilish - Happier Than Ever this part slowed`) -> `original`
   - `d5ec36ef-de5f-437f-b9bf-78c5ea3d0bab` (`Billie Eilish - Happier Than Ever (slowed+reverb)`) -> `original`
   - `2613e367-c9ce-4a63-8eea-c66799b61b1b` (`happier than ever x traitor (sped up)-Billie Eilish & Olivia rodrigo`) -> `original`
   - `1f2d67e5-a31b-4183-8b91-261714a96d41` (`M83 - Midnight city (Slowed)`) -> `original`

---

## 2. Post-Migration `018` Reconciliation Results

Immediately after applying `CanonicalIntegrityFixes1700000000018` inside `afterhours-server`:

| Metric / Invariant | Result |
|---|---:|
| `tracks` | **107** (100% preserved) |
| `track_sources` | **107** (100% preserved) |
| `media_assets` | **15** (100% preserved) |
| `vault_inventory_items` | **16** (100% preserved) |
| `playlist_items` | **6** (100% preserved) |
| `room_queue_items` | **96** (100% preserved) |
| `canonical_tracks` | **120** (4 empty duplicate shells merged cleanly) |
| `track_assets` | **124** (all assets preserved & re-pointed) |
| `unlinked_tracks` (`tracks.canonical_track_id IS NULL`) | **0** |
| `canonical_without_assets` | **0** |
| `orphan_track_assets` | **0** |
| Duplicate `(normalized_title, normalized_artist, version_type)` groups | **0** |
| `hot_cache_entries` linked to `canonical_track_id` & `track_asset_id` | **2 / 2** |
| `version_type` breakdown (`canonical_tracks`) | `original: 113`, `slowed: 3`, `sped_up: 1`, `cover: 1`, `live: 1`, `radio_edit: 1` (total `120`) |

### Consolidated Examples Verified Live
- **Breakeven (`d4e3a00e-283c-459e-a315-05b265324445`)**: holds all `3` consolidated Vault `TrackAsset`s (`tg:-1004414876471:7`, `..._raw.tmp_16dbdea1.flac`, `..._standard.m4a`).
- **Distraction (`31cf212d-f415-4e00-8f26-9328c5dbd014`)**: holds both consolidated Vault `TrackAsset`s (`tg:-1004414876471:12`, `..._standard.m4a`).
- **Love Me Not (`88440ccb-7eee-4588-a35c-484877fe16e8`)**: holds both consolidated Vault `TrackAsset`s (`tg:-1004414876471:11`, `..._standard.m4a`).
- **Midnight City (`M83`, `dX3k_QDnzHE`)**: track `02134301-...` and `hot_cache_entries` `89d1c9df-...` both linked to `CanonicalTrack` `5c2cd4ab-4c38-4a7b-a139-b34bc5e86471`, cleanly distinct from SoundCloud original (`25fa8fb0-...`), Radio Edit (`888434b2-...`), Remix variants, and Slowed (`1f2d67e5-...`).

---

## 3. Post-Browser Testing Live Observation & Open Follow-ups

After running live Search, Personal Playback, Vault Playback, and Private Jam browser tests:

- **Canonical & Asset Integrity**: `canonical_tracks = 178`, `track_assets = 182`, `canonical_without_assets = 0`, `orphan_track_assets = 0`.
- **Two Separate Same-Tuple Variant Pairs Observed**:
  - `Love Me Not` (`Ravyn Lenae`, `original`, `213499ms`) vs `Love Me Not (feat. Rex Orange County)` (`original`, `189000ms`): duration difference `24,499ms > 3,000ms`, intentionally kept separate by `TrackMatcherService`.
  - `Midnight City` Remix (`SoundCloud`, `449189ms`) vs `Midnight City` Remix (`YouTube`, `362000ms`): duration difference `87,189ms > 3,000ms`, intentionally distinct remix recordings.
- **Unlinked Legacy Recommendation Rows (`SmartQueueService`)**: Smart Queue auto-generated 3 new tracks (`Thinkin Bout You`, `Melting`, `Dive`) via `smart-queue.service.ts` without calling `CanonicalCatalogService` (leaving `canonical_track_id = NULL` on those 3 unplayed rows, and persisting them with `provider: 'youtube'`). Wiring `CanonicalCatalogService` into `SmartQueueService` and `DiscoveryService` track creation paths is recommended during **M8.1**.
- **Code & Concurrency Hardening Verified**: Unit tests in [canonical-catalog.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/catalog/canonical-catalog.spec.ts) verify `sped_up`/`slowed` separation, `tracks.canonicalTrackId` backfill on `existingAsset` hits, concurrent identical upserts coalescing via `inFlightUpserts`, and `23505` conflict recovery.
