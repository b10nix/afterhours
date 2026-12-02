import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const TELEGRAM_BOT_USERNAME_REGEX = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

export type BotUsernameValidationResult =
  | { valid: true; username: string }
  | { valid: false; error: string };

/**
 * Validates that TELEGRAM_BOT_USERNAME is a bare Telegram bot username
 * without '@', 'https://t.me/', paths, or query strings.
 */
export function validateTelegramBotUsername(
  rawUsername: string | undefined | null,
): BotUsernameValidationResult {
  const trimmed = (rawUsername ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Telegram invite link unavailable: TELEGRAM_BOT_USERNAME is not configured.',
    };
  }

  if (
    trimmed.startsWith('@') ||
    trimmed.includes('://') ||
    trimmed.toLowerCase().includes('t.me') ||
    trimmed.includes('/') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    /\s/.test(trimmed)
  ) {
    return {
      valid: false,
      error:
        "TELEGRAM_BOT_USERNAME is invalid: provide a bare bot username without '@', 'https://t.me/', paths, or query strings.",
    };
  }

  if (!TELEGRAM_BOT_USERNAME_REGEX.test(trimmed)) {
    return {
      valid: false,
      error:
        'TELEGRAM_BOT_USERNAME is invalid: must be 5-32 characters using letters, numbers, or underscores.',
    };
  }

  return { valid: true, username: trimmed };
}

/**
 * Builds the canonical Telegram Main Mini App deep link for a Jam invite:
 * https://t.me/<TELEGRAM_BOT_USERNAME>?startapp=jam_<INVITE_CODE>
 *
 * Never falls back to a website URL when TELEGRAM_BOT_USERNAME is missing or invalid.
 */
export function buildTelegramJamInviteUrl(
  rawBotUsername: string | undefined | null,
  inviteCode: string,
): string {
  const validation = validateTelegramBotUsername(rawBotUsername);
  if (!validation.valid) {
    throw new InternalServerErrorException(validation.error);
  }

  const cleanCode = (inviteCode ?? '').trim();
  if (!cleanCode) {
    throw new InternalServerErrorException('Cannot build Jam invite link without an invite code.');
  }

  const payload = `jam_${cleanCode}`;
  return `https://t.me/${validation.username}?startapp=${encodeURIComponent(payload)}`;
}

/**
 * Non-throwing variant that returns either the canonical Telegram URL or a clear configuration error.
 */
export function tryBuildTelegramJamInviteUrl(
  rawBotUsername: string | undefined | null,
  inviteCode: string | undefined | null,
): { inviteUrl: string | null; inviteUrlError?: string } {
  const cleanCode = (inviteCode ?? '').trim();
  if (!cleanCode) {
    return { inviteUrl: null, inviteUrlError: 'Jam invite code is missing.' };
  }

  const validation = validateTelegramBotUsername(rawBotUsername);
  if (!validation.valid) {
    return { inviteUrl: null, inviteUrlError: validation.error };
  }

  const payload = `jam_${cleanCode}`;
  return {
    inviteUrl: `https://t.me/${validation.username}?startapp=${encodeURIComponent(payload)}`,
  };
}

@Injectable()
export class TelegramInviteLinkService {
  constructor(private readonly configService: ConfigService) {}

  public buildInviteUrl(inviteCode: string): string {
    const botUsername = this.configService.get<string>('auth.telegramBotUsername');
    return buildTelegramJamInviteUrl(botUsername, inviteCode);
  }

  public tryBuildInviteUrl(inviteCode: string | undefined | null): {
    inviteUrl: string | null;
    inviteUrlError?: string;
  } {
    const botUsername = this.configService.get<string>('auth.telegramBotUsername');
    return tryBuildTelegramJamInviteUrl(botUsername, inviteCode);
  }
}
