import React from 'react';
import { Check, Loader2, MoreHorizontal, Music2, Pause, Play, Plus } from 'lucide-react';
import { useFavoritesStore } from '../../stores/favorites.store';
import { useUiStore } from '../../stores/ui.store';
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

export const TrackRow: React.FC<TrackRowProps> = ({
  id,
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
  const isSaved = useFavoritesStore((s) => s.isFavorite(id));
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);
  const addToast = useUiStore((s) => s.addToast);

  const handleQuickSave = (e: React.MouseEvent) => {
    e.stopPropagation();
    const saved = toggleFavorite(id);
    addToast({
      type: 'success',
      message: saved ? `Saved "${title}"` : `Removed "${title}" from Favorites`,
    });
  };

  return (
    <div
      data-testid="editorial-track-row"
      onClick={() => !isUnavailable && onPlay()}
      className={`group flex items-center justify-between gap-2 py-2 px-2.5 min-h-[60px] min-w-0 border-b border-dashed transition-colors ${
        isUnavailable
          ? 'opacity-55 cursor-not-allowed'
          : 'hover:bg-[var(--bg-elevated)] cursor-pointer'
      }`}
      style={{ borderColor: 'var(--border-default)' }}
    >
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
        {typeof rank === 'number' && (
          <span
            className="w-5 text-xs font-mono text-right shrink-0 tabular-nums"
            style={{ color: 'var(--text-muted)' }}
          >
            {rank}
          </span>
        )}

        <div
          className="w-11 h-11 aspect-square rounded-xl overflow-hidden shrink-0 flex items-center justify-center relative"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: 'var(--border-width) solid var(--border-default)',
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
            <Music2 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
          )}
          {!isUnavailable && (
            <div className="hidden group-hover:flex absolute inset-0 bg-black/55 items-center justify-center text-white">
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
              className="text-sm font-semibold font-editorial-display truncate"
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
          <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
            {artist}
            {subtitle ? ` · ${subtitle}` : ''}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        {lyricsFormat && <LyricsAvailabilityBadge format={lyricsFormat} compact />}
        {durationText && (
          <span
            className="text-[11px] font-mono tabular-nums hidden sm:inline mr-1"
            style={{ color: 'var(--text-muted)' }}
          >
            {durationText}
          </span>
        )}
        <button
          type="button"
          data-testid="track-quick-save-btn"
          onClick={handleQuickSave}
          aria-label={isSaved ? `Remove ${title} from favorites` : `Save ${title} to favorites`}
          title={isSaved ? 'Saved' : 'Quick Save'}
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-all shrink-0"
        >
          <span
            className="w-7 h-7 rounded-full flex items-center justify-center"
            style={
              isSaved
                ? {
                    backgroundColor: 'var(--jam-indicator)',
                    color: '#FFFFFF',
                    border: '1.25px solid var(--jam-indicator)',
                  }
                : {
                    backgroundColor: 'transparent',
                    color: 'var(--text-secondary)',
                    border: '1.25px solid var(--border-default)',
                  }
            }
          >
            {isSaved ? <Check className="w-3.5 h-3.5 stroke-[2.5px]" /> : <Plus className="w-3.5 h-3.5" />}
          </span>
        </button>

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
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};
