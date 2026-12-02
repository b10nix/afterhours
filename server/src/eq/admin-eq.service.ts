import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminAuditService } from '../admin/services/admin-audit.service';
import {
  EqBandConfig,
  EqMode,
  EqPreset,
  EqPresetCategory,
} from '../database/entities';
import {
  assertValidCategory,
  assertValidMode,
  clampPreampDb,
  parseAutoEqParametricText,
  sanitizePublicUrl,
  slugifyPresetName,
  validateEqBands,
} from './eq-validation';

export interface AdminEqPresetInput {
  name: string;
  slug?: string;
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
}

@Injectable()
export class AdminEqService {
  constructor(
    @InjectRepository(EqPreset)
    private readonly presetRepo: Repository<EqPreset>,
    private readonly auditService: AdminAuditService,
  ) {}

  public async listAllPresets(query: {
    search?: string;
    category?: string;
    status?: 'all' | 'published' | 'draft' | 'retired';
  }): Promise<EqPreset[]> {
    const qb = this.presetRepo.createQueryBuilder('p');

    if (query.category && query.category !== 'all') {
      qb.andWhere('p.category = :category', { category: query.category });
    }
    if (query.status === 'published') {
      qb.andWhere('p.isPublished = true AND p.isRetired = false');
    } else if (query.status === 'draft') {
      qb.andWhere('p.isPublished = false AND p.isRetired = false');
    } else if (query.status === 'retired') {
      qb.andWhere('p.isRetired = true');
    }

    const search = (query.search || '').trim().toLowerCase();
    if (search) {
      qb.andWhere(
        '(LOWER(p.name) LIKE :q OR LOWER(p.slug) LIKE :q OR LOWER(COALESCE(p.brand, \'\')) LIKE :q OR LOWER(COALESCE(p.model, \'\')) LIKE :q)',
        { q: `%${search}%` },
      );
    }

    qb.orderBy('p.isRetired', 'ASC')
      .addOrderBy('p.isFeatured', 'DESC')
      .addOrderBy('p.updatedAt', 'DESC');
    return qb.getMany();
  }

  public async createPreset(
    input: AdminEqPresetInput,
    actorUserId: string,
  ): Promise<EqPreset> {
    const name = (input.name || '').trim();
    if (name.length < 2 || name.length > 160) {
      throw new BadRequestException('Preset name must be between 2 and 160 characters.');
    }

    const category = assertValidCategory(input.category ?? 'general');
    const mode = assertValidMode(input.mode);
    const preampDb = clampPreampDb(input.preampDb ?? 0);
    const bands = validateEqBands(input.bands, mode);
    const sourceUrl = sanitizePublicUrl(input.sourceUrl);

    let slug = slugifyPresetName(input.slug || name);
    const existingSlug = await this.presetRepo.findOne({ where: { slug } });
    if (existingSlug) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }

    const created = this.presetRepo.create({
      slug,
      name,
      category,
      mode,
      brand: input.brand?.trim() || null,
      model: input.model?.trim() || null,
      targetCurve: input.targetCurve?.trim() || null,
      sourceName: input.sourceName?.trim() || null,
      sourceUrl,
      licenseName: input.licenseName?.trim() || null,
      attribution: input.attribution?.trim() || null,
      description: input.description?.trim() || null,
      preampDb,
      bandsJson: bands,
      isPublished: Boolean(input.isPublished),
      isFeatured: Boolean(input.isFeatured),
      isRetired: false,
      version: 1,
      createdByUserId: actorUserId,
      updatedByUserId: actorUserId,
    });

