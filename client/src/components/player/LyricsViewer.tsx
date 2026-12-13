/**
 * LyricsViewer Component
 * Enhanced LRC (Word-by-Word), Standard LRC (Line-by-Line), and Plain Lyrics.
 *
 * Consumes authoritative AudioEngine playhead telemetry for both Solo and Private Jam playback.
 * Memoizes individual lyric rows to prevent unnecessary full-tree re-renders on playback updates,
 * keeps collapsed mode strictly non-scrollable, and cleans up rAF/DOM listeners on unmount.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ArrowDownCircle,
  Loader2,
  Music2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { lyricsApi } from '../../api/lyrics.api';
import { playbackDiagnostics } from '../../audio/playback-diagnostics';
import { playbackService } from '../../services/playback.service';
import { usePlayerStore } from '../../stores/player.store';
import { LyricsDto, LyricsFormat, LyricsLineSegmentDto } from '../../types/api.types';
import {
  findActiveLineIndex,
  findActiveWordIndex,
  ResolvedLyrics,
  resolveNormalizedLyrics,
} from '../../utils/lyrics-sync';
import { LyricsAvailabilityBadge } from '../common/LyricsAvailabilityBadge';

export interface LyricsViewerProps {
  trackId?: string;
  trackTitle?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  provider?: string;
  externalId?: string;
  currentPlayheadSec?: number;
  onLyricsFormatDetected?: (format: LyricsFormat | null) => void;
  /** Controlled preview mode (e.g. Admin preview) — renders without HTTP requests or interfering with playback */
  previewDto?: LyricsDto | null;
  previewPlaying?: boolean;
  disableSeek?: boolean;
  onLineSelect?: (timeSec: number) => void;
  heightClassName?: string;
  collapsed?: boolean;
  suspended?: boolean;
  /** Optional render counter callback used in automated performance verification tests */
  onLineRender?: (lineIndex: number) => void;
}

interface LyricsSyncedLineRowProps {
  segment: LyricsLineSegmentDto;
  lineIndex: number;
  isActiveLine: boolean;
  isPastLine: boolean;
  isEnhancedFormat: boolean;
  activeWordIdx: number;
  isInteractiveLine: boolean;
  collapsed: boolean;
  onSelectTime: (timeSec?: number) => void;
  setActiveElement: (el: HTMLElement | null) => void;
  onLineRender?: (lineIndex: number) => void;
}

