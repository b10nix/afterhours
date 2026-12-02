/**
 * Jamendo Provider Adapter
 * Milestone 6.2 — External Music Discovery & Direct Streaming Resolver
 *
 * Implements credential-gated provider integration.
 * Requires JAMENDO_CLIENT_ID in server environment.
 * If credentials are absent, isEnabled() returns false and the adapter is cleanly disabled.
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IMusicProvider,
  NormalizedTrack,
  ProviderCapabilities,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';
import { UrlValidator } from '../security/url-validator';

export const ALLOWED_JAMENDO_HOSTS = ['.jamendo.com'];

@Injectable()
export class JamendoProvider implements IMusicProvider {
  private readonly logger = new Logger(JamendoProvider.name);
  public readonly id = 'jamendo';
  public readonly name = 'Jamendo';
  private readonly clientId: string | null;

  constructor(private readonly configService: ConfigService) {
    this.clientId =
      process.env.JAMENDO_CLIENT_ID ||
      this.configService.get<string>('JAMENDO_CLIENT_ID') ||
      null;
  }

  public isEnabled(): boolean {
    return Boolean(this.clientId && this.clientId.trim().length > 0);
  }

  public getCapabilities(): ProviderCapabilities {
    return {
      canSearchTracks: true,
      canSearchArtists: true,
      canSearchAlbums: true,
      canGetTrackDetails: true,
      canStream: true,
      canSeek: true,
      requiresAuth: true,
    };
  }

  public async searchTracks(query: string, limit = 20): Promise<NormalizedTrack[]> {
    if (!this.isEnabled() || !query?.trim()) return [];

    const url = `https://api.jamendo.com/v3.0/tracks/?client_id=${this.clientId}&format=json&limit=${limit}&namesearch=${encodeURIComponent(query.trim())}&include=musicinfo`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (!res.ok) return [];

      const json = await res.json();
      const results = Array.isArray(json?.results) ? json.results : [];

      return results.map((t: any) => ({
        id: `jamendo:${t.id}`,
        provider: 'jamendo',
        externalId: String(t.id),
        title: t.name || 'Untitled',
        artistName: t.artist_name || 'Unknown Artist',
        artistId: t.artist_id ? String(t.artist_id) : undefined,
        albumTitle: t.album_name || undefined,
        albumId: t.album_id ? String(t.album_id) : undefined,
        durationMs: (t.duration || 0) * 1000,
        artworkUrl: t.image || t.album_image || undefined,
        sourceAttribution: 'Jamendo (CC)',
        isPlayable: Boolean(t.audio),
        isAvailable: true,
        playbackCapabilities: {
          streamType: 'direct_url',
          seekable: true,
        },
      }));
    } catch (err: unknown) {
      clearTimeout(timeout);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Jamendo search failed: ${msg}`);
      return [];
    }
  }

  public async getTrackDetails(externalId: string): Promise<NormalizedTrack | null> {
    if (!this.isEnabled() || !externalId) return null;

    const url = `https://api.jamendo.com/v3.0/tracks/?client_id=${this.clientId}&format=json&id=${encodeURIComponent(externalId)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (!res.ok) return null;

      const json = await res.json();
      const t = json?.results?.[0];
      if (!t) return null;

      return {
        id: `jamendo:${t.id}`,
        provider: 'jamendo',
        externalId: String(t.id),
        title: t.name || 'Untitled',
        artistName: t.artist_name || 'Unknown Artist',
        albumTitle: t.album_name || undefined,
        durationMs: (t.duration || 0) * 1000,
        artworkUrl: t.image || undefined,
        sourceAttribution: 'Jamendo (CC)',
        isPlayable: Boolean(t.audio),
        isAvailable: true,
        playbackCapabilities: {
          streamType: 'direct_url',
          seekable: true,
        },
      };
    } catch {
      clearTimeout(timeout);
      return null;
    }
  }

  public async resolvePlayback(externalId: string): Promise<ResolvedPlaybackSource | null> {
    if (!this.isEnabled() || !externalId) return null;

    const track = await this.getTrackDetails(externalId);
    if (!track) return null;

    // Fetch direct audio url from Jamendo API
    const url = `https://api.jamendo.com/v3.0/tracks/file/?client_id=${this.clientId}&id=${encodeURIComponent(externalId)}&audioformat=mp32`;

    try {
      const directUrl = await UrlValidator.resolveSafeRedirectUrl(url, ALLOWED_JAMENDO_HOSTS);
      return {
        sourceType: 'url',
        uri: directUrl,
        bitrateKbps: 192,
        seekable: true,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Jamendo resolvePlayback failed for ${externalId}: ${msg}`);
      return null;
    }
  }
}
