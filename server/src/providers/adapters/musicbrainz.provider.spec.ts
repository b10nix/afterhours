import { MusicBrainzProvider } from './musicbrainz.provider';

describe('MusicBrainzProvider', () => {
  let provider: MusicBrainzProvider;

  beforeEach(() => {
    provider = new MusicBrainzProvider();
  });

  it('reports metadata-only capabilities with canStream: false', () => {
    expect(provider.id).toBe('musicbrainz');
    expect(provider.isEnabled()).toBe(true);

    const caps = provider.getCapabilities();
    expect(caps.canSearchTracks).toBe(true);
    expect(caps.canStream).toBe(false); // Explicitly non-streaming
    expect(caps.canSeek).toBe(false);
  });

  it('normalizes tracks with isPlayable: false', async () => {
    const mockResponse = {
      recordings: [
        {
          id: 'mb_rec_001',
          title: 'Paranoid Android',
          length: 387000,
          'artist-credit': [{ name: 'Radiohead', artist: { id: 'rh_01' } }],
          releases: [{ id: 'rel_01', title: 'OK Computer' }],
        },
      ],
    };

    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue(mockResponse),
    } as any);

    try {
      const tracks = await provider.searchTracks('Paranoid Android');
      expect(tracks).toHaveLength(1);
      const track = tracks[0];
      expect(track.id).toBe('musicbrainz:mb_rec_001');
      expect(track.title).toBe('Paranoid Android');
      expect(track.artistName).toBe('Radiohead');
      expect(track.albumTitle).toBe('OK Computer');
      expect(track.isPlayable).toBe(false); // Explicitly unplayable
      expect(track.sourceAttribution).toContain('MusicBrainz');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('returns null for resolvePlayback', async () => {
    const res = await provider.resolvePlayback('mb_rec_001');
    expect(res).toBeNull();
  });
});
