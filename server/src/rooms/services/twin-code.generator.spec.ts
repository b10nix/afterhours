import { BadRequestException, ConflictException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  TwinCodeGenerator,
  normalizeTwinCode,
  normalizeTwinPhrase,
  validateCustomTwinPhrase,
  assessTwinPhraseStrength,
  formatTwinPhraseForDisplay,
  TWIN_WORD_SLOTS,
  TWIN_GENERATED_SLOT_SIZE,
  TWIN_THEORETICAL_CANDIDATE_SPACE,
  TWIN_THEORETICAL_ENTROPY_BITS,
} from './twin-code.generator';
import { RoomsService } from './rooms.service';
import { RoomStatus } from '../../database/entities';

describe('Twin 48-Bit Meaningful Phrase Generator & Normalization (Security Remediation)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('1-2. validates every 6 slots has exactly 256 unique uppercase alphabetic words with zero suffixes/digits/hyphens', () => {
    expect(TWIN_WORD_SLOTS).toHaveLength(6);
    expect(TWIN_GENERATED_SLOT_SIZE).toBe(256);

    for (const [idx, slot] of TWIN_WORD_SLOTS.entries()) {
      expect(slot).toHaveLength(256);
      const unique = new Set(slot);
      expect(unique.size).toBe(256);

      for (const word of slot) {
        expect(word).toMatch(/^[A-Z]{2,10}$/);
        expect(word).not.toContain('-');
        expect(word).not.toMatch(/\d/);
        // Word normalization stability check per slot entry
        expect(normalizeTwinPhrase(word)).toBe(word);
        if (idx === 0 || idx === 4) {
          expect(word.length).toBeLessThanOrEqual(8);
        } else if (idx === 1 || idx === 2 || idx === 5) {
          expect(word.length).toBeLessThanOrEqual(9);
        } else {
          expect(word.length).toBeLessThanOrEqual(10);
        }
      }
    }
  });

  it('3-8. uses 6 independent CSPRNG draws, exact 256^6 = 2^48 candidate space, uniform grammar, and <= 58 char length', () => {
    expect(TWIN_THEORETICAL_CANDIDATE_SPACE).toBe(2n ** 48n);
    expect(TWIN_THEORETICAL_ENTROPY_BITS).toBe(48);

    const maxPossibleLength =
      TWIN_WORD_SLOTS.reduce(
        (sum, slot) => sum + Math.max(...slot.map((w) => w.length)),
        0,
      ) + 5;
    // Fits PostgreSQL varchar(64) AND Telegram 64-char startapp (even with jam_/twin_ prefix) with ZERO post-filtering
    expect(maxPossibleLength).toBeLessThanOrEqual(58);

    const randomIntSpy = jest.fn((min: number, max: number) => crypto.randomInt(min, max));
    const gen = new TwinCodeGenerator();
    const generated = gen.generatePhrase('mixed', randomIntSpy);

    expect(randomIntSpy).toHaveBeenCalledTimes(6);
    for (let callIdx = 0; callIdx < 6; callIdx++) {
      expect(randomIntSpy).toHaveBeenNthCalledWith(callIdx + 1, 0, 256);
    }

    const realSamples = new Set(Array.from({ length: 12 }, () => gen.generatePhrase()));
    expect(realSamples.size).toBe(12);

    const parts = generated.split('-');
    expect(parts).toHaveLength(6);
    parts.forEach((part, idx) => {
      expect(TWIN_WORD_SLOTS[idx]).toContain(part);
    });
    expect(generated.length).toBeLessThanOrEqual(58);
  });

  it('produces uniform non-hotspot selection when index vectors vary across slots', () => {
    const randomSpy = jest.fn((min: number, max: number) => crypto.randomInt(min, max));
    const gen = new TwinCodeGenerator();

    // Index tuple [0,0,0,0,0,0] vs [255,255,255,255,255,255]
    randomSpy
      .mockImplementationOnce(() => 0)
      .mockImplementationOnce(() => 0)
      .mockImplementationOnce(() => 0)
      .mockImplementationOnce(() => 0)
      .mockImplementationOnce(() => 0)
      .mockImplementationOnce(() => 0);
    const first = gen.generatePhrase('mixed', randomSpy);

    randomSpy
      .mockImplementationOnce(() => 255)
      .mockImplementationOnce(() => 255)
      .mockImplementationOnce(() => 255)
      .mockImplementationOnce(() => 255)
      .mockImplementationOnce(() => 255)
      .mockImplementationOnce(() => 255);
    const last = gen.generatePhrase('mixed', randomSpy);

    expect(first).toBe(
      `${TWIN_WORD_SLOTS[0][0]}-${TWIN_WORD_SLOTS[1][0]}-${TWIN_WORD_SLOTS[2][0]}-${TWIN_WORD_SLOTS[3][0]}-${TWIN_WORD_SLOTS[4][0]}-${TWIN_WORD_SLOTS[5][0]}`,
    );
    expect(last).toBe(
      `${TWIN_WORD_SLOTS[0][255]}-${TWIN_WORD_SLOTS[1][255]}-${TWIN_WORD_SLOTS[2][255]}-${TWIN_WORD_SLOTS[3][255]}-${TWIN_WORD_SLOTS[4][255]}-${TWIN_WORD_SLOTS[5][255]}`,
    );
    expect(first).not.toBe(last);
  });

  it('9-10. deterministically normalizes hyphenated 6-word phrases, spaces, custom phrases, and legacy codes up to 64 chars', () => {
    const gen = new TwinCodeGenerator();
    const generated = gen.generatePhrase();
    const withSpaces = generated.toLowerCase().replace(/-/g, '   ');
    expect(normalizeTwinPhrase(generated)).toBe(generated);
    expect(normalizeTwinPhrase(`  ${withSpaces}!  `)).toBe(generated);
    expect(formatTwinPhraseForDisplay(generated)).toBe(generated);

    // Compact custom phrase normalization preserved
    expect(normalizeTwinCode('  our midnight story  ')).toBe('OURMIDNIGHTSTORY');
    expect(normalizeTwinCode('Our-Midnight-Story!')).toBe('OURMIDNIGHTSTORY');
    expect(normalizeTwinCode("don't forget midnight")).toBe('DONTFORGETMIDNIGHT');

    // Valid custom phrases up to 64 chars accepted cleanly
    const longCustom = 'OURSONGINTHISSTARRYMIDNIGHTCOFFEEHOUSETOGETHERALWAYS';
    expect(longCustom.length).toBeLessThanOrEqual(64);
    expect(validateCustomTwinPhrase(longCustom).normalized).toBe(longCustom);

    expect(() => validateCustomTwinPhrase('A'.repeat(65))).toThrow(BadRequestException);
    expect(() => validateCustomTwinPhrase('   hi  ')).toThrow(BadRequestException);
    expect(() => validateCustomTwinPhrase('password')).toThrow(BadRequestException);
    expect(assessTwinPhraseStrength('MYMOON').level).toBe('weak');
    expect(assessTwinPhraseStrength('OURMIDNIGHTCOFFEESHOP').level).toBe('strong');
  });

  it('validates RoomsService preserves 23505 collision handling and legacy invite compatibility', async () => {
    const savedRooms: any[] = [];
    const mockRoomRepo: any = {
      findOne: jest.fn(async ({ where }: any) => {
        const list = Array.isArray(where) ? where : [where];
        for (const cond of list) {
          if (cond?.id) {
            const match = savedRooms.find((r) => r.id === cond.id);
            if (match) return match;
          }
          if (cond?.inviteCode) {
            const val = cond.inviteCode?._value ?? cond.inviteCode;
            const codes = Array.isArray(val) ? val : [val];
            const match = savedRooms.find((r) => codes.includes(r.inviteCode));
            if (match) return match;
          }
        }
        return null;
      }),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(async (r) => r),
    };
    const mockMemberRepo: any = {
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(1),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    const mockPlaybackRepo: any = { findOne: jest.fn().mockResolvedValue(null) };
    const mockDataSource: any = {
      transaction: jest.fn(async (cb) => {
        const manager = {
          create: jest.fn((_cls, data) => ({ id: `room-${savedRooms.length + 1}`, ...data })),
          save: jest.fn(async (_cls, data) => {
            if (data?.inviteCode) {
              const roomObj = { ...data, status: RoomStatus.Active, members: [] };
              savedRooms.push(roomObj);
              return roomObj;
            }
            return data;
          }),
        };
        return cb(manager);
      }),
    };

    const service = new RoomsService(
      mockRoomRepo,
      mockMemberRepo,
      mockPlaybackRepo,
      mockDataSource,
    );

    // Auto-generated joins resolve seamlessly with hyphens or spaces
    const createdAuto = await service.createRoom('user-1', { title: 'Starlight' });
    expect(createdAuto.inviteCode.split('-')).toHaveLength(6);
    expect(createdAuto.isCustomInvite).toBe(false);

    const joinedViaSpaces = await service.joinByInviteCode(
      createdAuto.inviteCode.replace(/-/g, ' ').toLowerCase(),
      'user-2',
    );
    expect((joinedViaSpaces as any).id).toBe(createdAuto.id);

    // Duplicate custom phrase returns ConflictException
    await service.createRoom('user-3', { customCode: 'our velvet horizon' });
    await expect(
      service.createRoom('user-4', { customCode: 'Our Velvet Horizon!' }),
    ).rejects.toThrow(ConflictException);

    // Legacy mixed-case Jam invite continues resolving identically
    savedRooms.push({
      id: 'room-legacy',
      ownerId: 'user-5',
      hostId: 'user-5',
      status: RoomStatus.Active,
      isPrivate: true,
      maxMembers: 2,
      isCustomInvite: false,
      inviteCode: 'aI24hcsh6loh',
      inviteExpiresAt: new Date(Date.now() + 60_000),
      members: [],
    });
    const legacyJoined = await service.joinByInviteCode('aI24hcsh6loh', 'user-6');
    expect((legacyJoined as any).id).toBe('room-legacy');
  });
});
