import { apiClient } from './client';
import { SafeProfileDto } from '../types/api.types';

export interface UpdateProfileInput {
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
  favoriteGenres?: string[];
  isPublic?: boolean;
  currentlyListeningVisibility?: 'public' | 'followers' | 'private';
  favoritesVisibility?: 'public' | 'followers' | 'private';
  playlistsVisibility?: 'public' | 'followers' | 'private';
}

export const profileApi = {
  async getMyProfile(): Promise<SafeProfileDto> {
    return apiClient.get('/profiles/me');
  },

  async updateProfile(dto: UpdateProfileInput): Promise<SafeProfileDto> {
    return apiClient.patch('/profiles/me', dto);
  },

  async getPublicProfile(username: string): Promise<Partial<SafeProfileDto>> {
    return apiClient.get(`/profiles/${username}`);
  },
};
