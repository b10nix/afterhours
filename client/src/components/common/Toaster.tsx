/**
 * Minimal Single-Line Pill Toast Component
 * Warm cream capsule anchored above docked player/navigation chrome.
 */

import type { FC } from 'react';
import { useLocation } from 'react-router-dom';
import { usePlayerStore } from '../../stores/player.store';
import { useRoomStore } from '../../stores/room.store';
import { useUiStore } from '../../stores/ui.store';
import { cn } from './Button';

export const Toaster: FC = () => {
  const toast = useUiStore((state) => state.toast);
  const clearToast = useUiStore((state) => state.clearToast);
  const isMobileKeyboardOpen = useUiStore((state) => state.isMobileKeyboardOpen);
  const hasCurrentTrack = usePlayerStore((state) => Boolean(state.currentTrack));
  const isFullPlayerOpen = usePlayerStore((state) => state.isFullPlayerOpen);
  const isJoinedRoom = useRoomStore((state) => Boolean(state.room && state.isJoined));
  const location = useLocation();
  const isAdminRoute =
    location.pathname === '/admin' || location.pathname.startsWith('/admin/');

  if (!toast) return null;

  const isError = toast.type === 'error';
  const hasBottomNav = !isAdminRoute && !isMobileKeyboardOpen && !isFullPlayerOpen;
  const hasMiniPlayer = hasBottomNav && (hasCurrentTrack || isJoinedRoom);

  const positionClass = hasMiniPlayer
    ? 'bottom-[calc(126px+env(safe-area-inset-bottom,0px))] md:bottom-24'
    : hasBottomNav
      ? 'bottom-[calc(68px+env(safe-area-inset-bottom,0px))] md:bottom-6'
      : 'bottom-[calc(16px+env(safe-area-inset-bottom,0px))] md:bottom-6';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      data-testid="global-toast-container"
      className={cn(
        'fixed left-1/2 -translate-x-1/2 z-toast max-w-[min(calc(100vw-2rem),26rem)] pointer-events-none flex justify-center',
        positionClass,
      )}
    >
      <div
        data-testid="global-toast-pill"
        onClick={!toast.action ? clearToast : undefined}
        className={cn(
          'pointer-events-auto inline-flex items-center gap-2.5 max-w-full px-4 py-2 rounded-full text-xs font-medium leading-none transition-all duration-150',
          !toast.action && 'cursor-pointer',
        )}
        style={{
          backgroundColor: '#F5F0E6',
          color: '#171613',
          border: isError
            ? '1px solid rgba(200, 75, 49, 0.42)'
            : '1px solid rgba(23, 22, 19, 0.14)',
          boxShadow: '0 4px 16px rgba(23, 22, 19, 0.12)',
        }}
        title={toast.message}
      >
        <span className="truncate">{toast.message}</span>
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              const handler = toast.action?.onClick;
              clearToast();
              handler?.();
            }}
            className="shrink-0 font-semibold underline underline-offset-2 text-[11px]"
            style={{ color: '#C84B31' }}
          >
            {toast.action.label}
          </button>
        )}
      </div>
    </div>
  );
};

export default Toaster;
