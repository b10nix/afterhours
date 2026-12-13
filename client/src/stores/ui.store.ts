/**
 * UI Store (Zustand)
 * Milestone 4.2 Spotify-Inspired UX & Aurora Glass Refinement
 * Integrated with OverlayHistoryManager for Android Back / Telegram BackButton support.
 */

import { create } from 'zustand';
import { overlayHistory } from '../services/overlay-history';

export type ToastType = 'info' | 'success' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastMessage {
  id: string;
  message: string;
  type: ToastType;
  action?: ToastAction;
}

interface UiState {
  // Navigation / Shell state
  isSidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;

  // Modals
  activeModal: string | null;
  modalPayload: any;
  openModal: (modalId: string, payload?: any) => void;
  closeModal: (skipHistoryBack?: boolean) => void;

  // Fullscreen Audio Player Sheet
  isFullPlayerOpen: boolean;
  setFullPlayerOpen: (open: boolean) => void;
  toggleFullPlayer: () => void;

  // Active Listening Room Context (for TopBar indicator)
  activeRoomId: string | null;
  activeRoomTitle: string | null;
  setActiveRoom: (roomId: string | null, title?: string | null) => void;

  // Mobile software keyboard visibility
  isMobileKeyboardOpen: boolean;
  setMobileKeyboardOpen: (open: boolean) => void;

  // Toast notifications
  toast: ToastMessage | null;
  showToast: (
    message: string,
    type?: ToastType,
    durationMs?: number,
    action?: ToastAction,
  ) => void;
  addToast: (toast: {
    message: string;
    type?: ToastType | 'warning';
    durationMs?: number;
    action?: ToastAction;
  }) => void;
  clearToast: () => void;
}

let toastTimer: any = null;
let lastToastKey = '';
let lastToastAtMs = 0;
const TOAST_DEDUP_WINDOW_MS = 2500;

export const useUiStore = create<UiState>((set, get) => ({
  isSidebarCollapsed: false,
  toggleSidebar: () => set((state) => ({ isSidebarCollapsed: !state.isSidebarCollapsed })),
  setSidebarCollapsed: (collapsed: boolean) => set({ isSidebarCollapsed: collapsed }),

  activeModal: null,
  modalPayload: null,
  openModal: (modalId: string, payload: any = null) => {
    overlayHistory.pushOverlay(`modal:${modalId}`);
    set({ activeModal: modalId, modalPayload: payload });
  },
  closeModal: (skipHistoryBack = false) => {
    const current = get().activeModal;
    if (current) {
      overlayHistory.closeOverlay(`modal:${current}`, { skipHistoryBack });
    }
    set({ activeModal: null, modalPayload: null });
  },

  isFullPlayerOpen: false,
  setFullPlayerOpen: (open: boolean) => {
    if (open) {
      overlayHistory.pushOverlay('fullplayer');
    } else {
      overlayHistory.closeOverlay('fullplayer');
    }
    set({ isFullPlayerOpen: open });
  },
  toggleFullPlayer: () => {
    const next = !get().isFullPlayerOpen;
    get().setFullPlayerOpen(next);
  },

  activeRoomId: null,
  activeRoomTitle: null,
  setActiveRoom: (roomId: string | null, title: string | null = null) =>
    set({ activeRoomId: roomId, activeRoomTitle: title }),

  isMobileKeyboardOpen: false,
  setMobileKeyboardOpen: (isMobileKeyboardOpen: boolean) => set({ isMobileKeyboardOpen }),

  toast: null,
  showToast: (
    message: string,
    type: ToastType = 'info',
    durationMs?: number,
    action?: ToastAction,
  ) => {
    const resolvedDuration =
      typeof durationMs === 'number'
        ? durationMs
        : action
          ? 3500
          : type === 'error'
            ? 3000
            : 2000;
    const now = Date.now();
    const dedupKey = `${type}:${message}`;
    if (dedupKey === lastToastKey && now - lastToastAtMs < TOAST_DEDUP_WINDOW_MS) {
      return;
    }
    lastToastKey = dedupKey;
    lastToastAtMs = now;

    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    const id = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    set({ toast: { id, message, type, ...(action ? { action } : {}) } });

    toastTimer = setTimeout(() => {
      set({ toast: null });
      toastTimer = null;
    }, resolvedDuration);
  },
  addToast: (toast: {
    message: string;
    type?: ToastType | 'warning';
    durationMs?: number;
    action?: ToastAction;
  }) => {
    const mappedType: ToastType = toast.type === 'warning' ? 'info' : (toast.type || 'info');
    get().showToast(toast.message, mappedType, toast.durationMs, toast.action);
  },
  clearToast: () => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ toast: null });
  },
}));

// Sync external history pops (browser/Android back button) back into UI store
overlayHistory.subscribe((_top, stack) => {
  const state = useUiStore.getState();

  // If fullplayer is open in state but absent from stack -> close it
  if (state.isFullPlayerOpen && !stack.includes('fullplayer')) {
    useUiStore.setState({ isFullPlayerOpen: false });
  }

  // If activeModal is open in state but absent from stack -> close it
  if (state.activeModal && !stack.some((s) => s.startsWith('modal:'))) {
    useUiStore.setState({ activeModal: null, modalPayload: null });
  }
});
