import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AdminEqService } from './admin-eq.service';
import { EqService, buildDefaultGraphic10Bands } from './eq.service';
import { parseAutoEqParametricText, validateEqBands } from './eq-validation';

describe('EQ Validation & Services', () => {
  describe('eq-validation', () => {
    it('validates 10-band graphic EQ and rejects out-of-range gain or frequency', () => {
      const valid = buildDefaultGraphic10Bands();
      expect(validateEqBands(valid, 'graphic10')).toHaveLength(10);

      expect(() => validateEqBands(valid.slice(0, 5), 'graphic10')).toThrow(BadRequestException);
      expect(() =>
        validateEqBands([{ frequency: 5, gainDb: 0, q: 1.4, type: 'peaking' }], 'parametric'),
      ).toThrow(BadRequestException);
      expect(() =>
        validateEqBands([{ frequency: 1000, gainDb: 25, q: 1.4, type: 'peaking' }], 'parametric'),
      ).toThrow(BadRequestException);
    });

    it('parses AutoEQ EqualizerAPO parametric text accurately', () => {
      const text = [
        'Preamp: -6.2 dB',
        'Filter 1: ON LSC Fc 105 Hz Gain 4.1 dB Q 0.70',
        'Filter 2: ON PK Fc 2400 Hz Gain -3.0 dB Q 1.80',
      ].join('\n');

      const parsed = parseAutoEqParametricText(text);
      expect(parsed.preampDb).toBe(-6.2);
      expect(parsed.bands).toHaveLength(2);
      expect(parsed.bands[0]).toMatchObject({
        type: 'lowshelf',
        frequency: 105,
        gainDb: 4.1,
        q: 0.7,
        enabled: true,
      });
      expect(parsed.bands[1]).toMatchObject({
        type: 'peaking',
        frequency: 2400,
        gainDb: -3,
        q: 1.8,
        enabled: true,
      });
    });
  });

  describe('EqService', () => {
    let presetRepo: any;
    let userPresetRepo: any;
    let favoriteRepo: any;
    let prefRepo: any;
    let service: EqService;

    beforeEach(() => {
      presetRepo = {
        createQueryBuilder: jest.fn(),
        findOne: jest.fn(),
      };
      userPresetRepo = {
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(),
        create: jest.fn((v: any) => v),
        save: jest.fn(async (v: any) => ({ id: 'up-1', ...v })),
        delete: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      favoriteRepo = {
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(),
        create: jest.fn((v: any) => v),
        save: jest.fn(async (v: any) => v),
        delete: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      prefRepo = {
        findOne: jest.fn(),
        create: jest.fn((v: any) => v),
        save: jest.fn(async (v: any) => v),
      };

      service = new EqService(presetRepo, userPresetRepo, favoriteRepo, prefRepo);
    });

    it('enforces user ownership on updateMyPreset and deleteMyPreset', async () => {
      userPresetRepo.findOne.mockResolvedValue({
        id: 'up-1',
        userId: 'owner-user',
        mode: 'graphic10',
        bandsJson: buildDefaultGraphic10Bands(),
      });

      await expect(
        service.updateMyPreset('other-user', 'up-1', { name: 'Hijack' }),
      ).rejects.toThrow(ForbiddenException);

      await expect(service.deleteMyPreset('other-user', 'up-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('preserves immutable snapshot in user preferences when selecting a public preset', async () => {
      const publicPreset = {
        id: 'pub-1',
        name: 'Warm',
        mode: 'graphic10',
        preampDb: -3,
        bandsJson: buildDefaultGraphic10Bands(),
        version: 2,
        sourceName: 'Afterhours Curated',
      };
      prefRepo.findOne.mockResolvedValue({
        userId: 'u-1',
        eqEnabled: true,
        mode: 'graphic10',
        preampDb: 0,
        autoHeadroom: true,
        bandsJson: buildDefaultGraphic10Bands(),
        activeSnapshotJson: null,
      });
      presetRepo.findOne.mockResolvedValue(publicPreset);

      const updated = await service.updateMyPreferences('u-1', {
        activePresetType: 'public',
        activePresetId: 'pub-1',
        preampDb: -3,
        bands: publicPreset.bandsJson,
      });

      expect(updated.activeSnapshotJson).toMatchObject({
        id: 'pub-1',
        name: 'Warm',
        version: 2,
      });
    });
  });

  describe('AdminEqService', () => {
    it('requires provenance metadata for parametric text import and blocks re-publishing retired presets', async () => {
      const presetRepo: any = {
        findOne: jest.fn(),
        create: jest.fn((v: any) => v),
        save: jest.fn(async (v: any) => ({ id: 'eq-1', ...v })),
      };
      const auditService: any = { record: jest.fn().mockResolvedValue(undefined) };
      const adminEq = new AdminEqService(presetRepo, auditService);

      await expect(
        adminEq.importParametricText(
          {
            name: 'Missing Provenance',
            sourceName: '',
            licenseName: '',
            parametricText: 'Filter 1: ON PK Fc 1000 Hz Gain 2 dB Q 1.0',
          },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);

      presetRepo.findOne.mockResolvedValue({
        id: 'eq-1',
        slug: 'retired-one',
        isRetired: true,
        isPublished: false,
      });

      await expect(adminEq.setPublished('eq-1', true, 'admin-1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
