import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseIntPipe,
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
import { AudioService } from '../../audio/audio.service';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { BackupRetentionTier, GlobalRole, User } from '../../database/entities';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PotProviderHealthService } from '../../providers/youtube/pot-provider-health.service';
import { OperationalSwitchesService } from '../../storage/operational-switches.service';
import {
  CookieProviderParamDto,
  ForceStopFfmpegDto,
  QueryOperationsAuditDto,
  ToggleOperationalSwitchDto,
  UploadCookieDto,
} from '../dto/admin-operations.dto';
import { AdminAuditService } from '../services/admin-audit.service';
import { CookieOperationsService } from '../services/cookie-operations.service';
import { OperationalMonitoringService } from '../services/operational-monitoring.service';
import { OperationsTelemetryService } from '../services/operations-telemetry.service';
import { PostgresBackupService } from '../services/postgres-backup.service';

@ApiTags('Admin Daily Operations')
@ApiBearerAuth()
@Controller('admin/ops')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
export class AdminOperationsController {
  constructor(
    private readonly cookieOpsService: CookieOperationsService,
    private readonly potHealthService: PotProviderHealthService,
    private readonly audioService: AudioService,
    private readonly telemetryService: OperationsTelemetryService,
    private readonly operationalSwitches: OperationalSwitchesService,
    private readonly adminAuditService: AdminAuditService,
    @Optional() private readonly backupService?: PostgresBackupService,
    @Optional() private readonly monitoringService?: OperationalMonitoringService,
    @Optional() private readonly rateLimitService?: RateLimitService,
  ) {}

