import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoomQueueItem, User } from '../database/entities';
import { QueueService } from './queue.service';

export class AddToQueueDto {
  @IsString()
  @IsOptional()
  trackId?: string;

  @IsString()
  @IsOptional()
  provider?: string;

  @IsString()
  @IsOptional()
  externalId?: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  artistName?: string;

  @IsString()
  @IsOptional()
  albumTitle?: string;

  @IsString()
  @IsOptional()
  coverUrl?: string;

  @IsNumber()
  @IsOptional()
  durationMs?: number;

  @IsIn(['end', 'next'])
  @IsOptional()
  position?: 'end' | 'next';

  @IsBoolean()
  @IsOptional()
  allowDuplicate?: boolean;

  @IsInt()
  @Min(1)
  @IsOptional()
  expectedRevision?: number;
}

export class ReorderQueueDto {
  @IsUUID('4')
  @IsNotEmpty()
  itemId!: string;

  @IsInt()
  @Min(0)
  targetPosition!: number;

  @IsInt()
  @Min(1)
  @IsOptional()
  expectedRevision?: number;
}

export class MoveToTopDto {
  @IsUUID('4')
  @IsNotEmpty()
  itemId!: string;

  @IsInt()
  @Min(1)
  @IsOptional()
  expectedRevision?: number;
}

export class ClearQueueDto {
  @IsInt()
  @Min(1)
  @IsOptional()
  expectedRevision?: number;
}

export class ToggleSmartQueueDto {
  @IsBoolean()
  enabled!: boolean;

  @IsInt()
  @Min(1)
  @IsOptional()
  expectedRevision?: number;
}

@ApiTags('Room Queue')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('rooms/:id/queue')
export class QueueController {
  constructor(private readonly queueService: QueueService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get the playback queue for a room' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  @ApiResponse({ status: 200, description: 'List of queued tracks' })
  public async getQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @CurrentUser() user: User,
  ): Promise<RoomQueueItem[]> {
    return this.queueService.getQueue(roomId, user.id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a track to the room playback queue' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  @ApiResponse({ status: 201, description: 'Track added to queue' })
  public async addToQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Body() dto: AddToQueueDto,
    @CurrentUser() user: User,
  ): Promise<RoomQueueItem> {
    return this.queueService.addToQueue(roomId, user.id, dto, dto.expectedRevision);
  }

  @Delete(':itemId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a track from the room playback queue' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  @ApiParam({ name: 'itemId', type: String, description: 'Queue item UUID' })
  @ApiResponse({ status: 200, description: 'Track removed from queue' })
  public async removeFromQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Param('itemId', new ParseUUIDPipe({ version: '4' })) itemId: string,
    @CurrentUser() user: User,
    @Query('expectedRevision') expectedRevisionRaw?: string,
  ): Promise<{ success: boolean }> {
    const parsedRev =
      expectedRevisionRaw !== undefined && expectedRevisionRaw !== ''
        ? Number(expectedRevisionRaw)
        : undefined;
    await this.queueService.removeFromQueue(
      roomId,
      user.id,
      itemId,
      Number.isFinite(parsedRev) ? parsedRev : undefined,
    );
    return { success: true };
  }

  @Post('reorder')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reorder a track position in the room playback queue' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  @ApiResponse({ status: 200, description: 'Updated queue' })
  public async reorderQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Body() dto: ReorderQueueDto,
    @CurrentUser() user: User,
  ): Promise<RoomQueueItem[]> {
    return this.queueService.reorderQueue(
      roomId,
      user.id,
      dto.itemId,
      Number(dto.targetPosition),
      dto.expectedRevision,
    );
  }

  @Post('move-to-top')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move a track to the top of the room queue (Play Next)' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  public async moveToTop(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Body() dto: MoveToTopDto,
    @CurrentUser() user: User,
  ): Promise<RoomQueueItem[]> {
    return this.queueService.moveToTop(
      roomId,
      user.id,
      dto.itemId,
      dto.expectedRevision,
    );
  }

  @Post('clear')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Clear upcoming tracks from the room queue' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  public async clearQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Body() dto: ClearQueueDto,
    @CurrentUser() user: User,
  ): Promise<{ cleared: number; queue: RoomQueueItem[] }> {
    return this.queueService.clearQueue(roomId, user.id, dto?.expectedRevision);
  }

  @Patch('smart')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Enable or disable Smart Queue for the room' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  public async toggleSmartQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Body() dto: ToggleSmartQueueDto,
    @CurrentUser() user: User,
  ): Promise<{ smartQueueEnabled: boolean; queue: RoomQueueItem[] }> {
    return this.queueService.setSmartQueueEnabled(
      roomId,
      user.id,
      dto.enabled,
      dto.expectedRevision,
    );
  }

  @Post('smart/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh Smart Queue suggestions for the room' })
  @ApiParam({ name: 'id', type: String, description: 'Room UUID' })
  public async refreshSmartQueue(
    @Param('id', new ParseUUIDPipe({ version: '4' })) roomId: string,
    @Body() dto: ClearQueueDto,
    @CurrentUser() user: User,
  ): Promise<RoomQueueItem[]> {
    return this.queueService.refreshSmartQueue(roomId, user.id, dto?.expectedRevision);
  }
}
