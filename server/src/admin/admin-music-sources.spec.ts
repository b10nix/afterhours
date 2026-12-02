import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GlobalRole } from '../database/entities';
import { DeezerProvider } from '../providers/adapters/deezer.provider';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { MusicSourceConfigService } from '../storage/music-source-config.service';
import { AdminMusicSourcesController } from './controllers/admin-music-sources.controller';
import { CookieOperationsService } from './services/cookie-operations.service';

describe('M6.9B-7C Admin Music Source Controls & Credential Management', () => {
  it('enforces JwtAuthGuard, RolesGuard, and GlobalRole.Admin on AdminMusicSourcesController', () => {
    const reflector = new Reflector();
    const guards = Reflect.getMetadata('__guards__', AdminMusicSourcesController) || [];
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
    const roles = reflector.getAllAndOverride<GlobalRole[]>(ROLES_KEY, [
      AdminMusicSourcesController,
    ]);
    expect(roles).toEqual([GlobalRole.Admin]);
  });

  it('persists source policy, enforces revision conflicts, and notifies listeners without restart', async () => {
    const store = new Map<string, any>();
    let versionCounter = 0;
    const settingRepo = {
      findOne: jest.fn(async ({ where }: any) => store.get(where.key) ?? null),
      create: jest.fn((d: any) => ({ ...d })),
      save: jest.fn(async (d: any) => {
        versionCounter += 1;
        const saved = { ...d, version: versionCounter, updatedAt: new Date() };
        store.set(d.key, saved);
        return saved;
      }),
    } as any;
    const revRepo = {
      create: jest.fn((d: any) => d),
      save: jest.fn(async (d: any) => d),
    } as any;

    const svc = new MusicSourceConfigService(settingRepo, revRepo);
    const listener = jest.fn();
    svc.registerOnPolicyChanged(listener);

    const initial = await svc.getPolicyWithMeta();
    expect(initial.policy).toEqual({
      vaultEnabled: true,
      deezerEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'on',
    });

    const updated = await svc.updatePolicy(
      { vaultEnabled: false, youtubeMode: 'fallback_only' },
      'admin-1',
      0,
    );
    expect(updated.version).toBe(1);
    expect(updated.policy.vaultEnabled).toBe(false);
    expect(updated.policy.youtubeMode).toBe('fallback_only');
    expect(listener).toHaveBeenCalledTimes(1);

    await expect(
      svc.updatePolicy({ deezerEnabled: false }, 'admin-1', 0),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces YouTube OFF / FALLBACK_ONLY / ON and disabled SoundCloud/Deezer in ProviderManagerService', async () => {
    const svc = new MusicSourceConfigService();
    const mockSc = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockResolvedValue([
        {
          provider: 'soundcloud',
          externalId: 'sc-1',
          title: 'Track A',
          artistName: 'Artist A',
          durationMs: 180_000,
          isPlayable: true,
          playbackCapability: 'direct_stream',
        },
      ]),
      resolvePlayback: jest.fn().mockRejectedValue(new Error('preview-only')),
      getTrackDetails: jest.fn().mockResolvedValue({
        title: 'Track A',
        artistName: 'Artist A',
        durationMs: 180_000,
      }),
    } as any;

    const mockDz = {
      id: 'deezer',
      name: 'Deezer',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockResolvedValue([
        {
          provider: 'deezer',
          externalId: 'dz-1',
          title: 'Track B',
          artistName: 'Artist B',
          durationMs: 180_000,
          isPlayable: true,
          playbackCapability: 'direct_stream',
        },
      ]),
      resolvePlayback: jest.fn().mockResolvedValue({
        provider: 'deezer',
        externalId: 'dz-1',
        uri: 'https://cdns-preview.dzcdn.net/test.mp3',
        isDirectStream: true,
      }),
    } as any;

    const mockYt = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockResolvedValue([
        {
          provider: 'youtube',
          externalId: 'yt-1',
          title: 'Track A',
          artistName: 'Artist A',
          durationMs: 180_000,
          isPlayable: true,
          playbackCapability: 'direct_stream',
        },
      ]),
      searchDiscovery: jest.fn().mockResolvedValue({
        tracks: [
          {
            provider: 'youtube',
            externalId: 'yt-1',
            title: 'Track C',
            artistName: 'Artist C',
            durationMs: 180_000,
            isPlayable: true,
            playbackCapability: 'direct_stream',
          },
        ],
        playlists: [],
      }),
      resolvePlayback: jest.fn().mockResolvedValue({
        provider: 'youtube',
        externalId: 'yt-1',
        uri: 'https://yt.example.com/audio',
        isDirectStream: true,
      }),
    } as any;

    const manager = new ProviderManagerService(
      { id: 'audius', name: 'Audius', isEnabled: () => false } as any,
      { id: 'musicbrainz', name: 'MusicBrainz', isEnabled: () => false } as any,
      { id: 'jamendo', name: 'Jamendo', isEnabled: () => false } as any,
      mockYt,
      undefined,
      mockSc,
      undefined,
      svc,
      mockDz,
    );

    // 1. YouTube OFF blocks search, direct playback, AND fallback
    await svc.updatePolicy({ youtubeMode: 'off' });
    const searchOff = await manager.searchDiscovery('test', 10);
    expect(searchOff.tracks.some((t) => t.provider === 'youtube')).toBe(false);
    expect(mockYt.searchDiscovery).not.toHaveBeenCalled();

    await expect(manager.resolvePlayback('youtube', 'yt-1')).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(
      manager.resolvePlaybackWithFallback('soundcloud', 'sc-1', {
        title: 'Track A',
        artistName: 'Artist A',
      }),
    ).rejects.toThrow('preview-only');

    // 2. YouTube FALLBACK_ONLY blocks search & direct playback, but allows fallback from enabled SoundCloud
    await svc.updatePolicy({ youtubeMode: 'fallback_only' });
    const searchFb = await manager.searchDiscovery('test', 10);
    expect(searchFb.tracks.some((t) => t.provider === 'youtube')).toBe(false);
    await expect(manager.resolvePlayback('youtube', 'yt-1')).rejects.toThrow(
      ServiceUnavailableException,
    );
    const fbRes = await manager.resolvePlaybackWithFallback('soundcloud', 'sc-1', {
      title: 'Track A',
      artistName: 'Artist A',
      durationMs: 180_000,
    });
    expect(fbRes.fellBack).toBe(true);
    expect(fbRes.actualProvider).toBe('youtube');

    // 3. Disabled SoundCloud never falls back to YouTube
    await svc.updatePolicy({ soundcloudEnabled: false });
    await expect(
      manager.resolvePlaybackWithFallback('soundcloud', 'sc-1'),
    ).rejects.toThrow(ServiceUnavailableException);

    // 4. Disabled Deezer excluded from search & playback
    await svc.updatePolicy({ deezerEnabled: false });
    await expect(manager.resolvePlayback('deezer', 'dz-1')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  describe('DeezerProvider Encrypted ARL & Cookie Deletion', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-msrc-'));
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('encrypts Deezer ARL at rest with AES-256-GCM, never exposes plaintext, and deletes cleanly', () => {
      const cfg = {
        get: jest.fn((key: string, def?: any) => {
          if (key === 'storage.dataDir') return tempDir;
          if (key === 'auth.jwtSecret') return 'test-secret-32-characters-minimum!!';
          return def;
        }),
      } as any;

      const deezer = new DeezerProvider(cfg);
      expect(deezer.getArlStatus().configured).toBe(false);

      expect(() => deezer.saveEncryptedArl('short')).toThrow(BadRequestException);

      const secretArl = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';
      const status = deezer.saveEncryptedArl(secretArl);
      expect(status.configured).toBe(true);
      expect(status.syntacticallyValid).toBe(true);
      expect(JSON.stringify(status)).not.toContain(secretArl);

      const diskContents = fs.readFileSync(deezer.getEncryptedArlPath(), 'utf-8');
      expect(diskContents).not.toContain(secretArl);
      expect(JSON.parse(diskContents).v).toBe(1);

      const afterDelete = deezer.deleteArl();
      expect(afterDelete.configured).toBe(false);
      expect(fs.existsSync(deezer.getEncryptedArlPath())).toBe(false);
    });

    it('deletes admin-managed cookies and refreshes runtime provider', () => {
      const cfg = {
        get: jest.fn((key: string, def?: any) => {
          if (key === 'storage.dataDir') return tempDir;
          if (key === 'youtube.cookieFiles') return [];
          if (key === 'soundcloud.cookiesFile') return '';
          return def;
        }),
      } as any;
      const mockCookieMgr = {
        reloadCookiePaths: jest.fn(),
        getConfiguredPaths: jest.fn().mockReturnValue([]),
      };
      const mockSc = {
        setCookieFilePath: jest.fn(),
        getCookieFilePath: jest.fn().mockReturnValue(''),
      };

      const ops = new CookieOperationsService(
        cfg,
        mockCookieMgr as any,
        mockSc as any,
      );

      const future = Math.floor(Date.now() / 1000) + 86400;
      ops.uploadCookie('youtube', `.youtube.com\tTRUE\t/\tTRUE\t${future}\tSID\tval`);
      expect(ops.getCookieStatus('youtube').source).toBe('admin_managed');

      const afterDel = ops.deleteCookie('youtube');
      expect(afterDel.source).toBe('none');
      expect(afterDel.isConfigured).toBe(false);
      expect(mockCookieMgr.reloadCookiePaths).toHaveBeenLastCalledWith([], false);
    });
  });
});
