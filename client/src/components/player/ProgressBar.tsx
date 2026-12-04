/**
 * ProgressBar Component
 * Theme-aware Spotify-inspired 3-layer consumer timeline:
 * A. Track background (full duration rail)
 * B. Buffered audio progress (actual MSE/HTMLMediaElement range ahead of playhead,
 *    or subtle indeterminate sweep before first audio fragment / during unmeasured stall)
 * C. Played progress (strictly reflects actual currentPlayheadSec, never fabricated)
 */

import React from 'react';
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

export const ProgressBar: React.FC<ProgressBarProps> = ({ compact = false }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const telemetry = usePlayerStore((s) => s.telemetry);

  const duration = currentTrack?.durationSec ?? 0;
  const isLive = currentTrack?.isLiveStream === true;
  const hasKnownDuration = duration > 0;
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
  const isSeekable = !isLive && hasKnownDuration;

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSeekable) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, clickX / rect.width));
    const targetSec = ratio * duration;
    playbackService.seekTo(targetSec);
  };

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

  return (
    <div className="w-full flex flex-col gap-1.5 py-1 select-none">
      {/* Track progress / Seek bar (3 distinct layers: Track Background -> Buffered Audio -> Played Progress) */}
      <div
        data-testid="progress-bar-track"
        onClick={handleSeek}
        role={isSeekable ? 'slider' : undefined}
        aria-label="Track progress"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={current}
        className={`group relative w-full h-1.5 hover:h-2 rounded-full overflow-hidden transition-all duration-150 ${
          isSeekable ? 'cursor-pointer' : ''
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

            {/* Layer C: Played Progress (authoritative playback clock only) */}
            <div
              data-testid="progress-played-bar"
              className="absolute inset-y-0 left-0 rounded-full transition-all duration-150"
              style={{
                width: `${progressRatio * 100}%`,
                backgroundColor: 'var(--progress-fill)',
              }}
            />

            {/* Hover thumb */}
            {isSeekable && (
              <div
                className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full shadow-md opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none -ml-1.5"
                style={{
                  left: `${progressRatio * 100}%`,
                  backgroundColor: 'var(--progress-fill)',
                }}
              />
            )}
          </>
        )}
      </div>

      {/* Time row: Elapsed on left, Total duration on right */}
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
            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
              {formatTime(currentTrack ? current : 0)}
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
