import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  Album,
  Artist,
  Genre,
  GlobalRole,
  MediaAsset,
  Track,
  TrackSource,
  VaultInventoryItem,
  VaultScanCheckpoint,
} from '../database/entities';
import { TelegramVaultAdapter } from './telegram-vault.adapter';
import { VaultController } from './vault.controller';
import { VaultService } from './vault.service';

describe('VaultService', () => {
  let service: VaultService;
  let artistRepo: any;
  let albumRepo: any;
  let genreRepo: any;
  let trackRepo: any;
  let trackSourceRepo: any;
  let mediaAssetRepo: any;
  let vaultInventoryRepo: any;
  let vaultCheckpointRepo: any;
  let telegramVaultAdapter: any;
  let configService: any;

  beforeEach(async () => {
    artistRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => ({ id: 'artist-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    albumRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => ({ id: 'album-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    genreRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => ({ id: 'genre-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    trackRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => ({ id: 'track-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    trackSourceRepo = {
      findOne: jest.fn(),
      count: jest.fn().mockResolvedValue(3),
      create: jest.fn().mockImplementation((d) => ({ id: 'src-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    mediaAssetRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => ({ id: 'asset-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    vaultInventoryRepo = {
      createQueryBuilder: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([
          { scanStatus: 'discovered', cnt: '12' },
          { scanStatus: 'imported', cnt: '4' },
        ]),
      })),
    };
    vaultCheckpointRepo = {
      findOne: jest.fn().mockResolvedValue({
        chatId: '-1004414876471',
        lastScannedMessageId: 250,
        highestSeenMessageId: 255,
        totalMessagesScanned: 250,
        totalAudioFound: 16,
        scanDirection: 'forward',
        lastScanStatus: 'idle',
        lastScanStartedAt: null,
        lastScanCompletedAt: null,
      }),
    };
    telegramVaultAdapter = {
      getStatus: jest.fn().mockReturnValue({
        isConfigured: false,
        sessionMode: 'user_mtproto',
        connectionState: 'unconfigured',
        hasApiId: true,
        hasApiHash: true,
        hasChatId: true,
        hasDedicatedUserSession: false,
        chatId: '-1004414876471',
        account: null,
        lastError: null,
        lastConnectedAt: null,
      }),
      isConnected: jest.fn().mockReturnValue(false),
      getChannelInfo: jest.fn(),
    };
    configService = {
      get: jest.fn().mockReturnValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VaultService,
        { provide: getRepositoryToken(Artist), useValue: artistRepo },
        { provide: getRepositoryToken(Album), useValue: albumRepo },
        { provide: getRepositoryToken(Genre), useValue: genreRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: getRepositoryToken(MediaAsset), useValue: mediaAssetRepo },
        { provide: getRepositoryToken(VaultInventoryItem), useValue: vaultInventoryRepo },
        { provide: getRepositoryToken(VaultScanCheckpoint), useValue: vaultCheckpointRepo },
        { provide: TelegramVaultAdapter, useValue: telegramVaultAdapter },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<VaultService>(VaultService);
  });

  it('should normalize names cleanly', () => {
    expect(service.normalizeName('  The Weeknd  ')).toBe('the weeknd');
  });

  it('should resolve vault and artwork directories', () => {
    const vaultDir = service.getVaultDir();
    expect(vaultDir).toBeDefined();
    const artworkDir = service.getArtworkDir();
    expect(artworkDir).toBeDefined();
  });

  it('should return sanitized vault status in disconnected no-op mode without leaking paths or secrets', async () => {
    const status = await service.getVaultStatus();
    expect(status.localVault.importedTrackSourceCount).toBe(3);
    expect(typeof status.localVault.vaultDirExists).toBe('boolean');
    expect(status.telegramVault.connectionState).toBe('unconfigured');
    expect(status.telegramVault.sessionMode).toBe('user_mtproto');
    expect(status.telegramVault.checkpoint?.lastScannedMessageId).toBe(250);
    expect(status.telegramVault.inventorySummary).toEqual({
      total: 16,
      byStatus: {
        discovered: 12,
        imported: 4,
      },
    });
    expect(status.benchmarkGate).toEqual({
      largeFlacStabilityPassed: false,
      requiredBeforeMilestone: 'M6.9B',
    });
    expect(telegramVaultAdapter.getChannelInfo).not.toHaveBeenCalled();
  });

  it('enforces JwtAuthGuard, RolesGuard, and Admin role on VaultController', () => {
    const reflector = new Reflector();
    const guards = Reflect.getMetadata(GUARDS_METADATA, VaultController) || [];
    const roles = reflector.get<string[]>(ROLES_KEY, VaultController);

    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
    expect(roles).toEqual([GlobalRole.Admin]);
  });
});
