import { BadRequestException } from '@nestjs/common';
import {
  EqBandConfig,
  EqFilterType,
  EqMode,
  EqPresetCategory,
} from '../database/entities/eq-preset.entity';

export const GRAPHIC_10_FREQUENCIES = [
  31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export const EQ_MIN_FREQ = 20;
export const EQ_MAX_FREQ = 20_000;
export const EQ_MIN_GAIN_DB = -18;
export const EQ_MAX_GAIN_DB = 18;
export const EQ_MIN_Q = 0.1;
export const EQ_MAX_Q = 18;
export const EQ_MAX_BANDS = 16;
export const EQ_MAX_JSON_BYTES = 16 * 1024;

const ALLOWED_FILTER_TYPES = new Set<EqFilterType>([
  'peaking',
  'lowshelf',
  'highshelf',
  'lowpass',
  'highpass',
  'notch',
]);

const ALLOWED_MODES = new Set<EqMode>(['graphic10', 'parametric']);
const ALLOWED_CATEGORIES = new Set<EqPresetCategory>([
  'general',
  'headphone',
  'iem',
  'speaker',
  'custom',
]);

export function assertValidMode(mode: unknown): EqMode {
  if (typeof mode !== 'string' || !ALLOWED_MODES.has(mode as EqMode)) {
    throw new BadRequestException('Invalid EQ mode. Allowed: graphic10, parametric.');
  }
  return mode as EqMode;
}

export function assertValidCategory(category: unknown): EqPresetCategory {
  if (typeof category !== 'string' || !ALLOWED_CATEGORIES.has(category as EqPresetCategory)) {
    throw new BadRequestException(
      'Invalid EQ category. Allowed: general, headphone, iem, speaker, custom.',
    );
  }
  return category as EqPresetCategory;
}

export function clampPreampDb(preampDb: unknown): number {
  const n = Number(preampDb ?? 0);
  if (!Number.isFinite(n)) {
    throw new BadRequestException('preampDb must be a finite number.');
  }
  if (n < EQ_MIN_GAIN_DB || n > EQ_MAX_GAIN_DB) {
    throw new BadRequestException(
      `preampDb must be between ${EQ_MIN_GAIN_DB} and ${EQ_MAX_GAIN_DB} dB.`,
    );
  }
  return Math.round(n * 100) / 100;
}

export function validateEqBands(bands: unknown, mode: EqMode): EqBandConfig[] {
  if (!Array.isArray(bands)) {
    throw new BadRequestException('bands must be an array.');
  }

  const jsonBytes = Buffer.byteLength(JSON.stringify(bands), 'utf8');
  if (jsonBytes > EQ_MAX_JSON_BYTES) {
    throw new BadRequestException(`EQ bands payload exceeds ${EQ_MAX_JSON_BYTES} bytes limit.`);
  }

  if (mode === 'graphic10' && bands.length !== GRAPHIC_10_FREQUENCIES.length) {
    throw new BadRequestException(
      `graphic10 mode requires exactly ${GRAPHIC_10_FREQUENCIES.length} bands.`,
    );
  }

  if (mode === 'parametric' && (bands.length < 1 || bands.length > EQ_MAX_BANDS)) {
    throw new BadRequestException(
      `parametric mode requires between 1 and ${EQ_MAX_BANDS} bands.`,
    );
  }

  return bands.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new BadRequestException(`Band ${idx} must be an object.`);
    }
    const b = raw as Record<string, unknown>;
    const frequency = Number(b.frequency);
    const gainDb = Number(b.gainDb ?? 0);
    const q = Number(b.q ?? 1.41);
    const type = (typeof b.type === 'string' ? b.type : 'peaking') as EqFilterType;
    const enabled = b.enabled === undefined ? true : Boolean(b.enabled);

    if (!Number.isFinite(frequency) || frequency < EQ_MIN_FREQ || frequency > EQ_MAX_FREQ) {
      throw new BadRequestException(
        `Band ${idx} frequency must be between ${EQ_MIN_FREQ} and ${EQ_MAX_FREQ} Hz.`,
      );
    }
    if (!Number.isFinite(gainDb) || gainDb < EQ_MIN_GAIN_DB || gainDb > EQ_MAX_GAIN_DB) {
      throw new BadRequestException(
        `Band ${idx} gainDb must be between ${EQ_MIN_GAIN_DB} and ${EQ_MAX_GAIN_DB} dB.`,
      );
    }
    if (!Number.isFinite(q) || q < EQ_MIN_Q || q > EQ_MAX_Q) {
      throw new BadRequestException(
        `Band ${idx} Q must be between ${EQ_MIN_Q} and ${EQ_MAX_Q}.`,
      );
    }
    if (!ALLOWED_FILTER_TYPES.has(type)) {
      throw new BadRequestException(`Band ${idx} has invalid filter type "${String(b.type)}".`);
    }

    return {
      frequency: Math.round(frequency * 100) / 100,
      gainDb: Math.round(gainDb * 100) / 100,
      q: Math.round(q * 1000) / 1000,
      type,
      enabled,
    };
  });
}

export function slugifyPresetName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return base || `preset-${Date.now()}`;
}

export function sanitizePublicUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException('sourceUrl must use http or https protocol.');
    }
    return parsed.toString();
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException('Invalid sourceUrl format.');
  }
}

/**
 * Parses standard AutoEQ / EqualizerAPO parametric text format:
 * Preamp: -6.2 dB
 * Filter 1: ON PK Fc 105 Hz Gain -3.4 dB Q 0.70
 */
export function parseAutoEqParametricText(text: string): {
  preampDb: number;
  bands: EqBandConfig[];
} {
  if (!text || typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > EQ_MAX_JSON_BYTES) {
    throw new BadRequestException('Invalid or oversized AutoEQ parametric text.');
  }

  let preampDb = 0;
  const bands: EqBandConfig[] = [];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const preampMatch = /^Preamp:\s*([+-]?\d+(?:\.\d+)?)\s*dB/i.exec(line);
    if (preampMatch) {
      preampDb = clampPreampDb(Number(preampMatch[1]));
      continue;
    }

    const filterMatch =
      /^Filter\s+\d+:\s+(ON|OFF)\s+(PK|LSC|HSC|LP|HP|NO|LS|HS)\s+Fc\s+(\d+(?:\.\d+)?)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+(\d+(?:\.\d+)?))?/i.exec(
        line,
      );
    if (filterMatch) {
      const enabled = filterMatch[1].toUpperCase() === 'ON';
      const code = filterMatch[2].toUpperCase();
      const typeMap: Record<string, EqFilterType> = {
        PK: 'peaking',
        LSC: 'lowshelf',
        LS: 'lowshelf',
        HSC: 'highshelf',
        HS: 'highshelf',
        LP: 'lowpass',
        HP: 'highpass',
        NO: 'notch',
      };
      const type = typeMap[code] || 'peaking';
      const frequency = Number(filterMatch[3]);
      const gainDb = filterMatch[4] !== undefined ? Number(filterMatch[4]) : 0;
      const q = filterMatch[5] !== undefined ? Number(filterMatch[5]) : 1.41;

      bands.push({ frequency, gainDb, q, type, enabled });
    }
  }

  if (bands.length === 0) {
    throw new BadRequestException('No valid Filter lines found in AutoEQ parametric text.');
  }

  return {
    preampDb,
    bands: validateEqBands(bands, 'parametric'),
  };
}
