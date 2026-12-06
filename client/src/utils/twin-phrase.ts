import type { TwinCodeTheme } from '../types/api.types';

export const TWIN_CODE_MIN_CUSTOM_LENGTH = 6;
export const TWIN_CODE_MAX_LENGTH = 64;

export const TWIN_THEME_OPTIONS: Array<{
  id: TwinCodeTheme;
  label: string;
  hint: string;
}> = [
  { id: 'mixed', label: 'Mixed', hint: 'Curated poetic phrases across all moods' },
  { id: 'late_night', label: 'Late Night', hint: 'Midnight drives, vinyl & neon rain' },
  { id: 'romantic', label: 'Romantic', hint: 'Warm vows, harmony & glowing sparks' },
  { id: 'cosmic', label: 'Cosmic', hint: 'Starlight orbits & distant horizons' },
  { id: 'warm_memory', label: 'Warm Memory', hint: 'Golden hour letters & nostalgia' },
];

export interface ClientPhraseStrength {
  level: 'weak' | 'fair' | 'strong';
  warning?: string;
}

const WEAK_COMMON_TOKENS = new Set([
  'SECRET',
  'LOVEYOU',
  'ILOVEYOU',
  'FOREVER',
  'TOGETHER',
  'AFTERHOURS',
  'MUSIC',
  'FRIEND',
  'HELLOWORLD',
]);

const RESERVED_OR_BLOCKED = new Set([
  'ADMIN',
  'ADMINLOGIN',
  'AFTERHOURS',
  'BENTENNYSON',
  'PASSWORD',
  'PASSWORD1',
  'PASSWORD123',
  'QWERTY',
  'QWERTY123',
  'LOCALHOST',
  'SYSTEM',
  'ROOT',
  'TESTCODE',
  'UNDEFINED',
  'NULL',
]);

export function normalizeTwinPhrase(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase();
}

export function normalizeTwinCode(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
}

export function validateCustomTwinPhraseInput(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
  strength?: ClientPhraseStrength;
} {
  const normalized = normalizeTwinCode(raw);
  if (!normalized) {
    return { valid: false, normalized: '', error: 'Enter a custom Twin phrase.' };
  }
  if (normalized.length < TWIN_CODE_MIN_CUSTOM_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `Use at least ${TWIN_CODE_MIN_CUSTOM_LENGTH} letters or numbers.`,
    };
  }
  if (normalized.length > TWIN_CODE_MAX_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `Keep custom phrases to ${TWIN_CODE_MAX_LENGTH} letters or numbers or fewer.`,
    };
  }
  if (/^(.)\1+$/.test(normalized)) {
    return { valid: false, normalized, error: 'Cannot repeat a single character.' };
  }
  if (/^(012345|123456|234567|345678|456789|567890|987654|654321)$/.test(normalized)) {
    return { valid: false, normalized, error: 'Choose a more distinctive Twin phrase.' };
  }
  if (RESERVED_OR_BLOCKED.has(normalized)) {
    return { valid: false, normalized, error: 'That phrase is reserved. Pick another.' };
  }

  const digitsOnly = /^\d+$/.test(normalized);
  let strength: ClientPhraseStrength;
  if (digitsOnly || normalized.length < 10 || WEAK_COMMON_TOKENS.has(normalized)) {
    strength = {
      level: 'weak',
      warning: 'Custom phrases are predictable and always require host approval.',
    };
  } else if (normalized.length < 15) {
    strength = {
      level: 'fair',
      warning: 'Custom phrases require explicit host approval before joining.',
    };
  } else {
    strength = {
      level: 'strong',
      warning: 'Custom phrases require explicit host approval before joining.',
    };
  }

  return { valid: true, normalized, strength };
}

/**
 * Extracts a Twin/Jam invite code or phrase from:
 * - Telegram Mini App deep link (?startapp=jam_<CODE> or ?startapp=twin_<CODE>)
 * - Raw start_param payload (jam_<CODE> or twin_<CODE>)
 * - Internal /join/<CODE> URL path
 * - Raw phrase / invite code input
 */
export function extractTwinInviteCode(rawInput: string): string {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';

  const startAppMatch = trimmed.match(/[?&]startapp=([^&#]+)/i);
  if (startAppMatch && startAppMatch[1]) {
    const decoded = decodeURIComponent(startAppMatch[1]).trim();
    if (decoded.startsWith('jam_') && decoded.length > 4) {
      return decoded.slice(4).trim();
    }
    if (decoded.startsWith('twin_') && decoded.length > 5) {
      return decoded.slice(5).trim();
    }
  }

  if (trimmed.startsWith('jam_') && trimmed.length > 4) {
    return trimmed.slice(4).trim();
  }
  if (trimmed.startsWith('twin_') && trimmed.length > 5) {
    return trimmed.slice(5).trim();
  }

  const joinMatch = trimmed.match(/\/join\/([^/?#]+)/);
  if (joinMatch && joinMatch[1]) {
    try {
      return decodeURIComponent(joinMatch[1]).trim();
    } catch {
      return joinMatch[1].trim();
    }
  }

  return trimmed;
}
