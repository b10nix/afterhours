import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GlobalRole, User } from '../database/entities';
import { AdminService } from './admin.service';
import {
  AdminAuditQueryDto,
  AdminLyricsListQueryDto,
  SaveAdminLyricsDto,
  ValidateAdminLyricsDto,
} from './dto/admin-lyrics.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('overview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get Admin dashboard overview counts' })
  @ApiResponse({ status: 200, description: 'Real catalog, user, lyrics, and active Jam counts' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden: admin role required' })
  public async getOverview() {
    return this.adminService.getOverview();
  }

  @Get('lyrics')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List catalog tracks and cached/curated lyrics availability' })
  public async listLyricsCatalog(@Query() query: AdminLyricsListQueryDto) {
    return this.adminService.listLyricsCatalog(query);
  }

  @Get('lyrics/audit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get recent Admin lyrics audit trail' })
  public async getAuditHistory(@Query() query: AdminAuditQueryDto) {
    return this.adminService.getAuditHistory(query);
  }

  @Post('lyrics/validate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Validate raw lyrics content and generate synchronized preview payload' })
  public async validateLyrics(@Body() dto: ValidateAdminLyricsDto) {
    return this.adminService.validateLyrics(dto);
  }

  @Get('lyrics/:trackId')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'trackId', type: String })
  @ApiOperation({ summary: 'Get detailed track lyrics, override status, and track audit logs' })
  public async getTrackLyricsDetail(
    @Param('trackId', new ParseUUIDPipe({ version: '4' })) trackId: string,
  ) {
    return this.adminService.getTrackLyricsDetail(trackId);
  }

  @Post('lyrics/:trackId/upload')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'trackId', type: String })
  @ApiOperation({ summary: 'Upload or save Admin-curated lyrics for a track' })
  public async uploadLyrics(
    @Param('trackId', new ParseUUIDPipe({ version: '4' })) trackId: string,
    @Body() dto: SaveAdminLyricsDto,
    @CurrentUser() user: User,
  ) {
    return this.adminService.saveOrReplaceLyrics({
      trackId,
      dto,
      adminUserId: user.id,
      sourceAction: 'upload',
    });
  }

  @Put('lyrics/:trackId')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'trackId', type: String })
  @ApiOperation({ summary: 'Edit or replace Admin-curated lyrics for a track' })
  public async replaceLyrics(
    @Param('trackId', new ParseUUIDPipe({ version: '4' })) trackId: string,
    @Body() dto: SaveAdminLyricsDto,
    @CurrentUser() user: User,
  ) {
    return this.adminService.saveOrReplaceLyrics({
      trackId,
      dto,
      adminUserId: user.id,
      sourceAction: 'edit',
    });
  }

  @Post('lyrics/:trackId/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'trackId', type: String })
  @ApiOperation({ summary: 'Refresh external LRCLIB lyrics without overwriting Admin overrides' })
  public async refreshExternalLyrics(
    @Param('trackId', new ParseUUIDPipe({ version: '4' })) trackId: string,
    @CurrentUser() user: User,
  ) {
    return this.adminService.refreshExternalLyrics(trackId, user.id);
  }

  @Delete('lyrics/:trackId')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'trackId', type: String })
  @ApiOperation({ summary: 'Delete Admin-curated lyrics override and restore external fallback' })
  public async deleteAdminOverride(
    @Param('trackId', new ParseUUIDPipe({ version: '4' })) trackId: string,
    @CurrentUser() user: User,
  ) {
    return this.adminService.deleteAdminOverride(trackId, user.id);
  }
}
