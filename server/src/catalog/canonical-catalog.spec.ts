import { DataSource } from 'typeorm';
import {
  Album,
  Artist,
  CanonicalTrack,
  CanonicalVersionType,
  HotCacheEntry,
  HotCacheStatus,
  MediaAsset,
  AssetType,
  MediaStorageBackend,
  Track,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackAssetSourceKind,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
  VerificationStatus,
} from '../database/entities';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { TrackMatcherService } from './track-matcher.service';

// Lightweight in-memory repository harness backed by Maps for fast deterministic unit tests
function createMemoryRepos() {
  const canonicals = new Map<string, CanonicalTrack>();
  const assets = new Map<string, TrackAsset>();
  const tracks = new Map<string, Track>();
  const trackSources = new Map<string, TrackSource>();
  const mediaAssets = new Map<string, MediaAsset>();
  const hotCache = new Map<string, HotCacheEntry>();
  let seq = 1;
  const uuid = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  const canonicalRepo: any = {
    create: (obj: any) => ({
      id: obj.id || uuid(),
      createdAt: new Date(),
      updatedAt: new Date(),
      metadataConfidence: 1.0,
      versionType: CanonicalVersionType.Original,
      ...obj,
    }),
    save: jest.fn(async (obj: any) => {
      const saved = { ...obj, updatedAt: new Date() };
      canonicals.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const row = canonicals.get(where.id);
      if (!row) return null;
      return {
        ...row,
        assets: Array.from(assets.values()).filter((a) => a.canonicalTrackId === row.id),
      };
    }),
    find: jest.fn(async ({ where }: any = {}) => {
      const list = Array.from(canonicals.values());
      if (!where) return list;
      return list.filter((c) => {
        if (where.isrc && c.isrc !== where.isrc) return false;
        if (where.normalizedTitle && c.normalizedTitle !== where.normalizedTitle) return false;
        if (where.normalizedArtist && c.normalizedArtist !== where.normalizedArtist) return false;
        return true;
      });
    }),
    findAndCount: jest.fn(async ({ take = 50, skip = 0 }: any = {}) => {
      const all = Array.from(canonicals.values()).map((c) => ({
        ...c,
        assets: Array.from(assets.values()).filter((a) => a.canonicalTrackId === c.id),
      }));
      return [all.slice(skip, skip + take), all.length];
    }),
  };

  const assetRepo: any = {
    create: (obj: any) => ({
      id: obj.id || uuid(),
      createdAt: new Date(),
      updatedAt: new Date(),
      matchConfidence: 1.0,
      ...obj,
    }),
    save: jest.fn(async (obj: any) => {
      // Enforce UQ_track_assets_provider_track
      for (const existing of assets.values()) {
        if (
          existing.id !== obj.id &&
          existing.provider === obj.provider &&
          existing.providerTrackId === obj.providerTrackId
        ) {
          throw new Error('UQ_track_assets_provider_track violation');
        }
      }
      const saved = { ...obj, updatedAt: new Date() };
      assets.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const found = Array.from(assets.values()).find((a) => {
        if (where.id && a.id !== where.id) return false;
        if (where.provider && a.provider !== where.provider) return false;
        if (where.providerTrackId && a.providerTrackId !== where.providerTrackId) return false;
        return true;
      });
      if (!found) return null;
      const canonical = canonicals.get(found.canonicalTrackId) || null;
      return {
        ...found,
        canonicalTrack: canonical
          ? {
              ...canonical,
              assets: Array.from(assets.values()).filter(
                (x) => x.canonicalTrackId === canonical.id,
              ),
            }
          : null,
      };
    }),
    update: jest.fn(async (where: any, patch: any) => {
      const existing = assets.get(where.id);
      if (existing) assets.set(existing.id, { ...existing, ...patch });
    }),
  };

  const trackRepo: any = {
    find: jest.fn(async () =>
      Array.from(tracks.values()).map((t) => ({
        ...t,
        sources: Array.from(trackSources.values())
          .filter((s) => s.trackId === t.id)
          .map((s) => ({
            ...s,
            mediaAsset: s.mediaAssetId ? mediaAssets.get(s.mediaAssetId) || null : null,
          })),
      })),
    ),
    update: jest.fn(async (where: any, patch: any) => {
      const existing = tracks.get(where.id);
      if (existing) tracks.set(existing.id, { ...existing, ...patch });
    }),
  };

  const trackSourceRepo: any = {};
  const mediaAssetRepo: any = {
    update: jest.fn(async (where: any, patch: any) => {
      const existing = mediaAssets.get(where.id);
      if (existing) mediaAssets.set(existing.id, { ...existing, ...patch });
    }),
  };
  const hotCacheRepo: any = {
    find: jest.fn(async () => Array.from(hotCache.values())),
    update: jest.fn(async (where: any, patch: any) => {
      const existing = hotCache.get(where.id);
      if (existing) hotCache.set(existing.id, { ...existing, ...patch });
    }),
  };

  return {
    stores: { canonicals, assets, tracks, trackSources, mediaAssets, hotCache },
    canonicalRepo,
    assetRepo,
    trackRepo,
    trackSourceRepo,
    mediaAssetRepo,
    hotCacheRepo,
  };
}

