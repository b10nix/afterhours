import { useState, useRef, useEffect, FC } from 'react';
import { Moon, Sun, Palette, Check } from 'lucide-react';
import { AppTheme, THEME_LIST, useThemeStore } from '../../stores/theme.store';

export const ThemeSelectorPopover: FC = () => {
  const { theme, setTheme } = useThemeStore();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleSelect = (next: AppTheme) => {
    setTheme(next);
    setIsOpen(false);
  };

  const Icon = theme === 'editorial-paper' ? Sun : theme === 'editorial-midnight' ? Moon : Palette;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="topbar-theme-button"
        aria-label="Choose appearance theme"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-9 h-9 rounded-full flex items-center justify-center transition-colors"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-default)',
          color: 'var(--text-primary)',
        }}
        title="Change theme"
      >
        <Icon className="w-4 h-4" />
      </button>

      {isOpen && (
        <div
          role="menu"
          aria-label="Theme options"
          className="absolute right-0 mt-2 w-56 rounded-2xl p-1.5 z-modal animate-in fade-in zoom-in-95 duration-150"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: 'var(--border-width) solid var(--border-strong)',
            boxShadow: 'var(--modal-shadow)',
          }}
        >
          <div
            className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            Atmosphere
          </div>

          {THEME_LIST.map((item) => {
            const active = theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-testid={`topbar-theme-option-${item.id}`}
                onClick={() => handleSelect(item.id)}
                className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-active)' : 'transparent',
                  color: 'var(--text-primary)',
                }}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-3.5 h-3.5 rounded-full shrink-0 border"
                    style={{
                      backgroundColor: item.canvas,
                      borderColor: item.border,
                    }}
                  />
                  <span className="font-medium truncate">{item.label}</span>
                </span>
                {active && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