  @Get('cookies')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get YouTube & SoundCloud cookie status (never returns cookie contents)' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden: admin role required' })
  public getAllCookies() {
    return {
      providers: this.cookieOpsService.getAllStatuses(),
      checkedAt: new Date().toISOString(),
    };
  }

  @Get('cookies/:provider/details')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'provider', enum: ['youtube', 'soundcloud'] })
  @ApiOperation({ summary: 'Get sanitized file-level and cookie-level Netscape metadata (never returns cookie values)' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden: admin role required' })
  public getCookieDetails(@Param() params: CookieProviderParamDto) {
    return this.cookieOpsService.getCookieDetails(params.provider);
  }

  @Put('cookies/:provider')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'provider', enum: ['youtube', 'soundcloud'] })
  @ApiOperation({ summary: 'Upload or rotate Netscape cookies.txt for YouTube or SoundCloud' })
  public async uploadCookie(
    @Param() params: CookieProviderParamDto,
    @Body() dto: UploadCookieDto,
    @CurrentUser() user: User,
  ) {
    const result = this.cookieOpsService.uploadCookie(params.provider, dto.content);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'ops.cookie.rotated',
      targetType: 'provider_cookie',
      targetId: params.provider,
      metadata: {
        provider: params.provider,
        source: result.source,
        validCookieLines: result.validCookieLines,
        sha256Prefix: result.sha256Prefix,
        hasBackup: result.hasBackup,
      },
    });

    return result;
  }

  @Post('cookies/:provider/rollback')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'provider', enum: ['youtube', 'soundcloud'] })
  @ApiOperation({ summary: 'Roll back to previous admin-managed cookie backup' })
  public async rollbackCookie(
    @Param() params: CookieProviderParamDto,
    @CurrentUser() user: User,
  ) {
    const result = this.cookieOpsService.rollbackCookie(params.provider);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'ops.cookie.rolled_back',
      targetType: 'provider_cookie',
      targetId: params.provider,
      metadata: {
        provider: params.provider,
        source: result.source,
        sha256Prefix: result.sha256Prefix,
      },
    });

    return result;
  }

  @Delete('cookies/:provider')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'provider', enum: ['youtube', 'soundcloud'] })
  @ApiOperation({ summary: 'Delete admin-managed cookie file and refresh runtime provider' })
  public async deleteCookie(
    @Param() params: CookieProviderParamDto,
    @CurrentUser() user: User,
  ) {
    const result = this.cookieOpsService.deleteCookie(params.provider);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'ops.cookie.deleted',
      targetType: 'provider_cookie',
      targetId: params.provider,
      metadata: {
        provider: params.provider,
        remainingSource: result.source,
      },
    });

    return result;
  }

  @Post('cookies/:provider/verify')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'provider', enum: ['youtube', 'soundcloud'] })
  @ApiOperation({ summary: 'Run bounded provider health check and cookie verification' })
  public async verifyProviderHealth(
    @Param() params: CookieProviderParamDto,
    @CurrentUser() user: User,
  ) {
    const result = await this.cookieOpsService.verifyProviderHealth(params.provider);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'ops.provider.health_checked',
      targetType: 'provider_health',
      targetId: params.provider,
      metadata: {
        healthy: result.healthy,
        status: result.status,
        errorCategory: result.errorCategory,
        latencyMs: result.latencyMs,
      },
    });

    return result;
  }

  @Get('pot-health')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Inspect bgutil-pot PO Token sidecar health' })
  public async getPotHealth() {
    const startedAt = Date.now();
    const status = await this.potHealthService.getStatus();
    const latencyMs = Date.now() - startedAt;

    let errorCategory: string | null = null;
    if (!status.isHealthy && status.error) {
      const lower = status.error.toLowerCase();
      if (lower.includes('abort') || lower.includes('timeout')) {
        errorCategory = 'timeout';
      } else if (lower.includes('enotfound') || lower.includes('econnrefused')) {
        errorCategory = 'unreachable';
      } else {
        errorCategory = 'http_error';
      }
    }

    return {
      ...status,
      latencyMs,
      errorCategory,
    };
  }

  @Get('streams')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List active app-owned FFmpeg streams and stuck detection status' })
  public getActiveStreams() {
    const streams = this.audioService.getActiveStreamsSnapshot();
    return {
      activeCount: streams.length,
      stuckCount: streams.filter((s) => s.isStuck).length,
      streams,
      collectedAt: new Date().toISOString(),
    };
  }

  @Post('streams/ffmpeg/:pid/force-stop')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'pid', type: Number })
  @ApiOperation({ summary: 'Force-stop a confirmed stuck app-owned FFmpeg process' })
  public async forceStopFfmpegProcess(
    @Param('pid', ParseIntPipe) pid: number,
    @Body() dto: ForceStopFfmpegDto,
    @CurrentUser() user: User,
  ) {
    const result = this.audioService.forceStopOwnedProcess(pid, dto.reason);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'ops.ffmpeg.force_stopped',
      targetType: 'ffmpeg_process',
      targetId: String(pid),
      metadata: {
        pid: result.pid,
        roomId: result.roomId,
        sessionType: result.sessionType,
        reason: result.reason,
      },
    });

    return result;
  }

  @Get('telemetry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get process and container cgroup CPU/memory telemetry' })
  public getTelemetry() {
    return this.telemetryService.getSnapshot();
  }

  @Get('telemetry/history')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get bounded 5-second rolling telemetry history (up to 15 minutes / 180 samples)' })
  public getTelemetryHistory(@Query('windowSec') windowSec?: string) {
    const parsed = windowSec !== undefined ? Number(windowSec) : undefined;
    return this.telemetryService.getHistory(parsed);
  }

  @Get('switches')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get emergency operational switches (Vault-Only Mode, Maintenance Mode)' })
  public getOperationalSwitches() {
    return this.operationalSwitches.getState();
  }

  @Put('switches/vault-only')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle Vault-Only Mode (blocks new external extraction/downloads)' })
  public async setVaultOnlyMode(
    @Body() dto: ToggleOperationalSwitchDto,
    @CurrentUser() user: User,
  ) {
    const state = await this.operationalSwitches.setVaultOnlyMode(
      dto.enabled,
      dto.reason,
      user.id,
    );

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: dto.enabled
        ? 'ops.switch.vault_only.enabled'
        : 'ops.switch.vault_only.disabled',
      targetType: 'operational_switch',
      targetId: 'operations.vault_only_mode',
      metadata: {
        enabled: state.enabled,
        reason: state.reason,
      },
    });

    return state;
  }

  @Put('switches/maintenance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle Maintenance Mode flag' })
  public async setMaintenanceMode(
    @Body() dto: ToggleOperationalSwitchDto,
    @CurrentUser() user: User,
  ) {
    const state = await this.operationalSwitches.setMaintenanceMode(
      dto.enabled,
      dto.reason,
      user.id,
    );

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: dto.enabled
        ? 'ops.switch.maintenance.enabled'
        : 'ops.switch.maintenance.disabled',
      targetType: 'operational_switch',
      targetId: 'operations.maintenance_mode',
      metadata: {
        enabled: state.enabled,
        reason: state.reason,
      },
    });

    return state;
  }

  @Get('audit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Query paginated Admin operations audit log' })
  public getAuditLogs(@Query() query: QueryOperationsAuditDto) {
    return this.adminAuditService.queryLogs(query);
  }

  @Get('monitoring')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get unified operational monitoring overview (DB, Redis, R2, Hot Cache, FFmpeg, Backups)' })
  public getMonitoringOverview() {
    return this.monitoringService!.getMonitoringOverview();
  }

  @Get('backups')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List PostgreSQL backup history, summary, and retention evaluation' })
  public async getBackups() {
    const [backups, summary, retention] = await Promise.all([
      this.backupService!.listBackups(50),
      this.backupService!.getBackupStatusSummary(),
      this.backupService!.evaluateRetentionPolicy(),
    ]);
    return { backups, summary, retention };
  }

  @Post('backups')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Trigger an on-demand PostgreSQL custom-format backup to R2' })
  public createBackup(
    @Body() body: { retentionTier?: BackupRetentionTier; skipR2Upload?: boolean },
    @CurrentUser() user: User,
  ) {
    return this.backupService!.createBackup({
      retentionTier: body?.retentionTier || BackupRetentionTier.Manual,
      actorUserId: user.id,
      skipR2Upload: Boolean(body?.skipR2Upload),
    });
  }

  @Post('backups/:id/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a backup object on R2 using SHA-256 and pg_restore --list' })
  public verifyBackup(@Param('id') id: string) {
    return this.backupService!.verifyBackupById(id);
  }

  @Get('rate-limits')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current API rate limit policy' })
  public getRateLimits() {
    return this.rateLimitService!.getPolicy();
  }

  @Put('rate-limits')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update API rate limit policy (audited)' })
  public async updateRateLimits(
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: User,
  ) {
    const updated = this.rateLimitService!.updatePolicy(body as any);
    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'admin.ops.rate_limits.update',
      targetType: 'rate_limit_policy',
      targetId: 'global',
      metadata: { enabled: updated.enabled, rules: updated.rules },
    });
    return updated;
  }

  @Get('alerts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get Telegram alert configuration (disabled by default, no secrets exposed)' })
  public getAlerts() {
    return this.monitoringService!.getAlertConfig();
  }

  @Put('alerts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update Telegram alert configuration (audited)' })
  public updateAlerts(
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: User,
  ) {
    return this.monitoringService!.updateAlertConfig(body as any, user.id);
  }
}
