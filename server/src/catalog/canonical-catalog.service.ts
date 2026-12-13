import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { resolveConservativeArtistTitle } from '../common/title-cleaner';
import {
  CanonicalTrack,
  HotCacheEntry,
  MediaAsset,
  Track,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackAssetSourceKind,
  TrackAssetVerificationState,
  TrackSource,
} from '../database/entities';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { TrackMatcherService } from './track-matcher.service';

export interface UpsertProviderAssetInput {
  provider: string;
  providerTrackId: string;
  providerUrl?: string | null;
  legacyTrackId?: string | null;
  sourceKind?: TrackAssetSourceKind;
  assetType?: string;
  availabilityState?: TrackAssetAvailabilityState;
  playbackCapability?: TrackAssetPlaybackCapability;
  title: string;
  artistName: string;
  artists?: string[];
  albumTitle?: string | null;
  durationMs?: number;
  isrc?: string | null;
  explicit?: boolean | null;
  releaseDate?: string | null;
  artworkUrl?: string | null;
  codec?: string | null;
  format?: string | null;
  bitrateKbps?: number | null;
  fileSizeBytes?: string | null;
  storageBackend?: string | null;
  storageKey?: string | null;
  mediaAssetId?: string | null;
  hotCacheEntryId?: string | null;
  verificationState?: TrackAssetVerificationState;
  metadataSource?: string | null;
  uploaderName?: string | null;
  isOfficialArtist?: boolean;
  isTopicChannel?: boolean;
  originalMetadata?: Record<string, unknown> | null;
}

export interface SanitizedTrackAssetDto {
  id: string;
  canonicalTrackId: string;
  legacyTrackId: string | null;
  sourceKind: TrackAssetSourceKind;
  provider: string;
  providerTrackId: string;
  providerUrl: string | null;
  assetType: string;
  availabilityState: TrackAssetAvailabilityState;
  playbackCapability: TrackAssetPlaybackCapability;
  durationMs: number | null;
  codec: string | null;
  format: string | null;
  bitrateKbps: number | null;
  fileSizeBytes: string | null;
  storageBackend: string | null;
  mediaAssetId: string | null;
  hotCacheEntryId: string | null;
  verificationState: TrackAssetVerificationState;
  matchConfidence: number;
  matchReason: string | null;
  lastVerifiedAt: string | null;
  lastAccessedAt: string | null;
}

export interface SanitizedCanonicalTrackDto {
  id: string;
  title: string;
  primaryArtist: string;
  artists: string[];
  albumTitle: string | null;
  durationMs: number;
  isrc: string | null;
  explicit: boolean | null;
  releaseDate: string | null;
  artworkUrl: string | null;
  versionType: string;
  versionMarkers: string[];
  metadataSource: string | null;
  metadataConfidence: number;
  isPlayable: boolean;
  isAvailable: boolean;
  assets: SanitizedTrackAssetDto[];
  createdAt: string;
  updatedAt: string;
}

export interface LegacyBackfillReport {
  mappedTracks: number;
  mappedAssets: number;
  linkedMediaAssets: number;
  linkedHotCache: number;
  unmappedTrackIds: string[];
  ambiguousMatches: Array<{ trackId: string; reason: string }>;
}

@Injectable()
export class CanonicalCatalogService {
  private readonly logger = new Logger(CanonicalCatalogService.name);
  private readonly inFlightUpserts = new Map<
    string,
    Promise<{ canonicalTrack: CanonicalTrack; asset: TrackAsset; matchReason: string }>
  >();

  constructor(
    @InjectRepository(CanonicalTrack)
    private readonly canonicalRepo: Repository<CanonicalTrack>,
    @InjectRepository(TrackAsset)
    private readonly assetRepo: Repository<TrackAsset>,
    private readonly matcher: TrackMatcherService,
    @Optional()
    @InjectRepository(Track)
    private readonly trackRepo?: Repository<Track>,
    @Optional()
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo?: Repository<TrackSource>,
    @Optional()
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo?: Repository<MediaAsset>,
    @Optional()
    @InjectRepository(HotCacheEntry)
    private readonly hotCacheRepo?: Repository<HotCacheEntry>,
  ) {}

