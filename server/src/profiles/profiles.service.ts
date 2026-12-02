import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Profile, User, VisibilityLevel } from '../database/entities';

export interface UpdateProfileDto {
  displayName?: string;
  bio?: string | null;
  avatarUrl?: string;
  favoriteGenres?: string[];
  isPublic?: boolean;
  currentlyListeningVisibility?: VisibilityLevel;
  favoritesVisibility?: VisibilityLevel;
  playlistsVisibility?: VisibilityLevel;
}

@Injectable()
export class ProfilesService {
  constructor(
    @InjectRepository(Profile)
    private readonly profileRepo: Repository<Profile>,
  ) {}

  public async getMyProfile(userId: string): Promise<Profile> {
    const profile = await this.profileRepo.findOne({
      where: { userId },
      relations: ['user'],
    });

    if (!profile) {
      throw new NotFoundException(`Profile for user ${userId} not found`);
    }

    return profile;
  }

  public async getPublicProfile(username: string, requestingUserId?: string): Promise<Partial<Profile>> {
    const profile = await this.profileRepo.findOne({
      where: { username },
      relations: ['user'],
    });

    if (!profile) {
      throw new NotFoundException(`Profile @${username} not found`);
    }

    const isSelf = requestingUserId && profile.userId === requestingUserId;

    if (isSelf) {
      return profile;
    }

    // Enforce visibility
    const safe: Partial<Profile> = {
      id: profile.id,
      userId: profile.userId,
      username: profile.username,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      bio: profile.bio,
      isPublic: profile.isPublic,
      favoriteGenres: profile.favoritesVisibility === VisibilityLevel.Public ? profile.favoriteGenres : [],
      currentlyListeningVisibility: profile.currentlyListeningVisibility,
      favoritesVisibility: profile.favoritesVisibility,
      playlistsVisibility: profile.playlistsVisibility,
      createdAt: profile.createdAt,
    };

    return safe;
  }

  public async updateProfile(userId: string, dto: UpdateProfileDto): Promise<Profile> {
    const profile = await this.getMyProfile(userId);

    if (dto.favoriteGenres !== undefined) {
      if (!Array.isArray(dto.favoriteGenres)) {
        throw new BadRequestException('favoriteGenres must be an array of strings');
      }
      if (dto.favoriteGenres.length > 5) {
        throw new BadRequestException('Favorite genres cannot exceed 5');
      }
      profile.favoriteGenres = dto.favoriteGenres;
    }

    if (dto.displayName !== undefined) profile.displayName = dto.displayName;
    if (dto.bio !== undefined) {
      const normalizedBio = typeof dto.bio === 'string' ? dto.bio.trim() : '';
      profile.bio = normalizedBio.length === 0 ? null : normalizedBio;
    }
    if (dto.avatarUrl !== undefined) profile.avatarUrl = dto.avatarUrl;
    if (dto.isPublic !== undefined) profile.isPublic = dto.isPublic;

    if (dto.currentlyListeningVisibility !== undefined) {
      profile.currentlyListeningVisibility = dto.currentlyListeningVisibility;
    }
    if (dto.favoritesVisibility !== undefined) {
      profile.favoritesVisibility = dto.favoritesVisibility;
    }
    if (dto.playlistsVisibility !== undefined) {
      profile.playlistsVisibility = dto.playlistsVisibility;
    }

    return this.profileRepo.save(profile);
  }
}
