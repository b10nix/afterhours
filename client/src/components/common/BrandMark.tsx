import type { FC } from 'react';

export interface BrandMarkProps {
  size?: 'sm' | 'md';
  showWordmark?: boolean;
}

/**
 * Editorial circular infinity / sound-loop emblem + Afterhours wordmark.
 * Adapts to theme tokens and switches typography cleanly in minimal-dark.
 */
export const BrandMark: FC<BrandMarkProps> = ({
  size = 'md',
  showWordmark = true,
}) => {
  const dim = size === 'sm' ? 30 : 36;

  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <span
        className="rounded-full flex items-center justify-center shrink-0 transition-transform duration-150 group-hover:scale-105"
        style={{
          width: `${dim}px`,
          height: `${dim}px`,
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--pill-shadow)',
          color: 'var(--text-primary)',
        }}
      >
        <svg
          width={size === 'sm' ? 18 : 21}
          height={size === 'sm' ? 18 : 21}
          viewBox="0 0 28 28"
          fill="none"
          aria-hidden="true"
        >
          {/* Sound-loop / infinity ink path */}
          <path
            d="M8.5 17.5C6.01472 17.5 4 15.933 4 14C4 12.067 6.01472 10.5 8.5 10.5C11.5 10.5 13 14 14 14C15 14 16.5 10.5 19.5 10.5C21.9853 10.5 24 12.067 24 14C24 15.933 21.9853 17.5 19.5 17.5C16.5 17.5 15 14 14 14C13 14 11.5 17.5 8.5 17.5Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="14" cy="14" r="1.4" fill="var(--accent)" />
        </svg>
      </span>

      {showWordmark && (
        <span
          className={
            size === 'sm'
              ? 'text-base font-bold tracking-tight font-editorial-display leading-none'
              : 'text-lg font-bold tracking-tight font-editorial-display leading-none'
          }
          style={{ color: 'var(--text-primary)' }}
        >
          Afterhours
        </span>
      )}
    </span>
  );
};
