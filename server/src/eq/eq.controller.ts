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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { EqBandConfig, EqMode, User } from '../database/entities';
import { EqService } from './eq.service';

@ApiTags('Equalizer')
@Controller('eq')
export class EqController {
  constructor(private readonly eqService: EqService) {}

  @Get('presets')
  @ApiOperation({ summary: 'List published public EQ presets' })
  public async listPublicPresets(
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('mode') mode?: string,
    @Query('featured') featured?: string,
  ) {
    return this.eqService.listPublicPresets({ search, category, mode, featured });
  }

  @Get('presets/:id')
  @ApiOperation({ summary: 'Get a published public EQ preset by ID' })
  public async getPublicPreset(@Param('id', ParseUUIDPipe) id: string) {
    return this.eqService.getPublicPresetById(id);
  }

  @Get('me/preferences')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get authenticated user EQ preferences and active snapshot' })
  public async getMyPreferences(@CurrentUser() user: User) {
    return this.eqService.getMyPreferences(user.id);
  }

  @Put('me/preferences')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save authenticated user EQ preferences and active snapshot' })
  public async updateMyPreferences(
    @CurrentUser() user: User,
    @Body()
    body: {
      eqEnabled?: boolean;
      mode?: EqMode;
      activePresetType?: 'public' | 'user' | 'custom' | null;
      activePresetId?: string | null;
      preampDb?: number;
      autoHeadroom?: boolean;
      bands?: EqBandConfig[];
    },
  ) {
    return this.eqService.updateMyPreferences(user.id, body);
  }

  @Get('me/presets')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List custom EQ presets owned by authenticated user' })
  public async listMyPresets(@CurrentUser() user: User) {
    return this.eqService.listMyPresets(user.id);
  }

  @Post('me/presets')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a custom EQ preset owned by authenticated user' })
  public async createMyPreset(
    @CurrentUser() user: User,
    @Body()
    body: {
      name: string;
      mode: EqMode;
      preampDb?: number;
      bands: EqBandConfig[];
      sourcePublicPresetId?: string | null;
    },
  ) {
    return this.eqService.createMyPreset(user.id, body);
  }

  @Put('me/presets/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a custom EQ preset owned by authenticated user' })
  public async updateMyPreset(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body: {
      name?: string;
      mode?: EqMode;
      preampDb?: number;
      bands?: EqBandConfig[];
    },
  ) {
    return this.eqService.updateMyPreset(user.id, id, body);
  }

  @Delete('me/presets/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a custom EQ preset owned by authenticated user' })
  public async deleteMyPreset(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.eqService.deleteMyPreset(user.id, id);
  }

  @Get('me/favorites')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List authenticated user EQ favorites' })
  public async listMyFavorites(@CurrentUser() user: User) {
    return this.eqService.listMyFavorites(user.id);
  }

  @Post('me/favorites/toggle')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle favorite on a public or user EQ preset' })
  public async toggleFavorite(
    @CurrentUser() user: User,
    @Body() body: { presetType: 'public' | 'user'; presetId: string },
  ) {
    return this.eqService.toggleFavorite(user.id, body.presetType, body.presetId);
  }
}
