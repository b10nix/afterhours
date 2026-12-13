import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { VisibilityLevel } from '../database/entities';
import { UpdateProfileBodyDto } from './profiles.controller';
import { ProfilesService } from './profiles.service';

describe('M6.12.2 ProfilesService & Empty Bio Validation', () => {
  let service: ProfilesService;
  let mockRepo: any;

  beforeEach(() => {
    const storedProfile = {
      id: 'prof-1',
      userId: 'user-1',
      username: 'listener',
      displayName: 'Listener',
      avatarUrl: 'https://example.com/avatar.jpg',
      bio: 'Existing bio',
      favoriteGenres: ['Ambient', 'Lo-Fi'],
      isPublic: true,
      currentlyListeningVisibility: VisibilityLevel.Public,
      favoritesVisibility: VisibilityLevel.Public,
      playlistsVisibility: VisibilityLevel.Public,
    };
    mockRepo = {
      findOne: jest.fn().mockResolvedValue(storedProfile),
      save: jest.fn().mockImplementation(async (p) => p),
    };
    service = new ProfilesService(mockRepo);
  });

  it('clears bio to null when bio is intentionally empty string or whitespace', async () => {
    const resEmpty = await service.updateProfile('user-1', { bio: '' });
    expect(resEmpty.bio).toBeNull();

    resEmpty.bio = 'Restored bio';
    const resWhitespace = await service.updateProfile('user-1', { bio: '   ' });
    expect(resWhitespace.bio).toBeNull();
  });

  it('clears bio to null when bio is explicitly null', async () => {
    const res = await service.updateProfile('user-1', { bio: null as any });
    expect(res.bio).toBeNull();
  });

  it('preserves existing bio when bio is omitted from payload', async () => {
    const res = await service.updateProfile('user-1', { displayName: 'Updated Name' });
    expect(res.displayName).toBe('Updated Name');
    expect(res.bio).toBe('Existing bio');
  });

  it('validates UpdateProfileBodyDto for empty, null, and over-500-char bios', async () => {
    const emptyDto = plainToInstance(UpdateProfileBodyDto, { bio: '' });
    expect(await validate(emptyDto)).toHaveLength(0);

    const nullDto = plainToInstance(UpdateProfileBodyDto, { bio: null });
    expect(await validate(nullDto)).toHaveLength(0);

    const tooLongDto = plainToInstance(UpdateProfileBodyDto, { bio: 'a'.repeat(501) });
    const errors = await validate(tooLongDto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('syncs isPublic with currentlyListeningVisibility and redacts private profiles for non-self callers', async () => {
    const privRes = await service.updateProfile('user-1', {
      currentlyListeningVisibility: VisibilityLevel.Private,
    });
    expect(privRes.isPublic).toBe(false);
    expect(privRes.currentlyListeningVisibility).toBe(VisibilityLevel.Private);

    const otherView = await service.getPublicProfile('listener', 'other-user');
    expect(otherView.isPublic).toBe(false);
    expect(otherView.bio).toBeNull();
    expect(otherView.favoriteGenres).toEqual([]);
    expect(otherView.currentlyListeningVisibility).toBe(VisibilityLevel.Private);

    const selfView = await service.getPublicProfile('listener', 'user-1');
    expect(selfView.bio).toBe('Existing bio');
    expect(selfView.favoriteGenres).toEqual(['Ambient', 'Lo-Fi']);

    const pubRes = await service.updateProfile('user-1', {
      currentlyListeningVisibility: VisibilityLevel.Public,
    });
    expect(pubRes.isPublic).toBe(true);
    const publicView = await service.getPublicProfile('listener', 'other-user');
    expect(publicView.isPublic).toBe(true);
    expect(publicView.bio).toBe('Existing bio');
    expect(publicView.favoriteGenres).toEqual(['Ambient', 'Lo-Fi']);
  });

  it('rejects unsupported "friends" value on UpdateProfileBodyDto', async () => {
    const invalidDto = plainToInstance(UpdateProfileBodyDto, {
      currentlyListeningVisibility: 'friends',
    });
    const errors = await validate(invalidDto);
    expect(errors.length).toBeGreaterThan(0);
  });
});
