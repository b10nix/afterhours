import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Album, Artist, Genre, Track } from '../database/entities';
import { CatalogService } from './catalog.service';

describe('CatalogService', () => {
  let service: CatalogService;

  const mockTrack = {
    id: 'track-1',
    title: 'Love Me Not',
    durationMs: 213000,
    artistName: 'Ravyn Lenae',
    albumTitle: 'Love Me Not / Love Is Blind',
    artist: { id: 'artist-1', name: 'Ravyn Lenae' },
    album: { id: 'album-1', title: 'Love Me Not / Love Is Blind' },
  };

  const mockArtist = {
    id: 'artist-1',
    name: 'Ravyn Lenae',
    nameNormalized: 'ravyn lenae',
    tracks: [mockTrack],
    albums: [],
  };

  const mockAlbum = {
    id: 'album-1',
    title: 'Love Me Not / Love Is Blind',
    titleNormalized: 'love me not / love is blind',
    artistId: 'artist-1',
    tracks: [mockTrack],
  };

  const mockGenre = {
    id: 'genre-1',
    name: 'R&B',
    nameNormalized: 'r&b',
  };

  const mockTrackRepo = {
    findAndCount: jest.fn().mockResolvedValue([[mockTrack], 1]),
    findOne: jest.fn().mockImplementation(({ where: { id } }) => {
      if (id === 'track-1') return Promise.resolve(mockTrack);
      return Promise.resolve(null);
    }),
  };

  const mockArtistRepo = {
    findAndCount: jest.fn().mockResolvedValue([[mockArtist], 1]),
    findOne: jest.fn().mockImplementation(({ where: { id } }) => {
      if (id === 'artist-1') return Promise.resolve(mockArtist);
      return Promise.resolve(null);
    }),
  };

  const mockAlbumRepo = {
    findAndCount: jest.fn().mockResolvedValue([[mockAlbum], 1]),
    findOne: jest.fn().mockImplementation(({ where: { id } }) => {
      if (id === 'album-1') return Promise.resolve(mockAlbum);
      return Promise.resolve(null);
    }),
  };

  const mockGenreRepo = {
    find: jest.fn().mockResolvedValue([mockGenre]),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CatalogService,
        { provide: getRepositoryToken(Track), useValue: mockTrackRepo },
        { provide: getRepositoryToken(Artist), useValue: mockArtistRepo },
        { provide: getRepositoryToken(Album), useValue: mockAlbumRepo },
        { provide: getRepositoryToken(Genre), useValue: mockGenreRepo },
      ],
    }).compile();

    service = module.get<CatalogService>(CatalogService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should return paginated tracks', async () => {
    const res = await service.getTracks(1, 10);
    expect(res.data).toHaveLength(1);
    expect(res.total).toBe(1);
    expect(res.data[0].title).toBe('Love Me Not');
  });

  it('should return track by ID', async () => {
    const track = await service.getTrackById('track-1');
    expect(track.id).toBe('track-1');
    expect(track.title).toBe('Love Me Not');
  });

  it('should throw NotFoundException for non-existent track', async () => {
    await expect(service.getTrackById('non-existent')).rejects.toThrow('not found');
  });

  it('should return artist by ID with releases', async () => {
    const artist = await service.getArtistById('artist-1');
    expect(artist.id).toBe('artist-1');
    expect(artist.tracks).toHaveLength(1);
  });

  it('should return album by ID with tracks', async () => {
    const album = await service.getAlbumById('album-1');
    expect(album.id).toBe('album-1');
    expect(album.tracks).toHaveLength(1);
  });

  it('should return genres', async () => {
    const genres = await service.getGenres();
    expect(genres).toHaveLength(1);
    expect(genres[0].name).toBe('R&B');
  });
});
