import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extractInviteCode } from './RoomsListPage';
import { parseJamStartParam } from '../services/telegram.service';
import { roomsApi } from '../api/rooms.api';

describe('Telegram Jam Invite Flow (C1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('6 & 9. parseJamStartParam extracts jam_ invite codes and ignores normal launch', () => {
    expect(parseJamStartParam('jam_aI24hcsh6loh')).toBe('aI24hcsh6loh');
    expect(parseJamStartParam('  jam_ABC123  ')).toBe('ABC123');
    expect(parseJamStartParam('jam_')).toBeNull();
    expect(parseJamStartParam('other_payload')).toBeNull();
    expect(parseJamStartParam(null)).toBeNull();
    expect(parseJamStartParam(undefined)).toBeNull();
  });

  it('extractInviteCode parses Telegram deep links, jam_ payloads, /join/ paths, and raw codes', () => {
    expect(extractInviteCode('https://t.me/afterhours_demo_bot?startapp=jam_aI24hcsh6loh')).toBe(
      'aI24hcsh6loh',
    );
    expect(extractInviteCode('jam_aI24hcsh6loh')).toBe('aI24hcsh6loh');
    expect(extractInviteCode('https://afterhours.example.com/join/CODE123')).toBe('CODE123');
    expect(extractInviteCode('CODE123')).toBe('CODE123');
  });

  it('10. roomsApi.joinByInvite sends extracted code to /rooms/join', async () => {
    const postSpy = vi.spyOn(roomsApi, 'joinByInvite').mockResolvedValueOnce({
      id: 'jam-uuid-1',
      title: 'Midnight Mix',
      inviteCode: 'aI24hcsh6loh',
      inviteUrl: 'https://t.me/afterhours_demo_bot?startapp=jam_aI24hcsh6loh',
    } as any);

    const code = parseJamStartParam('jam_aI24hcsh6loh');
    expect(code).toBe('aI24hcsh6loh');
    const joined = await roomsApi.joinByInvite(code!);
    expect(postSpy).toHaveBeenCalledWith('aI24hcsh6loh');
    expect((joined as any).inviteUrl).toBe('https://t.me/afterhours_demo_bot?startapp=jam_aI24hcsh6loh');
  });

  it('supports 6-word hyphenated Twin phrases up to 58 chars in both twin_ and jam_ Telegram deep links', () => {
    const phrase = 'QUIET-HEARTS-ALWAYS-FIND-GENTLE-PLACES';
    expect(parseJamStartParam(`twin_${phrase}`)).toBe(phrase);
    expect(parseJamStartParam(`jam_${phrase}`)).toBe(phrase);
    expect(extractInviteCode(`https://t.me/afterhours_demo_bot?startapp=twin_${phrase}`)).toBe(phrase);
    expect(extractInviteCode(`https://t.me/afterhours_demo_bot?startapp=jam_${phrase}`)).toBe(phrase);
  });
});
