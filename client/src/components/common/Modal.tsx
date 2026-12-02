/**
 * Modal Dialog Component
 * Worker 1 Owned: Shell & Design System
 */

import { ReactNode, FC } from 'react';
import { X } from 'lucide-react';
import { cn } from './Button';
import { IconButton } from './IconButton';
import { OverlayPortal } from './OverlayPortal';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: ModalSize;
  showCloseButton?: boolean;
  className?: string;
}

const sizeStyles: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-2xl',
};

export const Modal: FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  showCloseButton = true,
  className,
}) => {
  if (!isOpen) return null;

  return (
    <OverlayPortal isOpen={isOpen} onClose={onClose} layer="modal">
      <div className="w-full h-full flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
      {/* Backdrop */}
      <div
        className="fixed inset-0 backdrop-blur-sm transition-opacity duration-200 animate-in fade-in"
        style={{ backgroundColor: 'var(--bg-overlay)' }}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Modal Dialog Content */}
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'relative w-full rounded-[20px] glass-modal overflow-hidden',
          'transition-all duration-200 animate-in zoom-in-95 fade-in',
          sizeStyles[size],
          className,
        )}
      >
        {/* Header */}
        {(title || showCloseButton) && (
          <div
            className="flex items-start justify-between px-6 pt-5 pb-4 border-b"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <div>
              {title && (
                <h3
                  className="text-lg font-bold font-editorial-display tracking-tight leading-6"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {title}
                </h3>
              )}
              {description && (
                <p
                  className="mt-1 text-sm font-editorial-serif leading-5"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {description}
                </p>
              )}
            </div>
            {showCloseButton && (
              <IconButton
                aria-label="Close dialog"
                variant="ghost"
                size="sm"
                onClick={onClose}
                className="-mr-2 -mt-1"
                icon={<X className="w-5 h-5" />}
              />
            )}
          </div>
        )}

        {/* Body */}
        <div className="px-6 py-4">{children}</div>

        {/* Footer */}
        {footer && (
          <div
            className="flex items-center justify-end gap-3 px-6 py-4 border-t"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            {footer}
          </div>
        )}
      </div>
      </div>
    </OverlayPortal>
  );
};

export default Modal;
