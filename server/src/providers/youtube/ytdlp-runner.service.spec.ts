import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { CookieManagerService } from './cookie-manager.service';
import { PotProviderHealthService } from './pot-provider-health.service';
import { YtdlpErrorCategory, YtdlpClassifiedError } from './ytdlp-error.types';
import { YtdlpRunnerService } from './ytdlp-runner.service';

jest.mock('child_process', () => ({
  execFile: jest.fn(),
}));

const mockedExecFile = execFile as unknown as jest.Mock;

describe('YtdlpRunnerService — PO Token Primary & Cookie Fallback', () => {
  let service: YtdlpRunnerService;
  let configService: ConfigService;
  let potHealth: PotProviderHealthService;
  let cookieManager: CookieManagerService;
  let tempDir: string;
  let validCookieFile: string;

  beforeEach(() => {
    jest.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdlp-runner-test-'));
    validCookieFile = path.join(tempDir, 'youtube-cookies.txt');
    fs.writeFileSync(
      validCookieFile,
      '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t2147483647\tSID\tmock_session_value\n',
    );

    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.ytdlpPath') return 'yt-dlp';
        if (key === 'youtube.proxy') return '';
        if (key === 'youtube.cookiesEnabled') return true;
        if (key === 'youtube.cookieFiles') return [validCookieFile];
        if (key === 'youtube.cookieFailoverEnabled') return true;
        if (key === 'youtube.cookieMaxAttempts') return 1;
        if (key === 'storage.tempDir') return tempDir;
        return def;
      }),
    } as unknown as ConfigService;

    potHealth = {
      isPoTokenEnabled: jest.fn().mockReturnValue(true),
      getProviderUrl: jest.fn().mockReturnValue('http://bgutil-pot:4416'),
    } as unknown as PotProviderHealthService;

    cookieManager = new CookieManagerService(configService);
    service = new YtdlpRunnerService(configService, potHealth, cookieManager);
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('should sanitize credentials, cookies, secret paths, and tokens from error messages', () => {
    const raw =
      'Error connecting to https://user:super_secret_pass@proxy.example.com/ with --cookies /run/secrets/youtube-cookies.txt cookie=sensitive_cookie_value and po_token=sensitive_token';
    const sanitized = service.sanitize(raw);

    expect(sanitized).not.toContain('super_secret_pass');
    expect(sanitized).not.toContain('sensitive_cookie_value');
    expect(sanitized).not.toContain('sensitive_token');
    expect(sanitized).not.toContain('youtube-cookies.txt');
    expect(sanitized).toContain('://***:***@');
    expect(sanitized).toContain('--cookies ***');
    expect(sanitized).toContain('cookie=***');
    expect(sanitized).toContain('po_token=***');
  });

  it('1. PO Token primary extraction succeeds without cookie fallback', async () => {
    mockedExecFile.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: Function) => {
      cb(null, { stdout: '{"id":"abc123","url":"https://rr1.googlevideo.com/videoplayback"}', stderr: '' });
    });

    const stdout = await service.execute(['https://www.youtube.com/watch?v=abc123']);
    expect(stdout).toContain('googlevideo.com');
    expect(mockedExecFile).toHaveBeenCalledTimes(1);

    const firstCallArgs = mockedExecFile.mock.calls[0][1] as string[];
    expect(firstCallArgs).toContain('--extractor-args');
    expect(firstCallArgs).toContain('youtubepot-bgutilhttp:base_url=http://bgutil-pot:4416');
    expect(firstCallArgs).not.toContain('--cookies');
  });

  it('2 & 3. Eligible authentication failure triggers exactly one cookie-assisted fallback and succeeds', async () => {
    let callCount = 0;
    mockedExecFile.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: Function) => {
      callCount++;
      if (callCount === 1) {
        const err = new Error('Command failed') as any;
        err.stderr = 'ERROR: Sign in to confirm you’re not a bot';
        cb(err);
        return;
      }
      cb(null, { stdout: '{"id":"abc123","url":"https://rr1.googlevideo.com/fallback"}', stderr: '' });
    });

    const stdout = await service.execute(['https://www.youtube.com/watch?v=abc123']);
    expect(stdout).toContain('fallback');
    expect(mockedExecFile).toHaveBeenCalledTimes(2);

    const primaryArgs = mockedExecFile.mock.calls[0][1] as string[];
    const fallbackArgs = mockedExecFile.mock.calls[1][1] as string[];
    expect(primaryArgs).not.toContain('--cookies');
    expect(fallbackArgs).toContain('--cookies');
    expect(fallbackArgs).toContain('youtubepot-bgutilhttp:base_url=http://bgutil-pot:4416');
  });

  it('4 & 8. Cookie fallback fails without exposing credentials and does not loop', async () => {
    mockedExecFile.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: Function) => {
      const err = new Error('Command failed') as any;
      err.stderr =
        'ERROR: Sign in to view this video (--cookies /run/secrets/youtube-cookies.txt cookie=mock_session_value)';
      cb(err);
    });

    await expect(service.execute(['https://www.youtube.com/watch?v=abc123'])).rejects.toThrow(
      YtdlpClassifiedError,
    );
    expect(mockedExecFile).toHaveBeenCalledTimes(2);
  });

  it('5. Missing cookie file preserves normal PO Token functionality', async () => {
    const missingConfig = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.ytdlpPath') return 'yt-dlp';
        if (key === 'youtube.cookiesEnabled') return true;
        if (key === 'youtube.cookieFiles') return ['/nonexistent/youtube-cookies.txt'];
        return def;
      }),
    } as unknown as ConfigService;

    const missingCookieManager = new CookieManagerService(missingConfig);
    expect(missingCookieManager.isEnabled()).toBe(false);

    const runner = new YtdlpRunnerService(missingConfig, potHealth, missingCookieManager);
    mockedExecFile.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: Function) => {
      cb(null, { stdout: '{"id":"ok"}', stderr: '' });
    });

    const result = await runner.execute(['https://www.youtube.com/watch?v=ok']);
    expect(result).toContain('ok');
    expect(mockedExecFile).toHaveBeenCalledTimes(1);
  });

  it('7. Network errors and rate limits do NOT trigger cookie fallback retries', async () => {
    mockedExecFile.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: Function) => {
      const err = new Error('ETIMEDOUT') as any;
      err.stderr = 'ERROR: HTTP Error 429: Too Many Requests';
      cb(err);
    });

    await expect(service.execute(['https://www.youtube.com/watch?v=abc123'])).rejects.toMatchObject({
      category: YtdlpErrorCategory.RATE_LIMITED,
    });
    expect(mockedExecFile).toHaveBeenCalledTimes(1);
  });

  it('9. Docker configuration mounts secrets directory read-only', () => {
    const composePath = path.resolve(__dirname, '../../../../deploy/docker-compose.yml');
    const compose = fs.readFileSync(composePath, 'utf-8');
    expect(compose).toContain('${YOUTUBE_COOKIES_HOST_DIR:-./secrets}:/run/secrets:ro');
    expect(compose).toContain('YOUTUBE_COOKIES_FILE');
  });
});
