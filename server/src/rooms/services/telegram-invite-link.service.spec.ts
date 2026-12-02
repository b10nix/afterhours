import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  buildTelegramJamInviteUrl,
  TelegramInviteLinkService,
  tryBuildTelegramJamInviteUrl,
  validateTelegramBotUsername,
} from './telegram-invite-link.service';

describe('TelegramInviteLinkService', () => {
  it('1, 4, 5. Valid bot username produces canonical Telegram Main Mini App deep link with jam_ prefix', () => {
    const url = buildTelegramJamInviteUrl('afterhours_demo_bot', 'aI24hcsh6loh');
    expect(url).toBe('https://t.me/afterhours_demo_bot?startapp=jam_aI24hcsh6loh');

    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://t.me');
    expect(parsed.pathname).toBe('/afterhours_demo_bot');
    expect(parsed.searchParams.get('startapp')).toBe('jam_aI24hcsh6loh');
  });

  it('5. Invite code survives URL encoding and decoding', () => {
    const code = 'INVITE+CODE/123';
    const url = buildTelegramJamInviteUrl('afterhours_demo_bot', code);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('startapp')).toBe(`jam_${code}`);
  });

  it('2. Leading @ and URLs/paths/queries are rejected consistently', () => {
    expect(() => buildTelegramJamInviteUrl('@afterhours_demo_bot', 'ABC123')).toThrow(
      InternalServerErrorException,
    );
    expect(() => buildTelegramJamInviteUrl('https://t.me/afterhours_demo_bot', 'ABC123')).toThrow(
      InternalServerErrorException,
    );
    expect(() => buildTelegramJamInviteUrl('afterhours_demo_bot/app', 'ABC123')).toThrow(
      InternalServerErrorException,
    );
    expect(() => buildTelegramJamInviteUrl('afterhours_demo_bot?start=1', 'ABC123')).toThrow(
      InternalServerErrorException,
    );

    const res = validateTelegramBotUsername('@afterhours_demo_bot');
    expect(res.valid).toBe(false);
  });

  it('3. Missing bot username never produces a website fallback', () => {
    expect(() => buildTelegramJamInviteUrl(undefined, 'ABC123')).toThrow(
      InternalServerErrorException,
    );

    const safe = tryBuildTelegramJamInviteUrl('', 'ABC123');
    expect(safe.inviteUrl).toBeNull();
    expect(safe.inviteUrlError).toContain('TELEGRAM_BOT_USERNAME');
  });

  it('reads auth.telegramBotUsername from ConfigService', () => {
    const configService = {
      get: jest.fn((key: string) =>
        key === 'auth.telegramBotUsername' ? 'afterhours_demo_bot' : undefined,
      ),
    } as unknown as ConfigService;

    const service = new TelegramInviteLinkService(configService);
    expect(service.buildInviteUrl('X9K2M4P7Q2R5')).toBe(
      'https://t.me/afterhours_demo_bot?startapp=jam_X9K2M4P7Q2R5',
    );
  });
});
