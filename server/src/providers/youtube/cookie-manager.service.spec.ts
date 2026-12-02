import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CookieManagerService } from './cookie-manager.service';
import { YtdlpErrorCategory } from './ytdlp-error.types';

describe('CookieManagerService', () => {
  let service: CookieManagerService;
  let tempDir: string;
  let validCookieFile: string;
  let invalidCookieFile: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cookie-test-'));

    // Valid Netscape cookie file
    validCookieFile = path.join(tempDir, 'valid-cookie.txt');
    fs.writeFileSync(
      validCookieFile,
      '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t2147483647\tSID\tsample_session_val\n',
    );

    // Invalid cookie file
    invalidCookieFile = path.join(tempDir, 'invalid-cookie.txt');
    fs.writeFileSync(invalidCookieFile, 'This is just some plain text without tabs\n');
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('should validate Netscape format correctly', () => {
    const configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.cookiesEnabled') return true;
        if (key === 'youtube.cookieFiles') return [validCookieFile, invalidCookieFile];
        if (key === 'youtube.cookieFailoverEnabled') return true;
        if (key === 'youtube.cookieMaxAttempts') return 2;
        return def;
      }),
    } as unknown as ConfigService;

    service = new CookieManagerService(configService);

    expect(service.validateNetscapeFormat(validCookieFile)).toBe(true);
    expect(service.validateNetscapeFormat(invalidCookieFile)).toBe(false);
    expect(service.validateNetscapeFormat('/nonexistent/path/cookie.txt')).toBe(false);

    // Expired cookie file should be rejected safely
    const expiredCookieFile = path.join(tempDir, 'expired-cookie.txt');
    fs.writeFileSync(
      expiredCookieFile,
      '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1000000000\tSID\texpired_val\n',
    );
    expect(service.validateNetscapeFormat(expiredCookieFile)).toBe(false);
  });

  it('should prepare temporary copy and clean it up securely', async () => {
    const configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.cookiesEnabled') return true;
        if (key === 'youtube.cookieFiles') return [validCookieFile];
        if (key === 'storage.tempDir') return tempDir;
        return def;
      }),
    } as unknown as ConfigService;

    service = new CookieManagerService(configService);
    const candidates = service.getEligibleCandidates();
    expect(candidates.length).toBe(1);

    const exec = await service.prepareExecution(candidates[0]);
    expect(exec.safeId).toBe('cookie-01');
    expect(fs.existsSync(exec.tempFilePath)).toBe(true);

    await exec.cleanup();
    expect(fs.existsSync(exec.tempFilePath)).toBe(false);
  });

  it('should permit failover ONLY on permitted categories (e.g. COOKIE_SESSION_EXPIRED)', () => {
    const configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.cookiesEnabled') return true;
        if (key === 'youtube.cookieFiles') return [validCookieFile];
        if (key === 'youtube.cookieFailoverEnabled') return true;
        return def;
      }),
    } as unknown as ConfigService;

    service = new CookieManagerService(configService);

    // Permitted: session expired
    expect(
      service.handleExecutionFailure('cookie-01', YtdlpErrorCategory.COOKIE_SESSION_EXPIRED),
    ).toBe(true);

    // Strictly forbidden: age restriction, region restriction, bot verification, rate limit
    expect(
      service.handleExecutionFailure('cookie-01', YtdlpErrorCategory.AGE_RESTRICTED),
    ).toBe(false);
    expect(
      service.handleExecutionFailure('cookie-01', YtdlpErrorCategory.REGION_RESTRICTED),
    ).toBe(false);
    expect(
      service.handleExecutionFailure('cookie-01', YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED),
    ).toBe(false);
    expect(
      service.handleExecutionFailure('cookie-01', YtdlpErrorCategory.RATE_LIMITED),
    ).toBe(false);
  });
});
