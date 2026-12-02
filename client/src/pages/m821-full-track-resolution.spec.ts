import { describe, it, expect, vi, beforeEach } from 'vitest';
import { catalogApi } from '../api/catalog.api';
import { playbackService } from '../services/playback.service';

describe('M8.2.1 Full-Track Catalog Resolution & Collection Playback', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves a preview-only catalog track to a full playable source while preserving catalog metadata', async () => {
    vi.spyOn(catalogApi, 'resolveCanonicalTrack').mockResolvedValue({
      canonicalTrackId: 'ct-1',
      status: 'resolved',
      playable: true,
      isPreviewOnly: false,
      preferredTrackId: null,
      preferredProvider: 'youtube',
      preferredExternalId: 'ZmDBbnmKpqQ',
      sourceKind: 'provider',
      reason: 'Resolved full-length audio from YouTube',
      cached: false,
    });

    const resolved = await playbackService.resolveCatalogTrackForPlayback({
      id: 'deezer:1200',
      canonicalTrackId: 'ct-1',
      title: 'drivers license',
      artistName: 'Olivia Rodrigo',
      albumTitle: 'SOUR',
      durationMs: 242_000,
      provider: 'deezer',
      externalId: '1200',
      isPlayable: false,
      isPreviewOnly: true,
    });

    expect(resolved.isPlayable).toBe(true);
    expect(resolved.isPreviewOnly).toBe(false);
    expect(resolved.preferredProvider).toBe('youtube');
    expect(resolved.preferredExternalId).toBe('ZmDBbnmKpqQ');
    expect(resolved.title).toBe('drivers license');
    expect(resolved.artistName).toBe('Olivia Rodrigo');
    expect(resolved.albumTitle).toBe('SOUR');
  });

  it('Play All resolves batch tracks, skips unavailable tracks, and preserves original order', async () => {
    vi.spyOn(catalogApi, 'resolveCanonicalBatch').mockResolvedValue({
      results: [
        {
          canonicalTrackId: 'ct-1',
          status: 'unavailable',
          playable: false,
          isPreviewOnly: true,
          preferredTrackId: null,
          preferredProvider: null,
          preferredExternalId: null,
          sourceKind: null,
          reason: 'No match',
          cached: false,
        },
        {
          canonicalTrackId: 'ct-2',
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: null,
          preferredProvider: 'youtube',
          preferredExternalId: 'yt-2',
          sourceKind: 'provider',
          reason: 'OK',
          cached: false,
        },
        {
          canonicalTrackId: 'ct-3',
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: null,
          preferredProvider: 'soundcloud',
          preferredExternalId: 'sc-3',
          sourceKind: 'provider',
          reason: 'OK',
          cached: false,
        },
      ],
    });

    const playSpy = vi.spyOn(playbackService, 'playTrack').mockResolvedValue(true);

    const started = await playbackService.playTrackCollection(
      [
        { id: 'deezer:1', canonicalTrackId: 'ct-1', title: 'Track 1', artistName: 'A', durationMs: 200000, isPlayable: false },
        { id: 'deezer:2', canonicalTrackId: 'ct-2', title: 'Track 2', artistName: 'A', durationMs: 210000, isPlayable: false },
        { id: 'deezer:3', canonicalTrackId: 'ct-3', title: 'Track 3', artistName: 'A', durationMs: 220000, isPlayable: false },
      ],
      undefined,
      { shuffle: false },
    );

    expect(started).toBe(true);
    expect(playSpy).toHaveBeenCalledTimes(1);
    const [firstTrack, , queueList] = playSpy.mock.calls[0];
    expect(firstTrack.canonicalTrackId).toBe('ct-2');
    expect(queueList?.map((t) => t.canonicalTrackId)).toEqual(['ct-2', 'ct-3']);
  });
});
