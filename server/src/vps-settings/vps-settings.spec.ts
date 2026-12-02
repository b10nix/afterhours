import { VpsSettingsService } from './vps-settings.service';
import { VpsSettingsValidator } from './vps-settings.validator';
import {
  ECO_PRESET,
  BALANCED_PRESET,
  PERFORMANCE_PRESET,
  STANDARD_PRESETS,
} from './vps-settings.presets';
import { PresetName } from './dto/vps-settings.dto';

describe('VPS Settings & Presets', () => {
  describe('Standard Presets Validation', () => {
    it('should validate ECO_PRESET successfully without errors', () => {
      const result = VpsSettingsValidator.validate(ECO_PRESET);
      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(ECO_PRESET.room.max_concurrent_rooms).toBe(3);
      expect(ECO_PRESET.streaming.max_active_room_encoders).toBe(3);
      expect(ECO_PRESET.background_processing.background_worker_concurrency).toBe(1);
    });

    it('should validate BALANCED_PRESET successfully without errors', () => {
      const result = VpsSettingsValidator.validate(BALANCED_PRESET);
      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(BALANCED_PRESET.room.max_concurrent_rooms).toBe(10);
      expect(BALANCED_PRESET.streaming.max_active_room_encoders).toBe(10);
      expect(BALANCED_PRESET.background_processing.background_worker_concurrency).toBe(2);
      expect(BALANCED_PRESET.hot_cache.hot_cache_max_gb).toBe(40);
    });

    it('should validate PERFORMANCE_PRESET successfully without errors', () => {
      const result = VpsSettingsValidator.validate(PERFORMANCE_PRESET);
      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(PERFORMANCE_PRESET.room.max_concurrent_rooms).toBe(25);
      expect(PERFORMANCE_PRESET.streaming.max_active_room_encoders).toBe(25);
      expect(PERFORMANCE_PRESET.background_processing.background_worker_concurrency).toBe(4);
    });
  });

  describe('VpsSettingsValidator Constraint Guards', () => {
    it('should reject configuration if active rooms exceed active encoders', () => {
      const invalid = JSON.parse(JSON.stringify(BALANCED_PRESET));
      invalid.room.max_concurrent_rooms = 15;
      invalid.streaming.max_active_room_encoders = 10;

      const result = VpsSettingsValidator.validate(invalid);
      expect(result.isValid).toBe(false);
      expect(result.errors[0]).toMatch(/cannot exceed available active room encoders/);
    });

    it('should reject bitrate lower than 64 kbps or higher than 320 kbps', () => {
      const lowBitrate = JSON.parse(JSON.stringify(BALANCED_PRESET));
      lowBitrate.streaming.room_audio_bitrate = 48;
      const lowResult = VpsSettingsValidator.validate(lowBitrate);
      expect(lowResult.isValid).toBe(false);
      expect(lowResult.errors[0]).toMatch(/must be between 64 kbps and 320 kbps/);

      const highBitrate = JSON.parse(JSON.stringify(BALANCED_PRESET));
      highBitrate.streaming.room_audio_bitrate = 512;
      const highResult = VpsSettingsValidator.validate(highBitrate);
      expect(highResult.isValid).toBe(false);
      expect(highResult.errors[0]).toMatch(/must be between 64 kbps and 320 kbps/);
    });

    it('should reject background concurrency outside allowed bounds', () => {
      const invalidConcurrency = JSON.parse(JSON.stringify(BALANCED_PRESET));
      invalidConcurrency.background_processing.background_worker_concurrency = 0;
      const resultZero = VpsSettingsValidator.validate(invalidConcurrency);
      expect(resultZero.isValid).toBe(false);

      invalidConcurrency.background_processing.background_worker_concurrency = 32;
      const resultTooHigh = VpsSettingsValidator.validate(invalidConcurrency);
      expect(resultTooHigh.isValid).toBe(false);
    });

    it('should reject cache configuration that exceeds safe host disk capacity', () => {
      // Disk is only 40GB, but cache demands 40GB. With 10% reserve (4GB) and 15GB base overhead,
      // max permissible cache is 40 - 5 - 15 = 20GB.
      const storageContext = { totalDiskGb: 40, freeDiskGb: 20 };
      const result = VpsSettingsValidator.validate(BALANCED_PRESET, storageContext);

      expect(result.isValid).toBe(false);
      expect(result.errors.some((e) => e.includes('exceeds safe storage limit'))).toBe(true);
    });

    it('should allow cache configuration on sufficiently large host disks', () => {
      const storageContext = { totalDiskGb: 200, freeDiskGb: 150 };
      const result = VpsSettingsValidator.validate(BALANCED_PRESET, storageContext);

      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
  });

  describe('VpsSettingsService', () => {
    let service: VpsSettingsService;

    beforeEach(() => {
      service = new VpsSettingsService();
    });

    it('should initialize with BALANCED_PRESET as default', () => {
      const config = service.getActiveConfig();
      expect(config.preset).toBe(PresetName.Balanced);
      expect(config.room.max_concurrent_rooms).toBe(10);
    });

    it('should switch presets and bump version', () => {
      const newConfig = service.loadPreset(PresetName.Eco);
      expect(newConfig.preset).toBe(PresetName.Eco);
      expect(newConfig.room.max_concurrent_rooms).toBe(3);

      const snapshot = service.getSnapshot();
      expect(snapshot.version).toBe(2);
      expect(snapshot.config.preset).toBe(PresetName.Eco);
    });

    it('should update custom config and mark preset as Custom', () => {
      const customConfig = service.updateCustomConfig({
        room: {
          max_concurrent_rooms: 5,
          max_listeners_per_room: 20,
          max_total_listeners: 50,
          empty_room_timeout_sec: 180,
          host_grace_period_sec: 60,
          auto_handover_enabled: true,
        },
      });

      expect(customConfig.preset).toBe(PresetName.Custom);
      expect(customConfig.room.max_concurrent_rooms).toBe(5);
      expect(service.getSnapshot().version).toBe(2);
    });

    it('should export configuration with metadata and apply policies', () => {
      const snapshot = service.getSnapshot();
      expect(snapshot.applyPolicies).toBeDefined();
      expect(snapshot.applyPolicies['streaming.room_audio_bitrate']).toBe('next_track');
      expect(snapshot.applyPolicies['hot_cache.hot_cache_max_gb']).toBe('immediate');

      const exported = service.exportConfigWithoutSecrets();
      expect(exported.version).toBe(1);
      expect(exported.config).toBeDefined();
    });
  });
});
