import { apiClient } from './client';

export type YouTubeSourceMode = 'off' | 'fallback_only' | 'on';

export interface MusicSourcesPolicyDto {
  vaultEnabled: boolean;
  deezerEnabled: boolean;
  soundcloudEnabled: boolean;
  youtubeMode: YouTubeSourceMode;
}

export type DeezerCredentialState =
  | 'not_configured'
  | 'configured'
  | 'auth_verified'
  | 'invalid'
  | 'expired_or_unavailable'
  | 'unknown';

export interface MusicSourceCardDto {
  id: 'vault' | 'deezer' | 'soundcloud' | 'youtube';
  name: string;
  enabled: boolean;
  mode: string;
  supportsSearch: boolean;
  supportsPlayback: boolean;
  adapterAvailable?: boolean;
  credentialRequired: boolean;
  credentialConfigured: boolean;
  credentialStatus: string;
  credentialSource?: string;
  credentialSha256Prefix?: string | null;
  credentialUpdatedAt?: string | null;
  hasBackup?: boolean;
  lastHealthCheckAt?: string | null;
  lastErrorCategory?: string;
  lastErrorMessage?: string | null;
  potHealthy?: boolean;
  lastVerification?: DeezerVerificationResultDto | null;
}

export interface MusicSourcesOverviewDto {
  policy: MusicSourcesPolicyDto;
  version: number;
  updatedAt: string | null;
  sources: MusicSourceCardDto[];
}

export interface DeezerArlStatusDto {
  configured: boolean;
  syntacticallyValid: boolean;
  sha256Prefix: string | null;
  updatedAt: string | null;
  credentialState?: DeezerCredentialState;
  lastVerification?: DeezerVerificationResultDto | null;
}

export interface DeezerVerificationResultDto {
  provider: 'deezer';
  credentialPresent: boolean;
  syntacticallyValid: boolean;
  authVerified: boolean;
  providerReachable: boolean;
  searchFunctional: boolean;
  playbackFunctional: boolean;
  status: 'healthy' | 'valid_public_only' | 'invalid' | 'expired' | 'unavailable';
  checkedAt: string;
  latencyMs: number;
  errorCategory: string;
  details: string;
}

export const adminMusicSourcesApi = {
  async getOverview(): Promise<MusicSourcesOverviewDto> {
    return apiClient.get('/admin/sources');
  },

  async updatePolicy(payload: {
    vaultEnabled?: boolean;
    deezerEnabled?: boolean;
    soundcloudEnabled?: boolean;
    youtubeMode?: YouTubeSourceMode;
    expectedVersion?: number;
  }): Promise<{
    policy: MusicSourcesPolicyDto;
    version: number;
    updatedAt: string;
  }> {
    return apiClient.put('/admin/sources', payload);
  },

  async getDeezerArlStatus(): Promise<DeezerArlStatusDto> {
    return apiClient.get('/admin/sources/deezer/arl');
  },

  async saveDeezerArl(arl: string): Promise<DeezerArlStatusDto> {
    return apiClient.put('/admin/sources/deezer/arl', { arl });
  },

  async deleteDeezerArl(): Promise<DeezerArlStatusDto> {
    return apiClient.delete('/admin/sources/deezer/arl');
  },

  async verifyDeezer(): Promise<DeezerVerificationResultDto> {
    return apiClient.post('/admin/sources/deezer/verify', {});
  },
};
