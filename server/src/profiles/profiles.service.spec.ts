import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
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
      bio: 'Existing bio',
      favoriteGenres: [],
      isPublic: true,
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
});
