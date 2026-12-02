import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';

let openOverlayCount = 0;
let savedBodyOverflow: string | null = null;
let savedHtmlOverflow: string | null = null;

function acquireBodyScrollLock() {
  if (typeof document === 'undefined') return;
  if (openOverlayCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
  }
  openOverlayCount += 1;
}

function releaseBodyScrollLock() {
  if (typeof document === 'undefined') return;
  openOverlayCount = Math.max(0, openOverlayCount - 1);
  if (openOverlayCount === 0) {
    if (savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
    if (savedHtmlOverflow !== null) {
      document.documentElement.style.overflow = savedHtmlOverflow;
      savedHtmlOverflow = null;
    }
  }
}

export type OverlayLayer = 'base' | 'sheet' | 'modal';

const LAYER_Z_CLASS: Record<OverlayLayer, string> = {
  base: 'z-[80]',
  sheet: 'z-[90]',
  modal: 'z-[100]',
};

export interface OverlayPortalProps {
  isOpen: boolean;
  onClose?: () => void;
  closeOnEscape?: boolean;
  layer?: OverlayLayer;
  zIndexClass?: string;
  children: React.ReactNode;
}

/**
 * Shared portal overlay layer that mounts into document.body above
 * Topbar, Floating MiniPlayer, and BottomNav, with reference-counted
 * background scroll locking and Escape key handling.
 */
export const OverlayPortal: React.FC<OverlayPortalProps> = ({
  isOpen,
  onClose,
  closeOnEscape = true,
  layer = 'base',
  zIndexClass,
  children,
}) => {
  const resolvedZ = zIndexClass ?? LAYER_Z_CLASS[layer];
  useEffect(() => {
    if (!isOpen) return;
    acquireBodyScrollLock();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (closeOnEscape && e.key === 'Escape' && onClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      releaseBodyScrollLock();
    };
  }, [isOpen, onClose, closeOnEscape]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className={`fixed inset-0 ${resolvedZ}`}
      style={{ overscrollBehavior: 'contain' }}
    >
      {children}
    </div>,
    document.body,
  );
};