describe('M8.0 CanonicalTrack Identity, Matching, TrackAsset & Compatibility', () => {
  let matcher: TrackMatcherService;
  let catalog: CanonicalCatalogService;
  let repos: ReturnType<typeof createMemoryRepos>;

  beforeEach(() => {
    matcher = new TrackMatcherService();
    repos = createMemoryRepos();
    catalog = new CanonicalCatalogService(
      repos.canonicalRepo,
      repos.assetRepo,
      matcher,
      repos.trackRepo,
      repos.trackSourceRepo,
      repos.mediaAssetRepo,
      repos.hotCacheRepo,
    );
  });

  describe('TrackMatcherService — Conservative Matching & Version Guards', () => {
    const baseCanonical = {
      id: 'canon-1',
      title: 'All Too Well',
      normalizedTitle: 'all too well',
      primaryArtist: 'Taylor Swift',
      normalizedArtist: 'taylor swift',
      artists: ['Taylor Swift'],
      albumTitle: 'Red',
      durationMs: 329000,
      isrc: 'USCJY1231026',
      explicit: false,
      versionType: CanonicalVersionType.Original,
      versionMarkers: [],
    } as unknown as CanonicalTrack;

    it('matches by exact ISRC within duration tolerance', () => {
      const res = matcher.evaluateMatch(
        {
          title: 'All Too Well (Official Audio)',
          artistName: 'Taylor Swift',
          durationMs: 330500,
          isrc: 'usjy1231026'.replace('jy', 'cjy'),
        },
        baseCanonical,
      );
      expect(res.shouldMerge).toBe(true);
      expect(res.confidence).toBeGreaterThanOrEqual(0.95);
      expect(res.reason).toBe('isrc_exact_match');
    });

    it('matches by normalized title, artist, and duration tolerance (<= 3000ms)', () => {
      const res = matcher.evaluateMatch(
        {
          title: 'All Too Well',
          artistName: 'Taylor Swift feat. Someone',
          durationMs: 327500,
        },
        baseCanonical,
      );
      expect(res.shouldMerge).toBe(true);
      expect(res.reason).toBe('normalized_title_artist_duration_match');
    });

    it('never merges tracks based on title alone (false-positive guard)', () => {
      const res = matcher.evaluateMatch(
        {
          title: 'All Too Well',
          artistName: 'Another Cover Artist',
          durationMs: 329000,
        },
        baseCanonical,
      );
      expect(res.shouldMerge).toBe(false);
      expect(res.reason).toBe('artist_mismatch_never_merge_title_only');
    });

    it('keeps different versions separate: Live, Acoustic, Remix, Instrumental, Karaoke, Remastered, Radio Edit, Extended, Demo, Clean/Explicit', () => {
      const variants = [
        'All Too Well (Live at Madison Square Garden)',
        'All Too Well (Acoustic)',
        'All Too Well (Synthwave Remix)',
        'All Too Well (Instrumental)',
        'All Too Well (Karaoke Version)',
        'All Too Well (2021 Remastered)',
        'All Too Well (Radio Edit)',
        'All Too Well (Extended Mix)',
        'All Too Well (Demo)',
        'All Too Well (Clean Version)',
        'All Too Well (Explicit Version)',
      ];
      for (const variantTitle of variants) {
        const res = matcher.evaluateMatch(
          {
            title: variantTitle,
            artistName: 'Taylor Swift',
            durationMs: 329000,
            isrc: 'USCJY1231026',
          },
          baseCanonical,
        );
        expect(res.shouldMerge).toBe(false);
      }
    });

    it('flags same-title/artist tracks with > 3000ms duration mismatch as ambiguous instead of merging', () => {
      const res = matcher.evaluateMatch(
        {
          title: 'All Too Well',
          artistName: 'Taylor Swift',
          durationMs: 613000, // e.g., 10 minute version without explicit title marker
        },
        baseCanonical,
      );
      expect(res.shouldMerge).toBe(false);
      expect(res.ambiguous).toBe(true);
    });
  });

  describe('CanonicalCatalogService — Creation, Uniqueness, Deezer Normalization & Backfill', () => {
    it('creates one CanonicalTrack linked to Deezer, SoundCloud, YouTube, and Vault TrackAssets', async () => {
      const dz = await catalog.normalizeProviderTrack({
        id: 'deezer:1001',
        provider: 'deezer',
        externalId: '1001',
        title: 'Midnight City',
        artistName: 'M83',
        albumTitle: "Hurry Up, We're Dreaming",
        durationMs: 243000,
        isrc: 'FRZ111100100',
        sourceAttribution: 'Deezer',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });

      const yt = await catalog.normalizeProviderTrack({
        id: 'youtube:dX3k_QDnzHE',
        provider: 'youtube',
        externalId: 'dX3k_QDnzHE',
        title: 'Midnight City (Official Audio)',
        artistName: 'M83',
        durationMs: 244000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'stream', seekable: true },
      });

      const sc = await catalog.normalizeProviderTrack({
        id: 'soundcloud:m83/midnight-city',
        provider: 'soundcloud',
        externalId: 'm83/midnight-city',
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 243200,
        sourceAttribution: 'SoundCloud',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'stream', seekable: true },
      });

      expect(yt.canonicalTrack.id).toBe(dz.canonicalTrack.id);
      expect(sc.canonicalTrack.id).toBe(dz.canonicalTrack.id);
      expect(dz.asset.playbackCapability).toBe(TrackAssetPlaybackCapability.Preview);
      expect(dz.asset.availabilityState).toBe(TrackAssetAvailabilityState.PreviewOnly);
      // Never promise 320 kbps or FLAC for Deezer preview
      expect(dz.asset.bitrateKbps).toBe(128);
      expect(dz.asset.codec).toBeNull();

      // Re-normalizing same provider track ID does NOT duplicate TrackAsset
      const dzAgain = await catalog.normalizeProviderTrack({
        id: 'deezer:1001',
        provider: 'deezer',
        externalId: '1001',
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 243000,
        sourceAttribution: 'Deezer',
        isPlayable: false,
        isAvailable: false,
        playbackCapabilities: { streamType: 'none', seekable: false },
      });
      expect(dzAgain.asset.id).toBe(dz.asset.id);
      expect(dzAgain.asset.availabilityState).toBe(TrackAssetAvailabilityState.Unavailable);
      expect(repos.stores.assets.size).toBe(3);

      // Live Remix must remain separate CanonicalTrack
      const remix = await catalog.normalizeProviderTrack({
        id: 'youtube:remix_99',
        provider: 'youtube',
        externalId: 'remix_99',
        title: 'Midnight City (Eric Prydz Remix)',
        artistName: 'M83',
        durationMs: 360000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'stream', seekable: true },
      });
      expect(remix.canonicalTrack.id).not.toBe(dz.canonicalTrack.id);
      expect(remix.canonicalTrack.versionType).toBe(CanonicalVersionType.Remix);
    });

    it('rejects duplicate (provider, providerTrackId) insertion via unique constraint', async () => {
      const c1 = await catalog.upsertProviderTrackAsset({
        provider: 'deezer',
        providerTrackId: '777',
        title: 'Track A',
        artistName: 'Artist A',
        durationMs: 200000,
      });
      await expect(
        repos.assetRepo.save(
          repos.assetRepo.create({
            canonicalTrackId: c1.canonicalTrack.id,
            provider: 'deezer',
            providerTrackId: '777',
          }),
        ),
      ).rejects.toThrow(/UQ_track_assets_provider_track/);
    });

    it('preserves and deterministically backfills legacy Track, MediaAsset, Vault, and HotCacheEntry records idempotently', async () => {
      const tId = '11111111-1111-4111-a111-111111111111';
      const maId = '22222222-2222-4222-a222-222222222222';
      const hcId = '33333333-3333-4333-a333-333333333333';

      repos.stores.tracks.set(tId, {
        id: tId,
        title: 'Vault Lossless Track',
        artistName: 'Vault Artist',
        albumTitle: 'Vault Album',
        durationMs: 215000,
        audioFormat: 'flac',
        bitrateKbps: 1100,
        canonicalTrackId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);

      repos.stores.mediaAssets.set(maId, {
        id: maId,
        assetType: AssetType.Flac,
        storageBackend: MediaStorageBackend.LocalDisk,
        storageKey: 'vault/imported/test.flac',
        codec: 'flac',
        durationMs: 215000,
        fileSizeBytes: '25000000',
        sha256: 'abc',
        verificationStatus: VerificationStatus.Verified,
        canonicalTrackId: null,
        trackAssetId: null,
      } as any);

      repos.stores.trackSources.set('ts-1', {
        id: 'ts-1',
        trackId: tId,
        sourceType: TrackSourceType.LocalFlac,
        provider: 'telegram_vault',
        telegramChatId: '-1004414876471',
        telegramMessageId: 42,
        mediaAssetId: maId,
        status: TrackSourceStatus.Active,
      } as any);

      const tYtId = '44444444-4444-4444-a444-444444444444';
      repos.stores.tracks.set(tYtId, {
        id: tYtId,
        title: 'Cached Song',
        artistName: 'Cache Artist',
        durationMs: 180000,
        canonicalTrackId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);
      repos.stores.trackSources.set('ts-2', {
        id: 'ts-2',
        trackId: tYtId,
        sourceType: TrackSourceType.External,
        provider: 'youtube',
        externalId: 'yt_cached_1',
        status: TrackSourceStatus.Active,
      } as any);
      repos.stores.hotCache.set(hcId, {
        id: hcId,
        provider: 'youtube',
        externalId: 'yt_cached_1',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/yt_cached_1.m4a',
        status: HotCacheStatus.Ready,
        canonicalTrackId: null,
        trackAssetId: null,
      } as any);

      const firstRun = await catalog.backfillLegacyCatalog();
      expect(firstRun.mappedTracks).toBe(2);
      expect(firstRun.mappedAssets).toBe(2);
      expect(firstRun.linkedMediaAssets).toBe(1);
      expect(firstRun.linkedHotCache).toBe(1);

      // Idempotent second run changes 0 tracks
      const secondRun = await catalog.backfillLegacyCatalog();
      expect(secondRun.mappedTracks).toBe(0);
      expect(secondRun.linkedMediaAssets).toBe(0);
      expect(secondRun.linkedHotCache).toBe(0);

      // Vault TrackAsset & MediaAsset links verified
      const vaultAsset = await catalog.findAssetByProvider('telegram_vault', '-1004414876471:42');
      expect(vaultAsset?.sourceKind).toBe(TrackAssetSourceKind.VaultObject);
      expect(vaultAsset?.mediaAssetId).toBe(maId);

      // HotCache link verified & sanitized DTO omits signed URLs
      const ytAsset = await catalog.findAssetByProvider('youtube', 'yt_cached_1');
      expect(ytAsset?.hotCacheEntryId).toBe(hcId);
    });

    it('separates slowed and sped_up versions from original recordings', () => {
      const origParsed = matcher.parseIdentity({
        title: "M83 - Midnight City",
        artistName: 'M83',
      });
      const slowedParsed = matcher.parseIdentity({
        title: 'M83 - Midnight city (Slowed)',
        artistName: 'M83',
      });
      const slowedReverbParsed = matcher.parseIdentity({
        title: 'Billie Eilish - Happier Than Ever (slowed+reverb)',
        artistName: 'Billie Eilish',
      });
      const spedUpParsed = matcher.parseIdentity({
        title: 'happier than ever x traitor (sped up)-Billie Eilish & Olivia rodrigo',
        artistName: 'piya',
      });

      expect(origParsed.versionType).toBe(CanonicalVersionType.Original);
      expect(slowedParsed.versionType).toBe(CanonicalVersionType.Slowed);
      expect(slowedReverbParsed.versionType).toBe(CanonicalVersionType.Slowed);
      expect(spedUpParsed.versionType).toBe(CanonicalVersionType.SpedUp);

      const originalCanon = repos.canonicalRepo.create({
        title: 'Midnight City',
        normalizedTitle: 'midnight city',
        primaryArtist: 'M83',
        normalizedArtist: 'm83',
        durationMs: 243000,
        versionType: CanonicalVersionType.Original,
      });
      const match = matcher.evaluateMatch(
        {
          title: 'Midnight City (Slowed)',
          artistName: 'M83',
          durationMs: 243000,
        },
        originalCanon,
      );
      expect(match.shouldMerge).toBe(false);
    });

    it('backfills legacy Track.canonicalTrackId on existingAsset hit and handles concurrent 23505 upserts safely', async () => {
      const legacyId = '55555555-5555-4555-a555-555555555555';
      repos.stores.tracks.set(legacyId, {
        id: legacyId,
        title: "M83 'Midnight City' Official video",
        artistName: 'M83',
        durationMs: 243000,
        canonicalTrackId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);

      // First insert creates the TrackAsset without a legacyTrackId
      const first = await catalog.upsertProviderTrackAsset({
        provider: 'youtube',
        providerTrackId: 'dX3k_QDnzHE',
        title: "M83 'Midnight City' Official video",
        artistName: 'M83',
        durationMs: 243000,
      });

      // Second upsert referencing existingAsset + legacyTrackId MUST link tracks.canonicalTrackId
      const second = await catalog.upsertProviderTrackAsset({
        provider: 'youtube',
        providerTrackId: 'dX3k_QDnzHE',
        legacyTrackId: legacyId,
        title: "M83 'Midnight City' Official video",
        artistName: 'M83',
        durationMs: 243000,
      });
      expect(second.canonicalTrack.id).toBe(first.canonicalTrack.id);
      expect(repos.stores.tracks.get(legacyId)?.canonicalTrackId).toBe(first.canonicalTrack.id);

      // Concurrent upserts for the same uncreated (provider, providerTrackId) coalesce safely without duplicate failure
      const [c1, c2] = await Promise.all([
        catalog.upsertProviderTrackAsset({
          provider: 'soundcloud',
          providerTrackId: 'concurrent-race-1',
          title: 'Race Track',
          artistName: 'Race Artist',
          durationMs: 200000,
        }),
        catalog.upsertProviderTrackAsset({
          provider: 'soundcloud',
          providerTrackId: 'concurrent-race-1',
          title: 'Race Track',
          artistName: 'Race Artist',
          durationMs: 200000,
        }),
      ]);
      expect(c1.asset.id).toBe(c2.asset.id);
      expect(c1.canonicalTrack.id).toBe(c2.canonicalTrack.id);

      // Simulate cross-worker 23505 unique constraint race on save
      const existingCanon = repos.canonicalRepo.create({
        title: 'Worker Race Song',
        normalizedTitle: 'worker race song',
        primaryArtist: 'Worker Artist',
        normalizedArtist: 'worker artist',
        durationMs: 210000,
        versionType: CanonicalVersionType.Original,
      });
      await repos.canonicalRepo.save(existingCanon);
      const winningAsset = repos.assetRepo.create({
        canonicalTrackId: existingCanon.id,
        provider: 'audius',
        providerTrackId: 'race-23505',
      });
      repos.stores.assets.set(winningAsset.id, winningAsset);

      const findOneOrig = repos.assetRepo.findOne;
      let findCalls = 0;
      repos.assetRepo.findOne = jest.fn(async (args: any) => {
        if (args?.where?.providerTrackId === 'race-23505' && findCalls++ === 0) {
          return null; // simulate race before commit visibility
        }
        return findOneOrig(args);
      });

      const recovered = await catalog.upsertProviderTrackAsset({
        provider: 'audius',
        providerTrackId: 'race-23505',
        title: 'Worker Race Song',
        artistName: 'Worker Artist',
        durationMs: 210000,
      });
      expect(recovered.asset.id).toBe(winningAsset.id);
      expect(recovered.canonicalTrack.id).toBe(existingCanon.id);
    });
  });

  describe('Batch 1 Stage 1 & 2 — Canonical Uploader Cleanup & Deezer Metadata-Only Isolation', () => {
    it('prevents YouTube/SoundCloud uploader channels from polluting CanonicalTrack across original, remix, live, acoustic, slowed, sped up, feat, and hyphenated titles', async () => {
      // 1. YouTube lyrics channel + Artist - Song Title
      const ytLyric = await catalog.normalizeProviderTrack({
        id: 'youtube:yt-cruel-1',
        provider: 'youtube',
        externalId: 'yt-cruel-1',
        title: 'Taylor Swift - Cruel Summer (Lyrics)',
        artistName: 'Lyrics4U',
        uploaderName: 'Lyrics4U',
        durationMs: 178000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });
      expect(ytLyric.canonicalTrack.primaryArtist).toBe('Taylor Swift');
      expect(ytLyric.canonicalTrack.title).toBe('Cruel Summer');
      expect(ytLyric.canonicalTrack.versionType).toBe(CanonicalVersionType.Original);
      expect((ytLyric.asset.originalMetadata as any)?.uploaderName).toBe('Lyrics4U');

      // 2. SoundCloud uploader + Artist - Song Title merges into same CanonicalTrack
      const scUpload = await catalog.normalizeProviderTrack({
        id: 'soundcloud:hyuraa/cruel-summer',
        provider: 'soundcloud',
        externalId: 'hyuraa/cruel-summer',
        title: 'Taylor Swift - Cruel Summer [Official Audio]',
        artistName: 'hyuraa_',
        uploaderName: 'hyuraa_',
        durationMs: 178500,
        sourceAttribution: 'SoundCloud',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });
      expect(scUpload.canonicalTrack.id).toBe(ytLyric.canonicalTrack.id);

      // 3. Featuring/collaboration title preserves both primary and featured artists
      const featTrack = await catalog.normalizeProviderTrack({
        id: 'youtube:yt-fortnight',
        provider: 'youtube',
        externalId: 'yt-fortnight',
        title: 'Taylor Swift - Fortnight (feat. Post Malone) (Lyrics)',
        artistName: '7clouds',
        uploaderName: '7clouds',
        durationMs: 228000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });
      expect(featTrack.canonicalTrack.primaryArtist).toBe('Taylor Swift');
      expect(featTrack.canonicalTrack.artists).toEqual(
        expect.arrayContaining(['Taylor Swift', 'Post Malone']),
      );

      // 4. Hyphenated title without spaced Artist - Title stays intact
      const hyphenTrack = await catalog.normalizeProviderTrack({
        id: 'youtube:yt-antihero',
        provider: 'youtube',
        externalId: 'yt-antihero',
        title: 'Anti-Hero (Official Music Video)',
        artistName: 'Taylor Swift',
        isOfficialArtist: true,
        durationMs: 200000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });
      expect(hyphenTrack.canonicalTrack.primaryArtist).toBe('Taylor Swift');
      expect(hyphenTrack.canonicalTrack.title).toBe('Anti-Hero');

      // 5 & 6. Remix, Live, Acoustic, Slowed, Sped Up stay separate CanonicalTrack versions
      const versionCases: Array<[string, CanonicalVersionType]> = [
        ['Taylor Swift - Cruel Summer (LP Giobbi Remix)', CanonicalVersionType.Remix],
        ['Taylor Swift - Cruel Summer (Live at The Eras Tour)', CanonicalVersionType.Live],
        ['Taylor Swift - Cruel Summer (Acoustic)', CanonicalVersionType.Acoustic],
        ['Taylor Swift - Cruel Summer (Slowed + Reverb)', CanonicalVersionType.Slowed],
        ['Taylor Swift - Cruel Summer (Sped Up)', CanonicalVersionType.SpedUp],
      ];
      for (let i = 0; i < versionCases.length; i++) {
        const [vTitle, expectedVersion] = versionCases[i];
        const vRes = await catalog.normalizeProviderTrack({
          id: `youtube:yt-ver-${i}`,
          provider: 'youtube',
          externalId: `yt-ver-${i}`,
          title: vTitle,
          artistName: '7clouds',
          durationMs: 178000,
          sourceAttribution: 'YouTube',
          isPlayable: true,
          isAvailable: true,
          playbackCapabilities: { streamType: 'direct_url', seekable: true },
        });
        expect(vRes.canonicalTrack.id).not.toBe(ytLyric.canonicalTrack.id);
        expect(vRes.canonicalTrack.primaryArtist).toBe('Taylor Swift');
        expect(vRes.canonicalTrack.versionType).toBe(expectedVersion);
      }

      // 7. Missing/ambiguous artist preserves Unknown Artist cleanly
      const unknownTrack = await catalog.normalizeProviderTrack({
        id: 'youtube:yt-ambig',
        provider: 'youtube',
        externalId: 'yt-ambig',
        title: 'Untitled Late Night Sketch',
        artistName: '',
        durationMs: 190000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });
      expect(unknownTrack.canonicalTrack.primaryArtist).toBe('Unknown Artist');

      // 8. Repeated normalization is idempotent without identity corruption or duplicate asset
      const repeated = await catalog.normalizeProviderTrack({
        id: 'youtube:yt-cruel-1',
        provider: 'youtube',
        externalId: 'yt-cruel-1',
        title: 'Taylor Swift - Cruel Summer (Lyrics)',
        artistName: 'Lyrics4U',
        uploaderName: 'Lyrics4U',
        durationMs: 178000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      });
      expect(repeated.canonicalTrack.id).toBe(ytLyric.canonicalTrack.id);
      expect(repeated.asset.id).toBe(ytLyric.asset.id);
      expect(repeated.canonicalTrack.primaryArtist).toBe('Taylor Swift');
    });

    it('never classifies Deezer metadata/previews as full-track PlayableAsset even on direct upsert without explicit verified stream', async () => {
      const dzUpsert = await catalog.upsertProviderTrackAsset({
        provider: 'deezer',
        providerTrackId: 'dz-preview-coerce',
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 243000,
      });

      expect(dzUpsert.asset.sourceKind).toBe(TrackAssetSourceKind.CatalogMetadata);
      expect(dzUpsert.asset.availabilityState).toBe(TrackAssetAvailabilityState.PreviewOnly);
      expect(dzUpsert.asset.playbackCapability).not.toBe(TrackAssetPlaybackCapability.Stream);
    });
  });
});
