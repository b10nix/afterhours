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

    const isProfilePublic =
      profile.isPublic && profile.currentlyListeningVisibility === VisibilityLevel.Public;

    // Enforce visibility: hide private bio, genres, and listening status from non-self callers
    const safe: Partial<Profile> = {
      id: profile.id,
      userId: profile.userId,
      username: profile.username,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      bio: isProfilePublic ? profile.bio : null,
      isPublic: isProfilePublic,
      favoriteGenres:
        isProfilePublic && profile.favoritesVisibility === VisibilityLevel.Public
          ? profile.favoriteGenres
          : [],
      currentlyListeningVisibility: isProfilePublic
        ? profile.currentlyListeningVisibility
        : VisibilityLevel.Private,
      favoritesVisibility: isProfilePublic
        ? profile.favoritesVisibility
        : VisibilityLevel.Private,
      playlistsVisibility: isProfilePublic
        ? profile.playlistsVisibility
        : VisibilityLevel.Private,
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
      const normalizedGenres = dto.favoriteGenres
        .map((g) => (typeof g === 'string' ? g.trim() : ''))
        .filter(Boolean);
      const uniqueGenres: string[] = [];
      const seenGenres = new Set<string>();
      for (const genre of normalizedGenres) {
        const key = genre.toLowerCase();
        if (!seenGenres.has(key)) {
          seenGenres.add(key);
          uniqueGenres.push(genre);
        }
      }
      if (uniqueGenres.length > 5) {
        throw new BadRequestException('Favorite genres cannot exceed 5');
      }
      profile.favoriteGenres = uniqueGenres;
    }

    if (dto.displayName !== undefined) {
      profile.displayName = typeof dto.displayName === 'string' ? dto.displayName.trim() : dto.displayName;
    }
    if (dto.bio !== undefined) {
      const normalizedBio = typeof dto.bio === 'string' ? dto.bio.trim() : '';
      profile.bio = normalizedBio.length === 0 ? null : normalizedBio;
    }
    if (dto.avatarUrl !== undefined) profile.avatarUrl = dto.avatarUrl;
    if (dto.isPublic !== undefined) profile.isPublic = dto.isPublic;

    if (dto.currentlyListeningVisibility !== undefined) {
      profile.currentlyListeningVisibility = dto.currentlyListeningVisibility;
      if (dto.isPublic === undefined) {
        profile.isPublic = dto.currentlyListeningVisibility === VisibilityLevel.Public;
      }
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
