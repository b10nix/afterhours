export enum PresetName {
  Eco = 'Eco',
  Balanced = 'Balanced',
  Performance = 'Performance',
  Custom = 'Custom',
}

export enum ApplyPolicy {
  Immediate = 'immediate',
  NewRoomsOnly = 'new_rooms_only',
  NextTrack = 'next_track',
  NextJob = 'next_job',
  ServiceRestartRequired = 'service_restart_required',
}

export interface RoomSettings {
  max_concurrent_rooms: number;
  max_listeners_per_room: number;
  max_total_listeners: number;
  empty_room_timeout_sec: number;
  host_grace_period_sec: number;
  auto_handover_enabled: boolean;
}

export interface StreamingSettings {
  room_audio_bitrate: number; // in kbps (e.g. 96, 160, 256)
  room_audio_codec: 'aac';
  max_active_room_encoders: number;
  max_stream_workers: number;
  startup_buffer_seconds: number;
  steady_buffer_seconds: number;
  max_client_buffer_bytes: number;
  client_drift_threshold_ms: number;
}

export interface NetworkSettings {
  max_egress_mbps: number;
  reserved_bandwidth_percent: number;
  bandwidth_guard_enabled: boolean;
}

export interface BackgroundProcessingSettings {
  background_worker_concurrency: number;
  background_job_max_attempts: number;
  background_job_retry_delay_sec: number;
  worker_resource_priority: 'normal' | 'low';
}

export interface HotCacheSettings {
  enable_hot_cache: boolean;
  hot_cache_max_gb: number;
  cache_strategy: 'lru_popularity_recency';
  cache_retention_days: number;
  cache_prefetch_enabled: boolean;
  cache_prefetch_concurrency: number;
  cache_min_free_disk_gb: number;
  cache_max_track_size_mb: number;
}

export interface FlacStorageSettings {
  enable_flac_playback: boolean;
  enable_flac_imports: boolean;
  flac_storage_quota_gb: number;
  flac_import_concurrency: number;
}

export interface ProviderResolutionSettings {
  providers_enabled: string[];
  provider_priority: string[];
  resolver_timeout_ms: number;
  resolver_retry_attempts: number;
  stream_url_cache_ttl_sec: number;
  metadata_cache_ttl_sec: number;
}

export interface FeatureSettings {
  auto_dj_enabled: boolean;
  hls_fallback_enabled: boolean;
  next_track_prefetch_enabled: boolean;
  playlist_importer_enabled: boolean;
  listening_history_enabled: boolean;
  maintenance_mode: boolean;
}

export interface VpsSettingsConfig {
  preset: PresetName;
  room: RoomSettings;
  streaming: StreamingSettings;
  network: NetworkSettings;
  background_processing: BackgroundProcessingSettings;
  hot_cache: HotCacheSettings;
  flac_storage: FlacStorageSettings;
  provider_resolution: ProviderResolutionSettings;
  features: FeatureSettings;
}

export const SETTING_APPLY_POLICIES: Record<string, ApplyPolicy> = {
  'room.max_concurrent_rooms': ApplyPolicy.NewRoomsOnly,
  'room.max_listeners_per_room': ApplyPolicy.Immediate,
  'room.max_total_listeners': ApplyPolicy.Immediate,
  'room.empty_room_timeout_sec': ApplyPolicy.Immediate,
  'room.host_grace_period_sec': ApplyPolicy.Immediate,
  'room.auto_handover_enabled': ApplyPolicy.Immediate,

  'streaming.room_audio_bitrate': ApplyPolicy.NextTrack,
  'streaming.room_audio_codec': ApplyPolicy.NewRoomsOnly,
  'streaming.max_active_room_encoders': ApplyPolicy.NewRoomsOnly,
  'streaming.max_stream_workers': ApplyPolicy.NewRoomsOnly,
  'streaming.startup_buffer_seconds': ApplyPolicy.NewRoomsOnly,
  'streaming.steady_buffer_seconds': ApplyPolicy.Immediate,
  'streaming.max_client_buffer_bytes': ApplyPolicy.Immediate,
  'streaming.client_drift_threshold_ms': ApplyPolicy.Immediate,

  'network.max_egress_mbps': ApplyPolicy.Immediate,
  'network.reserved_bandwidth_percent': ApplyPolicy.Immediate,
  'network.bandwidth_guard_enabled': ApplyPolicy.Immediate,

  'background_processing.background_worker_concurrency': ApplyPolicy.Immediate,
  'background_processing.background_job_max_attempts': ApplyPolicy.NextJob,
  'background_processing.background_job_retry_delay_sec': ApplyPolicy.NextJob,
  'background_processing.worker_resource_priority': ApplyPolicy.NextJob,

  'hot_cache.enable_hot_cache': ApplyPolicy.Immediate,
  'hot_cache.hot_cache_max_gb': ApplyPolicy.Immediate,
  'hot_cache.cache_strategy': ApplyPolicy.Immediate,
  'hot_cache.cache_retention_days': ApplyPolicy.Immediate,
  'hot_cache.cache_prefetch_enabled': ApplyPolicy.Immediate,
  'hot_cache.cache_prefetch_concurrency': ApplyPolicy.Immediate,
  'hot_cache.cache_min_free_disk_gb': ApplyPolicy.Immediate,
  'hot_cache.cache_max_track_size_mb': ApplyPolicy.Immediate,

  'flac_storage.enable_flac_playback': ApplyPolicy.Immediate,
  'flac_storage.enable_flac_imports': ApplyPolicy.Immediate,
  'flac_storage.flac_storage_quota_gb': ApplyPolicy.Immediate,
  'flac_storage.flac_import_concurrency': ApplyPolicy.Immediate,

  'provider_resolution.providers_enabled': ApplyPolicy.Immediate,
  'provider_resolution.provider_priority': ApplyPolicy.Immediate,
  'provider_resolution.resolver_timeout_ms': ApplyPolicy.Immediate,
  'provider_resolution.resolver_retry_attempts': ApplyPolicy.Immediate,
  'provider_resolution.stream_url_cache_ttl_sec': ApplyPolicy.Immediate,
  'provider_resolution.metadata_cache_ttl_sec': ApplyPolicy.Immediate,

  'features.auto_dj_enabled': ApplyPolicy.Immediate,
  'features.hls_fallback_enabled': ApplyPolicy.NewRoomsOnly,
  'features.next_track_prefetch_enabled': ApplyPolicy.Immediate,
  'features.playlist_importer_enabled': ApplyPolicy.Immediate,
  'features.listening_history_enabled': ApplyPolicy.Immediate,
  'features.maintenance_mode': ApplyPolicy.Immediate,
};
