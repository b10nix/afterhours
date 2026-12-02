import React from 'react';
import { X } from 'lucide-react';
import { OverlayPortal } from '../common/OverlayPortal';
import { EqualizerPanel } from './EqualizerPanel';

export interface EqDrawerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Viewport-safe, portal-rendered Equalizer Drawer (z-[80]).
 * Sits above Floating MiniPlayer, BottomNav, and FullPlayer, locks background
 * page scrolling, constrains height to 90dvh with internal scroll, and respects
 * env(safe-area-inset-bottom) so no sliders or presets are obscured.
 */
export const EqDrawerModal: React.FC<EqDrawerModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <OverlayPortal isOpen={isOpen} onClose={onClose}>
      <div
        data-testid="eq-drawer-overlay"
        className="w-full h-full flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/65 backdrop-blur-sm"
        onClick={onClose}
      >
      <div
        data-testid="eq-drawer-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Sound and Equalizer"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[90dvh] flex flex-col rounded-t-[24px] sm:rounded-[24px] overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--modal-shadow)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b"
          style={{ borderColor: 'var(--border-default)' }}
        >
          <h3 className="text-sm font-bold font-editorial-display">Sound &amp; Equalizer</h3>
          <button
            type="button"
            data-testid="eq-drawer-close-btn"
            onClick={onClose}
            aria-label="Close equalizer"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors"
            style={{ color: 'var(--text-primary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className="flex-1 overflow-y-auto px-4 py-4"
          style={{
            paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))',
          }}
        >
          <EqualizerPanel />
        </div>
      </div>
    </div>
    </OverlayPortal>
  );
};
