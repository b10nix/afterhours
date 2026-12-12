import { FC, useEffect, useMemo, useRef } from 'react';
import {
  Edit2,
  ExternalLink,
  Globe,
  ListMusic,
  Loader2,
  Lock,
  MoreHorizontal,
  Play,
  Trash2,
} from 'lucide-react';
import type { PlaylistDto } from '../../types/api.types';

export interface PlaylistRowProps {
  playlist: PlaylistDto;
  canManage: boolean;
  isPlayingLoading?: boolean;
  isMenuOpen: boolean;
  onToggleMenu: (playlistId: string) => void;
  onCloseMenu: () => void;
  onOpen: (playlist: PlaylistDto) => void;
  onQuickPlay: (playlist: PlaylistDto) => void;
  onEdit: (playlist: PlaylistDto) => void;
  onToggleVisibility: (playlist: PlaylistDto) => void;
  onDelete: (playlist: PlaylistDto) => void;
}

function formatShortUpdatedDate(rawDate?: string | null): string {
  if (!rawDate) return '';
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year:
      parsed.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
  });
}

export const PlaylistRow: FC<PlaylistRowProps> = ({
  playlist,
  canManage,
  isPlayingLoading = false,
  isMenuOpen,
  onToggleMenu,
  onCloseMenu,
  onOpen,
  onQuickPlay,
  onEdit,
  onToggleVisibility,
  onDelete,
}) => {
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target as Node)
      ) {
        onCloseMenu();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseMenu();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMenuOpen, onCloseMenu]);

  const sortedTrackCovers = useMemo(() => {
    const items = Array.isArray(playlist.items) ? [...playlist.items] : [];
    items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const seen = new Set<string>();
    const covers: string[] = [];
    for (const item of items) {
      const url = item.track?.coverUrl || item.track?.artworkUrl || null;
      if (url && !seen.has(url)) {
        seen.add(url);
        covers.push(url);
        if (covers.length >= 4) break;
      }
    }
    return covers;
  }, [playlist.items]);

  const trackCount = playlist.items?.length ?? 0;
  const updatedLabel = formatShortUpdatedDate(
    playlist.updatedAt || playlist.createdAt,
  );

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`playlist-row-${playlist.id}`}
      onClick={() => onOpen(playlist)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(playlist);
        }
      }}
      className="relative flex items-center gap-3 w-full min-w-0 rounded-2xl px-3 sm:px-4 py-3 min-h-[84px] cursor-pointer transition-colors hover:bg-[var(--bg-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: 'var(--border-width) solid var(--border-default)',
      }}
    >
      {/* Square 56x56 rounded-xl cover or 2x2 collage */}
      <div
        data-testid={`playlist-cover-${playlist.id}`}
        className="w-14 h-14 aspect-square rounded-xl overflow-hidden shrink-0 border flex items-center justify-center"
        style={{
          backgroundColor: 'var(--accent-soft)',
          borderColor: 'var(--border-default)',
          color: 'var(--accent)',
        }}
      >
        {playlist.coverUrl ? (
          <img
            src={playlist.coverUrl}
            alt={playlist.title}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
          />
        ) : sortedTrackCovers.length >= 4 ? (
          <div
            data-testid={`playlist-collage-${playlist.id}`}
            className="grid grid-cols-2 grid-rows-2 w-full h-full"
          >
            {sortedTrackCovers.slice(0, 4).map((cover, idx) => (
              <img
                key={`${cover}-${idx}`}
                src={cover}
                alt={`${playlist.title} artwork ${idx + 1}`}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
              />
            ))}
          </div>
        ) : sortedTrackCovers.length >= 1 ? (
          <img
            src={sortedTrackCovers[0]}
            alt={playlist.title}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
          />
        ) : (
          <ListMusic className="w-5 h-5" />
        )}
      </div>

      {/* Playlist metadata */}
      <div className="flex-1 min-w-0">
        <h3
          className="text-sm font-semibold truncate"
          style={{ color: 'var(--text-primary)' }}
        >
          {playlist.title}
        </h3>
        <p
          className="text-xs truncate mt-0.5"
          style={{ color: 'var(--text-muted)' }}
        >
          {trackCount} {trackCount === 1 ? 'track' : 'tracks'}
          {updatedLabel ? ` • Updated ${updatedLabel}` : ''}
        </p>
        <div className="mt-1 flex items-center gap-1.5 min-w-0">
          <span
            data-testid={`playlist-visibility-${playlist.id}`}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-muted)',
            }}
          >
            {playlist.isPublic ? (
              <>
                <Globe className="w-2.5 h-2.5" style={{ color: 'var(--jam-indicator)' }} />
                <span>Public</span>
              </>
            ) : (
              <>
                <Lock className="w-2.5 h-2.5" style={{ color: 'var(--accent)' }} />
                <span>Private</span>
              </>
            )}
          </span>
        </div>
      </div>

      {/* Quick Actions */}
      <div
        ref={menuContainerRef}
        className="flex items-center gap-1 shrink-0"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          data-testid={`playlist-quick-play-${playlist.id}`}
          disabled={isPlayingLoading}
          onClick={(e) => {
            e.stopPropagation();
            onQuickPlay(playlist);
          }}
          className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-opacity hover:opacity-90 disabled:opacity-60"
          style={{
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
          aria-label={`Play ${playlist.title}`}
        >
          {isPlayingLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>

        <button
          type="button"
          data-testid={`playlist-more-${playlist.id}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMenu(playlist.id);
          }}
          className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors hover:bg-[var(--bg-elevated)]"
          style={{ color: 'var(--text-secondary)' }}
          aria-label={`More actions for ${playlist.title}`}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>

        {isMenuOpen && (
          <div
            role="menu"
            data-testid={`playlist-menu-${playlist.id}`}
            onClick={(e) => e.stopPropagation()}
            className="absolute right-3 top-[calc(100%-6px)] z-30 w-44 rounded-xl py-1 border shadow-lg"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
            }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onCloseMenu();
                onOpen(playlist);
              }}
              className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-primary)' }}
            >
              <ExternalLink className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              <span>Open Playlist</span>
            </button>

            {canManage && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCloseMenu();
                    onEdit(playlist);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Edit2 className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  <span>Edit Details</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCloseMenu();
                    onToggleVisibility(playlist);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {playlist.isPublic ? (
                    <Lock className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  ) : (
                    <Globe className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  )}
                  <span>{playlist.isPublic ? 'Make Private' : 'Make Public'}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCloseMenu();
                    onDelete(playlist);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--danger-soft)]"
                  style={{ color: 'var(--danger)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Playlist</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
