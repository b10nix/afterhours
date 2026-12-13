import type { FC } from 'react';

export interface BrandMarkProps {
  size?: 'sm' | 'md';
  showWordmark?: boolean;
}

/**
 * Clean Afterhours editorial wordmark.
 */
export const BrandMark: FC<BrandMarkProps> = ({
  size = 'md',
  showWordmark = true,
}) => {
  if (!showWordmark) {
    return null;
  }

  return (
    <span className="inline-flex items-center select-none">
      <span
        className={
          size === 'sm'
            ? 'text-[17px] font-bold tracking-tight font-editorial-display leading-none'
            : 'text-lg font-bold tracking-tight font-editorial-display leading-none'
        }
        style={{ color: 'var(--text-primary)' }}
      >
        Afterhours
      </span>
    </span>
  );
};
