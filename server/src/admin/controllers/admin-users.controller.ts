import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { GlobalRole, User } from '../../database/entities';
import { ReactivateUserDto, SuspendUserDto } from '../dto/admin-users.dto';
import { AdminUsersService } from '../services/admin-users.service';

@ApiTags('Admin Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly adminUsersService: AdminUsersService) {}

  @Get()
  @ApiOperation({ summary: 'List public users with search, status/role filters, and pagination' })
  public async listUsers(
    @Query('search') search?: string,
    @Query('status') status?: 'all' | 'active' | 'suspended',
    @Query('role') role?: 'all' | 'user' | 'admin',
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminUsersService.listUsers({
      search,
      status,
      role,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 25,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get sanitized user detail, stats, and session metadata' })
  public async getUserDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminUsersService.getUserDetail(id);
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Suspend a user account, revoke active sessions, and disconnect WS' })
  public async suspendUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SuspendUserDto,
    @CurrentUser() actor: User,
  ) {
    return this.adminUsersService.suspendUser({
      targetUserId: id,
      actorUserId: actor.id,
      reason: dto.reason,
    });
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reactivate a suspended user account' })
  public async reactivateUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReactivateUserDto,
    @CurrentUser() actor: User,
  ) {
    return this.adminUsersService.reactivateUser({
      targetUserId: id,
      actorUserId: actor.id,
      reason: dto.reason,
    });
  }

  @Post(':id/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke all active sessions and close active WS connections for a user' })
  public async revokeUserSessions(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: User,
  ) {
    return this.adminUsersService.revokeUserSessions({
      targetUserId: id,
      actorUserId: actor.id,
    });
  }
}
