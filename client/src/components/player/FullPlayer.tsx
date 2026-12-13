/**
 * FullPlayer Component — M6.12 Signature Editorial Sketchbook
 *
 * Vertically scrollable canvas with:
 * - Full-screen Liquid Gradient Beat Aura (with user color/on-off settings)
 * - 3-column Top Header (Down Chevron | NOW DRIFTING + context | Three-dot Menu)
 * - Framed 1:1 Square Artwork (8px padding, 24px radius, 1.25px border)
 * - Live Single-Line Lyrics Preview (tap scrolls to Lyric Notes card)
 * - Shantell Sans Track Title + Quick Save (+ / ✓)
 * - Fine-Liner Scrubber & Exact 5-Slot Transport Row
 * - Bottom Utility Row (Aura Settings | Telegram Share | Queue Bottom Sheet)
 * - Below-the-fold Editorial Cards: Lyric Notes, Private Jam Ticket, Sound & Tuning, Liner Notes
 */

import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  Music,
  ListMusic,
  Trash2,
  X,
  RefreshCw,
  Plus,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  Pause,
  ChevronUp,
  ChevronDown as ChevronDownIcon,
  GripVertical,
  ArrowUpToLine,
  MoreHorizontal,
  Share2,
  Check,
  Users,
} from 'lucide-react';
import { useAudioPlayer } from '../../hooks/use-audio-player';
import { playbackDiagnostics } from '../../audio/playback-diagnostics';
import { overlayHistory } from '../../services/overlay-history';
import { usePlayerStore } from '../../stores/player.store';
import { useQueueStore } from '../../stores/queue.store';
import { useFavoritesStore } from '../../stores/favorites.store';
import { useThemeStore } from '../../stores/theme.store';
import { useUiStore } from '../../stores/ui.store';
import { playbackService, PlayableTrack } from '../../services/playback.service';
import { shareTrackViaTelegram } from '../../services/telegram.service';
import { lyricsApi } from '../../api/lyrics.api';
import { LyricsFormat, LyricsLineSegmentDto } from '../../types/api.types';
import { getArtworkImageClass, normalizeTrackMetadata } from '../../utils/title-cleaner';
import { findActiveLineIndex, findActiveWordIndex, resolveNormalizedLyrics } from '../../utils/lyrics-sync';

const AURA_ENABLED_STORAGE_KEY = 'afterhours_aura_enabled';

interface FullPlayerLyricTeaserProps {
  previewLines: LyricsLineSegmentDto[];
  detectedLyricsFormat: LyricsFormat | null;
  onPress: () => void;
}

const FullPlayerLyricTeaser: React.FC<FullPlayerLyricTeaserProps> = React.memo(
  ({ previewLines, detectedLyricsFormat, onPress }) => {
    const playheadSec = usePlayerStore((s) =>
      previewLines.length > 0 ? s.telemetry.currentPlayheadSec : 0,
    );
    const activeLineIdx =
      previewLines.length > 0 ? findActiveLineIndex(previewLines, playheadSec) : -1;
    const activePreviewLine =
      activeLineIdx >= 0 ? previewLines[activeLineIdx] : previewLines[0] || null;
    const activePreviewWordIdx =
      activePreviewLine?.words && activePreviewLine.words.length > 0
        ? findActiveWordIndex(activePreviewLine.words, playheadSec)
        : -1;

    return (
      <button
        type="button"
        data-testid="live-lyric-preview"
        onClick={onPress}
        className="w-full flex items-center gap-2.5 px-1 py-1 text-left transition-opacity hover:opacity-85"
      >
        <span
          className="w-1 h-4 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--accent)' }}
        />
        <div
          key={activeLineIdx}
          className="min-w-0 flex-1 text-sm font-editorial-serif italic line-clamp-2 leading-snug lyric-line-enter"
          style={{ color: activePreviewLine?.text ? 'var(--text-primary)' : 'var(--text-muted)' }}
        >
          {activePreviewLine?.words && activePreviewLine.words.length > 0 ? (
            <span>
              {activePreviewLine.words.map((word, wIdx) => {
                const isActive = wIdx === activePreviewWordIdx;
                const isSung = activePreviewWordIdx >= 0 && wIdx < activePreviewWordIdx;
                const lead =
                  typeof word.leadingSpace === 'string'
                    ? word.leadingSpace
                    : word.leadingSpace
                      ? ' '
                      : wIdx > 0
                        ? ' '
                        : '';
                const trail =
                  typeof word.trailingSpace === 'string' ? word.trailingSpace : '';
                return (
                  <span
                    key={word.id || `${activeLineIdx}-${wIdx}`}
                    style={{
                      opacity: isActive ? 1 : isSung ? 0.9 : 0.32,
                      color: isActive || isSung ? 'var(--text-primary)' : 'var(--text-secondary)',
                      textShadow: isActive ? '0 0 12px var(--accent-soft)' : 'none',
                      transition: 'opacity 260ms ease, color 260ms ease, transform 260ms ease',
                    }}
                  >
                    {lead}
                    {word.text}
                    {trail}
                  </span>
                );
              })}
            </span>
          ) : (
            activePreviewLine?.text ||
            (detectedLyricsFormat === 'plain'
              ? 'Lyrics available below — tap to read'
              : 'No synchronized lyric line yet')
          )}
        </div>
      </button>
    );
  },
);
FullPlayerLyricTeaser.displayName = 'FullPlayerLyricTeaser';

