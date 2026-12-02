import { VpsSettingsConfig } from './dto/vps-settings.dto';

export interface StorageValidationContext {
  totalDiskGb?: number;
  freeDiskGb?: number;
}

export class VpsSettingsValidator {
  public static validate(
    config: VpsSettingsConfig,
    storageContext?: StorageValidationContext,
  ): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // 1. Room vs Streaming Encoders
    if (config.room.max_concurrent_rooms <= 0) {
      errors.push('room.max_concurrent_rooms must be greater than 0');
    }
    if (config.streaming.max_active_room_encoders <= 0) {
      errors.push('streaming.max_active_room_encoders must be greater than 0');
    }
    if (config.room.max_concurrent_rooms > config.streaming.max_active_room_encoders) {
      errors.push(
        `room.max_concurrent_rooms (${config.room.max_concurrent_rooms}) cannot exceed available active room encoders (${config.streaming.max_active_room_encoders}) without an active fallback queue`,
      );
    }

    // 2. Bitrate checks
    if (config.streaming.room_audio_bitrate < 64 || config.streaming.room_audio_bitrate > 320) {
      errors.push(
        `streaming.room_audio_bitrate (${config.streaming.room_audio_bitrate} kbps) must be between 64 kbps and 320 kbps`,
      );
    }

    // 3. Buffer constraints
    if (config.streaming.startup_buffer_seconds < 0.5 || config.streaming.startup_buffer_seconds > 10.0) {
      errors.push('streaming.startup_buffer_seconds must be between 0.5 and 10.0 seconds');
    }
    if (config.streaming.steady_buffer_seconds < 0.2 || config.streaming.steady_buffer_seconds > 5.0) {
      errors.push('streaming.steady_buffer_seconds must be between 0.2 and 5.0 seconds');
    }
    if (config.streaming.client_drift_threshold_ms < 1000 || config.streaming.client_drift_threshold_ms > 15000) {
      errors.push('streaming.client_drift_threshold_ms must be between 1000 ms and 15000 ms');
    }

    // 4. Concurrency bounds
    if (config.background_processing.background_worker_concurrency <= 0 || config.background_processing.background_worker_concurrency > 16) {
      errors.push('background_processing.background_worker_concurrency must be between 1 and 16');
    }

    // 5. Network Headroom
    if (config.network.reserved_bandwidth_percent < 10 || config.network.reserved_bandwidth_percent > 60) {
      errors.push('network.reserved_bandwidth_percent must be between 10% and 60%');
    }
    if (config.network.max_egress_mbps <= 0 || config.network.max_egress_mbps > 10000) {
      errors.push('network.max_egress_mbps must be positive and bounded');
    }

    // 6. Cache and Storage Reserve Validation
    if (config.hot_cache.hot_cache_max_gb <= 0) {
      errors.push('hot_cache.hot_cache_max_gb must be greater than 0');
    }
    if (config.hot_cache.cache_min_free_disk_gb < 2) {
      errors.push('hot_cache.cache_min_free_disk_gb must be at least 2 GB to ensure host safety');
    }

    // Host Storage Constraint Validation if measurements exist
    if (storageContext && storageContext.totalDiskGb !== undefined && storageContext.totalDiskGb > 0) {
      const minReserve = Math.max(
        config.hot_cache.cache_min_free_disk_gb,
        storageContext.totalDiskGb * 0.1, // at least 10% disk
      );

      // Estimated minimum space required for OS, DB, FLAC, and temp storage: at least 15GB
      const requiredBaseOverheadGb = 15;
      const maxPermissibleCacheGb = Math.max(
        5,
        storageContext.totalDiskGb - minReserve - requiredBaseOverheadGb,
      );

      if (config.hot_cache.hot_cache_max_gb > maxPermissibleCacheGb) {
        errors.push(
          `hot_cache.hot_cache_max_gb (${config.hot_cache.hot_cache_max_gb} GB) exceeds safe storage limit (${maxPermissibleCacheGb} GB) on a ${storageContext.totalDiskGb} GB disk with ${minReserve} GB protected reserve and base system overhead.`,
        );
      }
    }

    return {
      isValid: errors.length === 0,
      errors,
    };
  }
}
