/**
 * Audius Music Provider Adapter
 * Milestone 6.2 — External Music Discovery & Direct Streaming Resolver
 *
 * Implements legal, public, decentralized music discovery and direct streaming.
 * Integrates with official Audius API (v1).
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  IMusicProvider,
  NormalizedArtist,
  NormalizedTrack,
  ProviderCapabilities,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';
import { UrlValidator } from '../security/url-validator';

export const ALLOWED_AUDIUS_HOSTS = [
  '.audius.co',
  '.audius.org',
  '.audiusindex.org',
  '.figment.io',
  '.monophonic.digital',
  '.open-audio-validator.com',
  '.r2.cloudflarestorage.com',
  '.cloudflare.com',
];

@Injectable()
export class AudiusProvider implements IMusicProvider {
  private readonly logger = new Logger(AudiusProvider.name);
  public readonly id = 'audius';
  public readonly name = 'Audius';
  private readonly baseUrl = 'https://api.audius.co/v1';
  private readonly appName = 'Afterhours';

  public isEnabled(): boolean {
    return true;
  }

  public getCapabilities(): ProviderCapabilities {
    return {
      canSearchTracks: true,
      canSearchArtists: true,
      canSearchAlbums: false,
      canGetTrackDetails: true,
      canStream: true,
      canSeek: true,
      requiresAuth: false,
    };
  }

  public async searchTracks(query: string, limit = 20): Promise<NormalizedTrack[]> {
    if (!query || !query.trim()) return [];

    const url = `${this.baseUrl}/tracks/search?query=${encodeURIComponent(query.trim())}&limit=${Math.min(limit, 50)}&app_name=${this.appName}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);

      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timeout);

        if (!res.ok) {
          this.logger.warn(`Audius search returned HTTP ${res.status}: ${res.statusText}`);
          return [];
        }

        const json = await res.json();
        const items = Array.isArray(json?.data) ? json.data : [];

        return items
          .filter((t: any) => t && t.id && t.is_streamable !== false)
          .map((t: any) => this.mapTrack(t));
      } catch (err: unknown) {
        clearTimeout(timeout);
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Audius search failed for "${query}": ${msg}`);
        return [];
      }
    }
    return [];
  }

  public async searchArtists(query: string, limit = 10): Promise<NormalizedArtist[]> {
    if (!query || !query.trim()) return [];

    const url = `${this.baseUrl}/users/search?query=${encodeURIComponent(query.trim())}&limit=${Math.min(limit, 30)}&app_name=${this.appName}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeout);

      if (!res.ok) return [];

      const json = await res.json();
      const items = Array.isArray(json?.data) ? json.data : [];

      return items.map((u: any) => ({
        id: `audius:user_${u.id}`,
        provider: 'audius',
        externalId: String(u.id),
        name: u.name || u.handle || 'Unknown Artist',
        bio: u.bio || undefined,
        artworkUrl: u.profile_picture?.['480x480'] || u.profile_picture?.['150x150'] || undefined,
        sourceAttribution: 'Audius',
      }));
    } catch {
      clearTimeout(timeout);
      return [];
    }
  }

  public async getTrackDetails(externalId: string): Promise<NormalizedTrack | null> {
    if (!externalId) return null;

    const url = `${this.baseUrl}/tracks/${encodeURIComponent(externalId)}?app_name=${this.appName}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeout);

      if (!res.ok) return null;

      const json = await res.json();
      const t = json?.data;
      if (!t || !t.id) return null;

      return this.mapTrack(t);
    } catch (err: unknown) {
      clearTimeout(timeout);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Audius getTrackDetails failed for ${externalId}: ${msg}`);
      return null;
    }
  }

  public async resolvePlayback(externalId: string): Promise<ResolvedPlaybackSource | null> {
    if (!externalId) return null;

    const initialStreamUrl = `${this.baseUrl}/tracks/${encodeURIComponent(externalId)}/stream?app_name=${this.appName}`;

    try {
      // Securely follow redirect chain while validating each hop against permitted hosts & SSRF
      const directUrl = await UrlValidator.resolveSafeRedirectUrl(
        initialStreamUrl,
        ALLOWED_AUDIUS_HOSTS,
      );

      return {
        sourceType: 'url',
        uri: directUrl,
        bitrateKbps: 320,
        seekable: true,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Audius resolvePlayback failed for ${externalId}: ${msg}`);
      return null;
    }
  }

  private mapTrack(t: any): NormalizedTrack {
    const artwork =
      t.artwork?.['480x480'] ||
      t.artwork?.['150x150'] ||
      t.artwork?.['1000x1000'] ||
      undefined;

    return {
      id: `audius:${t.id}`,
      provider: 'audius',
      externalId: String(t.id),
      title: t.title || 'Untitled Track',
      artistName: t.user?.name || t.user?.handle || 'Unknown Artist',
      artistId: t.user?.id ? String(t.user.id) : undefined,
      albumTitle: t.album_title || undefined,
      durationMs: Math.round((t.duration || 0) * 1000),
      artworkUrl: artwork,
      releaseDate: t.release_date || undefined,
      sourceAttribution: 'Audius',
      isPlayable: true,
      isAvailable: true,
      playbackCapabilities: {
        streamType: 'direct_url',
        seekable: true,
      },
    };
  }
}
