import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import * as fs from 'fs';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { Room, RoomJoinRequest, RoomPlayback, User } from '../../database/entities';
import {
  CreateRoomDto,
  JoinByInviteDto,
  JoinRoomDto,
  RegenerateInviteDto,
} from '../dto/create-room.dto';
import { ExpectedRevisionDto, PlaybackPlayDto, SeekPlaybackDto } from '../dto/playback-play.dto';
import { TransferHostDto } from '../dto/transfer-host.dto';
import { JamStateSnapshot, RoomsPlaybackService } from '../services/rooms-playback.service';
import {
  JoinRequestStatusSnapshot,
  JoinTwinResult,
  RoomsService,
} from '../services/rooms.service';

@ApiTags('Rooms / Jam')
@ApiBearerAuth()
@Controller('rooms')
export class RoomsController {
  constructor(
    private readonly roomsService: RoomsService,
    @Optional() private readonly playbackService?: RoomsPlaybackService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Start a new private invite-only Jam (max 2 participants)' })
  @ApiResponse({ status: 201, description: 'Jam created successfully' })
  @ApiResponse({ status: 400, description: 'Validation failed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  public async createRoom(
    @Body() dto: CreateRoomDto,
    @CurrentUser() user: User,
  ): Promise<Room> {
    return this.roomsService.createRoom(user.id, dto);
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get active Jam for the authenticated user (public directory disabled)' })
  @ApiResponse({ status: 200, description: 'Caller active Jam list (0 or 1 item)' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  public async getActiveRooms(
    @Query('isPrivate') isPrivate?: string | boolean,
    @CurrentUser() user?: User,
  ): Promise<Room[]> {
    const isPrivateBool =
      isPrivate === undefined
        ? true
        : typeof isPrivate === 'boolean'
          ? isPrivate
          : isPrivate === 'true' || isPrivate === '1';

    return this.roomsService.getActiveRooms({ isPrivate: isPrivateBool }, user?.id);
  }

  @Get('user/active')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Get current user's active Jam session" })
  @ApiResponse({ status: 200, description: 'Active Jam details or null' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  public async getUserActiveRoom(
    @CurrentUser() user: User,
  ): Promise<Room | null> {
    return this.roomsService.getUserActiveRoom(user.id);
  }

  @Post('join')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Join a private Twin using an invite code' })
  @ApiResponse({ status: 200, description: 'Joined Twin or created pending approval request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Invalid or unavailable Twin code' })
  @ApiResponse({ status: 429, description: 'Too many invalid invite attempts' })
  public async joinByInviteCode(
    @Body() dto: JoinByInviteDto,
    @CurrentUser() user: User,
    @Req() req?: FastifyRequest,
  ): Promise<JoinTwinResult> {
    const sourceIp = req?.ip || req?.raw?.socket?.remoteAddress;
    return sourceIp !== undefined
      ? this.roomsService.joinByInviteCode(dto.inviteCode, user.id, sourceIp)
      : this.roomsService.joinByInviteCode(dto.inviteCode, user.id);
  }

  @Get('join-requests/:requestId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check pending custom-phrase join request status (requester only)' })
  @ApiParam({ name: 'requestId', description: 'Join Request UUID', type: String })
  @ApiResponse({ status: 200, description: 'Join request status snapshot' })
  public async getMyJoinRequestStatus(
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string,
    @CurrentUser() user: User,
  ): Promise<JoinRequestStatusSnapshot> {
    return this.roomsService.getMyJoinRequestStatus(requestId, user.id);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get details of a private Jam by ID (participants only)' })
  @ApiParam({ name: 'id', description: 'Jam UUID', type: String })
  @ApiResponse({ status: 200, description: 'Jam details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Private Jam access denied' })
  @ApiResponse({ status: 404, description: 'Jam not found' })
  public async getRoomById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<Room> {
    return this.roomsService.getRoomForMember(id, user.id);
  }

  @Post(':id/join')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Join or reconnect to a private Twin (invite code required for new guests)' })
  @ApiParam({ name: 'id', description: 'Jam UUID', type: String })
  @ApiResponse({ status: 200, description: 'Joined Twin or queued for approval' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Invalid or unavailable Twin code' })
  @ApiResponse({ status: 429, description: 'Too many invalid invite attempts' })
  public async joinRoom(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() body?: JoinRoomDto,
    @Req() req?: FastifyRequest,
  ): Promise<JoinTwinResult> {
    const sourceIp = req?.ip || req?.raw?.socket?.remoteAddress;
    return sourceIp !== undefined
      ? this.roomsService.joinRoom(id, user.id, body?.inviteCode, sourceIp)
      : this.roomsService.joinRoom(id, user.id, body?.inviteCode);
  }

  @Get(':id/join-requests')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List pending custom-phrase join requests (host only)' })
  @ApiParam({ name: 'id', description: 'Twin UUID', type: String })
  public async getJoinRequests(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<RoomJoinRequest[]> {
    return this.roomsService.getJoinRequests(id, user.id);
  }

  @Post(':id/join-requests/:requestId/approve')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve a pending custom-phrase join request (host only)' })
  @ApiParam({ name: 'id', description: 'Twin UUID', type: String })
  @ApiParam({ name: 'requestId', description: 'Join Request UUID', type: String })
  public async approveJoinRequest(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string,
    @CurrentUser() user: User,
  ): Promise<RoomJoinRequest> {
    return this.roomsService.approveJoinRequest(id, requestId, user.id);
  }

  @Post(':id/join-requests/:requestId/reject')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a pending custom-phrase join request (host only)' })
  @ApiParam({ name: 'id', description: 'Twin UUID', type: String })
  @ApiParam({ name: 'requestId', description: 'Join Request UUID', type: String })
  public async rejectJoinRequest(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string,
    @CurrentUser() user: User,
  ): Promise<RoomJoinRequest> {
    return this.roomsService.rejectJoinRequest(id, requestId, user.id);
  }

  @Post(':id/invite/regenerate')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Regenerate Jam invite code and reset expiration (host only)' })
  @ApiParam({ name: 'id', description: 'Jam UUID', type: String })
  @ApiResponse({ status: 200, description: 'Invite regenerated' })
  @ApiResponse({ status: 403, description: 'Only host can manage invite' })
  public async regenerateInvite(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() dto?: RegenerateInviteDto,
  ): Promise<Room> {
    if (dto?.codeTheme || dto?.customCode) {
      return this.roomsService.regenerateInvite(id, user.id, dto?.inviteTtlSec, {
        codeTheme: dto.codeTheme,
        customCode: dto.customCode,
      });
    }
    return this.roomsService.regenerateInvite(id, user.id, dto?.inviteTtlSec);
  }

  @Delete(':id/members/:targetUserId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a guest participant from the Jam (host only)' })
  @ApiParam({ name: 'id', description: 'Jam UUID', type: String })
  @ApiParam({ name: 'targetUserId', description: 'Participant User UUID', type: String })
  @ApiResponse({ status: 200, description: 'Participant removed' })
  @ApiResponse({ status: 403, description: 'Only host can remove participants' })
  public async removeMember(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('targetUserId', new ParseUUIDPipe({ version: '4' })) targetUserId: string,
    @CurrentUser() user: User,
  ): Promise<Room> {
    return this.roomsService.removeMember(id, user.id, targetUserId);
  }

  @Post(':id/leave')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Leave a listening room without closing it for others' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Left room successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  public async leaveRoom(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<{ left: boolean; roomId: string }> {
    return this.roomsService.leaveRoom(id, user.id);
  }

  @Post(':id/transfer-host')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Transfer host privileges to another room member' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Host transferred successfully' })
  @ApiResponse({ status: 400, description: 'Target user is not a room member or room is inactive' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only host or owner can transfer host duties' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  public async transferHost(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: TransferHostDto,
    @CurrentUser() user: User,
  ): Promise<Room> {
    return this.roomsService.transferHostTo(id, user.id, dto.targetUserId);
  }

  @Post(':id/reclaim-host')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomically reclaim host role by the immutable room owner' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Host reclaimed successfully' })
  @ApiResponse({ status: 400, description: 'Room is inactive' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only room owner can reclaim host privileges' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  public async reclaimHost(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<Room> {
    return this.roomsService.reclaimHost(id, user.id);
  }

  @Get(':id/state')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get authoritative Jam playback and queue snapshot' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Authoritative Jam state snapshot' })
  public async getJamState(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<JamStateSnapshot> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.getAuthoritativeState(id, user.id);
  }

  @Post(':id/playback/play')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start playback in Jam (Host or Guest participant)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Playback started successfully' })
  @ApiResponse({ status: 400, description: 'Invalid source or closed room' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can control playback' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async startPlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: PlaybackPlayDto,
    @CurrentUser() user: User,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.startPlayback(id, user.id, dto);
  }

  @Post(':id/playback/pause')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pause playback in Jam (Host or Guest participant)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Playback paused successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can pause playback' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async pausePlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() dto?: ExpectedRevisionDto,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.pausePlayback(id, user.id, dto?.expectedRevision);
  }

  @Post(':id/playback/resume')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume playback in Jam (Host or Guest participant)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Playback resumed successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can resume playback' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async resumePlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() dto?: ExpectedRevisionDto,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.resumePlayback(id, user.id, dto?.expectedRevision);
  }

  @Post(':id/playback/seek')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Seek playback in Jam (Host or Guest participant)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Playback seeked successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can seek playback' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async seekPlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SeekPlaybackDto,
    @CurrentUser() user: User,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.seekPlayback(
      id,
      user.id,
      dto.positionMs,
      dto.expectedRevision,
    );
  }

  @Post(':id/playback/skip')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomically skip to next track in Jam queue (Host or Guest)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Skipped to next track or stopped' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can skip playback' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async skipPlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() dto?: ExpectedRevisionDto,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.skipPlayback(id, user.id, dto?.expectedRevision);
  }

  @Post(':id/playback/previous')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomically return to previous track in Jam (Host or Guest)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Returned to previous track' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can change tracks' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async previousPlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() dto?: ExpectedRevisionDto,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.previousPlayback(id, user.id, dto?.expectedRevision);
  }

