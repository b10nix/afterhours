import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import {
  GlobalRole,
  HotCacheEntry,
  StorageMigrationItem,
  StorageMigrationJob,
  SystemSetting,
  User,
} from '../../database/entities';
import { ActiveStreamRegistry } from '../../storage/active-stream.registry';
import { HotCacheService } from '../../storage/hot-cache.service';
import {
  STORAGE_POLICY_SETTING_KEY,
  StorageConfigService,
} from '../../storage/storage-config.service';
import { StorageMigrationService } from '../../storage/storage-migration.service';
import { StorageService } from '../../storage/storage.service';
import {
  CreateStorageMigrationJobDto,
  ListHotCacheQueryDto,
  ListMigrationItemsQueryDto,
  ListMigrationJobsQueryDto,
  ListStorageInventoryQueryDto,
  RetryMigrationJobDto,
  ToggleHotCachePinDto,
  UpdateStoragePolicyDto,
} from '../dto/admin-storage.dto';
import { AdminAuditService } from '../services/admin-audit.service';
import { StorageInventoryService } from '../services/storage-inventory.service';

@ApiTags('Admin Storage & Migration')
@ApiBearerAuth()
@Controller('admin/storage')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
export class AdminStorageController {
  constructor(
    private readonly storageConfigService: StorageConfigService,
    private readonly storageService: StorageService,
    private readonly migrationService: StorageMigrationService,
    private readonly hotCacheService: HotCacheService,
    private readonly adminAuditService: AdminAuditService,
    @InjectRepository(SystemSetting)
    private readonly settingRepo: Repository<SystemSetting>,
    @InjectRepository(StorageMigrationJob)
    private readonly jobRepo: Repository<StorageMigrationJob>,
    @InjectRepository(StorageMigrationItem)
    private readonly itemRepo: Repository<StorageMigrationItem>,
    @InjectRepository(HotCacheEntry)
    private readonly hotCacheRepo: Repository<HotCacheEntry>,
    @Optional()
    private readonly activeStreamRegistry?: ActiveStreamRegistry,
    @Optional()
    private readonly storageInventoryService?: StorageInventoryService,
  ) {}

  @Get('config')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get active storage policy, revision, and backend availability' })
  @ApiResponse({ status: 200, description: 'Sanitized storage configuration and health' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden: admin role required' })
  public async getStorageConfig() {
    const [policy, settingRow, health] = await Promise.all([
      this.storageConfigService.getPolicy(),
      this.settingRepo.findOne({ where: { key: STORAGE_POLICY_SETTING_KEY } }),
      this.storageService.getAllStorageHealth(false),
    ]);

    return {
      policy,
      version: settingRow?.version ?? 0,
      updatedAt: settingRow?.updatedAt?.toISOString?.() ?? null,
      availability: {
        localDisk: {
          available: health.localDisk.accessible,
          freeBytes: health.localDisk.freeBytes ?? null,
          totalBytes: health.localDisk.totalBytes ?? null,
        },
        r2Vault: {
          configured: health.r2Vault.status !== 'unconfigured',
          available: health.r2Vault.accessible,
          bucket: health.r2Vault.bucket,
          error: health.r2Vault.error ?? null,
        },
        r2HotCache: {
          configured: health.r2HotCache.status !== 'unconfigured',
          available: health.r2HotCache.accessible,
          bucket: health.r2HotCache.bucket,
          error: health.r2HotCache.error ?? null,
        },
      },
    };
  }

  @Put('config')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update storage policy targets (vaultTarget / hotCacheTarget)' })
  public async updateStorageConfig(
    @Body() dto: UpdateStoragePolicyDto,
    @CurrentUser() user: User,
  ) {
    if (!dto.vaultTarget && !dto.hotCacheTarget) {
      throw new BadRequestException(
        'Provide at least one of vaultTarget or hotCacheTarget.',
      );
    }

    if (dto.expectedVersion !== undefined) {
      const currentRow = await this.settingRepo.findOne({
        where: { key: STORAGE_POLICY_SETTING_KEY },
      });
      const currentVersion = currentRow?.version ?? 0;
      if (dto.expectedVersion !== currentVersion) {
        throw new ConflictException(
          `Storage policy revision conflict (expected v${dto.expectedVersion}, current v${currentVersion}). Refresh and retry.`,
        );
      }
    }

    const previousPolicy = await this.storageConfigService.getPolicy();
    const updatedPolicy = await this.storageConfigService.updatePolicy(
      {
        ...(dto.vaultTarget ? { vaultTarget: dto.vaultTarget } : {}),
        ...(dto.hotCacheTarget ? { hotCacheTarget: dto.hotCacheTarget } : {}),
      },
      user.id,
    );

    const settingRow = await this.settingRepo.findOne({
      where: { key: STORAGE_POLICY_SETTING_KEY },
    });

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'storage.policy.updated',
      targetType: 'storage_policy',
      targetId: STORAGE_POLICY_SETTING_KEY,
      metadata: {
        previousPolicy,
        updatedPolicy,
        version: settingRow?.version ?? null,
      },
    });

    return {
      policy: updatedPolicy,
      version: settingRow?.version ?? 1,
      updatedAt: settingRow?.updatedAt?.toISOString?.() ?? new Date().toISOString(),
    };
  }

