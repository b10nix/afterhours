import { create } from 'zustand';
import { historyApi } from '../api/history.api';
import type { ListeningHistoryItemDto } from '../types/api.types';

const MAX_RECENT_ITEMS = 50;

function getEffectiveHistoryKey(item: ListeningHistoryItemDto): string {
  if (item.canonicalTrackId) return `canonical:${item.canonicalTrackId}`;
  if (item.trackId) return `track:${item.trackId}`;
  if (item.provider && item.externalId) return `ext:${item.provider}:${item.externalId}`;
  return `id:${item.id}`;
}

export interface HistoryStoreState {
  items: ListeningHistoryItemDto[];
  isLoading: boolean;
  hasLoaded: boolean;
  error: string | null;

  fetchHistory: (limit?: number) => Promise<void>;
  recordConfirmedItem: (item: ListeningHistoryItemDto) => void;
  reset: () => void;
}

export const useHistoryStore = create<HistoryStoreState>()((set, get) => ({
  items: [],
  isLoading: false,
  hasLoaded: false,
  error: null,

  fetchHistory: async (limit = 30) => {
    if (get().isLoading) return;
    set({ isLoading: true, error: null });
    try {
      const response = await historyApi.getRecentlyPlayed(limit);
      const nextItems = Array.isArray(response?.items) ? response.items : [];
      set({
        items: nextItems.slice(0, MAX_RECENT_ITEMS),
        isLoading: false,
        hasLoaded: true,
        error: null,
      });
    } catch (err: any) {
      set({
        isLoading: false,
        hasLoaded: true,
        error: err?.message || 'Failed to load recently played tracks',
      });
    }
  },

  recordConfirmedItem: (item) => {
    const incomingKey = getEffectiveHistoryKey(item);
    set((state) => {
      const filtered = state.items.filter(
        (existing) => getEffectiveHistoryKey(existing) !== incomingKey,
      );
      return {
        items: [item, ...filtered].slice(0, MAX_RECENT_ITEMS),
        hasLoaded: true,
      };
    });
  },

  reset: () => {
    set({
      items: [],
      isLoading: false,
      hasLoaded: false,
      error: null,
    });
  },
}));
