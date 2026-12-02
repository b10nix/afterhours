import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

export interface TelegramUserData {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  allows_write_to_pm?: boolean;
  photo_url?: string;
  is_bot?: boolean;
}

export interface ValidatedTelegramInitData {
  user: TelegramUserData;
  authDate: number;
  queryId?: string;
  chatType?: string;
  chatInstance?: string;
  rawParams: Record<string, string>;
}

@Injectable()
export class TelegramValidatorService {
  private readonly logger = new Logger(TelegramValidatorService.name);

  constructor(private readonly configService: ConfigService) {}

  public validate(
    initData: string,
    overrideBotToken?: string,
  ): ValidatedTelegramInitData {
    if (!initData || typeof initData !== 'string' || !initData.trim()) {
      throw new UnauthorizedException('Missing Telegram initData');
    }

    let rawInitData = initData.trim();

    // If full URL or fragment with tgWebAppData= was passed, extract it
    if (rawInitData.includes('tgWebAppData=')) {
      const parts = rawInitData.replace(/#/g, '&').replace(/\?/g, '&').split('&');
      for (const part of parts) {
        if (part.startsWith('tgWebAppData=')) {
          rawInitData = decodeURIComponent(part.substring('tgWebAppData='.length));
          break;
        }
      }
    }

    if (rawInitData.startsWith('?') || rawInitData.startsWith('#')) {
      rawInitData = rawInitData.substring(1);
    }

    // Parse query string pairs safely and check for duplicate keys
    const rawPairs = rawInitData.split('&');
    const paramEntries: Array<[string, string]> = [];
    const seenKeys = new Set<string>();

    for (const pair of rawPairs) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      const key = eqIdx !== -1 ? decodeURIComponent(pair.substring(0, eqIdx).replace(/\+/g, ' ')) : decodeURIComponent(pair.replace(/\+/g, ' '));
      const val = eqIdx !== -1 ? decodeURIComponent(pair.substring(eqIdx + 1).replace(/\+/g, ' ')) : '';

      if (seenKeys.has(key)) {
        this.logger.warn(`Duplicate parameter key detected in initData: ${key}`);
        throw new BadRequestException('Duplicate parameters in Telegram initData');
      }
      seenKeys.add(key);
      paramEntries.push([key, val]);
    }

    if (paramEntries.length === 0) {
      throw new BadRequestException('No parameters found in initData');
    }

    const params: Record<string, string> = Object.fromEntries(paramEntries);

    // Extract hash
    const receivedHash = params['hash'];
    if (!receivedHash || typeof receivedHash !== 'string' || !receivedHash.trim()) {
      throw new UnauthorizedException('Missing hash in Telegram initData');
    }
    const cleanReceivedHash = receivedHash.trim().toLowerCase();

    // Bot API 7.0+/8.0+ third-party signature parameter
    const receivedSignature = params['signature'];

    // Verify auth_date
    const authDateStr = params['auth_date'];
    if (!authDateStr) {
      throw new UnauthorizedException('Missing auth_date in Telegram initData');
    }

    const authDate = parseInt(authDateStr, 10);
    if (isNaN(authDate)) {
      throw new BadRequestException('Invalid auth_date format');
    }

    const maxAgeSec = this.configService.get<number>(
      'auth.authDateMaxAgeSec',
      86400, // 24 hours per Telegram specification
    );
    const clockSkewSec = this.configService.get<number>(
      'auth.authClockSkewSec',
      60,
    );

    const currentTime = Math.floor(Date.now() / 1000);
    const age = currentTime - authDate;

    if (age > maxAgeSec) {
      this.logger.warn(`Telegram initData expired (age=${age}s > max=${maxAgeSec}s)`);
      throw new UnauthorizedException('Telegram initData has expired');
    }

    if (age < -clockSkewSec) {
      this.logger.warn(`Telegram initData has future timestamp (age=${age}s < -${clockSkewSec}s)`);
      throw new UnauthorizedException('Telegram initData timestamp is in the future');
    }

    // Retrieve bot token
    const botToken = (
      overrideBotToken ||
      this.configService.get<string>('auth.telegramBotToken') ||
      ''
    ).trim().replace(/^['"]|['"]$/g, '');

    if (!botToken || botToken.startsWith('placeholder')) {
      this.logger.error('Telegram bot token is not configured on the server');
      throw new UnauthorizedException('Server Telegram bot token is not configured');
    }

    // Build data-check-string (sort alphabetically, exclude hash and signature)
    const checkKeys = Object.keys(params)
      .filter((k) => k !== 'hash' && k !== 'signature')
      .sort();

    const dataCheckString = checkKeys.map((k) => `${k}=${params[k]}`).join('\n');

    // Derive secret key: HMAC-SHA256("WebAppData", botToken)
    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();

    // Compute expected hash
    const calculatedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    let isValid = this.safeCompareHex(calculatedHash, cleanReceivedHash);

    // Fallback if signature was present and included in hash
    if (!isValid && receivedSignature) {
      const checkKeysWithSig = Object.keys(params)
        .filter((k) => k !== 'hash')
        .sort();
      const dcsWithSig = checkKeysWithSig.map((k) => `${k}=${params[k]}`).join('\n');
      const altHash = crypto
        .createHmac('sha256', secretKey)
        .update(dcsWithSig)
        .digest('hex');

      if (this.safeCompareHex(altHash, cleanReceivedHash)) {
        isValid = true;
      }
    }

    if (!isValid) {
      this.logger.warn('Telegram HMAC signature mismatch');
      throw new UnauthorizedException('Invalid Telegram initData signature');
    }

    // Extract user JSON payload
    const userStr = params['user'];
    if (!userStr) {
      throw new BadRequestException('Missing user data in Telegram initData');
    }

    let user: TelegramUserData;
    try {
      user = JSON.parse(userStr);
      if (!user || typeof user.id !== 'number') {
        throw new Error('Telegram user object missing required numerical id');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to parse Telegram user JSON: ${msg}`);
      throw new BadRequestException('Invalid user JSON in Telegram initData');
    }

    return {
      user,
      authDate,
      queryId: params['query_id'],
      chatType: params['chat_type'],
      chatInstance: params['chat_instance'],
      rawParams: params,
    };
  }

  private safeCompareHex(a: string, b: string): boolean {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a, 'utf-8');
    const bufB = Buffer.from(b, 'utf-8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }
}