  @Get('health')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run fresh health checks on Local Disk and R2 buckets' })
  public async getStorageHealth() {
    const health = await this.storageService.getAllStorageHealth(true);
    return {
      localDisk: health.localDisk,
      r2Vault: {
        configured: health.r2Vault.status !== 'unconfigured',
        ok: health.r2Vault.accessible,
        status: health.r2Vault.status,
        bucket: health.r2Vault.bucket,
        latencyMs: health.r2Vault.latencyMs ?? null,
        error: health.r2Vault.error ?? null,
      },
      r2HotCache: {
        configured: health.r2HotCache.status !== 'unconfigured',
        ok: health.r2HotCache.accessible,
        status: health.r2HotCache.status,
        bucket: health.r2HotCache.bucket,
        latencyMs: health.r2HotCache.latencyMs ?? null,
        error: health.r2HotCache.error ?? null,
      },
      checkedAt: new Date().toISOString(),
    };
  }

  @Get('migrations')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List storage migration jobs (paginated)' })
  public async listMigrations(@Query() query: ListMigrationJobsQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const where: Record<string, unknown> = {};
    if (query.category) where.category = query.category;
    if (query.status) where.status = query.status;

    const [items, total] = await this.jobRepo.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  @Post('migrations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a non-destructive storage migration job' })
  public async createMigration(
    @Body() dto: CreateStorageMigrationJobDto,
    @CurrentUser() user: User,
  ) {
    const job = await this.migrationService.createJob({
      category: dto.category,
      sourceBackend: dto.sourceBackend,
      destinationBackend: dto.targetBackend,
      initiatedBy: user.id,
      autoStart: dto.autoStart ?? true,
      concurrency: dto.concurrency ?? 2,
    });

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'storage.migration.created',
      targetType: 'storage_migration_job',
      targetId: job.id,
      metadata: {
        category: job.category,
        sourceBackend: job.sourceBackend,
        destinationBackend: job.destinationBackend,
        totalItems: job.totalItems,
        autoStart: dto.autoStart ?? true,
      },
    });

    return job;
  }

  @Get('migrations/:jobId')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'jobId', type: String })
  @ApiOperation({ summary: 'Get storage migration job status and progress' })
  public async getMigrationDetail(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
  ) {
    const job = await this.migrationService.getJobStatus(jobId, false);
    const progressPercent =
      job.totalItems > 0
        ? Math.min(
            100,
            Math.round(
              ((job.completedItems + job.skippedItems + job.failedItems) /
                job.totalItems) *
                100,
            ),
          )
        : 100;

    return {
      ...job,
      progressPercent,
    };
  }

  @Get('migrations/:jobId/items')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'jobId', type: String })
  @ApiOperation({ summary: 'List paginated items for a storage migration job' })
  public async listMigrationItems(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Query() query: ListMigrationItemsQueryDto,
  ) {
    await this.migrationService.getJobStatus(jobId, false);

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));
    const where: Record<string, unknown> = { jobId };
    if (query.status) where.status = query.status;

    const [items, total] = await this.itemRepo.findAndCount({
      where,
      order: { createdAt: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      items: items.map((item) => {
        const resolvedSize = Number(item.verifiedSizeBytes || item.expectedSizeBytes || 0);
        const verificationStatus =
          item.verificationStatus ||
          (item.verifiedSha256 ? 'verified' : 'not_available');
        return {
          ...item,
          storageKey: item.destinationKey || item.sourceKey,
          bytesSize: Number.isFinite(resolvedSize) ? resolvedSize : 0,
          verificationStatus,
          checksumVerified: verificationStatus === 'verified',
        };
      }),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  @Post('migrations/:jobId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'jobId', type: String })
  @ApiOperation({ summary: 'Retry failed items in a storage migration job' })
  public async retryMigration(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Body() dto: RetryMigrationJobDto,
    @CurrentUser() user: User,
  ) {
    const job = await this.migrationService.retryJob(jobId, dto.autoStart ?? true);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'storage.migration.retried',
      targetType: 'storage_migration_job',
      targetId: job.id,
      metadata: {
        status: job.status,
        totalItems: job.totalItems,
        failedItems: job.failedItems,
      },
    });

    return job;
  }

  @Post('migrations/:jobId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'jobId', type: String })
  @ApiOperation({ summary: 'Safely cancel a running or pending storage migration job' })
  public async cancelMigration(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @CurrentUser() user: User,
  ) {
    const job = await this.migrationService.cancelJob(jobId);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'storage.migration.cancelled',
      targetType: 'storage_migration_job',
      targetId: job.id,
      metadata: {
        status: job.status,
        completedItems: job.completedItems,
        totalItems: job.totalItems,
      },
    });

    return job;
  }

  @Get('hot-cache')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List Hot Cache entries (paginated, filterable)' })
  public async listHotCacheEntries(@Query() query: ListHotCacheQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 30));

    const qb = this.hotCacheRepo
      .createQueryBuilder('entry')
      .orderBy('entry.lastAccessedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.provider) {
      qb.andWhere('entry.provider = :provider', { provider: query.provider });
    }
    if (query.status) {
      qb.andWhere('entry.status = :status', { status: query.status });
    }
    if (query.search && query.search.trim()) {
      const term = `%${query.search.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(COALESCE(entry.title, \'\')) LIKE :term OR LOWER(COALESCE(entry.artistName, \'\')) LIKE :term OR LOWER(entry.externalId) LIKE :term)',
        { term },
      );
    }

    const [items, total] = await qb.getManyAndCount();
    const activeEntryIds = this.activeStreamRegistry?.getActiveIds() ?? [];
    const activeSet = new Set(activeEntryIds);

    const aggRaw = await this.hotCacheRepo
      .createQueryBuilder('entry')
      .select('COUNT(entry.id)', 'totalEntries')
      .addSelect('COALESCE(SUM(entry.fileSizeBytes), 0)', 'totalBytes')
      .addSelect(
        'SUM(CASE WHEN entry.pinned = true THEN 1 ELSE 0 END)',
        'pinnedCount',
      )
      .getRawOne<{ totalEntries?: string; totalBytes?: string; pinnedCount?: string }>();

    return {
      items: items.map((item) => ({
        ...item,
        isActivelyPlaying: activeSet.has(item.id),
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      summary: {
        totalEntries: Number(aggRaw?.totalEntries ?? 0),
        totalBytes: Number(aggRaw?.totalBytes ?? 0),
        pinnedCount: Number(aggRaw?.pinnedCount ?? 0),
        activeStreamCount: activeEntryIds.length,
      },
    };
  }

  @Put('hot-cache/:entryId/pin')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'entryId', type: String })
  @ApiOperation({ summary: 'Pin or unpin a Hot Cache entry from LRU eviction' })
  public async setHotCachePinned(
    @Param('entryId', new ParseUUIDPipe({ version: '4' })) entryId: string,
    @Body() dto: ToggleHotCachePinDto,
    @CurrentUser() user: User,
  ) {
    const updated = await this.hotCacheService.setPinned(entryId, dto.pinned);
    if (!updated) {
      throw new NotFoundException(`Hot Cache entry "${entryId}" not found`);
    }

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'storage.hot_cache.pin_updated',
      targetType: 'hot_cache_entry',
      targetId: entryId,
      metadata: { pinned: dto.pinned },
    });

    return updated;
  }

  @Get('inventory')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Read-only Storage Inventory Explorer across Local SSD and Cloudflare R2' })
  public async getStorageInventory(@Query() query: ListStorageInventoryQueryDto) {
    if (!this.storageInventoryService) {
      throw new NotFoundException('StorageInventoryService is unavailable');
    }
    return this.storageInventoryService.getInventory(query);
  }

  @Post('hot-cache/enforce-quota')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Trigger Hot Cache LRU quota enforcement' })
  public async enforceHotCacheQuota(@CurrentUser() user: User) {
    const result = await this.hotCacheService.enforceQuota();

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'storage.hot_cache.quota_enforced',
      targetType: 'hot_cache',
      targetId: null,
      metadata: { ...result },
    });

    return result;
  }
}
