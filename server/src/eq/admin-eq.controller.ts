import {
  Body,
  Controller,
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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { EqPresetCategory, GlobalRole, User } from '../database/entities';
import { AdminEqPresetInput, AdminEqService } from './admin-eq.service';

@ApiTags('Admin EQ Presets')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
@Controller('admin/eq/presets')
export class AdminEqController {
  constructor(private readonly adminEqService: AdminEqService) {}

  @Get()
  @ApiOperation({ summary: 'List all EQ presets (published, draft, retired)' })
  public async listAll(
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('status') status?: 'all' | 'published' | 'draft' | 'retired',
  ) {
    return this.adminEqService.listAllPresets({ search, category, status });
  }

  @Post()
  @ApiOperation({ summary: 'Create a new public/draft EQ preset' })
  public async create(
    @Body() body: AdminEqPresetInput,
    @CurrentUser() actor: User,
  ) {
    return this.adminEqService.createPreset(body, actor.id);
  }

  @Post('import-parametric')
  @ApiOperation({ summary: 'Import a parametric AutoEQ / EqualizerAPO text preset with provenance' })
  public async importParametric(
    @Body()
    body: {
      name: string;
      category?: EqPresetCategory;
      brand?: string | null;
      model?: string | null;
      targetCurve?: string | null;
      sourceName: string;
      sourceUrl?: string | null;
      licenseName: string;
      attribution?: string | null;
      parametricText: string;
      isPublished?: boolean;
    },
    @CurrentUser() actor: User,
  ) {
    return this.adminEqService.importParametricText(body, actor.id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update an EQ preset and increment version' })
  public async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Partial<AdminEqPresetInput>,
    @CurrentUser() actor: User,
  ) {
    return this.adminEqService.updatePreset(id, body, actor.id);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish an EQ preset to public catalog' })
  public async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: User,
  ) {
    return this.adminEqService.setPublished(id, true, actor.id);
  }

  @Post(':id/unpublish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unpublish an EQ preset from public catalog' })
  public async unpublish(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: User,
  ) {
    return this.adminEqService.setPublished(id, false, actor.id);
  }

  @Post(':id/retire')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-retire an EQ preset while preserving user snapshots' })
  public async retire(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: User,
  ) {
    return this.adminEqService.retirePreset(id, actor.id);
  }
}
