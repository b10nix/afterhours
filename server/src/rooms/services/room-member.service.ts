import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Room, RoomMember, RoomRole, RoomStatus } from '../../database/entities';

@Injectable()
export class RoomMemberService {
  constructor(
    @InjectRepository(RoomMember)
    private readonly memberRepository: Repository<RoomMember>,
    @InjectRepository(Room)
    private readonly roomRepository: Repository<Room>,
  ) {}

  /**
   * Adds a user as a member of a room. If already joined, updates lastSeenAt and returns membership.
   */
  public async addMember(
    roomId: string,
    userId: string,
    role: RoomRole = RoomRole.Listener,
  ): Promise<RoomMember> {
    const room = await this.roomRepository.findOne({ where: { id: roomId } });
    if (!room) {
      throw new NotFoundException(`Room ${roomId} not found`);
    }

    if (room.status === RoomStatus.Closed) {
      throw new BadRequestException('Cannot join a closed room');
    }

    // Check if membership already exists
    const existing = await this.memberRepository.findOne({
      where: { roomId, userId },
    });
    if (existing) {
      existing.lastSeenAt = new Date();
      return this.memberRepository.save(existing);
    }

    // Check room capacity limit (hard cap 2 for private Jams)
    const capacity = Math.min(room.maxMembers || 2, 2);
    const currentMemberCount = await this.getMemberCount(roomId);
    if (currentMemberCount >= capacity) {
      throw new ConflictException('This Jam is full (maximum 2 participants)');
    }

    const member = this.memberRepository.create({
      roomId,
      userId,
      role,
      optInHandover: false,
      joinedAt: new Date(),
      lastSeenAt: new Date(),
    });

    return this.memberRepository.save(member);
  }

  /**
   * Removes a member from a room.
   */
  public async removeMember(roomId: string, userId: string): Promise<boolean> {
    const member = await this.memberRepository.findOne({
      where: { roomId, userId },
    });
    if (!member) {
      return false;
    }

    await this.memberRepository.remove(member);
    return true;
  }

  /**
   * Returns current count of registered members in a room.
   */
  public async getMemberCount(roomId: string): Promise<number> {
    return this.memberRepository.count({ where: { roomId } });
  }

  /**
   * Returns all members of a room with user profiles.
   */
  public async getMembers(roomId: string): Promise<RoomMember[]> {
    return this.memberRepository.find({
      where: { roomId },
      relations: ['user', 'user.profile'],
      order: { joinedAt: 'ASC' },
    });
  }

  /**
   * Finds a specific room member.
   */
  public async getMember(roomId: string, userId: string): Promise<RoomMember | null> {
    return this.memberRepository.findOne({
      where: { roomId, userId },
      relations: ['user', 'user.profile'],
    });
  }

  /**
   * Updates a member's role (Owner can assign Moderator, DJ, Listener).
   */
  public async updateMemberRole(
    roomId: string,
    actingUserId: string,
    targetUserId: string,
    newRole: RoomRole,
  ): Promise<RoomMember> {
    const room = await this.roomRepository.findOne({ where: { id: roomId } });
    if (!room) {
      throw new NotFoundException(`Room ${roomId} not found`);
    }

    // Only room owner or active host can modify member roles
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the room owner or host can update member roles');
    }

    // The owner role itself is immutable
    if (targetUserId === room.ownerId && newRole !== RoomRole.Owner) {
      throw new BadRequestException('Room owner role cannot be changed');
    }

    if (newRole === RoomRole.Owner && actingUserId !== room.ownerId) {
      throw new ForbiddenException('Cannot transfer owner role via member role update');
    }

    const member = await this.memberRepository.findOne({
      where: { roomId, userId: targetUserId },
    });
    if (!member) {
      throw new NotFoundException(`User ${targetUserId} is not a member of room ${roomId}`);
    }

    member.role = newRole;
    member.lastSeenAt = new Date();
    return this.memberRepository.save(member);
  }

  /**
   * Sets the opt-in handover flag indicating member willingness to assume host duties.
   */
  public async setOptInHandover(
    roomId: string,
    userId: string,
    optIn: boolean,
  ): Promise<RoomMember> {
    const member = await this.memberRepository.findOne({
      where: { roomId, userId },
    });
    if (!member) {
      throw new NotFoundException(`User ${userId} is not a member of room ${roomId}`);
    }

    member.optInHandover = optIn;
    member.lastSeenAt = new Date();
    return this.memberRepository.save(member);
  }
}
