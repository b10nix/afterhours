import type { FC } from 'react';
import { Check } from 'lucide-react';
import { AppTheme, THEME_LIST, ThemeMeta } from '../../stores/theme.store';

export interface ThemePickerCardsProps {
  selectedTheme: AppTheme;
  onSelect: (theme: AppTheme) => void;
  useProfileLabels?: boolean;
  compact?: boolean;
}

export const ThemePickerCards: FC<ThemePickerCardsProps> = ({
  selectedTheme,
  onSelect,
  useProfileLabels = false,
  compact = false,
}) => {
  const renderCard = (meta: ThemeMeta) => {
    const isSelected = selectedTheme === meta.id;
    const displayLabel = useProfileLabels ? meta.profileLabel : meta.label;

    return (
      <button
        key={meta.id}
        type="button"
        data-testid={`theme-card-${meta.id}`}
        aria-pressed={isSelected}
        onClick={() => onSelect(meta.id)}
        className="group relative text-left rounded-[18px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: isSelected
            ? '2px solid var(--accent)'
            : 'var(--border-width) solid var(--border-default)',
          boxShadow: isSelected ? 'var(--card-shadow)' : 'var(--shadow-sm)',
          padding: compact ? '10px' : '12px',
        }}
      >
        {/* Miniature Live Theme Preview */}
        <div
          className="relative rounded-xl overflow-hidden flex flex-col justify-between p-2.5"
          style={{
            height: compact ? '78px' : '92px',
            backgroundColor: meta.canvas,
            border: `1px solid ${meta.border}`,
            color: meta.text,
          }}
        >
          {/* Top mini header row */}
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[11px] font-bold leading-none truncate"
              style={{
                fontFamily: meta.isEditorial ? 'var(--font-display)' : 'var(--font-sans)',
                fontStyle: meta.isEditorial ? 'italic' : 'normal',
                color: meta.text,
              }}
            >
              Afterhours
            </span>

            {isSelected && (
              <span
                className="w-4 h-4 rounded-full flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: meta.accent,
                  color: meta.isDark ? '#141311' : '#FFFDF9',
                }}
              >
                <Check className="w-2.5 h-2.5 stroke-[3]" />
              </span>
            )}
          </div>

          {/* Miniature surface card + button + accent bar */}
          <div
            className="rounded-lg p-2 flex items-center justify-between gap-2"
            style={{
              backgroundColor: meta.surface,
              border: `1px solid ${meta.border}`,
            }}
          >
            <div className="flex-1 min-w-0 space-y-1">
              <div
                className="h-1.5 w-14 rounded-full"
                style={{ backgroundColor: meta.text, opacity: 0.85 }}
              />
              <div
                className="h-1 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: `${meta.text}22` }}
              >
                <div
                  className="h-full w-2/3 rounded-full"
                  style={{ backgroundColor: meta.accent }}
                />
              </div>
            </div>

            <span
              className="px-2 py-0.5 rounded-full text-[9px] font-semibold shrink-0"
              style={{
                backgroundColor: meta.buttonBg,
                color: meta.buttonText,
              }}
            >
              Play
            </span>
          </div>
        </div>

        {/* Theme Name & Tagline */}
        <div className="mt-2.5 px-0.5 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div
              className="text-sm font-semibold leading-snug truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {displayLabel}
            </div>
            <div
              className="text-xs leading-snug mt-0.5 line-clamp-1"
              style={{ color: 'var(--text-secondary)' }}
            >
              {meta.tagline}
            </div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
      {THEME_LIST.map(renderCard)}
    </div>
  );
};
