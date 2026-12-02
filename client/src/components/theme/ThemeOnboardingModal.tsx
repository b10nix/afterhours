import type { FC } from 'react';
import { Sparkles } from 'lucide-react';
import { useThemeStore } from '../../stores/theme.store';
import { OverlayPortal } from '../common/OverlayPortal';
import { ThemePickerCards } from './ThemePickerCards';

export const ThemeOnboardingModal: FC = () => {
  const { theme, isOnboardingOpen, previewTheme, completeOnboarding } = useThemeStore();

  if (!isOnboardingOpen) return null;

  return (
    <OverlayPortal isOpen={isOnboardingOpen} closeOnEscape={false}>
      <div
        data-testid="theme-onboarding-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="theme-onboarding-title"
        className="w-full h-full flex items-end sm:items-center justify-center sm:p-6"
      >
      {/* Non-dismissible backdrop until user confirms initial choice */}
      <div
        className="fixed inset-0"
        style={{ backgroundColor: 'var(--bg-overlay)', backdropFilter: 'blur(6px)' }}
        aria-hidden="true"
      />

      {/* Responsive Modal (Desktop) / Sheet (Mobile) */}
      <div
        className="relative w-full sm:max-w-xl max-h-[90dvh] overflow-y-auto rounded-t-[24px] sm:rounded-[22px] p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] animate-in fade-in slide-in-from-bottom-4 duration-200"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--modal-shadow)',
          color: 'var(--text-primary)',
        }}
      >
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-widest mb-2" style={{ color: 'var(--accent)' }}>
          <Sparkles className="w-3.5 h-3.5" />
          <span>First-time setup</span>
        </div>

        <h2
          id="theme-onboarding-title"
          className="text-xl sm:text-2xl font-bold font-editorial-display tracking-tight"
          style={{ color: 'var(--text-primary)' }}
        >
          Find your atmosphere.
        </h2>
        <p
          className="text-sm font-editorial-serif mt-1 mb-4"
          style={{ color: 'var(--text-secondary)' }}
        >
          Choose the space that feels right for your music.
        </p>

        <ThemePickerCards selectedTheme={theme} onSelect={previewTheme} compact />

        <div className="mt-5 flex items-center justify-end">
          <button
            type="button"
            data-testid="theme-onboarding-continue"
            onClick={() => completeOnboarding(theme)}
            className="w-full sm:w-auto px-6 py-2.5 rounded-full text-sm font-semibold theme-btn-primary"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
    </OverlayPortal>
  );
};
