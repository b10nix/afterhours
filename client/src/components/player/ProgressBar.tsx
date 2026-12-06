/**
 * ProgressBar Component
 * Interactive theme-aware Spotify-inspired 3-layer timeline:
 * A. Track background (full duration rail)
 * B. Buffered audio progress (actual MSE/HTMLMediaElement range ahead of playhead,
 *    or subtle indeterminate sweep before first audio fragment / during unmeasured stall)
 * C. Played / Scrubbing preview progress with mouse & touch drag, desktop hover tooltip,
 *    single seek dispatch on release, pointer capture/cancel, and keyboard accessibility.
 */

import React, { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../stores/player.store';
import { playbackService } from '../../services/playback.service';

export interface ProgressBarProps {
  compact?: boolean;
}

export function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const minsStr = mins < 10 ? `0${mins}` : `${mins}`;
  const secsStr = secs < 10 ? `0${secs}` : `${secs}`;
  return `${minsStr}:${secsStr}`;
}

export function clampSeekRatio(clientX: number, rect: Pick<DOMRect, 'left' | 'width'>): number {
  if (!rect || rect.width <= 0 || !Number.isFinite(clientX)) return 0;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

export const ProgressBar: React.FC<ProgressBarProps> = ({ compact = false }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const playbackGeneration = usePlayerStore((s) => s.playbackGeneration);
  const telemetry = usePlayerStore((s) => s.telemetry);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activeDragKeyRef = useRef<string | null>(null);
  const suppressClickUntilRef = useRef<number>(0);

  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);

  const trackIdentity = currentTrack?.trackId ?? currentTrack?.id ?? 'none';
  const trackSessionKey = `${trackIdentity}:${playbackGeneration}`;
  const duration = currentTrack?.durationSec ?? 0;
  const isLive = currentTrack?.isLiveStream === true;
  const hasKnownDuration = duration > 0;
  const isSeekable = !compact && !isLive && hasKnownDuration;

  const cancelActiveScrub = () => {
    const pointerId = activePointerIdRef.current;
    if (pointerId !== null && trackRef.current) {
      try {
        if (typeof trackRef.current.hasPointerCapture === 'function' && trackRef.current.hasPointerCapture(pointerId)) {
          trackRef.current.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignored
      }
    }
    activePointerIdRef.current = null;
    activeDragKeyRef.current = null;
    setDragRatio(null);
  };

  // Cancel any in-progress scrub immediately on track switch, generation change, or loss of seekability
  useEffect(() => {
    cancelActiveScrub();
    setHoverRatio(null);
    suppressClickUntilRef.current = 0;
  }, [trackSessionKey, isSeekable]);

  useEffect(() => {
    return () => {
      activePointerIdRef.current = null;
      activeDragKeyRef.current = null;
    };
  }, []);

  const current = telemetry.currentPlayheadSec;
  const bufferAhead = Math.max(0, telemetry.bufferedEndSec - current);

  const isWaitingForAudio =
    playbackState === 'loading' ||
    playbackState === 'resolving' ||
    playbackState === 'buffering' ||
    playbackState === 'reconnecting' ||
    playbackState === 'resynchronizing';

  const hasMeasurableBuffer = !isLive && hasKnownDuration && telemetry.bufferedEndSec > 0.05 && bufferAhead > 0.05;
  const showIndeterminateSweep = isWaitingForAudio && !hasMeasurableBuffer && !isLive;

  const progressRatio = hasKnownDuration ? Math.min(1, Math.max(0, current / duration)) : 0;
  const bufferedRatio = hasMeasurableBuffer
    ? Math.min(1, Math.max(progressRatio, telemetry.bufferedEndSec / duration))
    : 0;

  const isDragging =
    dragRatio !== null &&
    isSeekable &&
    activeDragKeyRef.current === trackSessionKey;
  const displayRatio = isDragging ? dragRatio : progressRatio;
  const displaySec = isDragging ? displayRatio * duration : currentTrack ? current : 0;

  if (compact) {
    return (
      <div
        data-testid="progress-bar-compact"
        className="w-full h-1 relative overflow-hidden rounded-full"
        style={{ backgroundColor: 'var(--progress-track)' }}
      >
        {isLive ? (
          <div
            className="h-full transition-all duration-300"
            style={{
              width: `${Math.min(100, (bufferAhead / 5.0) * 100)}%`,
              backgroundColor: 'var(--jam-indicator)',
            }}
          />
        ) : (
          <>
            {hasMeasurableBuffer && (
              <div
                data-testid="progress-buffered-bar"
                className="absolute inset-y-0 left-0 rounded-full transition-all duration-300 opacity-35"
                style={{
                  width: `${bufferedRatio * 100}%`,
                  backgroundColor: 'var(--text-muted)',
                }}
              />
            )}
            {showIndeterminateSweep && (
              <div
                data-testid="progress-indeterminate-sweep"
                className="progress-buffer-sweep absolute inset-y-0 left-0 w-1/3 rounded-full opacity-45"
                style={{ backgroundColor: 'var(--text-muted)' }}
              />
            )}
            <div
              data-testid="progress-played-bar"
              className="relative h-full transition-all duration-200"
              style={{
                width: `${progressRatio * 100}%`,
                backgroundColor: 'var(--progress-fill)',
              }}
            />
          </>
        )}
      </div>
    );
  }

  const getRatioFromClientX = (clientX: number, target?: HTMLElement | null): number => {
    const el = target ?? trackRef.current;
    if (!el) return 0;
    return clampSeekRatio(clientX, el.getBoundingClientRect());
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isSeekable) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const ratio = getRatioFromClientX(e.clientX, e.currentTarget);
    activePointerIdRef.current = e.pointerId;
    activeDragKeyRef.current = trackSessionKey;
    suppressClickUntilRef.current = 0;
    setDragRatio(ratio);
    setHoverRatio(null);

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // jsdom or unsupported pointer capture
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isSeekable) return;
    const ratio = getRatioFromClientX(e.clientX, e.currentTarget);

    if (
      activePointerIdRef.current === e.pointerId &&
      activeDragKeyRef.current === trackSessionKey
    ) {
      setDragRatio(ratio);
      return;
    }

    if (e.pointerType === 'mouse' && activePointerIdRef.current === null) {
      setHoverRatio(ratio);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const matchesTrackSession = activeDragKeyRef.current === trackSessionKey;
    const finalRatio = getRatioFromClientX(e.clientX, e.currentTarget);

    cancelActiveScrub();
    suppressClickUntilRef.current = Date.now() + 300;

    if (!isSeekable || !matchesTrackSession) return;
    void playbackService.seekTo(finalRatio * duration);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    cancelActiveScrub();
    suppressClickUntilRef.current = Date.now() + 300;
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current === e.pointerId) return;
    setHoverRatio(null);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!isSeekable) return;
    if (suppressClickUntilRef.current > Date.now()) {
      suppressClickUntilRef.current = 0;
      return;
    }
    const ratio = getRatioFromClientX(e.clientX, e.currentTarget);
    void playbackService.seekTo(ratio * duration);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isSeekable) return;
    let delta: number | null = null;
    let absoluteTarget: number | null = null;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        delta = 5;
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        delta = -5;
        break;
      case 'PageUp':
        delta = 15;
        break;
      case 'PageDown':
        delta = -15;
        break;
      case 'Home':
        absoluteTarget = 0;
        break;
      case 'End':
        absoluteTarget = duration;
        break;
      default:
        return;
    }

    e.preventDefault();
    const baseSec = isDragging ? dragRatio * duration : current;
    const rawTarget = absoluteTarget !== null ? absoluteTarget : baseSec + (delta ?? 0);
    const clampedTarget = Math.max(0, Math.min(duration, rawTarget));
    void playbackService.seekTo(clampedTarget);
  };

  const activePreviewRatio = isDragging ? dragRatio : hoverRatio;
  const activePreviewSec =
    activePreviewRatio !== null && hasKnownDuration ? activePreviewRatio * duration : null;

  return (
    <div className="w-full flex flex-col gap-1 py-0.5 select-none">
      {/* Interactive Scrub Target (>= 28px touch area around sleek visual rail) */}
      <div
        ref={trackRef}
        data-testid="progress-bar-track"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onMouseLeave={() => {
          if (activePointerIdRef.current === null) setHoverRatio(null);
        }}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        tabIndex={isSeekable ? 0 : undefined}
        role={isSeekable ? 'slider' : undefined}
        aria-label="Track progress"
        aria-valuemin={isSeekable ? 0 : undefined}
        aria-valuemax={isSeekable ? duration : undefined}
        aria-valuenow={isSeekable ? displaySec : undefined}
        aria-valuetext={
          isSeekable ? `${formatTime(displaySec)} of ${formatTime(duration)}` : undefined
        }
        className={`group relative w-full h-7 flex items-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-md ${
          isSeekable ? 'cursor-pointer touch-none' : ''
        }`}
      >
        {/* Hover or Active Scrub Floating Preview Tooltip */}
        {isSeekable && activePreviewRatio !== null && activePreviewSec !== null && (
          <div
            data-testid={isDragging ? 'progress-preview-time' : 'progress-hover-tooltip'}
            className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold tabular-nums shadow-md whitespace-nowrap z-20"
            style={{
              left: `clamp(22px, ${activePreviewRatio * 100}%, calc(100% - 22px))`,
              backgroundColor: 'var(--bg-elevated)',
              color: isDragging ? 'var(--accent)' : 'var(--text-primary)',
              border: '1px solid var(--border-strong)',
            }}
          >
            {formatTime(activePreviewSec)}
          </div>
        )}

        {/* Inner visual 3-layer rail */}
        <div
          className={`relative w-full rounded-full overflow-hidden transition-all duration-150 ${
            isDragging ? 'h-2' : 'h-1.5 group-hover:h-2 group-focus-visible:h-2'
          }`}
          style={{ backgroundColor: 'var(--progress-track)' }}
        >
          {isLive ? (
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.max(5, (bufferAhead / 5.0) * 100))}%`,
                backgroundColor: 'var(--jam-indicator)',
              }}
            />
          ) : (
            <>
              {/* Layer B1: Measurable Buffered Audio Progress ahead of playhead */}
              {hasMeasurableBuffer && (
                <div
                  data-testid="progress-buffered-bar"
                  className="absolute inset-y-0 left-0 rounded-full transition-all duration-300 opacity-35"
                  style={{
                    width: `${bufferedRatio * 100}%`,
                    backgroundColor: 'var(--text-muted)',
                  }}
                />
              )}

              {/* Layer B2: Indeterminate subtle sweep when initial load or stall has no measurable buffer yet */}
              {showIndeterminateSweep && (
                <div
                  data-testid="progress-indeterminate-sweep"
                  className="progress-buffer-sweep absolute inset-y-0 left-0 w-1/3 rounded-full opacity-45"
                  style={{ backgroundColor: 'var(--text-muted)' }}
                />
              )}

              {/* Hover ghost target indicator */}
              {isSeekable && !isDragging && hoverRatio !== null && (
                <div
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 rounded-full opacity-20 pointer-events-none"
                  style={{
                    width: `${hoverRatio * 100}%`,
                    backgroundColor: 'var(--progress-fill)',
                  }}
                />
              )}

              {/* Layer C: Played Progress / Active Scrubbing Preview */}
              <div
                data-testid="progress-played-bar"
                className={`absolute inset-y-0 left-0 rounded-full ${
                  isDragging ? 'transition-none' : 'transition-all duration-150'
                }`}
                style={{
                  width: `${displayRatio * 100}%`,
                  backgroundColor: 'var(--progress-fill)',
                }}
              />
            </>
          )}
        </div>

        {/* Interactive Scrub Thumb (visible on hover, keyboard focus, active drag, and touch) */}
        {isSeekable && (
          <div
            data-testid="progress-thumb"
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -ml-2 w-4 h-4 rounded-full shadow-md transition-transform duration-100 ${
              isDragging
                ? 'opacity-100 scale-110 ring-4 ring-[var(--accent-soft)]'
                : 'opacity-80 sm:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 scale-90 group-hover:scale-100'
            }`}
            style={{
              left: `${displayRatio * 100}%`,
              backgroundColor: 'var(--progress-fill)',
              border: '2px solid var(--bg-base)',
            }}
          />
        )}
      </div>

      {/* Time row: Elapsed (or active drag preview time) on left, Total duration on right */}
      <div className="flex items-center justify-between text-xs font-mono tabular-nums px-0.5">
        {isLive ? (
          <>
            <div className="flex items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full font-semibold text-[10px] tracking-wider uppercase"
                style={{
                  backgroundColor: 'var(--jam-soft)',
                  color: 'var(--jam-indicator)',
                }}
              >
                <span
                  className="inline-block rounded-full h-1.5 w-1.5 status-dot-pulse"
                  style={{ backgroundColor: 'var(--jam-indicator)' }}
                />
                LIVE
              </span>
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                {formatTime(current)}
              </span>
            </div>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Stream
            </span>
          </>
        ) : (
          <>
            <span
              data-testid="progress-elapsed-time"
              className="font-medium"
              style={{ color: isDragging ? 'var(--accent)' : 'var(--text-secondary)' }}
            >
              {formatTime(displaySec)}
            </span>
            <span className="font-medium" style={{ color: 'var(--text-muted)' }}>
              {hasKnownDuration ? formatTime(duration) : '--:--'}
            </span>
          </>
        )}
      </div>
    </div>
  );
};
