import { TelegramValidatorService, TelegramUserData } from './telegram-validator.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';

describe('TelegramValidatorService', () => {
  let service: TelegramValidatorService;
  let mockConfigService: Partial<ConfigService>;
  const testBotToken = '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ_testToken';

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'auth.telegramBotToken') return testBotToken;
        if (key === 'auth.authDateMaxAgeSec') return 86400; // 24 hours
        if (key === 'auth.authClockSkewSec') return 60; // 60s
        return defaultValue;
      }),
    };

    service = new TelegramValidatorService(mockConfigService as ConfigService);
  });

  function createValidInitData(
    user: TelegramUserData,
    botToken: string = testBotToken,
    authDate?: number,
    additionalParams: Record<string, string> = {},
  ): string {
    const timestamp = authDate !== undefined ? authDate : Math.floor(Date.now() / 1000);
    const userStr = JSON.stringify(user);

    const params: Record<string, string> = {
      auth_date: timestamp.toString(),
      query_id: 'AAHdF6IQAAAAAN0XohDhrP_Q',
      user: userStr,
      ...additionalParams,
    };

    const checkKeys = Object.keys(params).sort();
    const dataCheckString = checkKeys.map((k) => `${k}=${params[k]}`).join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();

    const hash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const searchParams = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      searchParams.set(k, v);
    }
    searchParams.set('hash', hash);

    return searchParams.toString();
  }

  it('should successfully validate and parse valid Telegram initData', () => {
    const user: TelegramUserData = {
      id: 987654321,
      first_name: 'Alex',
      last_name: 'Vance',
      username: 'alexv',
      language_code: 'en',
    };

    const initData = createValidInitData(user);
    const result = service.validate(initData);

    expect(result.user.id).toBe(987654321);
    expect(result.user.first_name).toBe('Alex');
    expect(result.user.username).toBe('alexv');
    expect(result.queryId).toBe('AAHdF6IQAAAAAN0XohDhrP_Q');
    expect(result.authDate).toBeDefined();
  });

  it('should extract initData if passed as tgWebAppData fragment or query', () => {
    const user: TelegramUserData = { id: 12345, username: 'testuser' };
    const rawInitData = createValidInitData(user);
    const fullUrl = `https://t.me/afterhoursfmbot/app#tgWebAppData=${encodeURIComponent(rawInitData)}&tgWebAppVersion=8.0`;

    const result = service.validate(fullUrl);
    expect(result.user.id).toBe(12345);
    expect(result.user.username).toBe('testuser');
  });

  it('should reject invalid HMAC signature', () => {
    const user: TelegramUserData = { id: 111, username: 'spoof' };
    const initData = createValidInitData(user);
    const tampered = initData.replace(/hash=[a-f0-9]{64}/, 'hash=' + 'a'.repeat(64));

    expect(() => service.validate(tampered)).toThrow(UnauthorizedException);
    expect(() => service.validate(tampered)).toThrow(/Invalid Telegram initData signature/);
  });

  it('should reject tampered user payload without matching hash', () => {
    const user: TelegramUserData = { id: 111, username: 'legit' };
    const initData = createValidInitData(user);
    // Tamper the user parameter after hash calculation
    const tampered = initData.replace('legit', 'attacker');

    expect(() => service.validate(tampered)).toThrow(UnauthorizedException);
  });

  it('should reject missing hash parameter', () => {
    const user: TelegramUserData = { id: 111, username: 'nohash' };
    const initData = createValidInitData(user);
    const noHash = initData.split('&').filter((p) => !p.startsWith('hash=')).join('&');

    expect(() => service.validate(noHash)).toThrow(UnauthorizedException);
    expect(() => service.validate(noHash)).toThrow(/Missing hash in Telegram initData/);
  });

  it('should reject empty or whitespace initData', () => {
    expect(() => service.validate('')).toThrow(UnauthorizedException);
    expect(() => service.validate('   ')).toThrow(UnauthorizedException);
  });

  it('should reject duplicate parameter keys to prevent parameter pollution', () => {
    const user: TelegramUserData = { id: 111, username: 'dup' };
    const initData = createValidInitData(user);
    const duplicate = `${initData}&query_id=pollution`;

    expect(() => service.validate(duplicate)).toThrow(BadRequestException);
    expect(() => service.validate(duplicate)).toThrow(/Duplicate parameters in Telegram initData/);
  });

  it('should reject expired auth_date older than max age (24 hours)', () => {
    const user: TelegramUserData = { id: 222, username: 'expired' };
    const pastTimestamp = Math.floor(Date.now() / 1000) - 86500; // 24 hours + 100 seconds
    const expiredInitData = createValidInitData(user, testBotToken, pastTimestamp);

    expect(() => service.validate(expiredInitData)).toThrow(UnauthorizedException);
    expect(() => service.validate(expiredInitData)).toThrow(/Telegram initData has expired/);
  });

  it('should reject future auth_date beyond clock skew tolerance (60s)', () => {
    const user: TelegramUserData = { id: 333, username: 'future' };
    const futureTimestamp = Math.floor(Date.now() / 1000) + 120; // 2 minutes in future
    const futureInitData = createValidInitData(user, testBotToken, futureTimestamp);

    expect(() => service.validate(futureInitData)).toThrow(UnauthorizedException);
    expect(() => service.validate(futureInitData)).toThrow(/timestamp is in the future/);
  });

  it('should reject authentication if server bot token is missing or placeholder', () => {
    (mockConfigService.get as jest.Mock).mockImplementation((key: string, defaultValue?: any) => {
      if (key === 'auth.telegramBotToken') return '';
      if (key === 'auth.authDateMaxAgeSec') return 86400;
      if (key === 'auth.authClockSkewSec') return 60;
      return defaultValue;
    });
    const user: TelegramUserData = { id: 444, username: 'notoken' };
    const initData = createValidInitData(user);

    expect(() => service.validate(initData)).toThrow(UnauthorizedException);
    expect(() => service.validate(initData)).toThrow(/Server Telegram bot token is not configured/);
  });
});
