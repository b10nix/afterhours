import React from 'react';
import { Loader2, MoreHorizontal, Music2, Pause, Play } from 'lucide-react';
import { getArtworkImageClass } from '../../utils/title-cleaner';
import { LyricsAvailabilityBadge } from './LyricsAvailabilityBadge';
import type { LyricsFormat } from '../../types/api.types';

export interface TrackRowProps {
  id: string;
  title: string;
  artist: string;
  subtitle?: string | null;
  artworkUrl?: string | null;
  durationText?: string | null;
  audioFormat?: string | null;
  sourceOrigin?: string | null;
  lyricsFormat?: LyricsFormat | null;
  isCurrent?: boolean;
  isPlaying?: boolean;
  isLoading?: boolean;
  isUnavailable?: boolean;
  rank?: number;
  onPlay: () => void;
  onOpenMenu: () => void;
}

function isValidDurationLabel(label?: string | null): label is string {
  if (!label) return false;
  const trimmed = label.trim();
  if (!trimmed || trimmed === '0:00' || trimmed === '00:00' || trimmed === '--:--') {
    return false;
  }
  return true;
}

export const TrackRow: React.FC<TrackRowProps> = ({
  id: _id,
  title,
  artist,
  subtitle,
  artworkUrl,
  durationText,
  audioFormat,
  sourceOrigin,
  lyricsFormat,
  isCurrent = false,
  isPlaying = false,
  isLoading = false,
  isUnavailable = false,
  rank,
  onPlay,
  onOpenMenu,
}) => {
  const validDuration = isValidDurationLabel(durationText) ? durationText : null;

  return (
    <div
      data-testid="editorial-track-row"
      onClick={() => !isUnavailable && onPlay()}
      className={`group flex items-center justify-between gap-2.5 px-4 py-2.5 min-w-0 border-b transition-colors ${
        isUnavailable
          ? 'opacity-55 cursor-not-allowed'
          : 'hover:bg-[var(--bg-elevated)] cursor-pointer'
      }`}
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: isCurrent ? 'var(--bg-active)' : undefined,
      }}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        {typeof rank === 'number' && (
          <span
            className="w-5 text-xs font-mono text-right shrink-0 tabular-nums"
            style={{ color: 'var(--text-muted)' }}
          >
            {rank}
          </span>
        )}

        <div
          className="w-11 h-11 aspect-square rounded-lg overflow-hidden shrink-0 flex items-center justify-center relative"
          style={{
            backgroundColor: 'var(--bg-elevated)',
          }}
        >
          {artworkUrl ? (
            <img
              src={artworkUrl}
              alt={title}
              loading="lazy"
              decoding="async"
              className={getArtworkImageClass(artworkUrl)}
            />
          ) : (
            <Music2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          )}
          {!isUnavailable && (
            <div className="hidden group-hover:flex absolute inset-0 bg-black/50 items-center justify-center text-white">
              {isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current" />
              )}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <p
              className="text-[14px] font-medium font-sans truncate leading-snug"
              style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
            >
              {title}
            </p>
            {audioFormat && (
              <span
                data-testid="track-format-badge"
                className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase border shrink-0"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: sourceOrigin === 'telegram_vault' ? 'var(--jam-indicator)' : 'var(--text-muted)',
                }}
              >
                {audioFormat}
              </span>
            )}
          </div>
          <p
            className="text-[12px] truncate leading-snug"
            style={{ color: 'var(--text-secondary)' }}
          >
            {artist}
            {subtitle ? ` · ${subtitle}` : ''}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {lyricsFormat && <LyricsAvailabilityBadge format={lyricsFormat} compact />}
        {validDuration && (
          <span
            className="text-[11px] font-mono tabular-nums shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            {validDuration}
          </span>
        )}
        {!isUnavailable && (
          <button
            type="button"
            data-testid="track-menu-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenMenu();
            }}
            aria-label={`More actions for ${title}`}
            title="Track options"
            className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};
