import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  EqBandConfig,
  EqMode,
  EqPreset,
  EqPresetSnapshot,
  UserEqFavorite,
  UserEqPreference,
  UserEqPreset,
} from '../database/entities';
import {
  assertValidMode,
  clampPreampDb,
  GRAPHIC_10_FREQUENCIES,
  validateEqBands,
} from './eq-validation';

export function buildDefaultGraphic10Bands(): EqBandConfig[] {
  return GRAPHIC_10_FREQUENCIES.map((frequency, idx) => ({
    frequency,
    gainDb: 0,
    q: 1.41,
    type:
      idx === 0
        ? 'lowshelf'
        : idx === GRAPHIC_10_FREQUENCIES.length - 1
          ? 'highshelf'
          : 'peaking',
    enabled: true,
  }));
}

@Injectable()
export class EqService {
  constructor(
    @InjectRepository(EqPreset)
    private readonly presetRepo: Repository<EqPreset>,
    @InjectRepository(UserEqPreset)
    private readonly userPresetRepo: Repository<UserEqPreset>,
    @InjectRepository(UserEqFavorite)
    private readonly favoriteRepo: Repository<UserEqFavorite>,
    @InjectRepository(UserEqPreference)
    private readonly prefRepo: Repository<UserEqPreference>,
  ) {}

  public async listPublicPresets(query: {
    search?: string;
    category?: string;
    mode?: string;
    featured?: string;
  }): Promise<EqPreset[]> {
    const qb = this.presetRepo
      .createQueryBuilder('p')
      .where('p.isPublished = true')
      .andWhere('p.isRetired = false');

    if (query.category && query.category !== 'all') {
      qb.andWhere('p.category = :category', { category: query.category });
    }
    if (query.mode && query.mode !== 'all') {
      qb.andWhere('p.mode = :mode', { mode: query.mode });
    }
    if (query.featured === 'true') {
      qb.andWhere('p.isFeatured = true');
    }
    const search = (query.search || '').trim().toLowerCase();
    if (search) {
      qb.andWhere(
        '(LOWER(p.name) LIKE :q OR LOWER(COALESCE(p.brand, \'\')) LIKE :q OR LOWER(COALESCE(p.model, \'\')) LIKE :q)',
        { q: `%${search}%` },
      );
    }

    qb.orderBy('p.isFeatured', 'DESC').addOrderBy('p.name', 'ASC');
    return qb.getMany();
  }

  public async getPublicPresetById(id: string): Promise<EqPreset> {
    const preset = await this.presetRepo.findOne({
      where: { id, isPublished: true, isRetired: false },
    });
    if (!preset) {
      throw new NotFoundException(`Published EQ preset ${id} not found.`);
    }
    return preset;
  }

  public async getMyPreferences(userId: string): Promise<UserEqPreference> {
    const existing = await this.prefRepo.findOne({ where: { userId } });
    if (existing) {
      return existing;
    }

    const defaultFlat = await this.presetRepo.findOne({
      where: { slug: 'flat', isPublished: true, isRetired: false },
    });

    const created = this.prefRepo.create({
      userId,
      eqEnabled: true,
      mode: 'graphic10',
      activePresetType: defaultFlat ? 'public' : 'custom',
      activePresetId: defaultFlat?.id ?? null,
      preampDb: defaultFlat?.preampDb ?? 0,
      autoHeadroom: true,
      bandsJson: defaultFlat?.bandsJson ?? buildDefaultGraphic10Bands(),
      activeSnapshotJson: defaultFlat ? this.toSnapshot(defaultFlat) : null,
    });
    return this.prefRepo.save(created);
  }

  public async updateMyPreferences(
    userId: string,
    payload: {
      eqEnabled?: boolean;
      mode?: EqMode;
      activePresetType?: 'public' | 'user' | 'custom' | null;
      activePresetId?: string | null;
      preampDb?: number;
      autoHeadroom?: boolean;
      bands?: EqBandConfig[];
    },
  ): Promise<UserEqPreference> {
    const current = await this.getMyPreferences(userId);
    const nextMode = payload.mode !== undefined ? assertValidMode(payload.mode) : current.mode;
    const nextPreamp =
      payload.preampDb !== undefined ? clampPreampDb(payload.preampDb) : current.preampDb;
    const nextBands =
      payload.bands !== undefined ? validateEqBands(payload.bands, nextMode) : current.bandsJson;

    let nextSnapshot: EqPresetSnapshot | null = current.activeSnapshotJson ?? null;
    if (payload.activePresetType === 'public' && payload.activePresetId) {
      const pub = await this.presetRepo.findOne({
        where: { id: payload.activePresetId, isPublished: true, isRetired: false },
      });
      if (pub) {
        nextSnapshot = this.toSnapshot(pub);
      }
    } else if (payload.activePresetType === 'user' && payload.activePresetId) {
      const userPreset = await this.userPresetRepo.findOne({
        where: { id: payload.activePresetId, userId },
      });
      if (!userPreset) {
        throw new NotFoundException('User preset not found.');
      }
      nextSnapshot = {
        id: userPreset.id,
        name: userPreset.name,
        mode: userPreset.mode,
        preampDb: userPreset.preampDb,
        bands: userPreset.bandsJson,
      };
    } else if (payload.activePresetType === 'custom') {
      nextSnapshot = null;
    }

    current.eqEnabled = payload.eqEnabled ?? current.eqEnabled;
    current.mode = nextMode;
    current.activePresetType =
      payload.activePresetType !== undefined ? payload.activePresetType : current.activePresetType;
    current.activePresetId =
      payload.activePresetId !== undefined ? payload.activePresetId : current.activePresetId;
    current.preampDb = nextPreamp;
    current.autoHeadroom = payload.autoHeadroom ?? current.autoHeadroom;
    current.bandsJson = nextBands;
    current.activeSnapshotJson = nextSnapshot;

    return this.prefRepo.save(current);
  }