    const saved = await this.presetRepo.save(created);
    await this.auditService.record({
      actorUserId,
      action: 'admin.eq.preset_created',
      targetType: 'eq_preset',
      targetId: saved.id,
      metadata: {
        slug: saved.slug,
        name: saved.name,
        category: saved.category,
        mode: saved.mode,
        isPublished: saved.isPublished,
      },
    });
    return saved;
  }

  public async updatePreset(
    id: string,
    input: Partial<AdminEqPresetInput>,
    actorUserId: string,
  ): Promise<EqPreset> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new NotFoundException(`EQ preset ${id} not found.`);
    }

    if (input.name !== undefined) {
      const name = input.name.trim();
      if (name.length < 2 || name.length > 160) {
        throw new BadRequestException('Preset name must be between 2 and 160 characters.');
      }
      preset.name = name;
    }
    if (input.category !== undefined) {
      preset.category = assertValidCategory(input.category);
    }

    const nextMode = input.mode !== undefined ? assertValidMode(input.mode) : preset.mode;
    preset.mode = nextMode;

    if (input.preampDb !== undefined) {
      preset.preampDb = clampPreampDb(input.preampDb);
    }
    if (input.bands !== undefined) {
      preset.bandsJson = validateEqBands(input.bands, nextMode);
    }
    if (input.brand !== undefined) preset.brand = input.brand?.trim() || null;
    if (input.model !== undefined) preset.model = input.model?.trim() || null;
    if (input.targetCurve !== undefined) preset.targetCurve = input.targetCurve?.trim() || null;
    if (input.sourceName !== undefined) preset.sourceName = input.sourceName?.trim() || null;
    if (input.sourceUrl !== undefined) preset.sourceUrl = sanitizePublicUrl(input.sourceUrl);
    if (input.licenseName !== undefined) preset.licenseName = input.licenseName?.trim() || null;
    if (input.attribution !== undefined) preset.attribution = input.attribution?.trim() || null;
    if (input.description !== undefined) preset.description = input.description?.trim() || null;
    if (input.isFeatured !== undefined) preset.isFeatured = Boolean(input.isFeatured);
    if (input.isPublished !== undefined && !preset.isRetired) {
      preset.isPublished = Boolean(input.isPublished);
    }

    preset.version += 1;
    preset.updatedByUserId = actorUserId;

    const saved = await this.presetRepo.save(preset);
    await this.auditService.record({
      actorUserId,
      action: 'admin.eq.preset_updated',
      targetType: 'eq_preset',
      targetId: saved.id,
      metadata: {
        slug: saved.slug,
        version: saved.version,
        isPublished: saved.isPublished,
        isFeatured: saved.isFeatured,
      },
    });
    return saved;
  }

  public async setPublished(
    id: string,
    isPublished: boolean,
    actorUserId: string,
  ): Promise<EqPreset> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new NotFoundException(`EQ preset ${id} not found.`);
    }
    if (preset.isRetired && isPublished) {
      throw new BadRequestException('Retired presets cannot be re-published.');
    }

    preset.isPublished = isPublished;
    preset.updatedByUserId = actorUserId;
    const saved = await this.presetRepo.save(preset);

    await this.auditService.record({
      actorUserId,
      action: isPublished ? 'admin.eq.preset_published' : 'admin.eq.preset_unpublished',
      targetType: 'eq_preset',
      targetId: saved.id,
      metadata: { slug: saved.slug },
    });
    return saved;
  }

  public async retirePreset(id: string, actorUserId: string): Promise<EqPreset> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new NotFoundException(`EQ preset ${id} not found.`);
    }

    preset.isRetired = true;
    preset.isPublished = false;
    preset.isFeatured = false;
    preset.updatedByUserId = actorUserId;
    const saved = await this.presetRepo.save(preset);

    await this.auditService.record({
      actorUserId,
      action: 'admin.eq.preset_retired',
      targetType: 'eq_preset',
      targetId: saved.id,
      metadata: { slug: saved.slug },
    });
    return saved;
  }

  public async importParametricText(
    payload: {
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
    },
    actorUserId: string,
  ): Promise<EqPreset> {
    if (!payload.sourceName?.trim() || !payload.licenseName?.trim()) {
      throw new BadRequestException(
        'Imported profiles require explicit sourceName and licenseName provenance metadata.',
      );
    }

    const parsed = parseAutoEqParametricText(payload.parametricText);
    return this.createPreset(
      {
        name: payload.name,
        category: payload.category ?? 'headphone',
        mode: 'parametric',
        brand: payload.brand,
        model: payload.model,
        targetCurve: payload.targetCurve,
        sourceName: payload.sourceName,
        sourceUrl: payload.sourceUrl,
        licenseName: payload.licenseName,
        attribution: payload.attribution,
        preampDb: parsed.preampDb,
        bands: parsed.bands,
        isPublished: payload.isPublished ?? false,
      },
      actorUserId,
    );
  }
}
