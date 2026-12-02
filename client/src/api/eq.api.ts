import { apiClient } from './client';
import type { EqBandConfig, EqMode } from '../types/eq.types';

export type EqPresetCategory = 'general' | 'headphone' | 'iem' | 'speaker' | 'custom';

export interface PublicEqPresetDto {
  id: string;
  slug: string;
  name: string;
  category: EqPresetCategory;
  mode: EqMode;
  brand: string | null;
  model: string | null;
  targetCurve: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  licenseName: string | null;
  attribution: string | null;
  description: string | null;
  preampDb: number;
  bandsJson: EqBandConfig[];
  isPublished: boolean;
  isFeatured: boolean;
  isRetired: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserEqPresetDto {
  id: string;
  userId: string;
  name: string;
  mode: EqMode;
  preampDb: number;
  bandsJson: EqBandConfig[];
  sourcePublicPresetId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserEqFavoriteDto {
  id: string;
  presetType: 'public' | 'user';
  presetId: string;
  createdAt: string;
}

export interface UserEqPreferenceDto {
  userId: string;
  eqEnabled: boolean;
  mode: EqMode;
  activePresetType: 'public' | 'user' | 'custom' | null;
  activePresetId: string | null;
  preampDb: number;
  autoHeadroom: boolean;
  bandsJson: EqBandConfig[];
  activeSnapshotJson: {
    id: string;
    name: string;
    mode: EqMode;
    preampDb: number;
    bands: EqBandConfig[];
    version?: number;
    sourceName?: string | null;
  } | null;
  updatedAt: string;
}

export const eqApi = {
  async listPublicPresets(params?: {
    search?: string;
    category?: string;
    mode?: string;
    featured?: boolean;
  }): Promise<PublicEqPresetDto[]> {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.category && params.category !== 'all') qs.set('category', params.category);
    if (params?.mode && params.mode !== 'all') qs.set('mode', params.mode);
    if (params?.featured) qs.set('featured', 'true');
    const q = qs.toString();
    return apiClient.get<PublicEqPresetDto[]>(`/eq/presets${q ? `?${q}` : ''}`);
  },

  async getMyPreferences(): Promise<UserEqPreferenceDto> {
    return apiClient.get<UserEqPreferenceDto>('/eq/me/preferences');
  },

  async updateMyPreferences(payload: {
    eqEnabled?: boolean;
    mode?: EqMode;
    activePresetType?: 'public' | 'user' | 'custom' | null;
    activePresetId?: string | null;
    preampDb?: number;
    autoHeadroom?: boolean;
    bands?: EqBandConfig[];
  }): Promise<UserEqPreferenceDto> {
    return apiClient.put<UserEqPreferenceDto>('/eq/me/preferences', payload);
  },

  async listMyPresets(): Promise<UserEqPresetDto[]> {
    return apiClient.get<UserEqPresetDto[]>('/eq/me/presets');
  },

  async createMyPreset(payload: {
    name: string;
    mode: EqMode;
    preampDb?: number;
    bands: EqBandConfig[];
    sourcePublicPresetId?: string | null;
  }): Promise<UserEqPresetDto> {
    return apiClient.post<UserEqPresetDto>('/eq/me/presets', payload);
  },

  async deleteMyPreset(id: string): Promise<{ deleted: true }> {
    return apiClient.delete<{ deleted: true }>(`/eq/me/presets/${id}`);
  },

  async listMyFavorites(): Promise<UserEqFavoriteDto[]> {
    return apiClient.get<UserEqFavoriteDto[]>('/eq/me/favorites');
  },

  async toggleFavorite(
    presetType: 'public' | 'user',
    presetId: string,
  ): Promise<{ favorited: boolean }> {
    return apiClient.post<{ favorited: boolean }>('/eq/me/favorites/toggle', {
      presetType,
      presetId,
    });
  },
};

export const adminEqApi = {
  async listAllPresets(params?: {
    search?: string;
    category?: string;
    status?: 'all' | 'published' | 'draft' | 'retired';
  }): Promise<PublicEqPresetDto[]> {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.category && params.category !== 'all') qs.set('category', params.category);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    const q = qs.toString();
    return apiClient.get<PublicEqPresetDto[]>(`/admin/eq/presets${q ? `?${q}` : ''}`);
  },

  async createPreset(payload: {
    name: string;
    category?: EqPresetCategory;
    mode: EqMode;
    brand?: string | null;
    model?: string | null;
    targetCurve?: string | null;
    sourceName?: string | null;
    sourceUrl?: string | null;
    licenseName?: string | null;
    attribution?: string | null;
    description?: string | null;
    preampDb?: number;
    bands: EqBandConfig[];
    isPublished?: boolean;
    isFeatured?: boolean;
  }): Promise<PublicEqPresetDto> {
    return apiClient.post<PublicEqPresetDto>('/admin/eq/presets', payload);
  },

  async updatePreset(
    id: string,
    payload: Partial<{
      name: string;
      category: EqPresetCategory;
      mode: EqMode;
      brand: string | null;
      model: string | null;
      targetCurve: string | null;
      sourceName: string | null;
      sourceUrl: string | null;
      licenseName: string | null;
      attribution: string | null;
      description: string | null;
      preampDb: number;
      bands: EqBandConfig[];
      isPublished: boolean;
      isFeatured: boolean;
    }>,
  ): Promise<PublicEqPresetDto> {
    return apiClient.put<PublicEqPresetDto>(`/admin/eq/presets/${id}`, payload);
  },

  async publishPreset(id: string): Promise<PublicEqPresetDto> {
    return apiClient.post<PublicEqPresetDto>(`/admin/eq/presets/${id}/publish`, {});
  },

  async unpublishPreset(id: string): Promise<PublicEqPresetDto> {
    return apiClient.post<PublicEqPresetDto>(`/admin/eq/presets/${id}/unpublish`, {});
  },

  async retirePreset(id: string): Promise<PublicEqPresetDto> {
    return apiClient.post<PublicEqPresetDto>(`/admin/eq/presets/${id}/retire`, {});
  },

  async importParametricText(payload: {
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
  }): Promise<PublicEqPresetDto> {
    return apiClient.post<PublicEqPresetDto>('/admin/eq/presets/import-parametric', payload);
  },
};
