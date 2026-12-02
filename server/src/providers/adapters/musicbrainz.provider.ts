/**
 * MusicBrainz Provider Adapter
 * Milestone 6.2 — External Music Discovery & Direct Streaming Resolver
 *
 * Implements open metadata discovery from the public MusicBrainz encyclopedia.
 * Explicitly provides search/metadata capability WITHOUT direct streaming capability,
 * demonstrating strict capability separation and honest playability reporting.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  IMusicProvider,
  NormalizedTrack,
  ProviderCapabilities,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';

@Injectable()
export class MusicBrainzProvider implements IMusicProvider {
  private readonly logger = new Logger(MusicBrainzProvider.name);
  public readonly id = 'musicbrainz';
  public readonly name = 'MusicBrainz';
  private readonly baseUrl = 'https://musicbrainz.org/ws/2';

  public isEnabled(): boolean {
    return true;
  }

  public getCapabilities(): ProviderCapabilities {
    return {
      canSearchTracks: true,
      canSearchArtists: true,
      canSearchAlbums: true,
      canGetTrackDetails: true,
      canStream: false, // Explicitly false: metadata discovery only
      canSeek: false,
      requiresAuth: false,
    };
  }

  public async searchTracks(query: string, limit = 10): Promise<NormalizedTrack[]> {
    if (!query || !query.trim()) return [];

    const url = `${this.baseUrl}/recording?query=${encodeURIComponent(query.trim())}&fmt=json&limit=${Math.min(limit, 20)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Afterhours/2.0 ( contact@afterhours.local )',
        },
      });
      clearTimeout(timeout);

      if (!res.ok) return [];

      const json = await res.json();
      const recordings = Array.isArray(json?.recordings) ? json.recordings : [];

      return recordings
        .filter((r: any) => r && r.id && r.title)
        .map((r: any) => ({
          id: `musicbrainz:${r.id}`,
          provider: 'musicbrainz',
          externalId: r.id,
          title: r.title,
          artistName: r['artist-credit']?.[0]?.name || 'Unknown Artist',
          artistId: r['artist-credit']?.[0]?.artist?.id,
          albumTitle: r.releases?.[0]?.title || undefined,
          albumId: r.releases?.[0]?.id,
          durationMs: r.length || 0,
          sourceAttribution: 'MusicBrainz (Metadata)',
          isPlayable: false, // Search only — no playable stream
          isAvailable: true,
          playbackCapabilities: {
            streamType: 'none',
            seekable: false,
          },
        }));
    } catch (err: unknown) {
      clearTimeout(timeout);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`MusicBrainz search failed for "${query}": ${msg}`);
      return [];
    }
  }

  public async getTrackDetails(externalId: string): Promise<NormalizedTrack | null> {
    if (!externalId) return null;

    const url = `${this.baseUrl}/recording/${encodeURIComponent(externalId)}?fmt=json&inc=releases+artists`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Afterhours/2.0 ( contact@afterhours.local )',
        },
      });
      clearTimeout(timeout);

      if (!res.ok) return null;

      const r = await res.json();
      if (!r || !r.id) return null;

      return {
        id: `musicbrainz:${r.id}`,
        provider: 'musicbrainz',
        externalId: r.id,
        title: r.title,
        artistName: r['artist-credit']?.[0]?.name || 'Unknown Artist',
        albumTitle: r.releases?.[0]?.title || undefined,
        durationMs: r.length || 0,
        sourceAttribution: 'MusicBrainz (Metadata)',
        isPlayable: false,
        isAvailable: true,
        playbackCapabilities: {
          streamType: 'none',
          seekable: false,
        },
      };
    } catch {
      clearTimeout(timeout);
      return null;
    }
  }

  public async resolvePlayback(_externalId: string): Promise<ResolvedPlaybackSource | null> {
    // MusicBrainz does not host audio streams
    return null;
  }
}