  public async listMyPresets(userId: string): Promise<UserEqPreset[]> {
    return this.userPresetRepo.find({
      where: { userId },
      order: { updatedAt: 'DESC' },
    });
  }

  public async createMyPreset(
    userId: string,
    payload: {
      name: string;
      mode: EqMode;
      preampDb?: number;
      bands: EqBandConfig[];
      sourcePublicPresetId?: string | null;
    },
  ): Promise<UserEqPreset> {
    const name = (payload.name || '').trim();
    if (name.length < 1 || name.length > 160) {
      throw new BadRequestException('Preset name must be between 1 and 160 characters.');
    }

    const mode = assertValidMode(payload.mode);
    const preampDb = clampPreampDb(payload.preampDb ?? 0);
    const bands = validateEqBands(payload.bands, mode);

    let snapshot: EqPresetSnapshot | null = null;
    if (payload.sourcePublicPresetId) {
      const pub = await this.presetRepo.findOne({
        where: { id: payload.sourcePublicPresetId },
      });
      if (pub) {
        snapshot = this.toSnapshot(pub);
      }
    }

    const entity = this.userPresetRepo.create({
      userId,
      name,
      mode,
      preampDb,
      bandsJson: bands,
      sourcePublicPresetId: payload.sourcePublicPresetId ?? null,
      sourceSnapshotJson: snapshot,
    });
    return this.userPresetRepo.save(entity);
  }

  public async updateMyPreset(
    userId: string,
    presetId: string,
    payload: {
      name?: string;
      mode?: EqMode;
      preampDb?: number;
      bands?: EqBandConfig[];
    },
  ): Promise<UserEqPreset> {
    const existing = await this.userPresetRepo.findOne({ where: { id: presetId } });
    if (!existing) {
      throw new NotFoundException('User preset not found.');
    }
    if (existing.userId !== userId) {
      throw new ForbiddenException('You do not own this EQ preset.');
    }

    if (payload.name !== undefined) {
      const name = payload.name.trim();
      if (name.length < 1 || name.length > 160) {
        throw new BadRequestException('Preset name must be between 1 and 160 characters.');
      }
      existing.name = name;
    }

    const nextMode = payload.mode !== undefined ? assertValidMode(payload.mode) : existing.mode;
    existing.mode = nextMode;

    if (payload.preampDb !== undefined) {
      existing.preampDb = clampPreampDb(payload.preampDb);
    }
    if (payload.bands !== undefined) {
      existing.bandsJson = validateEqBands(payload.bands, nextMode);
    }

    return this.userPresetRepo.save(existing);
  }

  public async deleteMyPreset(userId: string, presetId: string): Promise<{ deleted: true }> {
    const existing = await this.userPresetRepo.findOne({ where: { id: presetId } });
    if (!existing) {
      throw new NotFoundException('User preset not found.');
    }
    if (existing.userId !== userId) {
      throw new ForbiddenException('You do not own this EQ preset.');
    }
    await this.userPresetRepo.delete({ id: presetId, userId });
    await this.favoriteRepo.delete({ userId, presetType: 'user', presetId });
    return { deleted: true };
  }

  public async listMyFavorites(userId: string): Promise<UserEqFavorite[]> {
    return this.favoriteRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }

  public async toggleFavorite(
    userId: string,
    presetType: 'public' | 'user',
    presetId: string,
  ): Promise<{ favorited: boolean }> {
    if (presetType !== 'public' && presetType !== 'user') {
      throw new BadRequestException('presetType must be public or user.');
    }

    if (presetType === 'user') {
      const owned = await this.userPresetRepo.findOne({ where: { id: presetId, userId } });
      if (!owned) {
        throw new NotFoundException('User preset not found.');
      }
    } else {
      const pub = await this.presetRepo.findOne({ where: { id: presetId } });
      if (!pub) {
        throw new NotFoundException('Public preset not found.');
      }
    }

    const existing = await this.favoriteRepo.findOne({
      where: { userId, presetType, presetId },
    });

    if (existing) {
      await this.favoriteRepo.delete({ id: existing.id });
      return { favorited: false };
    }

    await this.favoriteRepo.save(
      this.favoriteRepo.create({ userId, presetType, presetId }),
    );
    return { favorited: true };
  }

  private toSnapshot(preset: EqPreset): EqPresetSnapshot {
    return {
      id: preset.id,
      name: preset.name,
      mode: preset.mode,
      preampDb: preset.preampDb,
      bands: preset.bandsJson,
      version: preset.version,
      sourceName: preset.sourceName,
    };
  }
}
