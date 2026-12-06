import { BadRequestException, Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  TWIN_ADJECTIVES_1,
  TWIN_PLURAL_NOUNS_1,
  TWIN_ADVERBS,
  TWIN_TRANSITIVE_VERBS,
  TWIN_ADJECTIVES_2,
  TWIN_PLURAL_NOUNS_2,
  TWIN_GENERATED_SLOT_SIZE,
} from './twin-wordlists';

export type TwinCodeTheme = 'mixed' | 'romantic' | 'cosmic' | 'late_night' | 'warm_memory';

export interface TwinPhraseStrength {
  level: 'weak' | 'fair' | 'strong';
  warning?: string;
}

export const TWIN_CODE_MIN_CUSTOM_LENGTH = 6;
export const TWIN_CODE_MAX_LENGTH = 64;

export { TWIN_GENERATED_SLOT_SIZE };

export const TWIN_WORD_SLOTS: ReadonlyArray<readonly string[]> = [
  TWIN_ADJECTIVES_1,
  TWIN_PLURAL_NOUNS_1,
  TWIN_ADVERBS,
  TWIN_TRANSITIVE_VERBS,
  TWIN_ADJECTIVES_2,
  TWIN_PLURAL_NOUNS_2,
];

/**
 * Exact 48-bit Phrase Space Calculation:
 *   6 independent uniform slots × 256 distinct words/slot = 256^6 = 2^48
 *   Total candidate phrases = 281,474,976,710,656
 *   Theoretical Shannon entropy = 48 bits
 *   Theoretical min-entropy = 48 bits
 */
export const TWIN_THEORETICAL_CANDIDATE_SPACE = 256n ** 6n;
export const TWIN_THEORETICAL_ENTROPY_BITS = 48;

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

const BASIC_PROFANITY = [
  'FUCK',
  'SHIT',
  'BITCH',
  'CUNT',
  'DICK',
  'COCK',
  'ASSHOLE',
  'SLUT',
  'WHORE',
  'NIGGA',
  'NIGGER',
  'FAGGOT',
  'RETARD',
];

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

/**
 * Deterministic compact normalization for custom user phrases (strips accents,
 * spaces, hyphens, and punctuation, then uppercases).
 * Examples: "our midnight story" -> "OURMIDNIGHTSTORY".
 */
export function normalizeTwinCode(raw: string): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
}

/**
 * Deterministic word-boundary normalization preserving hyphens between words.
 * Used for canonicalizing 6-word hyphenated Twin phrases from user-entered spaces,
 * underscores, mixed casing, or punctuation.
 * Example: "quiet hearts   always find gentle places!" -> "QUIET-HEARTS-ALWAYS-FIND-GENTLE-PLACES"
 */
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

export function formatTwinPhraseForDisplay(code: string): string {
  return String(code || '').trim();
}

export function assessTwinPhraseStrength(normalized: string): TwinPhraseStrength {
  const upper = normalizeTwinCode(normalized);
  const digitsOnly = /^\d+$/.test(upper);
  if (digitsOnly || upper.length < 10 || WEAK_COMMON_TOKENS.has(upper)) {
    return {
      level: 'weak',
      warning: 'Custom phrases are predictable and always require host approval.',
    };
  }
  if (upper.length < 15) {
    return {
      level: 'fair',
      warning: 'Custom phrases require explicit host approval before joining.',
    };
  }
  return {
    level: 'strong',
    warning: 'Custom phrases require explicit host approval before joining.',
  };
}

export function validateCustomTwinPhrase(raw: string): {
  normalized: string;
  strength: TwinPhraseStrength;
} {
  const normalized = normalizeTwinCode(raw);
  if (!normalized) {
    throw new BadRequestException('Custom Twin phrase cannot be empty.');
  }
  if (normalized.length < TWIN_CODE_MIN_CUSTOM_LENGTH) {
    throw new BadRequestException(
      `Custom Twin phrase must be at least ${TWIN_CODE_MIN_CUSTOM_LENGTH} letters or numbers.`,
    );
  }
  if (normalized.length > TWIN_CODE_MAX_LENGTH) {
    throw new BadRequestException(
      `Custom Twin phrase must be ${TWIN_CODE_MAX_LENGTH} characters or fewer.`,
    );
  }
  if (/^(.)\1+$/.test(normalized)) {
    throw new BadRequestException('Custom Twin phrase cannot repeat a single character.');
  }
  if (/^(012345|123456|234567|345678|456789|567890|987654|654321)$/.test(normalized)) {
    throw new BadRequestException('Choose a more distinctive custom Twin phrase.');
  }
  if (RESERVED_OR_BLOCKED.has(normalized)) {
    throw new BadRequestException('That Twin phrase is reserved. Choose another phrase.');
  }
  for (const bad of BASIC_PROFANITY) {
    if (normalized.includes(bad)) {
      throw new BadRequestException('Please choose a respectful Twin phrase.');
    }
  }

  return {
    normalized,
    strength: assessTwinPhraseStrength(normalized),
  };
}

@Injectable()
export class TwinCodeGenerator {
  /**
   * Generates a meaningful 6-word hyphen-separated Twin phrase with exact
   * 48-bit entropy (256^6 = 2^48 combinations) across one fixed grammatical structure:
   *   ADJECTIVE + PLURAL_NOUN + ADVERB + TRANSITIVE_VERB + ADJECTIVE + PLURAL_NOUN
   *
   * Each slot is selected uniformly via crypto.randomInt(0, 256) with zero
   * template-weighting bias and zero post-selection filtering.
   */
  public generatePhrase(
    _theme: TwinCodeTheme = 'mixed',
    randomIntFn: (min: number, max: number) => number = (min, max) => crypto.randomInt(min, max),
  ): string {
    const chosen: string[] = [];
    for (const slot of TWIN_WORD_SLOTS) {
      const idx = randomIntFn(0, TWIN_GENERATED_SLOT_SIZE);
      chosen.push(slot[idx]);
    }
    return chosen.join('-');
  }
}