  public async findByIds(ids: string[]): Promise<CanonicalTrack[]> {
    const clean = Array.from(
      new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean)),
    ).slice(0, 50);
    if (clean.length === 0) return [];
    const rows = await Promise.all(
      clean.map((id) => this.canonicalRepo.findOne({ where: { id } })),
    );
    return rows.filter((r): r is CanonicalTrack => Boolean(r));
  }

  public async findById(id: string): Promise<CanonicalTrack | null> {
    return this.canonicalRepo.findOne({
      where: { id },
      relations: ['assets'],
    });
  }

  public async getCanonicalTrackDtoById(id: string): Promise<SanitizedCanonicalTrackDto> {
    const track = await this.findById(id);
    if (!track) {
      throw new NotFoundException(`Canonical track ${id} not found`);
    }
    return this.toSanitizedDto(track);
  }

  public async getCanonicalTracks(
    page = 1,
    limit = 50,
  ): Promise<{
    data: SanitizedCanonicalTrackDto[];
    total: number;
    page: number;
    limit: number;
  }> {
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;
    const [rows, total] = await this.canonicalRepo.findAndCount({
      relations: ['assets'],
      order: { createdAt: 'DESC' },
      take,
      skip,
    });
    return {
      data: rows.map((r) => this.toSanitizedDto(r)),
      total,
      page: Math.max(page, 1),
      limit: take,
    };
  }

  public async getAssetsForCanonical(canonicalTrackId: string): Promise<TrackAsset[]> {
    if (!canonicalTrackId) return [];
    return this.assetRepo.find({
      where: { canonicalTrackId },
    });
  }

  public async findAssetByProvider(
    provider: string,
    providerTrackId: string,
  ): Promise<TrackAsset | null> {
    return this.assetRepo.findOne({
      where: {
        provider: provider.toLowerCase(),
        providerTrackId,
      },
      relations: ['canonicalTrack', 'canonicalTrack.assets'],
    });
  }

  public async getSanitizedAssetByProvider(
    provider: string,
    providerTrackId: string,
  ): Promise<{ canonicalTrack: SanitizedCanonicalTrackDto; asset: SanitizedTrackAssetDto }> {
    const asset = await this.findAssetByProvider(provider, providerTrackId);
    if (!asset || !asset.canonicalTrack) {
      throw new NotFoundException(
        `Provider asset ${provider}:${providerTrackId} not found in canonical catalog`,
      );
    }
    return {
      canonicalTrack: this.toSanitizedDto(asset.canonicalTrack),
      asset: this.toSanitizedAssetDto(asset),
    };
  }

  /**
   * Normalizes and maps a provider track into CanonicalTrack + TrackAsset with
   * conservative deduplication and unique provider-track constraint preservation.
   */
  public async upsertProviderTrackAsset(
    input: UpsertProviderAssetInput,
  ): Promise<{ canonicalTrack: CanonicalTrack; asset: TrackAsset; matchReason: string }> {
    const cleanProvider = input.provider.toLowerCase().trim();
    const cleanExternalId = String(input.providerTrackId).trim();
    const flightKey = `${cleanProvider}:${cleanExternalId}`;

    const inFlight = this.inFlightUpserts.get(flightKey);
    if (inFlight) {
      const result = await inFlight;
      if (input.legacyTrackId && this.trackRepo) {
        await this.trackRepo
          .update(
            { id: input.legacyTrackId },
            { canonicalTrackId: result.canonicalTrack.id },
          )
          .catch(() => {});
      }
      return result;
    }

    const runPromise = this.upsertProviderTrackAssetInternal(
      cleanProvider,
      cleanExternalId,
      input,
    ).finally(() => {
      if (this.inFlightUpserts.get(flightKey) === runPromise) {
        this.inFlightUpserts.delete(flightKey);
      }
    });

    this.inFlightUpserts.set(flightKey, runPromise);
    return runPromise;
  }

  private isUniqueConstraintViolation(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const anyErr = err as Record<string, any>;
    const code = String(anyErr.code || anyErr.driverError?.code || '');
    const message = String(anyErr.message || anyErr.driverError?.message || '');
    return (
      code === '23505' ||
      message.includes('UQ_track_assets_provider_track') ||
      message.toLowerCase().includes('duplicate key value')
    );
  }

  private async upsertProviderTrackAssetInternal(
    cleanProvider: string,
    cleanExternalId: string,
    input: UpsertProviderAssetInput,
  ): Promise<{ canonicalTrack: CanonicalTrack; asset: TrackAsset; matchReason: string }> {
    const existingAsset = await this.assetRepo.findOne({
      where: { provider: cleanProvider, providerTrackId: cleanExternalId },
      relations: ['canonicalTrack'],
    });

    const isDeezer = cleanProvider === 'deezer';
    const isVerifiedFullDeezer =
      isDeezer &&
      input.playbackCapability === TrackAssetPlaybackCapability.Stream &&
      input.verificationState === TrackAssetVerificationState.Verified;
    const effectiveSourceKind =
      isDeezer && !isVerifiedFullDeezer
        ? TrackAssetSourceKind.CatalogMetadata
        : input.sourceKind ?? TrackAssetSourceKind.ExternalTrack;
    const effectiveAvailability =
      isDeezer && !isVerifiedFullDeezer
        ? input.availabilityState === TrackAssetAvailabilityState.Unavailable
          ? TrackAssetAvailabilityState.Unavailable
          : TrackAssetAvailabilityState.PreviewOnly
        : input.availabilityState ?? TrackAssetAvailabilityState.Available;
    const effectivePlaybackCapability =
      isDeezer && !isVerifiedFullDeezer
        ? input.playbackCapability === TrackAssetPlaybackCapability.Preview
          ? TrackAssetPlaybackCapability.Preview
          : TrackAssetPlaybackCapability.MetadataOnly
        : input.playbackCapability ?? TrackAssetPlaybackCapability.None;

    if (existingAsset && existingAsset.canonicalTrack) {
      if (input.legacyTrackId && !existingAsset.legacyTrackId) {
        existingAsset.legacyTrackId = input.legacyTrackId;
      }
      if (isDeezer && !isVerifiedFullDeezer) {
        existingAsset.sourceKind = effectiveSourceKind;
        existingAsset.availabilityState = effectiveAvailability;
        existingAsset.playbackCapability = effectivePlaybackCapability;
      } else {
        if (input.availabilityState) {
          existingAsset.availabilityState = input.availabilityState;
        }
        if (input.playbackCapability) {
          existingAsset.playbackCapability = input.playbackCapability;
        }
      }
      if (input.mediaAssetId) {
        existingAsset.mediaAssetId = input.mediaAssetId;
      }
      if (input.hotCacheEntryId) {
        existingAsset.hotCacheEntryId = input.hotCacheEntryId;
      }
      if (input.storageBackend !== undefined) {
        existingAsset.storageBackend = input.storageBackend;
      }
      if (input.storageKey !== undefined) {
        existingAsset.storageKey = input.storageKey;
      }
      if (input.verificationState) {
        existingAsset.verificationState = input.verificationState;
      }
      if (input.codec) existingAsset.codec = input.codec;
      if (input.format) existingAsset.format = input.format;
      if (input.bitrateKbps) existingAsset.bitrateKbps = input.bitrateKbps;
      if (input.fileSizeBytes) existingAsset.fileSizeBytes = input.fileSizeBytes;
      if (input.durationMs && !existingAsset.durationMs) {
        existingAsset.durationMs = input.durationMs;
      }
      await this.assetRepo.save(existingAsset);
      await this.enrichCanonicalIfMissing(existingAsset.canonicalTrack, input);

      if (input.legacyTrackId && this.trackRepo) {
        await this.trackRepo
          .update(
            { id: input.legacyTrackId },
            { canonicalTrackId: existingAsset.canonicalTrack.id },
          )
          .catch(() => {});
      }

      return {
        canonicalTrack: existingAsset.canonicalTrack,
        asset: existingAsset,
        matchReason: existingAsset.matchReason || 'existing_provider_asset',
      };
    }

    const parsed = this.matcher.parseIdentity({
      title: input.title,
      artistName: input.artistName,
      artists: input.artists,
      uploaderName: input.uploaderName,
      isOfficialArtist: input.isOfficialArtist,
      isTopicChannel: input.isTopicChannel,
      provider: cleanProvider,
      explicit: input.explicit,
    });

    // Gather conservative candidate CanonicalTracks (ISRC first, then normalized title + artist)
    const candidates: CanonicalTrack[] = [];
    if (input.isrc && input.isrc.trim()) {
      const byIsrc = await this.canonicalRepo.find({
        where: { isrc: input.isrc.trim().toUpperCase() },
        take: 10,
      });
      candidates.push(...byIsrc);
    }

    if (parsed.normalizedTitle && parsed.normalizedArtist) {
      const byNorm = await this.canonicalRepo.find({
        where: {
          normalizedTitle: parsed.normalizedTitle,
          normalizedArtist: parsed.normalizedArtist,
        },
        take: 10,
      });
      for (const row of byNorm) {
        if (!candidates.some((c) => c.id === row.id)) {
          candidates.push(row);
        }
      }
    }

    let matchedCanonical: CanonicalTrack | null = null;
    let bestConfidence = 1.0;
    let bestReason = 'new_canonical_recording';

    for (const candidate of candidates) {
      const evalRes = this.matcher.evaluateMatch(
        {
          title: input.title,
          artistName: input.artistName,
          artists: input.artists,
          uploaderName: input.uploaderName,
          isOfficialArtist: input.isOfficialArtist,
          isTopicChannel: input.isTopicChannel,
          provider: cleanProvider,
          albumTitle: input.albumTitle,
          durationMs: input.durationMs,
          isrc: input.isrc,
          explicit: input.explicit,
        },
        candidate,
      );
      if (evalRes.shouldMerge) {
        matchedCanonical = candidate;
        bestConfidence = evalRes.confidence;
        bestReason = evalRes.reason;
        break;
      }
    }

    if (!matchedCanonical) {
      matchedCanonical = await this.canonicalRepo.save(
        this.canonicalRepo.create({
          title: parsed.baseTitle,
          normalizedTitle: parsed.normalizedTitle,
          primaryArtist: parsed.primaryArtist,
          normalizedArtist: parsed.normalizedArtist,
          artists: parsed.artists,
          albumTitle: input.albumTitle ?? null,
          durationMs: Math.max(0, input.durationMs || 0),
          isrc: input.isrc ? input.isrc.trim().toUpperCase() : null,
          explicit: parsed.explicit,
          releaseDate: input.releaseDate ?? null,
          artworkUrl: input.artworkUrl ?? null,
          versionType: parsed.versionType,
          versionMarkers: parsed.versionMarkers,
          metadataSource: input.metadataSource ?? cleanProvider,
          metadataConfidence: 1.0,
        }),
      );
    } else {
      await this.enrichCanonicalIfMissing(matchedCanonical, input);
    }

    let asset: TrackAsset;
    try {
      asset = await this.assetRepo.save(
        this.assetRepo.create({
          canonicalTrackId: matchedCanonical.id,
          legacyTrackId: input.legacyTrackId ?? null,
          sourceKind: effectiveSourceKind,
          provider: cleanProvider,
          providerTrackId: cleanExternalId,
          providerUrl: this.sanitizeProviderUrl(input.providerUrl),
          assetType:
            isDeezer && !isVerifiedFullDeezer
              ? effectivePlaybackCapability === TrackAssetPlaybackCapability.Preview
                ? 'deezer_preview'
                : 'metadata'
              : input.assetType ?? 'external_stream',
          availabilityState: effectiveAvailability,
          playbackCapability: effectivePlaybackCapability,
          durationMs: input.durationMs ?? null,
          codec: input.codec ?? null,
          format: input.format ?? null,
          bitrateKbps: input.bitrateKbps ?? null,
          fileSizeBytes: input.fileSizeBytes ?? null,
          storageBackend: input.storageBackend ?? null,
          storageKey: input.storageKey ?? null,
          mediaAssetId: input.mediaAssetId ?? null,
          hotCacheEntryId: input.hotCacheEntryId ?? null,
          verificationState:
            input.verificationState ?? TrackAssetVerificationState.Unverified,
          matchConfidence: bestConfidence,
          matchReason: bestReason,
          originalMetadata: input.originalMetadata ?? null,
        }),
      );
    } catch (err) {
      if (!this.isUniqueConstraintViolation(err)) {
        throw err;
      }
      const winningAsset = await this.assetRepo.findOne({
        where: { provider: cleanProvider, providerTrackId: cleanExternalId },
        relations: ['canonicalTrack'],
      });
      if (!winningAsset || !winningAsset.canonicalTrack) {
        throw err;
      }
      await this.enrichCanonicalIfMissing(winningAsset.canonicalTrack, input);
      if (input.legacyTrackId && this.trackRepo) {
        await this.trackRepo
          .update(
            { id: input.legacyTrackId },
            { canonicalTrackId: winningAsset.canonicalTrack.id },
          )
          .catch(() => {});
      }
      return {
        canonicalTrack: winningAsset.canonicalTrack,
        asset: winningAsset,
        matchReason: winningAsset.matchReason || 'concurrent_provider_asset_reused',
      };
    }

    if (input.legacyTrackId && this.trackRepo) {
      await this.trackRepo
        .update({ id: input.legacyTrackId }, { canonicalTrackId: matchedCanonical.id })
        .catch(() => {});
    }

    return {
      canonicalTrack: matchedCanonical,
      asset,
      matchReason: bestReason,
    };
  }

  /**
   * Normalizes a discovery track (Deezer, SoundCloud, YouTube, Audius) into CanonicalTrack + TrackAsset.
   */
  public async normalizeProviderTrack(
    track: NormalizedTrack,
  ): Promise<{ canonicalTrack: CanonicalTrack; asset: TrackAsset; matchReason: string }> {
    const provider = track.provider.toLowerCase();
    const isDeezer = provider === 'deezer';
    const isFullPlayable = isDeezer
      ? Boolean(
          track.isPlayable &&
            track.isPreviewOnly === false &&
            track.hasFullTrackPlayback === true &&
            track.playbackVerified === true,
        )
      : Boolean(track.isPlayable && track.isPreviewOnly !== true);

    let availabilityState = TrackAssetAvailabilityState.Available;
    if (track.isAvailable === false) {
      availabilityState = TrackAssetAvailabilityState.Unavailable;
    } else if (!isFullPlayable) {
      availabilityState =
        isDeezer && (track.isPlayable || track.hasPreviewOnlyPlayback)
          ? TrackAssetAvailabilityState.PreviewOnly
          : TrackAssetAvailabilityState.Unavailable;
    } else if (isDeezer && !isFullPlayable && track.playbackCapabilities?.streamType === 'direct_url') {
      availabilityState = TrackAssetAvailabilityState.PreviewOnly;
    }

    let playbackCapability = TrackAssetPlaybackCapability.None;
    if (isFullPlayable) {
      playbackCapability =
        track.playbackCapabilities?.streamType === 'direct_url'
          ? TrackAssetPlaybackCapability.DirectUrl
          : TrackAssetPlaybackCapability.Stream;
    } else if (isDeezer && (track.isPlayable || track.hasPreviewOnlyPlayback)) {
      // Preserve metadata-only classification: Deezer previews never map to full playback capabilities
      playbackCapability = TrackAssetPlaybackCapability.Preview;
    } else {
      playbackCapability = TrackAssetPlaybackCapability.MetadataOnly;
    }

    const permalink =
      provider === 'deezer'
        ? `https://www.deezer.com/track/${track.externalId}`
        : provider === 'youtube'
          ? `https://www.youtube.com/watch?v=${track.externalId}`
          : null;

    return this.upsertProviderTrackAsset({
      provider,
      providerTrackId: track.externalId,
      providerUrl: permalink,
      sourceKind: isFullPlayable
        ? TrackAssetSourceKind.PlayableAsset
        : TrackAssetSourceKind.CatalogMetadata,
      assetType:
        isDeezer && !isFullPlayable
          ? playbackCapability === TrackAssetPlaybackCapability.Preview
            ? 'deezer_preview'
            : 'metadata'
          : isFullPlayable
            ? 'external_stream'
            : 'metadata',
      availabilityState,
      playbackCapability,
      title: track.title,
      artistName: track.artistName,
      artists: track.artists,
      uploaderName: track.uploaderName ?? null,
      isOfficialArtist: Boolean(track.isOfficialArtist),
      albumTitle: track.albumTitle ?? null,
      durationMs: track.durationMs,
      isrc: track.isrc ?? null,
      explicit: track.explicit ?? null,
      releaseDate: track.releaseDate ?? null,
      artworkUrl: track.artworkUrl ?? null,
      bitrateKbps: isDeezer && track.isPlayable ? 128 : null,
      metadataSource: provider,
      originalMetadata: {
        provider,
        externalId: track.externalId,
        title: track.title,
        artistName: track.artistName,
        ...(track.uploaderName ? { uploaderName: track.uploaderName } : {}),
        albumTitle: track.albumTitle ?? null,
        durationMs: track.durationMs,
        isPlayable: isFullPlayable,
        isPreviewOnly: !isFullPlayable && Boolean(track.isPreviewOnly || track.hasPreviewOnlyPlayback),
        isAvailable: track.isAvailable,
      },
    });
  }

  /**
   * Idempotent repeatable backfill for any unmapped legacy Track / TrackSource / MediaAsset / HotCacheEntry records.
   */
  public async backfillLegacyCatalog(): Promise<LegacyBackfillReport> {
    const report: LegacyBackfillReport = {
      mappedTracks: 0,
      mappedAssets: 0,
      linkedMediaAssets: 0,
      linkedHotCache: 0,
      unmappedTrackIds: [],
      ambiguousMatches: [],
    };

    if (!this.trackRepo || !this.trackSourceRepo) {
      return report;
    }

    const tracks = await this.trackRepo.find({
      relations: ['sources', 'sources.mediaAsset'],
      order: { createdAt: 'ASC' },
    });

    for (const track of tracks) {
      const primarySource = track.sources?.[0];
      if (!primarySource) {
        report.unmappedTrackIds.push(track.id);
        continue;
      }

      const provider = (primarySource.provider || 'unknown').toLowerCase();
      const providerTrackId =
        primarySource.externalId ||
        (primarySource.telegramChatId && primarySource.telegramMessageId
          ? `${primarySource.telegramChatId}:${primarySource.telegramMessageId}`
          : primarySource.id);

      const isVault = provider === 'telegram_vault';
      const ma = primarySource.mediaAsset;

      const { canonicalTrack, asset } = await this.upsertProviderTrackAsset({
        provider,
        providerTrackId,
        legacyTrackId: track.id,
        sourceKind: isVault
          ? TrackAssetSourceKind.VaultObject
          : ma
            ? TrackAssetSourceKind.StoredMedia
            : TrackAssetSourceKind.ExternalTrack,
        assetType: isVault
          ? 'vault'
          : ma?.assetType || 'external_stream',
        availabilityState:
          primarySource.status === 'broken'
            ? TrackAssetAvailabilityState.Unavailable
            : TrackAssetAvailabilityState.Available,
        playbackCapability: TrackAssetPlaybackCapability.Stream,
        title: track.title,
        artistName: track.artistName || 'Unknown Artist',
        albumTitle: track.albumTitle,
        durationMs: ma?.durationMs || track.durationMs,
        isrc: track.isrc,
        artworkUrl: track.coverUrl,
        codec: ma?.codec ?? null,
        format: track.audioFormat,
        bitrateKbps: track.bitrateKbps,
        fileSizeBytes: ma?.fileSizeBytes ?? null,
        storageBackend: ma?.storageBackend ?? null,
        storageKey: ma?.storageKey ?? null,
        mediaAssetId: ma?.id ?? null,
        verificationState:
          ma?.verificationStatus === 'verified'
            ? TrackAssetVerificationState.Verified
            : ma?.verificationStatus === 'failed'
              ? TrackAssetVerificationState.Failed
              : TrackAssetVerificationState.Unverified,
        metadataSource: 'legacy_backfill',
      });

      if (!track.canonicalTrackId) {
        await this.trackRepo.update(
          { id: track.id },
          { canonicalTrackId: canonicalTrack.id },
        );
        report.mappedTracks += 1;
      }
      report.mappedAssets += 1;

      if (ma && this.mediaAssetRepo && (!ma.canonicalTrackId || !ma.trackAssetId)) {
        await this.mediaAssetRepo.update(
          { id: ma.id },
          { canonicalTrackId: canonicalTrack.id, trackAssetId: asset.id },
        );
        report.linkedMediaAssets += 1;
      }
    }

    if (this.hotCacheRepo) {
      const entries = await this.hotCacheRepo.find();
      for (const hc of entries) {
        const asset = await this.assetRepo.findOne({
          where: {
            provider: hc.provider.toLowerCase(),
            providerTrackId: hc.externalId,
          },
        });
        if (asset) {
          if (!hc.canonicalTrackId || !hc.trackAssetId) {
            await this.hotCacheRepo.update(
              { id: hc.id },
              { canonicalTrackId: asset.canonicalTrackId, trackAssetId: asset.id },
            );
            report.linkedHotCache += 1;
          }
          if (!asset.hotCacheEntryId) {
            await this.assetRepo.update(
              { id: asset.id },
              {
                hotCacheEntryId: hc.id,
                storageBackend: hc.storageBackend,
                storageKey: hc.storageKey,
              },
            );
          }
        }
      }
    }

    return report;
  }

  public toSanitizedAssetDto(asset: TrackAsset): SanitizedTrackAssetDto {
    return {
      id: asset.id,
      canonicalTrackId: asset.canonicalTrackId,
      legacyTrackId: asset.legacyTrackId ?? null,
      sourceKind: asset.sourceKind,
      provider: asset.provider,
      providerTrackId: asset.providerTrackId,
      providerUrl: this.sanitizeProviderUrl(asset.providerUrl),
      assetType: asset.assetType,
      availabilityState: asset.availabilityState,
      playbackCapability: asset.playbackCapability,
      durationMs: asset.durationMs ?? null,
      codec: asset.codec ?? null,
      format: asset.format ?? null,
      bitrateKbps: asset.bitrateKbps ?? null,
      fileSizeBytes: asset.fileSizeBytes ?? null,
      storageBackend: asset.storageBackend ?? null,
      mediaAssetId: asset.mediaAssetId ?? null,
      hotCacheEntryId: asset.hotCacheEntryId ?? null,
      verificationState: asset.verificationState,
      matchConfidence: asset.matchConfidence,
      matchReason: asset.matchReason ?? null,
      lastVerifiedAt: asset.lastVerifiedAt ? asset.lastVerifiedAt.toISOString() : null,
      lastAccessedAt: asset.lastAccessedAt ? asset.lastAccessedAt.toISOString() : null,
    };
  }

  public toSanitizedDto(track: CanonicalTrack): SanitizedCanonicalTrackDto {
    const assets = Array.isArray(track.assets)
      ? track.assets.map((a) => this.toSanitizedAssetDto(a))
      : [];
    const isAvailable = assets.some(
      (a) =>
        a.availabilityState !== TrackAssetAvailabilityState.Unavailable &&
        a.availabilityState !== TrackAssetAvailabilityState.RegionBlocked,
    );
    const isPlayable = assets.some(
      (a) =>
        a.availabilityState !== TrackAssetAvailabilityState.Unavailable &&
        a.availabilityState !== TrackAssetAvailabilityState.RegionBlocked &&
        a.playbackCapability !== TrackAssetPlaybackCapability.None &&
        a.playbackCapability !== TrackAssetPlaybackCapability.MetadataOnly,
    );

    return {
      id: track.id,
      title: track.title,
      primaryArtist: track.primaryArtist,
      artists:
        Array.isArray(track.artists) && track.artists.length > 0
          ? track.artists
          : [track.primaryArtist],
      albumTitle: track.albumTitle ?? null,
      durationMs: track.durationMs,
      isrc: track.isrc ?? null,
      explicit: track.explicit ?? null,
      releaseDate: track.releaseDate ?? null,
      artworkUrl: track.artworkUrl ?? null,
      versionType: track.versionType,
      versionMarkers: Array.isArray(track.versionMarkers) ? track.versionMarkers : [],
      metadataSource: track.metadataSource ?? null,
      metadataConfidence: track.metadataConfidence,
      isPlayable,
      isAvailable,
      assets,
      createdAt: track.createdAt ? track.createdAt.toISOString() : new Date().toISOString(),
      updatedAt: track.updatedAt ? track.updatedAt.toISOString() : new Date().toISOString(),
    };
  }

  private sanitizeProviderUrl(url?: string | null): string | null {
    if (!url || typeof url !== 'string') return null;
    try {
      const parsed = new URL(url);
      // Never persist temporary signed URLs or credential query strings as permanent asset URLs
      const lower = parsed.search.toLowerCase();
      if (
        lower.includes('x-amz-signature') ||
        lower.includes('signature=') ||
        lower.includes('token=') ||
        lower.includes('arl=')
      ) {
        return `${parsed.origin}${parsed.pathname}`;
      }
      return url;
    } catch {
      return null;
    }
  }

  /**
   * Applies verified high-confidence (>= 0.85) Deezer catalog metadata to an existing
   * CanonicalTrack without overwriting curated/manual/vault identities or altering playability.
   */
  public async applyVerifiedDeezerEnrichment(
    canonicalTrackId: string,
    deezerTrack: NormalizedTrack,
    matchConfidence: number,
  ): Promise<CanonicalTrack | null> {
    if (!canonicalTrackId || !deezerTrack || matchConfidence < 0.85) {
      return null;
    }
    const canonical = await this.canonicalRepo.findOne({
      where: { id: canonicalTrackId },
    });
    if (!canonical) return null;

    const currentSource = String(canonical.metadataSource || '').toLowerCase();
    const isProtectedSource =
      currentSource === 'vault' || currentSource === 'manual' || currentSource === 'admin';
    const isProvisionalSource =
      !currentSource ||
      currentSource === 'youtube' ||
      currentSource === 'soundcloud' ||
      currentSource === 'audius' ||
      currentSource === 'jamendo';

    let dirty = false;

    if (!isProtectedSource) {
      const incomingArt = deezerTrack.artworkUrl?.trim() || null;
      const existingArt = canonical.artworkUrl?.trim() || null;
      const shouldUpgradeArtwork =
        Boolean(incomingArt) &&
        (!existingArt ||
          existingArt.includes('i.ytimg.com') ||
          existingArt.includes('ytimg.com') ||
          (isProvisionalSource && !existingArt.includes('dzcdn.net')));
      if (shouldUpgradeArtwork && incomingArt && incomingArt !== existingArt) {
        canonical.artworkUrl = incomingArt;
        dirty = true;
      }

      if (deezerTrack.isrc && (!canonical.isrc || isProvisionalSource)) {
        const cleanIsrc = deezerTrack.isrc.trim().toUpperCase();
        if (cleanIsrc && cleanIsrc !== canonical.isrc) {
          canonical.isrc = cleanIsrc;
          dirty = true;
        }
      }

      if (deezerTrack.albumTitle && (!canonical.albumTitle || isProvisionalSource)) {
        const cleanAlbum = deezerTrack.albumTitle.trim();
        if (cleanAlbum && cleanAlbum !== canonical.albumTitle) {
          canonical.albumTitle = cleanAlbum;
          dirty = true;
        }
      }

      if (deezerTrack.releaseDate && (!canonical.releaseDate || isProvisionalSource)) {
        const cleanRelease = deezerTrack.releaseDate.trim();
        if (cleanRelease && cleanRelease !== canonical.releaseDate) {
          canonical.releaseDate = cleanRelease;
          dirty = true;
        }
      }

      if (typeof deezerTrack.explicit === 'boolean' && canonical.explicit === null) {
        canonical.explicit = deezerTrack.explicit;
        dirty = true;
      }

      if (canonical.durationMs <= 0 && deezerTrack.durationMs > 0) {
        canonical.durationMs = deezerTrack.durationMs;
        dirty = true;
      }

      if (isProvisionalSource && matchConfidence >= 0.85) {
        const parsed = this.matcher.parseIdentity({
          title: deezerTrack.title,
          artistName: deezerTrack.artistName,
          artists: deezerTrack.artists,
          isOfficialArtist: true,
          provider: 'deezer',
          explicit: deezerTrack.explicit ?? null,
        });
        if (parsed.baseTitle && parsed.primaryArtist) {
          if (
            canonical.title !== parsed.baseTitle ||
            canonical.primaryArtist !== parsed.primaryArtist
          ) {
            canonical.title = parsed.baseTitle;
            canonical.normalizedTitle = parsed.normalizedTitle;
            canonical.primaryArtist = parsed.primaryArtist;
            canonical.normalizedArtist = parsed.normalizedArtist;
            canonical.artists = parsed.artists;
            canonical.versionType = parsed.versionType;
            canonical.versionMarkers = parsed.versionMarkers;
            dirty = true;
          }
        }
        canonical.metadataSource = 'deezer';
        canonical.metadataConfidence = Math.max(
          Number(canonical.metadataConfidence || 0),
          Math.min(1, Number(matchConfidence.toFixed(2))),
        );
        dirty = true;
      }
    }

    if (dirty) {
      await this.canonicalRepo.save(canonical).catch(() => {});
    }

    // Record metadata-only Deezer TrackAsset link if not already bound elsewhere
    if (deezerTrack.externalId) {
      const cleanExternalId = String(deezerTrack.externalId).trim();
      const existingDzAsset = await this.assetRepo
        .findOne({
          where: { provider: 'deezer', providerTrackId: cleanExternalId },
        })
        .catch(() => null);
      if (!existingDzAsset) {
        await this.assetRepo
          .save(
            this.assetRepo.create({
              canonicalTrackId: canonical.id,
              legacyTrackId: null,
              sourceKind: TrackAssetSourceKind.CatalogMetadata,
              provider: 'deezer',
              providerTrackId: cleanExternalId,
              providerUrl: `https://www.deezer.com/track/${cleanExternalId}`,
              assetType: 'metadata',
              availabilityState: TrackAssetAvailabilityState.PreviewOnly,
              playbackCapability: TrackAssetPlaybackCapability.MetadataOnly,
              durationMs: deezerTrack.durationMs ?? null,
              codec: null,
              format: null,
              bitrateKbps: null,
              verificationState: TrackAssetVerificationState.Verified,
              matchConfidence: Math.min(1, Number(matchConfidence.toFixed(2))),
              matchReason: 'deezer_background_enrichment',
              lastVerifiedAt: new Date(),
              originalMetadata: {
                provider: 'deezer',
                externalId: cleanExternalId,
                title: deezerTrack.title,
                artistName: deezerTrack.artistName,
                albumTitle: deezerTrack.albumTitle ?? null,
                durationMs: deezerTrack.durationMs,
                isPlayable: false,
                isPreviewOnly: true,
              },
            }),
          )
          .catch(() => {});
      }
    }

    return canonical;
  }

  private async enrichCanonicalIfMissing(
    canonical: CanonicalTrack,
    input: UpsertProviderAssetInput,
  ): Promise<void> {
    let dirty = false;
    if (!canonical.isrc && input.isrc) {
      canonical.isrc = input.isrc.trim().toUpperCase();
      dirty = true;
    }
    if (!canonical.artworkUrl && input.artworkUrl) {
      canonical.artworkUrl = input.artworkUrl;
      dirty = true;
    }
    if (!canonical.albumTitle && input.albumTitle) {
      canonical.albumTitle = input.albumTitle;
      dirty = true;
    }
    if (!canonical.releaseDate && input.releaseDate) {
      canonical.releaseDate = input.releaseDate;
      dirty = true;
    }
    if (canonical.durationMs === 0 && input.durationMs && input.durationMs > 0) {
      canonical.durationMs = input.durationMs;
      dirty = true;
    }
    if (canonical.explicit === null && typeof input.explicit === 'boolean') {
      canonical.explicit = input.explicit;
      dirty = true;
    }
    if (canonical.metadataSource !== 'deezer') {
      const cleaned = resolveConservativeArtistTitle({
        title: input.title,
        artistName: input.artistName,
        uploaderName: input.uploaderName,
        isOfficialArtist: input.isOfficialArtist,
        isTopicChannel: input.isTopicChannel,
        provider: input.provider,
      });
      if (
        cleaned.splitApplied &&
        cleaned.confidence === 'high' &&
        cleaned.uploaderName &&
        canonical.primaryArtist.toLowerCase() === cleaned.uploaderName.toLowerCase() &&
        cleaned.primaryArtist.toLowerCase() !== cleaned.uploaderName.toLowerCase()
      ) {
        const healedParsed = this.matcher.parseIdentity({
          title: input.title,
          artistName: input.artistName,
          artists: input.artists,
          uploaderName: input.uploaderName,
          isOfficialArtist: input.isOfficialArtist,
          isTopicChannel: input.isTopicChannel,
          provider: input.provider,
        });
        canonical.title = healedParsed.baseTitle;
        canonical.normalizedTitle = healedParsed.normalizedTitle;
        canonical.primaryArtist = healedParsed.primaryArtist;
        canonical.normalizedArtist = healedParsed.normalizedArtist;
        canonical.artists = healedParsed.artists;
        canonical.versionType = healedParsed.versionType;
        canonical.versionMarkers = healedParsed.versionMarkers;
        dirty = true;
      }
    }
    if (dirty) {
      await this.canonicalRepo.save(canonical).catch(() => {});
    }
  }
}
