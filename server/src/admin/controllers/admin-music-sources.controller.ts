import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { GlobalRole, User } from '../../database/entities';
import { DeezerProvider } from '../../providers/adapters/deezer.provider';
import { SoundCloudProvider } from '../../providers/adapters/soundcloud.provider';
import { YouTubeProvider } from '../../providers/adapters/youtube.provider';
import { PotProviderHealthService } from '../../providers/youtube/pot-provider-health.service';
import {
  MUSIC_SOURCES_POLICY_KEY,
  MusicSourceConfigService,
} from '../../storage/music-source-config.service';
import {
  UpdateDeezerArlDto,
  UpdateMusicSourcesPolicyDto,
} from '../dto/admin-music-sources.dto';
import { AdminAuditService } from '../services/admin-audit.service';
import { CookieOperationsService } from '../services/cookie-operations.service';

@ApiTags('Admin Music Sources & Credentials')
@ApiBearerAuth()
@Controller('admin/sources')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
export class AdminMusicSourcesController {
  constructor(
    private readonly sourceConfigService: MusicSourceConfigService,
    private readonly cookieOpsService: CookieOperationsService,
    private readonly adminAuditService: AdminAuditService,
    @Optional() private readonly deezerProvider?: DeezerProvider,
    @Optional() private readonly soundcloudProvider?: SoundCloudProvider,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
    @Optional() private readonly potHealthService?: PotProviderHealthService,
  ) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get independent Music Source enablement policy and sanitized status' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden: admin role required' })
  public async getSourcesOverview() {
    const [{ policy, version, updatedAt }, cookies, pot] = await Promise.all([
      this.sourceConfigService.getPolicyWithMeta(),
      Promise.resolve(this.cookieOpsService.getAllStatuses()),
      this.potHealthService?.getStatus().catch(() => null),
    ]);

    const ytCookie = cookies.find((c) => c.provider === 'youtube');
    const scCookie = cookies.find((c) => c.provider === 'soundcloud');
    const deezerArl = this.deezerProvider?.getArlStatus() ?? {
      configured: false,
      syntacticallyValid: false,
      sha256Prefix: null,
      updatedAt: null,
    };

    return {
      policy,
      version,
      updatedAt,
      sources: [
        {
          id: 'vault',
          name: 'Telegram Vault',
          enabled: policy.vaultEnabled,
          mode: policy.vaultEnabled ? 'enabled' : 'disabled',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: true,
          credentialStatus: 'configured',
        },
        {
          id: 'deezer',
          name: 'Deezer',
          enabled: policy.deezerEnabled,
          mode: policy.deezerEnabled ? 'enabled' : 'disabled',
          supportsSearch: true,
          supportsPlayback: this.deezerProvider?.getCapabilities().canStream ?? false,
          adapterAvailable: this.deezerProvider?.isEnabled() ?? false,
          credentialRequired: false,
          credentialConfigured: deezerArl.configured,
          credentialStatus:
            deezerArl.credentialState ??
            (deezerArl.configured
              ? deezerArl.syntacticallyValid
                ? 'configured'
                : 'invalid'
              : 'not_configured'),
          credentialSha256Prefix: deezerArl.sha256Prefix,
          credentialUpdatedAt: deezerArl.updatedAt,
          lastHealthCheckAt: deezerArl.lastVerification?.checkedAt ?? null,
          lastVerification: deezerArl.lastVerification ?? null,
        },
        {
          id: 'soundcloud',
          name: 'SoundCloud',
          enabled: policy.soundcloudEnabled,
          mode: policy.soundcloudEnabled ? 'enabled' : 'disabled',
          supportsSearch: true,
          supportsPlayback: true,
          adapterAvailable: this.soundcloudProvider?.isEnabled() ?? false,
          credentialRequired: false,
          credentialConfigured: scCookie?.isConfigured ?? false,
          credentialStatus: scCookie?.status ?? 'missing',
          credentialSource: scCookie?.source ?? 'none',
          hasBackup: scCookie?.hasBackup ?? false,
          lastHealthCheckAt: scCookie?.lastHealthCheckAt ?? null,
          lastErrorCategory: scCookie?.lastErrorCategory ?? 'none',
          lastErrorMessage: scCookie?.lastErrorMessage ?? null,
        },
        {
          id: 'youtube',
          name: 'YouTube',
          enabled: policy.youtubeMode !== 'off',
          mode: policy.youtubeMode,
          supportsSearch: policy.youtubeMode === 'on',
          supportsPlayback: policy.youtubeMode !== 'off',
          adapterAvailable: this.youtubeProvider?.isEnabled() ?? false,
          credentialRequired: false,
          credentialConfigured: ytCookie?.isConfigured ?? false,
          credentialStatus: ytCookie?.status ?? 'missing',
          credentialSource: ytCookie?.source ?? 'none',
          hasBackup: ytCookie?.hasBackup ?? false,
          lastHealthCheckAt: ytCookie?.lastHealthCheckAt ?? null,
          lastErrorCategory: ytCookie?.lastErrorCategory ?? 'none',
          lastErrorMessage: ytCookie?.lastErrorMessage ?? null,
          potHealthy: pot?.isHealthy ?? false,
        },
      ],
    };
  }

  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update Music Source enablement policy at runtime without restart' })
  public async updateSourcesPolicy(
    @Body() dto: UpdateMusicSourcesPolicyDto,
    @CurrentUser() user: User,
  ) {
    if (
      dto.vaultEnabled === undefined &&
      dto.deezerEnabled === undefined &&
      dto.soundcloudEnabled === undefined &&
      dto.youtubeMode === undefined
    ) {
      throw new BadRequestException('Provide at least one music source setting to update.');
    }

    const updated = await this.sourceConfigService.updatePolicy(
      {
        ...(dto.vaultEnabled !== undefined ? { vaultEnabled: dto.vaultEnabled } : {}),
        ...(dto.deezerEnabled !== undefined ? { deezerEnabled: dto.deezerEnabled } : {}),
        ...(dto.soundcloudEnabled !== undefined
          ? { soundcloudEnabled: dto.soundcloudEnabled }
          : {}),
        ...(dto.youtubeMode !== undefined ? { youtubeMode: dto.youtubeMode } : {}),
      },
      user.id,
      dto.expectedVersion,
    );

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'music.sources.updated',
      targetType: 'music_source_policy',
      targetId: MUSIC_SOURCES_POLICY_KEY,
      metadata: {
        previousPolicy: updated.previousPolicy,
        policy: updated.policy,
        version: updated.version,
      },
    });

    return {
      policy: updated.policy,
      version: updated.version,
      updatedAt: updated.updatedAt,
    };
  }

  @Get('deezer/arl')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get masked Deezer ARL status (never returns ARL value)' })
  public getDeezerArlStatus() {
    if (!this.deezerProvider) {
      return { configured: false, syntacticallyValid: false, sha256Prefix: null, updatedAt: null };
    }
    return this.deezerProvider.getArlStatus();
  }

  @Put('deezer/arl')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Encrypt and store Deezer ARL credential at rest' })
  public async updateDeezerArl(
    @Body() dto: UpdateDeezerArlDto,
    @CurrentUser() user: User,
  ) {
    if (!this.deezerProvider) {
      throw new BadRequestException('Deezer provider is unavailable.');
    }
    const status = this.deezerProvider.saveEncryptedArl(dto.arl);

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'music.deezer_arl.updated',
      targetType: 'provider_credential',
      targetId: 'deezer',
      metadata: {
        configured: status.configured,
        syntacticallyValid: status.syntacticallyValid,
        sha256Prefix: status.sha256Prefix,
      },
    });

    return status;
  }

  @Delete('deezer/arl')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete stored Deezer ARL credential without disabling public search' })
  public async deleteDeezerArl(@CurrentUser() user: User) {
    if (!this.deezerProvider) {
      throw new BadRequestException('Deezer provider is unavailable.');
    }
    const status = this.deezerProvider.deleteArl();

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'music.deezer_arl.deleted',
      targetType: 'provider_credential',
      targetId: 'deezer',
      metadata: {
        configured: status.configured,
      },
    });

    return status;
  }

  @Post('deezer/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify Deezer public catalog and optional ARL authentication' })
  public async verifyDeezer(@CurrentUser() user: User) {
    if (!this.deezerProvider) {
      throw new BadRequestException('Deezer provider is unavailable.');
    }
    const result = await this.deezerProvider.verifyConnectionAndArl();

    await this.adminAuditService.record({
      actorUserId: user.id,
      action: 'music.deezer.verified',
      targetType: 'provider_health',
      targetId: 'deezer',
      metadata: {
        status: result.status,
        providerReachable: result.providerReachable,
        searchFunctional: result.searchFunctional,
        authVerified: result.authVerified,
        errorCategory: result.errorCategory,
        latencyMs: result.latencyMs,
      },
    });

    return result;
  }
}
