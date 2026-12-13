export const AURA_ENABLED_STORAGE_KEY = 'afterhours_aura_enabled';
export const AURA_PREF_CHANGED_EVENT = 'afterhours:aura-pref-changed';

/**
 * Reads the persisted Ambient Beat Aura preference from localStorage.
 * Falls back to `true` when unset or storage is restricted.
 */
export function readAuraEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const saved = localStorage.getItem(AURA_ENABLED_STORAGE_KEY);
    return saved === null ? true : saved === 'true';
  } catch {
    return true;
  }
}

/**
 * Persists Ambient Beat Aura preference and notifies FullPlayer listeners.
 * Throws if localStorage persistence fails so callers can roll back optimistic state.
 */
export function persistAuraEnabled(next: boolean): void {
  if (typeof localStorage === 'undefined') {
    throw new Error('Local storage unavailable');
  }
  localStorage.setItem(AURA_ENABLED_STORAGE_KEY, String(next));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<boolean>(AURA_PREF_CHANGED_EVENT, { detail: next }));
  }
}