const LyricsSyncedLineRow = React.memo<LyricsSyncedLineRowProps>(
  ({
    segment,
    lineIndex,
    isActiveLine,
    isPastLine,
    isEnhancedFormat,
    activeWordIdx,
    isInteractiveLine,
    collapsed,
    onSelectTime,
    setActiveElement,
    onLineRender,
  }) => {
    onLineRender?.(lineIndex);

    const hasWords =
      isEnhancedFormat && Array.isArray(segment.words) && segment.words.length > 0;
    const textSizeClass = collapsed
      ? 'text-base sm:text-lg leading-relaxed'
      : isActiveLine
        ? 'text-lg sm:text-2xl leading-relaxed'
        : 'text-base sm:text-xl leading-relaxed';

    const lineInner = hasWords ? (
      <p
        className={`font-editorial-display ${textSizeClass} font-semibold tracking-tight break-words`}
      >
        {segment.words!.map((word, wordIndex) => {
          const isWordActive = isActiveLine && wordIndex === activeWordIdx;
          const isWordSpoken =
            isPastLine ||
            (isActiveLine && activeWordIdx >= 0 && wordIndex < activeWordIdx);

          const wordColor = isWordActive
            ? 'var(--accent)'
            : isWordSpoken
              ? 'var(--text-primary)'
              : isActiveLine
                ? 'var(--text-secondary)'
                : 'var(--text-muted)';

          return (
            <React.Fragment key={`${lineIndex}-w-${wordIndex}`}>
              {word.leadingSpace && wordIndex > 0 ? ' ' : ''}
              <span
                data-testid={isWordActive ? `lyrics-active-word-${wordIndex}` : undefined}
                data-word-active={isWordActive ? 'true' : 'false'}
                className="inline rounded px-0.5 transition-colors duration-150"
                style={{
                  color: wordColor,
                  backgroundColor: isWordActive ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                {word.text}
              </span>
              {word.trailingSpace ? ' ' : ''}
            </React.Fragment>
          );
        })}
      </p>
    ) : (
      <p
        className={`font-editorial-display ${textSizeClass} font-semibold tracking-tight transition-colors duration-200 break-words`}
        style={{
          color: isActiveLine
            ? 'var(--accent)'
            : isPastLine
              ? 'var(--text-secondary)'
              : 'var(--text-muted)',
        }}
      >
        {segment.text}
      </p>
    );

    if (!isInteractiveLine) {
      return (
        <div
          ref={isActiveLine ? setActiveElement : undefined}
          data-testid={`lyrics-line-${lineIndex}`}
          data-active={isActiveLine ? 'true' : 'false'}
          className="w-full block text-center px-3 py-2 rounded-xl transition-colors duration-200 select-none min-w-0"
          style={{
            backgroundColor: isActiveLine ? 'var(--bg-active)' : 'transparent',
          }}
        >
          {lineInner}
        </div>
      );
    }

    return (
      <button
        ref={isActiveLine ? setActiveElement : undefined}
        type="button"
        data-testid={`lyrics-line-${lineIndex}`}
        data-active={isActiveLine ? 'true' : 'false'}
        onClick={() => onSelectTime(segment.timeSec)}
        className="w-full min-h-[44px] block text-center px-3 sm:px-4 py-2.5 rounded-xl transition-colors duration-200 cursor-pointer hover:bg-[var(--bg-elevated)] min-w-0"
        style={{
          backgroundColor: isActiveLine ? 'var(--bg-active)' : 'transparent',
        }}
      >
        {lineInner}
      </button>
    );
  },
);
LyricsSyncedLineRow.displayName = 'LyricsSyncedLineRow';

interface LyricsPlainLinesListProps {
  lines: string[];
  collapsed: boolean;
}

const LyricsPlainLinesList = React.memo<LyricsPlainLinesListProps>(
  ({ lines, collapsed }) => (
    <div className={collapsed ? 'space-y-2.5 py-1' : 'space-y-3.5 py-2'}>
      {lines.map((line, index) => (
        <p
          key={`plain-${index}`}
          data-testid={`lyrics-plain-line-${index}`}
          className={`font-editorial-serif ${
            collapsed ? 'text-sm sm:text-base' : 'text-base sm:text-lg'
          } leading-relaxed break-words`}
          style={{ color: 'var(--text-primary)' }}
        >
          {line}
        </p>
      ))}
    </div>
  ),
);
LyricsPlainLinesList.displayName = 'LyricsPlainLinesList';

export const LyricsViewer: React.FC<LyricsViewerProps> = ({
  trackId,
  trackTitle,
  artist,
  album,
  durationSec,
  provider,
  externalId,
  currentPlayheadSec,
  onLyricsFormatDetected,
  previewDto,
  previewPlaying,
  disableSeek = false,
  onLineSelect,
  heightClassName = 'h-64 sm:h-72',
  collapsed = false,
  suspended = false,
  onLineRender,
}) => {
  const storePlaybackState = usePlayerStore((s) => s.playbackState);
  const storePlayheadSec = usePlayerStore((s) =>
    currentPlayheadSec === undefined ? s.telemetry.currentPlayheadSec : 0,
  );
  const authoritativePlayheadSec =
    currentPlayheadSec !== undefined ? currentPlayheadSec : storePlayheadSec;
  const isPreviewMode = previewDto !== undefined;
  const effectiveIsPlaying = isPreviewMode
    ? Boolean(previewPlaying)
    : storePlaybackState === 'playing';
  const [resolved, setResolved] = useState<ResolvedLyrics | null>(() =>
    previewDto ? resolveNormalizedLyrics(previewDto) : null,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isUserScrolled, setIsUserScrolled] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [rafCursor, setRafCursor] = useState<{
    forPlayheadSec: number;
    lineIdx: number;
    wordIdx: number;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLElement | null>(null);
  const lookupSeqRef = useRef(0);
  const lastPreviewDtoRef = useRef<LyricsDto | null | undefined>(previewDto);
  const seekConfigRef = useRef({
    collapsed,
    disableSeek,
    isPreviewMode,
    onLineSelect,
  });
  seekConfigRef.current = {
    collapsed,
    disableSeek,
    isPreviewMode,
    onLineSelect,
  };

  const setActiveElement = useCallback((el: HTMLElement | null) => {
    activeLineRef.current = el;
  }, []);

  const syncAnchorRef = useRef<{
    baseSec: number;
    updatedAtMs: number;
    lastProgressMoveMs: number;
  }>({
    baseSec: authoritativePlayheadSec,
    updatedAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    lastProgressMoveMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
  });

  playbackDiagnostics.recordUiUpdate('LyricsViewer');

  // Track authoritative playhead anchor whenever telemetry updates or playback seeks
  useEffect(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prevBase = syncAnchorRef.current.baseSec;
    const moved = Math.abs(authoritativePlayheadSec - prevBase) > 0.005;
    const jumped = Math.abs(authoritativePlayheadSec - prevBase) > 0.45;
    syncAnchorRef.current = {
      baseSec: authoritativePlayheadSec,
      updatedAtMs: now,
      lastProgressMoveMs:
        moved || !effectiveIsPlaying ? now : syncAnchorRef.current.lastProgressMoveMs,
    };
    if (jumped) {
      setRafCursor((prev) => (prev === null ? prev : null));
    }
  }, [authoritativePlayheadSec, effectiveIsPlaying]);

  // Sparse intra-tick word interpolation exclusively for Enhanced LRC while actively playing
  useEffect(() => {
    const isEnhancedPlaying =
      resolved?.format === 'enhanced' && effectiveIsPlaying && !suspended;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!isEnhancedPlaying || prefersReducedMotion || !resolved) {
      setRafCursor((prev) => (prev === null ? prev : null));
      return;
    }

    let rafId = 0;
    let active = true;
    const tick = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        return;
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const anchor = syncAnchorRef.current;
      // Freeze lookahead when authoritative playhead has stalled (>350ms without movement)
      const msSinceMove = now - anchor.lastProgressMoveMs;
      const elapsedSec = msSinceMove > 350 ? 0 : Math.max(0, (now - anchor.updatedAtMs) / 1000);
      const clampedDelta = Math.min(elapsedSec, 0.25);
      const lrcClockSec = anchor.baseSec + clampedDelta;
      playbackDiagnostics.recordLrcTick(lrcClockSec, anchor.baseSec);

      const nextLine = findActiveLineIndex(resolved.segments, lrcClockSec);
      const nextWord =
        nextLine >= 0 && resolved.segments[nextLine]?.words
          ? findActiveWordIndex(resolved.segments[nextLine].words, lrcClockSec)
          : -1;

      setRafCursor((prev) => {
        if (
          prev &&
          prev.lineIdx === nextLine &&
          prev.wordIdx === nextWord &&
          Math.abs(prev.forPlayheadSec - anchor.baseSec) <= 0.35
        ) {
          return prev;
        }
        return {
          forPlayheadSec: anchor.baseSec,
          lineIdx: nextLine,
          wordIdx: nextWord,
        };
      });

      rafId = requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden && active && !rafId) {
        rafId = requestAnimationFrame(tick);
      }
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    if (typeof document === 'undefined' || !document.hidden) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [resolved, effectiveIsPlaying, suspended]);

  const lookupIdentity = useMemo(
    () =>
      JSON.stringify({
        trackId: trackId || '',
        trackTitle: trackTitle || '',
        artist: artist || '',
        album: album || '',
        durationSec: durationSec ? Math.round(durationSec) : 0,
        provider: provider || '',
        externalId: externalId || '',
      }),
    [trackId, trackTitle, artist, album, durationSec, provider, externalId],
  );

  useEffect(() => {
    if (isPreviewMode) {
      setErrorMessage(null);
      setIsLoading(false);
      setIsUserScrolled(false);
      if (!previewDto) {
        lastPreviewDtoRef.current = previewDto;
        setResolved(null);
        onLyricsFormatDetected?.(null);
        return;
      }
      if (lastPreviewDtoRef.current === previewDto && resolved) {
        onLyricsFormatDetected?.(
          resolved.format === 'unavailable' ? null : resolved.format,
        );
        return;
      }
      lastPreviewDtoRef.current = previewDto;
      const normalized = resolveNormalizedLyrics(previewDto);
      setResolved(normalized);
      onLyricsFormatDetected?.(
        normalized.format === 'unavailable' ? null : normalized.format,
      );
      return;
    }

    let cancelled = false;
    const seq = ++lookupSeqRef.current;

    setResolved(null);
    setErrorMessage(null);
    setIsUserScrolled(false);
    onLyricsFormatDetected?.(null);

    if (!trackId && !trackTitle) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    const hints = {
      trackId,
      title: trackTitle,
      artist,
      album,
      durationSec,
      provider,
      externalId,
      retry: retryNonce > 0,
    };

    const requestPromise = trackId
      ? lyricsApi.getLyrics(trackId, hints)
      : lyricsApi.lookupLyrics(hints);

    requestPromise
      .then((dto) => {
        if (cancelled || seq !== lookupSeqRef.current) return;
        const normalized = resolveNormalizedLyrics(dto);
        if (normalized.status === 'error') {
          setErrorMessage(dto.errorMessage || 'Unable to load lyrics right now.');
          setResolved(null);
          onLyricsFormatDetected?.(null);
          return;
        }
        setResolved(normalized);
        onLyricsFormatDetected?.(
          normalized.format === 'unavailable' ? null : normalized.format,
        );
      })
      .catch((err: unknown) => {
        if (cancelled || seq !== lookupSeqRef.current) return;
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load lyrics right now.';
        setErrorMessage(msg);
        setResolved(null);
        onLyricsFormatDetected?.(null);
      })
      .finally(() => {
        if (!cancelled && seq === lookupSeqRef.current) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [lookupIdentity, retryNonce, isPreviewMode, previewDto]);

  const isSynced =
    resolved?.format === 'enhanced' || resolved?.format === 'standard';

  const baseActiveCursor = useMemo(() => {
    if (!resolved || !isSynced) {
      return { lineIdx: -1, wordIdx: -1 };
    }
    const lineIdx = findActiveLineIndex(resolved.segments, authoritativePlayheadSec);
    const wordIdx =
      lineIdx >= 0 && resolved.segments[lineIdx]?.words
        ? findActiveWordIndex(resolved.segments[lineIdx].words, authoritativePlayheadSec)
        : -1;
    return { lineIdx, wordIdx };
  }, [resolved, isSynced, authoritativePlayheadSec]);

  const activeLineIdx = useMemo(() => {
    if (!resolved || !isSynced) return -1;
    if (
      resolved.format === 'enhanced' &&
      effectiveIsPlaying &&
      !suspended &&
      rafCursor !== null &&
      Math.abs(authoritativePlayheadSec - rafCursor.forPlayheadSec) <= 0.35 &&
      (rafCursor.lineIdx > baseActiveCursor.lineIdx ||
        (rafCursor.lineIdx === baseActiveCursor.lineIdx &&
          rafCursor.wordIdx >= baseActiveCursor.wordIdx))
    ) {
      return rafCursor.lineIdx;
    }
    return baseActiveCursor.lineIdx;
  }, [
    resolved,
    isSynced,
    effectiveIsPlaying,
    suspended,
    rafCursor,
    authoritativePlayheadSec,
    baseActiveCursor,
  ]);

  const activeWordIdxGlobal = useMemo(() => {
    if (!resolved || resolved.format !== 'enhanced' || activeLineIdx < 0) return -1;
    if (
      effectiveIsPlaying &&
      !suspended &&
      rafCursor !== null &&
      rafCursor.lineIdx === activeLineIdx &&
      Math.abs(authoritativePlayheadSec - rafCursor.forPlayheadSec) <= 0.35 &&
      (rafCursor.lineIdx > baseActiveCursor.lineIdx ||
        rafCursor.wordIdx >= baseActiveCursor.wordIdx)
    ) {
      return rafCursor.wordIdx;
    }
    if (activeLineIdx === baseActiveCursor.lineIdx) {
      return baseActiveCursor.wordIdx;
    }
    return findActiveWordIndex(resolved.segments[activeLineIdx]?.words, authoritativePlayheadSec);
  }, [
    resolved,
    activeLineIdx,
    effectiveIsPlaying,
    suspended,
    rafCursor,
    authoritativePlayheadSec,
    baseActiveCursor,
  ]);

  // Collapsed mode must remain completely non-scrollable with zero manual scroll state
  useEffect(() => {
    if (collapsed) {
      setIsUserScrolled(false);
      if (containerRef.current) {
        containerRef.current.scrollTop = 0;
      }
    }
  }, [collapsed]);

  // Auto-scroll active line cleanly inside scroll container unless user manually scrolled (disabled in collapsed mode)
  useEffect(() => {
    if (collapsed || !isSynced || isUserScrolled || activeLineIdx < 0) return;
    const container = containerRef.current;
    const lineEl = activeLineRef.current;
    if (!container || !lineEl) return;

    const targetTop =
      lineEl.offsetTop - container.clientHeight / 2 + lineEl.clientHeight / 2;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (typeof container.scrollTo === 'function') {
      container.scrollTo({
        top: Math.max(0, targetTop),
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      });
    } else {
      container.scrollTop = Math.max(0, targetTop);
    }
  }, [collapsed, activeLineIdx, isSynced, isUserScrolled]);

  const allSyncedEntries = useMemo(() => {
    if (!resolved || !isSynced) return [];
    return resolved.segments.map((segment, lineIndex) => ({ segment, lineIndex }));
  }, [resolved, isSynced]);

  const visibleSyncedEntries = useMemo(() => {
    if (!collapsed) return allSyncedEntries;
    const center = activeLineIdx >= 0 ? activeLineIdx : 0;
    const start = Math.max(0, center - 2);
    const end = Math.min(allSyncedEntries.length, start + 5);
    return allSyncedEntries.slice(start, end);
  }, [allSyncedEntries, collapsed, activeLineIdx]);

  const visiblePlainLines = useMemo(() => {
    if (!resolved) return [];
    return collapsed ? resolved.plainLines.slice(0, 5) : resolved.plainLines;
  }, [resolved, collapsed]);

  const handleFollowPlayback = useCallback(() => {
    setIsUserScrolled(false);
  }, []);

  const handleSeekLine = useCallback((timeSec?: number) => {
    const cfg = seekConfigRef.current;
    if (cfg.collapsed) return;
    if (typeof timeSec !== 'number' || !Number.isFinite(timeSec)) return;
    const targetSec = Math.max(0, timeSec);
    setIsUserScrolled(false);
    if (cfg.onLineSelect) {
      cfg.onLineSelect(targetSec);
      return;
    }
    if (cfg.disableSeek || cfg.isPreviewMode) return;
    void playbackService.seekTo(targetSec);
  }, []);

  const handleRetry = useCallback(() => {
    setRetryNonce((n) => n + 1);
  }, []);

  const isInteractiveLine = !collapsed && (!disableSeek || Boolean(onLineSelect));
  const isEnhancedFormat = resolved?.format === 'enhanced';

  if (isLoading) {
    return (
      <div
        data-testid="lyrics-loading-state"
        className={`w-full ${collapsed ? 'h-64 sm:h-72' : heightClassName} flex flex-col items-center justify-center gap-2.5 rounded-2xl border p-6`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-secondary)',
        }}
      >
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent)' }} />
        <p className="text-xs font-medium tracking-wide">Finding matching lyrics...</p>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div
        data-testid="lyrics-error-state"
        className={`w-full ${collapsed ? 'h-64 sm:h-72' : heightClassName} flex flex-col items-center justify-center gap-3 text-center rounded-2xl border p-6`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-secondary)',
        }}
      >
        <Music2 className="w-8 h-8 opacity-65" style={{ color: 'var(--accent)' }} />
        <div className="space-y-1 max-w-xs">
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Lyrics temporarily unavailable
          </p>
          <p className="text-xs opacity-80">{errorMessage}</p>
        </div>
        <button
          type="button"
          data-testid="lyrics-retry-btn"
          onClick={handleRetry}
          className="min-h-[44px] px-4 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-all active:scale-95 theme-btn-primary"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry Lyrics
        </button>
      </div>
    );
  }

  if (!resolved || resolved.format === 'unavailable') {
    const isInstrumental = Boolean(resolved?.instrumental);
    return (
      <div
        data-testid="lyrics-unavailable-state"
        className={`w-full ${collapsed ? 'h-64 sm:h-72' : heightClassName} flex flex-col items-center justify-center gap-3 text-center rounded-2xl border p-6`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-secondary)',
        }}
      >
        <AlignLeft className="w-8 h-8 opacity-55" style={{ color: 'var(--text-muted)' }} />
        <div className="space-y-1 max-w-xs">
          <p
            className="text-sm font-semibold font-editorial-display"
            style={{ color: 'var(--text-primary)' }}
          >
            {isInstrumental ? 'Instrumental Track' : 'No lyrics found for this track'}
          </p>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {isInstrumental
              ? 'This recording is marked instrumental with no vocal lyrics.'
              : trackTitle
                ? `We could not verify matching lyrics for "${trackTitle}".`
                : 'Play a track to load synchronized or plain lyrics.'}
          </p>
        </div>
        {trackTitle && !isInstrumental && (
          <button
            type="button"
            data-testid="lyrics-retry-btn"
            onClick={handleRetry}
            className="min-h-[44px] px-4 rounded-full text-xs font-medium flex items-center gap-1.5 border transition-colors"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
              borderColor: 'var(--border-default)',
            }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Check Again
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="lyrics-viewer"
      data-lyrics-format={resolved.format}
      data-lyrics-collapsed={collapsed ? 'true' : 'false'}
      className={`relative w-full ${collapsed ? 'h-auto' : heightClassName} rounded-2xl border flex flex-col overflow-hidden min-w-0`}
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--card-shadow)',
      }}
    >
      {/* Lyrics Format Header */}
      <div
        className="flex items-center justify-between gap-2 px-4 py-2 border-b shrink-0 min-w-0"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <LyricsAvailabilityBadge format={resolved.format} compact />
          {resolved.instrumental && (
            <span
              className="text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0"
              style={{
                backgroundColor: 'var(--bg-active)',
                color: 'var(--text-secondary)',
              }}
            >
              Instrumental
            </span>
          )}
        </div>
        <span
          className="text-[10px] tracking-wide truncate"
          style={{ color: 'var(--text-muted)' }}
        >
          {collapsed
            ? isSynced
              ? 'Synchronized'
              : 'Static lyrics'
            : isInteractiveLine && isSynced
              ? 'Tap any line to seek'
              : 'Static lyrics'}
        </span>
      </div>

      {/* Lyrics Canvas: strictly non-scrollable overflow-hidden in collapsed mode, vertically scrollable in maximized mode */}
      <div
        ref={containerRef}
        data-testid="lyrics-scroll-container"
        onWheel={() => {
          if (!collapsed && isSynced) setIsUserScrolled(true);
        }}
        onTouchMove={() => {
          if (!collapsed && isSynced) setIsUserScrolled(true);
        }}
        onKeyDown={(e) => {
          if (
            !collapsed &&
            isSynced &&
            ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)
          ) {
            setIsUserScrolled(true);
          }
        }}
        onScroll={(e) => {
          if (collapsed && e.currentTarget.scrollTop !== 0) {
            e.currentTarget.scrollTop = 0;
          }
        }}
        className={`relative flex-1 ${
          collapsed
            ? 'overflow-hidden touch-pan-y overscroll-none py-4 pointer-events-none select-none space-y-2'
            : 'min-h-0 overflow-y-auto overscroll-contain py-6 space-y-2.5'
        } px-3.5 sm:px-6 text-center min-w-0`}
        style={collapsed ? { overflow: 'hidden', overflowY: 'hidden', touchAction: 'pan-y' } : undefined}
      >
        {isSynced ? (
          visibleSyncedEntries.map(({ segment, lineIndex }) => {
            const isActiveLine = lineIndex === activeLineIdx;
            const isPastLine = activeLineIdx >= 0 && lineIndex < activeLineIdx;
            const hasWords =
              isEnhancedFormat && Array.isArray(segment.words) && segment.words.length > 0;
            const activeWordIdx = isActiveLine && hasWords ? activeWordIdxGlobal : -1;

            return (
              <LyricsSyncedLineRow
                key={`${segment.timeMs ?? lineIndex}-${lineIndex}`}
                segment={segment}
                lineIndex={lineIndex}
                isActiveLine={isActiveLine}
                isPastLine={isPastLine}
                isEnhancedFormat={Boolean(isEnhancedFormat)}
                activeWordIdx={activeWordIdx}
                isInteractiveLine={isInteractiveLine}
                collapsed={collapsed}
                onSelectTime={handleSeekLine}
                setActiveElement={setActiveElement}
                onLineRender={onLineRender}
              />
            );
          })
        ) : (
          <LyricsPlainLinesList lines={visiblePlainLines} collapsed={collapsed} />
        )}
      </div>

      {/* Manual Scroll Resume Button (maximized mode only) */}
      {!collapsed && isSynced && isUserScrolled && activeLineIdx >= 0 && (
        <button
          type="button"
          data-testid="lyrics-follow-btn"
          onClick={handleFollowPlayback}
          className="absolute bottom-3 right-3 z-10 min-h-[44px] px-4 rounded-full text-xs font-semibold flex items-center gap-1.5 shadow-md transition-transform active:scale-95 theme-btn-primary"
        >
          <ArrowDownCircle className="w-4 h-4" />
          Follow playback
        </button>
      )}
    </div>
  );
};
