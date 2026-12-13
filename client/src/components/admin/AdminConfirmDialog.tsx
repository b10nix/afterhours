import React from 'react';
import { AlertTriangle, Loader2, ShieldCheck, X } from 'lucide-react';
import { OverlayPortal } from '../common/OverlayPortal';

interface AdminConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  details?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  isSubmitting?: boolean;
  showReasonInput?: boolean;
  reasonValue?: string;
  onReasonChange?: (value: string) => void;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  reasonMaxLength?: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export const AdminConfirmDialog: React.FC<AdminConfirmDialogProps> = ({
  open,
  title,
  description,
  details,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  isSubmitting = false,
  showReasonInput = false,
  reasonValue = '',
  onReasonChange,
  reasonLabel = 'Audit Reason (optional)',
  reasonPlaceholder = 'Optional context recorded in the admin audit log...',
  reasonMaxLength = 300,
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;

  return (
    <OverlayPortal
      isOpen={open}
      onClose={isSubmitting ? undefined : onCancel}
      closeOnEscape={!isSubmitting}
      layer="modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-confirm-title"
        data-testid="admin-confirm-dialog"
        className="w-full h-full flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-sm overflow-y-auto"
      >
        <div
          className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border p-4 sm:p-5 space-y-4 shadow-2xl min-w-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: destructive ? 'var(--danger)' : 'var(--border-default)',
          }}
        >
          <div className="flex items-start justify-between gap-3 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center border shrink-0"
                style={
                  destructive
                    ? {
                        backgroundColor: 'var(--danger-soft)',
                        borderColor: 'var(--danger)',
                        color: 'var(--danger)',
                      }
                    : {
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--accent)',
                      }
                }
              >
                {destructive ? (
                  <AlertTriangle className="w-4 h-4" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
              </div>
              <h3
                id="admin-confirm-title"
                className="text-sm font-bold leading-snug break-words"
                style={{ color: 'var(--text-primary)' }}
              >
                {title}
              </h3>
            </div>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onCancel}
              aria-label="Close confirmation"
              className="min-w-[44px] min-h-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl opacity-75 hover:opacity-100 disabled:opacity-40 shrink-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-xs leading-relaxed break-words" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </p>

          {details && (
            <div
              className="rounded-xl border px-3 py-2 text-[11px] leading-relaxed break-words"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {details}
            </div>
          )}

          {showReasonInput && (
            <div className="space-y-1.5 min-w-0">
              <label
                htmlFor="admin-confirm-reason"
                className="block text-[11px] font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                {reasonLabel}
              </label>
              <input
                id="admin-confirm-reason"
                data-testid="admin-confirm-reason-input"
                type="text"
                maxLength={reasonMaxLength}
                disabled={isSubmitting}
                value={reasonValue}
                onChange={(e) => onReasonChange?.(e.target.value)}
                placeholder={reasonPlaceholder}
                className="w-full min-w-0 rounded-xl border px-3 py-2.5 min-h-[44px] text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onCancel}
              data-testid="admin-confirm-cancel"
              className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onConfirm}
              data-testid="admin-confirm-submit"
              className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              style={
                destructive
                  ? {
                      backgroundColor: 'var(--danger)',
                      color: '#ffffff',
                    }
                  : {
                      backgroundColor: 'var(--button-primary-bg)',
                      color: 'var(--button-primary-text)',
                    }
              }
            >
              {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{confirmLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
};