  @Post(':id/queue/:itemId/play')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomically dequeue and play a specific queue item (Host or Guest)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiParam({ name: 'itemId', description: 'Queue item UUID', type: String })
  @ApiResponse({ status: 200, description: 'Queued item playback started' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can play queued items' })
  @ApiResponse({ status: 404, description: 'Room or queue item not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async playQueueItem(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('itemId', new ParseUUIDPipe({ version: '4' })) itemId: string,
    @CurrentUser() user: User,
    @Body() dto?: ExpectedRevisionDto,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.playQueueItem(id, user.id, itemId, dto?.expectedRevision);
  }

  @Post(':id/playback/stop')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop playback in Jam (Host or Guest participant)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Playback stopped successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can stop playback' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  @ApiResponse({ status: 409, description: 'Stale Jam revision' })
  public async stopPlayback(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Body() dto?: ExpectedRevisionDto,
  ): Promise<RoomPlayback> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }
    return this.playbackService.stopPlayback(id, user.id, dto?.expectedRevision);
  }

  @Get(':id/audio/stream')
  @UseGuards(JwtAuthGuard)
  @ApiCookieAuth('sat')
  @ApiOperation({
    summary:
      'Experimental feature-flagged Jam-only Vault HTTP Range audio stream (disabled unless JAM_EXPERIMENTAL_NATIVE_AUDIO=true)',
  })
  @ApiParam({ name: 'id', description: 'Jam UUID', type: String })
  @ApiResponse({ status: 200, description: 'Full Vault audio stream' })
  @ApiResponse({ status: 206, description: 'Partial Vault audio byte-range stream' })
  @ApiResponse({ status: 400, description: 'External/YouTube track rejected (MSE required)' })
  @ApiResponse({ status: 403, description: 'Only Jam participants can stream audio' })
  @ApiResponse({ status: 404, description: 'Disabled or track not found' })
  @ApiResponse({ status: 416, description: 'Range Not Satisfiable' })
  public async streamExperimentalVaultAudio(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
    @Res() reply: FastifyReply,
    @Headers('range') rangeHeader?: string,
    @Query('trackId') trackId?: string,
  ): Promise<void> {
    if (!this.playbackService) {
      throw new InternalServerErrorException('Playback service is not available');
    }

    const { track, filePath, mimeType, sizeBytes } =
      await this.playbackService.resolveVaultAudioFileForRoom(id, user.id, trackId);

    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Type', mimeType);
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('ETag', `"vault-${track?.id ?? trackId ?? id}-${sizeBytes}"`);

    if (!rangeHeader) {
      reply.code(HttpStatus.OK);
      reply.header('Content-Length', String(sizeBytes));
      if (sizeBytes === 0) {
        reply.send(Buffer.alloc(0));
        return;
      }
      this.sendManagedAudioStream(reply, filePath);
      return;
    }

    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      reply.code(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
      reply.header('Content-Range', `bytes */${sizeBytes}`);
      reply.send('');
      return;
    }

    const [, rawStart, rawEnd] = match;
    if (!rawStart && !rawEnd) {
      reply.code(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
      reply.header('Content-Range', `bytes */${sizeBytes}`);
      reply.send('');
      return;
    }

    let start: number;
    let end: number;
    if (!rawStart && rawEnd) {
      const suffixLen = parseInt(rawEnd, 10);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0 || sizeBytes === 0) {
        reply.code(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
        reply.header('Content-Range', `bytes */${sizeBytes}`);
        reply.send('');
        return;
      }
      start = Math.max(0, sizeBytes - suffixLen);
      end = sizeBytes - 1;
    } else {
      start = parseInt(rawStart, 10);
      end = rawEnd ? Math.min(parseInt(rawEnd, 10), sizeBytes - 1) : sizeBytes - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= sizeBytes ||
      start > end
    ) {
      reply.code(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
      reply.header('Content-Range', `bytes */${sizeBytes}`);
      reply.send('');
      return;
    }

    const chunkSize = end - start + 1;
    reply.code(HttpStatus.PARTIAL_CONTENT);
    reply.header('Content-Range', `bytes ${start}-${end}/${sizeBytes}`);
    reply.header('Content-Length', String(chunkSize));
    this.sendManagedAudioStream(reply, filePath, { start, end });
  }

  private sendManagedAudioStream(
    reply: FastifyReply,
    filePath: string,
    range?: { start: number; end: number },
  ): void {
    const stream = fs.createReadStream(filePath, range);
    const destroyStream = () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    };
    const rawResponse = (reply as unknown as { raw?: { once?: any; off?: any; writableEnded?: boolean } }).raw;
    rawResponse?.once?.('close', destroyStream);
    stream.once('error', () => {
      destroyStream();
      if (!rawResponse?.writableEnded) {
        try {
          reply.code(HttpStatus.INTERNAL_SERVER_ERROR);
          reply.send('');
        } catch {
          // Response may already be closed
        }
      }
    });
    stream.once('close', () => {
      rawResponse?.off?.('close', destroyStream);
    });
    reply.send(stream);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close a room (owner only)' })
  @ApiParam({ name: 'id', description: 'Room UUID', type: String })
  @ApiResponse({ status: 200, description: 'Room closed successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Only room owner can close the room' })
  @ApiResponse({ status: 404, description: 'Room not found' })
  public async closeRoom(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<Room> {
    return this.roomsService.closeRoom(id, user.id);
  }
}
