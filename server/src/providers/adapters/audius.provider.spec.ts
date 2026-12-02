import { AudiusProvider } from './audius.provider';

describe('AudiusProvider', () => {
  let provider: AudiusProvider;

  beforeEach(() => {
    provider = new AudiusProvider();
  });

  it('reports correct metadata and capabilities', () => {
    expect(provider.id).toBe('audius');
    expect(provider.name).toBe('Audius');
    expect(provider.isEnabled()).toBe(true);

    const caps = provider.getCapabilities();
    expect(caps.canSearchTracks).toBe(true);
    expect(caps.canStream).toBe(true);
    expect(caps.canSeek).toBe(true);
    expect(caps.requiresAuth).toBe(false);
  });

  it('normalizes search tracks from Audius API response', async () => {
    const mockApiResponse = {
      data: [
        {
          id: 'test_123',
          title: 'Midnight Echoes',
          duration: 185,
          is_streamable: true,
          user: { id: 456, name: 'Aurora Artist', handle: 'aurora' },
          album_title: 'Nocturnal Waves',
          artwork: {
            '480x480': 'https://creatornode.audius.co/art/480.jpg',
          },
        },
        {
          id: 'unstreamable_456',
          title: 'Blocked Track',
          duration: 120,
          is_streamable: false, // Should be filtered out
          user: { name: 'Blocked User' },
        },
      ],
    };

    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue(mockApiResponse),
    } as any);

    try {
      const tracks = await provider.searchTracks('echoes', 10);
      expect(tracks).toHaveLength(1);
      const track = tracks[0];
      expect(track.id).toBe('audius:test_123');
      expect(track.provider).toBe('audius');
      expect(track.externalId).toBe('test_123');
      expect(track.title).toBe('Midnight Echoes');
      expect(track.artistName).toBe('Aurora Artist');
      expect(track.albumTitle).toBe('Nocturnal Waves');
      expect(track.durationMs).toBe(185000);
      expect(track.artworkUrl).toBe('https://creatornode.audius.co/art/480.jpg');
      expect(track.isPlayable).toBe(true);
      expect(track.playbackCapabilities.seekable).toBe(true);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('handles search API failure gracefully without throwing', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockRejectedValue(new Error('Network timeout'));

    try {
      const tracks = await provider.searchTracks('failing query');
      expect(tracks).toEqual([]);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