function getRelativeLuminance(color: string): number {
  let r = 0, g = 0, b = 0;
  const hex = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const num = parseInt(hex[1], 16);
    r = (num >> 16) & 255;
    g = (num >> 8) & 255;
    b = num & 255;
  } else {
    const rgb = color.trim().match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
    if (!rgb) return 0.5;
    r = Number(rgb[1]);
    g = Number(rgb[2]);
    b = Number(rgb[3]);
  }
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
import { TrackActionSheet } from '../common/TrackActionSheet';
import { BeatAuraBackground, type AuraColorPreset } from './BeatAuraBackground';
import { EditorialPlayerCards } from './EditorialPlayerCards';
import { EqDrawerModal } from './EqDrawerModal';
import { LyricsViewer } from './LyricsViewer';
import { PlayerControls } from './PlayerControls';
import { ProgressBar } from './ProgressBar';
import { TwinModal } from './TwinModal';

export const FullPlayer: React.FC = () => {
  const {
    isFullPlayerOpen,
    setFullPlayerOpen,
    currentTrack,
    playbackState,
    playbackError,
    playbackErrorRetryable,
    isAutoplayBlocked,
    isPlaying,
    isBuffering,
    currentRoom,
    isRoomPlayback,
    resumeBlockedAudio,
    togglePlayPause,
  } = useAudioPlayer();

  playbackDiagnostics.recordUiUpdate('FullPlayer');

  const navigate = useNavigate();
  const theme = useThemeStore((s) => s.theme);
  const addToast = useUiStore((s) => s.addToast);
  const lyricNotesRef = useRef<HTMLDivElement | null>(null);
  const fullscreenLyricsDialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [activeSheet, setActiveSheet] = useState<
    'none' | 'queue' | 'eq' | 'lyrics_fullscreen' | 'aura' | 'track_menu' | 'twin'
  >('none');
  const [detectedLyricsFormat, setDetectedLyricsFormat] = useState<LyricsFormat | null>(null);
  const [previewLines, setPreviewLines] = useState<LyricsLineSegmentDto[]>([]);
  const [auraEnabled, setAuraEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(AURA_ENABLED_STORAGE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [auraPreset, setAuraPreset] = useState<AuraColorPreset>('auto');
  const [activeAuraColor, setActiveAuraColor] = useState<string>('#C86D51');

  useEffect(() => {
    try {
      localStorage.setItem(AURA_ENABLED_STORAGE_KEY, String(auraEnabled));
    } catch {
      // ignore storage errors
    }
  }, [auraEnabled]);

  useEffect(() => {
    const handleAuraPrefChange = (e: Event) => {
      const custom = e as CustomEvent<boolean>;
      if (typeof custom.detail === 'boolean') {
        setAuraEnabled(custom.detail);
      }
    };
    window.addEventListener('afterhours:aura-pref-changed', handleAuraPrefChange);
    return () => window.removeEventListener('afterhours:aura-pref-changed', handleAuraPrefChange);
  }, []);

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const pointerDragRef = useRef<{ fromIdx: number; overIdx: number } | null>(null);

  const trackId = currentTrack?.trackId || currentTrack?.id;
  const isSaved = useFavoritesStore((s) => s.isFavorite(trackId));
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);

  const queueItems = useQueueStore((s) => s.items);
  const currentIndex = useQueueStore((s) => s.currentIndex);
  const smartQueueEnabled = useQueueStore((s) =>
    isRoomPlayback ? s.roomSmartQueueEnabled : s.smartQueueEnabled,
  );
  const isSmartLoading = useQueueStore((s) => s.isSmartLoading);
  const upcomingEntries = isRoomPlayback
    ? queueItems
        .filter((q) => Boolean(q.queueItemId))
        .map((item, idx) => ({ item, storeIdx: idx }))
    : queueItems
        .map((item, idx) => ({ item, storeIdx: idx }))
        .filter(({ storeIdx }) => storeIdx > currentIndex);

  useEffect(() => {
    setDetectedLyricsFormat(null);
    setPreviewLines([]);
    if (!currentTrack?.title) return;
    let cancelled = false;
    lyricsApi
      .getLyrics(trackId || currentTrack.title, {
        trackId,
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        durationSec: currentTrack.durationSec,
        provider: currentTrack.provider,
        externalId: currentTrack.externalId,
      })
      .then((res) => {
        if (cancelled || !res) return;
        const resolved = resolveNormalizedLyrics(res);
        setDetectedLyricsFormat(resolved.format);
        if (resolved.segments.length > 0) {
          setPreviewLines(resolved.segments);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    trackId,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.durationSec,
    currentTrack?.provider,
    currentTrack?.externalId,
  ]);

  useEffect(() => {
    if (activeSheet === 'queue' && !isRoomPlayback && smartQueueEnabled) {
      void playbackService.refreshPersonalSmartQueue();
    }
  }, [activeSheet, isRoomPlayback, smartQueueEnabled]);

  useEffect(() => {
    if (isFullPlayerOpen) {
      overlayHistory.pushOverlay('fullplayer');
    }
  }, [isFullPlayerOpen]);

  useEffect(() => {
    return overlayHistory.subscribe((_top, stack) => {
      if (isFullPlayerOpen && !stack.includes('fullplayer')) {
        setFullPlayerOpen(false);
      }
      if (activeSheet === 'eq' && !stack.includes('equalizer')) {
        setActiveSheet('none');
      } else if (activeSheet === 'lyrics_fullscreen' && !stack.includes('lyrics')) {
        setActiveSheet('none');
      } else if (activeSheet === 'queue' && !stack.includes('queue')) {
        setActiveSheet('none');
      }
    });
  }, [isFullPlayerOpen, activeSheet, setFullPlayerOpen]);

  useEffect(() => {
    if (activeSheet !== 'lyrics_fullscreen') return;
    previousFocusRef.current =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    fullscreenLyricsDialogRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        overlayHistory.closeOverlay('lyrics');
        setActiveSheet('none');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus();
      }
    };
  }, [activeSheet]);

  if (!isFullPlayerOpen) return null;

  const openSheet = (sheet: 'queue' | 'eq' | 'lyrics_fullscreen') => {
    const overlayKey =
      sheet === 'eq' ? 'equalizer' : sheet === 'lyrics_fullscreen' ? 'lyrics' : 'queue';
    overlayHistory.pushOverlay(overlayKey);
    setActiveSheet(sheet);
  };

  const closeSheet = () => {
    if (activeSheet === 'eq') overlayHistory.closeOverlay('equalizer');
    else if (activeSheet === 'lyrics_fullscreen') overlayHistory.closeOverlay('lyrics');
    else if (activeSheet === 'queue') overlayHistory.closeOverlay('queue');
    setActiveSheet('none');
  };

  const handleClose = () => {
    closeSheet();
    overlayHistory.closeOverlay('fullplayer');
    setFullPlayerOpen(false);
  };

  const hasTrack = Boolean(currentTrack?.title);
  const normalizedCurrent = hasTrack
    ? normalizeTrackMetadata(currentTrack!.title, currentTrack!.artist)
    : null;
  const title = normalizedCurrent
    ? normalizedCurrent.title
    : isRoomPlayback
      ? 'No track playing'
      : 'Select a track';
  const artist = normalizedCurrent
    ? normalizedCurrent.artist
    : isRoomPlayback
      ? currentRoom?.title || 'Pick a track to start Twin'
      : 'Afterhours';
  const artworkUrl = currentTrack?.artworkUrl;
  const contextSubtitle = isRoomPlayback
    ? currentRoom?.title || 'Private Twin'
    : 'Personal Listening';

  const handleShareCurrent = async () => {
    if (!trackId) return;
    const res = await shareTrackViaTelegram({
      trackId,
      title,
      artist,
    });
    if (res.method === 'clipboard') {
      addToast({ type: 'success', message: 'Telegram track link copied.' });
    } else if (res.method === 'unavailable') {
      addToast({ type: 'info', message: 'Telegram share link unavailable.' });
    }
  };

  return (
    <div
      data-testid="full-player-overlay"
      className="fixed inset-0 z-modal flex flex-col overflow-y-auto overflow-x-hidden transition-colors duration-300"
      style={{
        background:
          theme === 'editorial-paper'
            ? 'var(--bg-canvas)'
            : `radial-gradient(circle at 50% 18%, color-mix(in srgb, ${activeAuraColor} 22%, #141211) 0%, #141211 72%)`,
        color: 'var(--text-primary)',
        paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
        paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))',
      }}
    >
      {/* 4.1 Full-Screen Liquid Gradient Beat Aura */}
      <BeatAuraBackground
        enabled={auraEnabled}
        preset={auraPreset}
        artworkUrl={artworkUrl}
        isPlaying={isPlaying}
        onActiveColorChange={setActiveAuraColor}
      />

      <div className="relative z-10 max-w-lg w-full mx-auto flex flex-col gap-3 px-5 pt-2 pb-10 min-w-0">
        {/* 4.2 Three-Column Top Header */}
        <header className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Collapse player"
            title="Collapse Player"
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <ChevronDown className="w-5 h-5" />
          </button>

          <div className="flex flex-col items-center min-w-0 text-center">
            <span
              className="text-[10px] font-mono uppercase tracking-[0.18em]"
              style={{ color: isRoomPlayback ? 'var(--jam-indicator)' : 'var(--text-muted)' }}
            >
              NOW DRIFTING
            </span>
            <span
              className="text-xs font-semibold font-editorial-display truncate max-w-[190px]"
              style={{ color: 'var(--text-primary)' }}
            >
              {contextSubtitle}
            </span>
          </div>

          <button
            type="button"
            data-testid="fullplayer-menu-btn"
            onClick={() => hasTrack && setActiveSheet('track_menu')}
            disabled={!hasTrack}
            aria-label="Track options"
            title="Track options"
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </header>

        {/* 4.3 Framed Square Artwork */}
        <div className="w-full flex justify-center pt-1">
          <div
            className="relative w-60 h-60 sm:w-72 sm:h-72 aspect-square shrink-0 rounded-[24px] p-2 flex items-center justify-center overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-strong)',
              boxShadow: 'var(--card-shadow)',
            }}
          >
            <div className="w-full h-full rounded-[16px] overflow-hidden flex items-center justify-center relative" style={{ backgroundColor: 'var(--bg-elevated)' }}>
              {artworkUrl ? (
                <img
                  src={artworkUrl}
                  alt={title}
                  className={getArtworkImageClass(artworkUrl)}
                />
              ) : (
                <div className="flex flex-col items-center justify-center gap-2" style={{ color: 'var(--text-muted)' }}>
                  <Music className="w-14 h-14 opacity-70" />
                  <span className="text-[10px] uppercase tracking-wider font-mono">
                    Afterhours
                  </span>
                </div>
              )}

              {isAutoplayBlocked && playbackState !== 'error' && (
                <div
                  data-testid="autoplay-unlock-banner"
                  className="absolute inset-0 backdrop-blur-sm flex flex-col items-center justify-center gap-2 p-4 text-center"
                  style={{ backgroundColor: 'var(--bg-overlay)' }}
                >
                  <span className="text-[11px] font-medium text-white/90">
                    Browser muted autoplay for sync
                  </span>
                  <button
                    type="button"
                    data-testid="autoplay-unlock-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      void resumeBlockedAudio();
                    }}
                    className="px-4 py-2 rounded-full text-xs font-bold flex items-center gap-1.5 theme-btn-primary"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Tap to Resume Audio
                  </button>
                </div>
              )}

              {playbackState === 'error' && (
                <div
                  className="absolute inset-0 backdrop-blur-sm flex flex-col items-center justify-center gap-2 p-4 text-center"
                  style={{ backgroundColor: 'var(--bg-overlay)' }}
                >
                  <span
                    className="text-xs font-bold tracking-wider px-3 py-1 rounded-full"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      color: 'var(--danger)',
                      border: '1px solid var(--danger)',
                    }}
                  >
                    Playback Interrupted
                  </span>
                  {playbackError && (
                    <p
                      data-testid="fullplayer-error-message"
                      className="text-xs font-medium max-w-[240px] leading-snug text-white/90"
                    >
                      {playbackError}
                    </p>
                  )}
                  <div className="flex items-center gap-2 mt-1">
                    {playbackErrorRetryable && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void playbackService.retryJamPlayback();
                        }}
                        className="px-4 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 theme-btn-primary"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Tap to Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        usePlayerStore.getState().setPlaybackError(null);
                        usePlayerStore.getState().setPlaybackState('idle');
                      }}
                      className="px-3 py-1.5 rounded-full text-xs font-semibold border border-white/30 text-white/90 hover:bg-white/10"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 4.4 Live Single-Line Lyrics Preview (Enhanced LRC word-by-word + smooth line transition) */}
        <FullPlayerLyricTeaser
          previewLines={previewLines}
          detectedLyricsFormat={detectedLyricsFormat}
          onPress={() =>
            lyricNotesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
        />

        {/* 4.5 Track Title & Quick Save State */}
        <div className="flex items-center justify-between gap-3 px-1 min-w-0">
          <div className="min-w-0 flex-1">
            <h2
              className="text-xl sm:text-2xl font-bold italic font-editorial-display tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {title}
            </h2>
            <p className="text-sm truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              {artist}
            </p>
          </div>

          <button
            type="button"
            data-testid="fullplayer-quick-save-btn"
            disabled={!trackId}
            onClick={() => {
              if (!trackId) return;
              const saved = toggleFavorite(trackId);
              addToast({
                type: 'success',
                message: saved ? `Saved "${title}"` : `Removed "${title}" from Favorites`,
              });
            }}
            aria-label={isSaved ? 'Remove from favorites' : 'Save track'}
            className="w-9 h-9 rounded-full flex items-center justify-center transition-all shrink-0 disabled:opacity-40"
            style={
              isSaved
                ? {
                    backgroundColor: 'var(--jam-indicator)',
                    color: '#FFFFFF',
                    border: '1.25px solid var(--jam-indicator)',
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1.25px solid var(--border-strong)',
                  }
            }
          >
            {isSaved ? <Check className="w-4 h-4 stroke-[2.5px]" /> : <Plus className="w-4 h-4" />}
          </button>
        </div>

        {/* 4.6 Fine-Liner Scrubber */}
        <ProgressBar />

        {/* 4.7 Exact Five-Slot Transport Row */}
        <div className="flex items-center justify-center pt-0.5">
          <PlayerControls />
        </div>

        {/* 4.8 Sleek Utility Row: Aura | Twin | Share | Queue */}
        <div className="flex items-center justify-between gap-2 w-full max-w-[320px] mx-auto pt-0">
          {(() => {
            const isLightHighLum =
              theme === 'editorial-paper' &&
              auraEnabled &&
              (auraPreset === 'white' || getRelativeLuminance(activeAuraColor) > 0.72);
            const iconColor = !auraEnabled
              ? 'var(--text-muted)'
              : isLightHighLum
                ? '#1D1C1A'
                : activeAuraColor;
            return (
              <button
                type="button"
                data-testid="fullplayer-aura-btn"
                onClick={() => setActiveSheet('aura')}
                aria-label="Ambient Beat Aura settings"
                title="Ambient Beat Aura"
                className="w-10 h-10 rounded-full flex items-center justify-center relative transition-all hover:bg-[var(--bg-active)]"
                style={{
                  color: iconColor,
                  backgroundColor: !auraEnabled
                    ? 'transparent'
                    : isLightHighLum
                      ? 'rgba(29, 28, 26, 0.04)'
                      : theme === 'editorial-paper'
                        ? 'rgba(29, 28, 26, 0.04)'
                        : 'rgba(255, 255, 255, 0.06)',
                  border: isLightHighLum ? '1px solid rgba(29, 28, 26, 0.22)' : '1px solid transparent',
                }}
              >
                <Sparkles className="w-[18px] h-[18px]" />
                {auraEnabled && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1.5 w-1.5 h-1.5 rounded-full"
                    style={
                      isLightHighLum
                        ? {
                            backgroundColor: '#FFFFFF',
                            boxShadow: '0 0 0 1px rgba(29, 28, 26, 0.45)',
                          }
                        : { backgroundColor: activeAuraColor }
                    }
                  />
                )}
              </button>
            );
          })()}

          <button
            type="button"
            data-testid="fullplayer-twin-btn"
            onClick={() => setActiveSheet('twin')}
            aria-label={isRoomPlayback ? 'Manage active Twin session' : 'Start or join Twin'}
            title={isRoomPlayback ? 'Active Twin session' : 'Listen together in Twin'}
            className="h-9 px-3.5 rounded-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-all hover:bg-[var(--bg-active)] active:scale-95"
            style={
              isRoomPlayback
                ? {
                    backgroundColor: 'var(--jam-soft)',
                    color: 'var(--jam-indicator)',
                    border: '1.25px solid var(--jam-indicator)',
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: 'var(--border-width) solid var(--border-default)',
                  }
            }
          >
            {isRoomPlayback && (
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full status-dot-pulse"
                style={{ backgroundColor: 'var(--jam-indicator)' }}
              />
            )}
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span>Twin</span>
          </button>

          <button
            type="button"
            data-testid="fullplayer-share-btn"
            onClick={() => void handleShareCurrent()}
            disabled={!trackId}
            aria-label="Share track"
            title="Share track"
            className="w-10 h-10 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--bg-active)] disabled:opacity-35"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Share2 className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            data-testid="fullplayer-queue-btn"
            onClick={() => openSheet('queue')}
            aria-label="Open playback queue"
            title="Up Next Queue"
            className="w-10 h-10 rounded-full flex items-center justify-center relative transition-colors hover:bg-[var(--bg-active)]"
            style={{ color: 'var(--text-primary)' }}
          >
            <ListMusic className="w-[18px] h-[18px]" />
            {upcomingEntries.length > 0 && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full text-[9px] font-mono font-bold leading-[14px] text-center"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                }}
              >
                {upcomingEntries.length > 99 ? '99' : upcomingEntries.length}
              </span>
            )}
          </button>
        </div>

        {/* 5. Signature Editorial Cards Below the Player */}
        <EditorialPlayerCards
          lyricNotesRef={lyricNotesRef}
          currentTrack={currentTrack}
          normalizedTitle={title}
          normalizedArtist={artist}
          detectedLyricsFormat={detectedLyricsFormat}
          onLyricsFormatDetected={setDetectedLyricsFormat}
          onOpenFullscreenLyrics={() => openSheet('lyrics_fullscreen')}
          onOpenEqDrawer={() => openSheet('eq')}
          isRoomPlayback={isRoomPlayback}
          isFullscreenLyricsOpen={activeSheet === 'lyrics_fullscreen'}
        />
      </div>

      {/* Aura Settings Bottom Sheet — Visual Circular Swatches + Tactile Toggle */}
      {activeSheet === 'aura' && (
        <div
          className="fixed inset-0 z-sheet flex items-end sm:items-center justify-center p-0 sm:p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setActiveSheet('none')}
        >
          <div
            data-testid="aura-settings-sheet"
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm rounded-t-[24px] sm:rounded-[24px] p-5 space-y-5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-strong)',
              boxShadow: 'var(--modal-shadow)',
            }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold font-editorial-display">Ambient Beat Aura</h3>
              <button
                type="button"
                role="switch"
                aria-checked={auraEnabled}
                aria-label="Toggle Ambient Beat Aura"
                data-testid="aura-toggle-switch"
                onClick={() => setAuraEnabled(!auraEnabled)}
                className="relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none"
                style={{
                  backgroundColor: auraEnabled ? 'var(--accent)' : 'var(--bg-active)',
                }}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition duration-200 ease-in-out"
                  style={{
                    transform: auraEnabled ? 'translateX(20px)' : 'translateX(0px)',
                  }}
                />
              </button>
            </div>

            <div className="grid grid-cols-6 gap-2.5 justify-items-center py-1">
              {(
                [
                  {
                    id: 'auto',
                    label: 'Auto (Album Art)',
                    bg: 'conic-gradient(from 45deg, #EC4899, #9333EA, #38BDF8, #52B788, #F59E0B, #EC4899)',
                    glow: 'rgba(147, 51, 234, 0.4)',
                    darkIcon: false,
                  },
                  {
                    id: 'purple',
                    label: 'Purple',
                    bg: 'linear-gradient(135deg, #9333EA 0%, #C084FC 100%)',
                    glow: 'rgba(147, 51, 234, 0.48)',
                    darkIcon: false,
                  },
                  {
                    id: 'green',
                    label: 'Green',
                    bg: 'linear-gradient(135deg, #16A34A 0%, #52B788 100%)',
                    glow: 'rgba(22, 163, 74, 0.45)',
                    darkIcon: false,
                  },
                  {
                    id: 'sky',
                    label: 'Sky',
                    bg: 'linear-gradient(135deg, #0284C7 0%, #38BDF8 100%)',
                    glow: 'rgba(56, 189, 248, 0.45)',
                    darkIcon: false,
                  },
                  {
                    id: 'orange',
                    label: 'Orange / Terracotta',
                    bg: 'linear-gradient(135deg, #C86D51 0%, #F59E0B 100%)',
                    glow: 'rgba(245, 158, 11, 0.45)',
                    darkIcon: false,
                  },
                  {
                    id: 'white',
                    label: 'White / Pearl',
                    bg: 'linear-gradient(135deg, #E5E0D5 0%, #FFFFFF 100%)',
                    glow: 'rgba(255, 255, 255, 0.35)',
                    darkIcon: true,
                  },
                ] as const
              ).map((opt) => {
                const isSelected = auraPreset === opt.id && auraEnabled;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`aura-swatch-${opt.id}`}
                    aria-label={opt.label}
                    title={opt.label}
                    onClick={() => {
                      setAuraEnabled(true);
                      setAuraPreset(opt.id);
                    }}
                    className="w-11 h-11 rounded-full flex items-center justify-center transition-transform active:scale-95"
                    style={{
                      background: opt.bg,
                      boxShadow: isSelected
                        ? `0 0 0 2.5px var(--bg-surface), 0 0 0 4.5px var(--text-primary), 0 4px 14px ${opt.glow}`
                        : `0 2px 10px ${opt.glow}`,
                      opacity: auraEnabled ? 1 : 0.55,
                    }}
                  >
                    {opt.id === 'auto' ? (
                      <Sparkles className="w-4 h-4 text-white drop-shadow" />
                    ) : isSelected ? (
                      <Check
                        className={`w-4 h-4 stroke-[2.75px] ${
                          opt.darkIcon ? 'text-[#1D1C1A]' : 'text-white drop-shadow'
                        }`}
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Queue Slide-Up Bottom Sheet (Preserves M6.10 Manual + Smart Queue) */}
      {activeSheet === 'queue' && (
        <div
          className="fixed inset-0 z-sheet flex items-end sm:items-center justify-center p-0 sm:p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={closeSheet}
        >
          <div
            data-testid="queue-bottom-sheet"
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] p-4 sm:p-5 flex flex-col gap-3 max-h-[75vh] overflow-y-auto"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-strong)',
              boxShadow: 'var(--modal-shadow)',
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b flex-wrap" style={{ borderColor: 'var(--border-default)' }}>
              <div className="flex items-center gap-2 min-w-0">
                <ListMusic className="w-4 h-4 shrink-0" style={{ color: 'var(--jam-indicator)' }} />
                <h3 className="text-sm font-bold font-editorial-display truncate">
                  {isRoomPlayback ? 'Up Next · Shared Queue' : 'Up Next'}
                </h3>
                <span data-testid="shared-queue-count" className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                  ({upcomingEntries.length})
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-testid="smart-queue-toggle"
                  onClick={() => void playbackService.toggleSmartQueue(!smartQueueEnabled)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold"
                  style={
                    smartQueueEnabled
                      ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)' }
                      : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border-default)' }
                  }
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Smart {smartQueueEnabled ? 'On' : 'Off'}</span>
                </button>
                {smartQueueEnabled && (
                  <button
                    type="button"
                    data-testid="smart-queue-refresh"
                    onClick={() => void playbackService.refreshSmartQueue()}
                    className="p-1.5 rounded-lg hover:bg-[var(--bg-active)]"
                    title="Refresh Smart Queue"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSmartLoading ? 'animate-spin' : ''}`} />
                  </button>
                )}
                {upcomingEntries.length > 0 && (
                  <button
                    type="button"
                    data-testid="clear-upcoming-btn"
                    onClick={() => void playbackService.clearUpcomingQueue()}
                    className="p-1.5 rounded-lg hover:bg-[var(--danger-soft)]"
                    title="Clear upcoming"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Close queue"
                  className="p-1.5 rounded-full hover:bg-[var(--bg-active)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {upcomingEntries.length === 0 ? (
              <div data-testid="empty-shared-queue" className="py-6 text-center space-y-2">
                <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
                  No upcoming tracks queued
                </p>
                <button
                  type="button"
                  onClick={() => {
                    closeSheet();
                    handleClose();
                    navigate('/search');
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Tracks</span>
                </button>
              </div>
            ) : (
              <div data-testid="shared-queue-list" className="flex flex-col gap-1.5">
                {upcomingEntries.map(({ item, storeIdx }, upIdx) => {
                  const itemNorm = normalizeTrackMetadata(item.title, item.artist);
                  const isSmartItem = item.origin === 'smart';
                  const canReorder = isRoomPlayback ? Boolean(item.queueItemId) : upcomingEntries.length > 1;
                  return (
                    <div
                      key={item.queueItemId || `${item.id}-${storeIdx}`}
                      data-testid="queue-item-row"
                      data-queue-row-index={upIdx}
                      onClick={() => {
                        if (dragIndex !== null || pointerDragRef.current) return;
                        if (isRoomPlayback) {
                          void playbackService.playRoomQueueItem(item);
                        } else {
                          useQueueStore.getState().setCurrentIndex(storeIdx);
                          void playbackService.playTrack(item);
                        }
                      }}
                      className="flex items-center gap-2 p-2 rounded-xl hover:bg-[var(--bg-elevated)] cursor-pointer"
                    >
                      {canReorder && (
                        <button
                          type="button"
                          data-testid="queue-drag-handle"
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            pointerDragRef.current = { fromIdx: upIdx, overIdx: upIdx };
                            setDragIndex(upIdx);
                            setDragOverIndex(upIdx);
                          }}
                          onPointerMove={(e) => {
                            if (!pointerDragRef.current) return;
                            const el = document.elementFromPoint(e.clientX, e.clientY);
                            const rowEl = el?.closest('[data-queue-row-index]') as HTMLElement | null;
                            if (rowEl) {
                              const targetIdx = Number(rowEl.dataset.queueRowIndex);
                              if (Number.isFinite(targetIdx)) {
                                pointerDragRef.current.overIdx = targetIdx;
                                setDragOverIndex(targetIdx);
                              }
                            }
                          }}
                          onPointerUp={() => {
                            const ds = pointerDragRef.current;
                            pointerDragRef.current = null;
                            setDragIndex(null);
                            setDragOverIndex(null);
                            if (ds && ds.fromIdx !== ds.overIdx) {
                              const targetItem = upcomingEntries[ds.fromIdx]?.item;
                              if (targetItem) {
                                void playbackService.reorderQueueItem(targetItem, ds.fromIdx, ds.overIdx);
                              }
                            }
                          }}
                          className="p-1 touch-none cursor-grab"
                          style={{ color: dragOverIndex === upIdx ? 'var(--accent)' : 'var(--text-muted)' }}
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="text-sm font-medium truncate">{itemNorm.title}</p>
                          <span
                            data-testid={isSmartItem ? 'queue-badge-smart' : 'queue-badge-manual'}
                            className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase shrink-0"
                            style={
                              isSmartItem
                                ? { backgroundColor: 'var(--bg-active)', color: 'var(--jam-indicator)' }
                                : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }
                            }
                          >
                            {isSmartItem ? 'Smart' : 'Queued'}
                          </span>
                        </div>
                        <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                          {itemNorm.artist}
                          {isSmartItem && item.smartReason ? ` · ${item.smartReason}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {upIdx > 0 && (
                          <button
                            type="button"
                            data-testid="queue-move-top"
                            onClick={(e) => {
                              e.stopPropagation();
                              void playbackService.moveQueueItemToTop(item);
                            }}
                            className="p-1.5 rounded-lg hover:bg-[var(--bg-active)]"
                            title="Play next"
                          >
                            <ArrowUpToLine className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canReorder && upIdx > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void playbackService.reorderQueueItem(item, upIdx, upIdx - 1);
                            }}
                            className="p-1.5 rounded-lg hover:bg-[var(--bg-active)]"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canReorder && upIdx < upcomingEntries.length - 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void playbackService.reorderQueueItem(item, upIdx, upIdx + 1);
                            }}
                            className="p-1.5 rounded-lg hover:bg-[var(--bg-active)]"
                          >
                            <ChevronDownIcon className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void playbackService.removeQueueItem(item);
                          }}
                          className="p-1.5 rounded-lg hover:bg-[var(--danger-soft)]"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Equalizer Drawer (Portal z-[80]) */}
      <EqDrawerModal isOpen={activeSheet === 'eq'} onClose={closeSheet} />

      {/* Fullscreen Lyrics Modal (Editorial reader + integrated compact playback dock) */}
      {activeSheet === 'lyrics_fullscreen' && (
        <div
          ref={fullscreenLyricsDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Fullscreen Lyrics"
          data-testid="lyrics-fullscreen-modal"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              closeSheet();
            }
          }}
          className="fixed inset-0 z-[70] flex flex-col px-3.5 sm:px-6 overflow-hidden outline-none min-w-0"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))',
          }}
        >
          {/* Editorial Reader Header */}
          <div
            className="max-w-2xl w-full mx-auto flex items-center justify-between gap-3 pb-3 border-b shrink-0 min-w-0"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div
                className="w-10 h-10 rounded-xl overflow-hidden shrink-0 border flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                }}
              >
                {artworkUrl ? (
                  <img
                    src={artworkUrl}
                    alt={title}
                    className={getArtworkImageClass(artworkUrl)}
                  />
                ) : (
                  <Music className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p
                  data-testid="fullscreen-lyrics-title"
                  className="font-sans font-semibold text-sm sm:text-base truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {title}
                </p>
                <p
                  data-testid="fullscreen-lyrics-artist"
                  className="text-xs truncate"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {artist}
                </p>
              </div>
            </div>

            <button
              type="button"
              data-testid="fullscreen-lyrics-close-btn"
              onClick={closeSheet}
              aria-label="Close fullscreen lyrics"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] border shrink-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Single-Container Scrollable Lyrics Canvas */}
          <div className="max-w-2xl w-full mx-auto flex-1 min-h-0 py-2.5 sm:py-3.5 flex flex-col min-w-0">
            <LyricsViewer
              trackId={trackId}
              trackTitle={currentTrack?.title}
              artist={currentTrack?.artist}
              album={currentTrack?.album}
              durationSec={currentTrack?.durationSec}
              provider={currentTrack?.provider}
              externalId={currentTrack?.externalId}
              onLyricsFormatDetected={setDetectedLyricsFormat}
              heightClassName="flex-1 min-h-0"
            />
          </div>

          {/* Integrated Compact Playback Dock (Reuses canonical ProgressBar & playbackService) */}
          <div
            data-testid="fullscreen-lyrics-playback-dock"
            className="max-w-2xl w-full mx-auto shrink-0 rounded-2xl border px-3.5 sm:px-5 pt-2 pb-2.5 space-y-1.5 min-w-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--card-shadow)',
            }}
          >
            <ProgressBar />
            <div className="flex items-center justify-center gap-4 pt-0.5">
              <button
                type="button"
                data-testid="fullscreen-lyrics-prev-btn"
                onClick={() => playbackService.playPrevious()}
                aria-label="Previous track"
                title="Previous track"
                className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors shrink-0"
                style={{ color: 'var(--text-primary)' }}
              >
                <SkipBack className="w-5 h-5 fill-current" />
              </button>

              <button
                type="button"
                data-testid="fullscreen-lyrics-play-pause-btn"
                onClick={() => {
                  if (playbackState === 'error') {
                    void playbackService.retryJamPlayback();
                    return;
                  }
                  togglePlayPause();
                }}
                aria-label={
                  playbackState === 'error'
                    ? 'Retry Playback'
                    : isPlaying || isBuffering
                      ? 'Pause'
                      : 'Play'
                }
                title={
                  playbackState === 'error'
                    ? 'Retry Playback'
                    : isPlaying || isBuffering
                      ? 'Pause'
                      : 'Play'
                }
                className="w-12 h-12 rounded-full flex items-center justify-center transition-transform active:scale-95 shrink-0"
                style={
                  playbackState === 'error'
                    ? {
                        backgroundColor: 'var(--danger-soft)',
                        color: 'var(--danger)',
                        border: '1.25px solid var(--danger)',
                      }
                    : {
                        backgroundColor: 'var(--button-primary-bg)',
                        color: 'var(--button-primary-text)',
                        border: '1.25px solid var(--border-strong)',
                        boxShadow: 'var(--pill-shadow)',
                      }
                }
              >
                {playbackState === 'error' ? (
                  <RefreshCw className="w-5 h-5" />
                ) : isPlaying || isBuffering ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                data-testid="fullscreen-lyrics-next-btn"
                onClick={() => playbackService.playNext()}
                aria-label="Next track"
                title="Next track"
                className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors shrink-0"
                style={{ color: 'var(--text-primary)' }}
              >
                <SkipForward className="w-5 h-5 fill-current" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top-Right Track Action Sheet */}
      {activeSheet === 'track_menu' && currentTrack && (
        <TrackActionSheet
          track={
            {
              id: trackId || '',
              title: currentTrack.title,
              artistName: currentTrack.artist,
              albumTitle: currentTrack.album,
              artworkUrl: currentTrack.artworkUrl,
              durationSec: currentTrack.durationSec,
              provider: currentTrack.provider,
              externalId: currentTrack.externalId,
              isPlayable: true,
            } as PlayableTrack
          }
          onClose={() => setActiveSheet('none')}
        />
      )}

      {/* Interactive Twin Create / Join / Active Share Modal */}
      <TwinModal
        isOpen={activeSheet === 'twin'}
        onClose={() => setActiveSheet('none')}
      />
    </div>
  );
};

export default FullPlayer;
