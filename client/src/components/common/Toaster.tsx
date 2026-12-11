/**
 * Toast Notification Component
 * Worker 1 Owned: Shell & Design System
 */

import type { FC, ReactNode } from 'react';
import { Info, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { useUiStore, ToastType } from '../../stores/ui.store';
import { cn } from './Button';

const iconMap: Record<ToastType, ReactNode> = {
  info: <Info className="w-5 h-5 text-sky-400 shrink-0" />,
  success: <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />,
  error: <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />,
};

const borderMap: Record<ToastType, string> = {
  info: 'border-sky-500/30',
  success: 'border-emerald-500/30',
  error: 'border-rose-500/30',
};

export const Toaster: FC = () => {
  const toast = useUiStore((state) => state.toast);
  const clearToast = useUiStore((state) => state.clearToast);

  if (!toast) return null;

  return (
    <div
      aria-live="polite"
      className="fixed top-5 left-1/2 -translate-x-1/2 z-toast max-w-sm w-[calc(100%-2rem)] pointer-events-none"
    >
      <div
        className={cn(
          'pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-2xl text-sm transition-all duration-200',
          'animate-in slide-in-from-top-4 fade-in duration-200',
          borderMap[toast.type],
        )}
        style={{
          backgroundColor: 'var(--bg-elevated)',
          color: 'var(--text-primary)',
          borderWidth: 'var(--border-width)',
          boxShadow: 'var(--modal-shadow)',
        }}
      >
        {iconMap[toast.type]}
        <div className="flex-1 font-medium leading-5">{toast.message}</div>
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              const handler = toast.action?.onClick;
              clearToast();
              handler?.();
            }}
            className="px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 transition-opacity hover:opacity-90 theme-btn-primary"
          >
            {toast.action.label}
          </button>
        )}
        <button
          onClick={clearToast}
          aria-label="Dismiss toast"
          className="p-1 rounded-md transition-colors hover:bg-[var(--bg-active)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export default Toaster;
