import React from 'react';
import { LyricsFormat } from '../../types/api.types';

interface LyricsAvailabilityBadgeProps {
  format?: LyricsFormat | null;
  compact?: boolean;
  className?: string;
}

const FORMAT_LABELS: Record<Exclude<LyricsFormat, 'unavailable'>, { short: string; full: string }> = {
  enhanced: { short: 'Word Sync', full: 'Enhanced Lyrics (Word Sync)' },
  standard: { short: 'Synced', full: 'Synced Lyrics' },
  plain: { short: 'Lyrics', full: 'Plain Lyrics' },
};

export const LyricsAvailabilityBadge: React.FC<LyricsAvailabilityBadgeProps> = ({
  format,
  compact = false,
  className = '',
}) => {
  if (!format || format === 'unavailable') {
    return null;
  }

  const label = FORMAT_LABELS[format];
  const isSynced = format === 'enhanced' || format === 'standard';

  return (
    <span
      data-testid={`lyrics-badge-${format}`}
      title={label.full}
      className={`inline-flex items-center gap-1 rounded-full border font-semibold uppercase tracking-[0.06em] shrink-0 ${
        compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
      } ${className}`}
      style={{
        backgroundColor: isSynced ? 'var(--accent-soft)' : 'var(--bg-elevated)',
        color: isSynced ? 'var(--accent)' : 'var(--text-muted)',
        borderColor: isSynced ? 'var(--accent)' : 'var(--border-default)',
      }}
    >
      {label.short}
    </span>
  );
};
