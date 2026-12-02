import { create } from 'zustand';
import type { QueueItem } from '../types/player.types';

const SMART_QUEUE_STORAGE_KEY = 'afterhours_smart_queue_enabled';

function readInitialSmartQueueEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(SMART_QUEUE_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

let personalQueueSeq = 0;
function ensureQueueItemId(item: QueueItem): QueueItem {
  if (item.queueItemId) return item;
  personalQueueSeq += 1;
  return {
    ...item,
    queueItemId: `pq-${Date.now()}-${personalQueueSeq}`,
    origin: item.origin ?? 'manual',
  };
}

function normalizeManualBeforeSmart(upcoming: QueueItem[]): QueueItem[] {
  const manual = upcoming.filter((item) => item.origin !== 'smart');
  const smart = upcoming.filter((item) => item.origin === 'smart');
  return [...manual, ...smart];
}

export type RepeatMode = 'off' | 'all' | 'one';

export interface QueueStoreState {
  items: QueueItem[];
  currentIndex: number;
  smartQueueEnabled: boolean;
  roomSmartQueueEnabled: boolean;
  shuffleEnabled: boolean;
  repeatMode: RepeatMode;
  isSmartLoading: boolean;
  mutationEpoch: number;
  recentlyPlayedIds: string[];

  // Actions
  setQueue: (items: QueueItem[], startIndex?: number) => void;
  addItem: (item: QueueItem, options?: { position?: 'end' | 'next' }) => void;
  insertNext: (item: QueueItem) => void;
  removeItem: (idOrQueueItemId: string) => void;
  updateItem: (id: string, updates: Partial<QueueItem>) => void;
  reorderUpcoming: (fromUpcomingIdx: number, toUpcomingIdx: number) => void;
  moveToTop: (idOrQueueItemId: string) => void;
  clearUpcoming: () => void;
  clearQueue: () => void;
  setCurrentIndex: (index: number) => void;
  recordRecentlyPlayed: (trackId: string) => void;
  setSmartQueueEnabled: (enabled: boolean) => void;
  setRoomSmartQueueEnabled: (enabled: boolean) => void;
  toggleShuffle: () => void;
  cycleRepeatMode: () => RepeatMode;
  setSmartLoading: (loading: boolean) => void;
  setSmartSuggestions: (suggestions: QueueItem[], expectedEpoch: number) => void;
  nextTrack: () => QueueItem | null;
  prevTrack: () => QueueItem | null;
  getCurrentItem: () => QueueItem | null;
  canNext: () => boolean;
  canPrev: () => boolean;
}

export const useQueueStore = create<QueueStoreState>()((set, get) => ({
  items: [],
  currentIndex: -1,
  smartQueueEnabled: readInitialSmartQueueEnabled(),
  roomSmartQueueEnabled: true,
  shuffleEnabled: false,
  repeatMode: 'off',
  isSmartLoading: false,
  mutationEpoch: 0,
  recentlyPlayedIds: [],

  setQueue: (items, startIndex = 0) => {
    const normalized = items.map(ensureQueueItemId);
    set((state) => ({
      items: normalized,
      currentIndex:
        normalized.length > 0 ? Math.max(0, Math.min(startIndex, normalized.length - 1)) : -1,
      mutationEpoch: state.mutationEpoch + 1,
    }));
  },

  addItem: (item, options) => {
    if (options?.position === 'next') {
      get().insertNext(item);
      return;
    }
    const prepared = ensureQueueItemId({ ...item, origin: item.origin ?? 'manual', smartReason: null });
    set((state) => {
      if (state.items.length === 0 || state.currentIndex < 0) {
        return {
          items: [prepared],
          currentIndex: 0,
          mutationEpoch: state.mutationEpoch + 1,
        };
      }
      const head = state.items.slice(0, state.currentIndex + 1);
      const upcoming = state.items.slice(state.currentIndex + 1);
      const manualUpcoming = upcoming.filter((q) => q.origin !== 'smart');
      const smartUpcoming = upcoming.filter(
        (q) => q.origin === 'smart' && q.id !== prepared.id,
      );
      return {
        items: [...head, ...manualUpcoming, prepared, ...smartUpcoming],
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  insertNext: (item) => {
    const prepared = ensureQueueItemId({ ...item, origin: 'manual', smartReason: null });
    set((state) => {
      if (state.items.length === 0) {
        return {
          items: [prepared],
          currentIndex: 0,
          mutationEpoch: state.mutationEpoch + 1,
        };
      }
      const nextIndex = state.currentIndex + 1;
      const nextItems = [...state.items];
      nextItems.splice(nextIndex, 0, prepared);
      return {
        items: nextItems,
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  removeItem: (idOrQueueItemId) => {
    set((state) => {
      let targetIndex = state.items.findIndex(
        (item) => item.queueItemId && item.queueItemId === idOrQueueItemId,
      );
      if (targetIndex === -1) {
        targetIndex = state.items.findIndex((item) => item.id === idOrQueueItemId);
      }
      if (targetIndex === -1) return state;

      const nextItems = [...state.items];
      nextItems.splice(targetIndex, 1);
      let nextIndex = state.currentIndex;

      if (targetIndex < state.currentIndex) {
        nextIndex = Math.max(0, state.currentIndex - 1);
      } else if (targetIndex === state.currentIndex) {
        nextIndex = nextItems.length > 0 ? Math.min(state.currentIndex, nextItems.length - 1) : -1;
      }

      return {
        items: nextItems,
        currentIndex: nextIndex,
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  updateItem: (id, updates) => {
    set((state) => ({
      items: state.items.map((item) => (item.id === id ? { ...item, ...updates } : item)),
    }));
  },

  reorderUpcoming: (fromUpcomingIdx, toUpcomingIdx) => {
    set((state) => {
      const start = state.currentIndex + 1;
      const head = state.items.slice(0, start);
      const upcoming = [...state.items.slice(start)];
      if (
        fromUpcomingIdx < 0 ||
        fromUpcomingIdx >= upcoming.length ||
        toUpcomingIdx < 0 ||
        toUpcomingIdx >= upcoming.length ||
        fromUpcomingIdx === toUpcomingIdx
      ) {
        return state;
      }
      const [moved] = upcoming.splice(fromUpcomingIdx, 1);
      const promoted: QueueItem =
        moved.origin === 'smart'
          ? { ...moved, origin: 'manual', smartReason: null }
          : moved;
      upcoming.splice(toUpcomingIdx, 0, promoted);
      const normalized = normalizeManualBeforeSmart(upcoming);
      return {
        items: [...head, ...normalized],
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  moveToTop: (idOrQueueItemId) => {
    set((state) => {
      const start = state.currentIndex + 1;
      const head = state.items.slice(0, start);
      const upcoming = [...state.items.slice(start)];
      let idx = upcoming.findIndex(
        (item) => item.queueItemId && item.queueItemId === idOrQueueItemId,
      );
      if (idx === -1) {
        idx = upcoming.findIndex((item) => item.id === idOrQueueItemId);
      }
      if (idx <= 0) {
        if (idx === 0 && upcoming[0]?.origin === 'smart') {
          upcoming[0] = { ...upcoming[0], origin: 'manual', smartReason: null };
          return {
            items: [...head, ...upcoming],
            mutationEpoch: state.mutationEpoch + 1,
          };
        }
        return state;
      }
      const [moved] = upcoming.splice(idx, 1);
      const promoted: QueueItem = { ...moved, origin: 'manual', smartReason: null };
      upcoming.unshift(promoted);
      return {
        items: [...head, ...normalizeManualBeforeSmart(upcoming)],
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  clearUpcoming: () => {
    set((state) => {
      if (state.currentIndex < 0) {
        return {
          items: [],
          currentIndex: -1,
          mutationEpoch: state.mutationEpoch + 1,
        };
      }
      return {
        items: state.items.slice(0, state.currentIndex + 1),
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  clearQueue: () => {
    set((state) => ({
      items: [],
      currentIndex: -1,
      mutationEpoch: state.mutationEpoch + 1,
    }));
  },

  setCurrentIndex: (index) => {
    const { items } = get();
    if (items.length === 0) {
      set({ currentIndex: -1 });
    } else {
      set({ currentIndex: Math.max(0, Math.min(index, items.length - 1)) });
    }
  },

  recordRecentlyPlayed: (trackId) => {
    if (!trackId) return;
    set((state) => {
      const filtered = state.recentlyPlayedIds.filter((id) => id !== trackId);
      return {
        recentlyPlayedIds: [trackId, ...filtered].slice(0, 25),
      };
    });
  },

  setSmartQueueEnabled: (enabled) => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(SMART_QUEUE_STORAGE_KEY, String(enabled));
      } catch {
        // Ignored
      }
    }
    set((state) => {
      const nextItems = enabled
        ? state.items
        : state.items.filter((item, idx) => idx <= state.currentIndex || item.origin !== 'smart');
      return {
        smartQueueEnabled: enabled,
        items: nextItems,
        mutationEpoch: state.mutationEpoch + 1,
      };
    });
  },

  setSmartLoading: (loading) => {
    set({ isSmartLoading: loading });
  },

  setRoomSmartQueueEnabled: (enabled) => {
    set({ roomSmartQueueEnabled: enabled });
  },

  toggleShuffle: () => {
    set((state) => ({ shuffleEnabled: !state.shuffleEnabled }));
  },

  cycleRepeatMode: () => {
    const order: RepeatMode[] = ['off', 'all', 'one'];
    const current = get().repeatMode;
    const next = order[(order.indexOf(current) + 1) % order.length];
    set({ repeatMode: next });
    return next;
  },

  setSmartSuggestions: (suggestions, expectedEpoch) => {
    set((state) => {
      if (!state.smartQueueEnabled || state.mutationEpoch !== expectedEpoch) {
        return state;
      }
      const start = state.currentIndex + 1;
      const head = state.items.slice(0, start);
      const manualUpcoming = state.items
        .slice(start)
        .filter((item) => item.origin !== 'smart');
      const existingIds = new Set<string>(
        [...head, ...manualUpcoming].map((item) => item.id),
      );
      const preparedSmart = suggestions
        .filter((s) => s.id && !existingIds.has(s.id))
        .map((s) =>
          ensureQueueItemId({
            ...s,
            origin: 'smart',
          }),
        );
      return {
        items: [...head, ...manualUpcoming, ...preparedSmart],
      };
    });
  },

  nextTrack: () => {
    const { items, currentIndex, shuffleEnabled, repeatMode } = get();
    if (items.length === 0) {
      return null;
    }
    if (repeatMode === 'one' && currentIndex >= 0 && currentIndex < items.length) {
      return items[currentIndex];
    }
    let nextIdx = currentIndex + 1;
    if (shuffleEnabled && items.length > 1) {
      const candidates = items
        .map((_, idx) => idx)
        .filter((idx) => idx !== currentIndex);
      nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
    } else if (nextIdx >= items.length) {
      if (repeatMode === 'all') {
        nextIdx = 0;
      } else {
        return null;
      }
    }
    set((state) => ({
      currentIndex: nextIdx,
      mutationEpoch: state.mutationEpoch + 1,
    }));
    return items[nextIdx];
  },

  prevTrack: () => {
    const { items, currentIndex } = get();
    if (items.length === 0 || currentIndex <= 0) {
      return null;
    }
    const prevIdx = currentIndex - 1;
    set((state) => ({
      currentIndex: prevIdx,
      mutationEpoch: state.mutationEpoch + 1,
    }));
    return items[prevIdx];
  },

  getCurrentItem: () => {
    const { items, currentIndex } = get();
    if (currentIndex >= 0 && currentIndex < items.length) {
      return items[currentIndex];
    }
    return null;
  },

  canNext: () => {
    const { items, currentIndex } = get();
    return items.length > 0 && currentIndex < items.length - 1;
  },

  canPrev: () => {
    const { items, currentIndex } = get();
    return items.length > 0 && currentIndex >= 0;
  },
}));
