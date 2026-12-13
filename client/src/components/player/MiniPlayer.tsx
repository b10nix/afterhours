/**
 * MiniPlayer Component (Mobile 58px Bar + Desktop Floating Player Card)
 * Adapts to all three themes cleanly while preserving autoplay-unlock,
 * retry, Jam indicators, and virtual keyboard hiding.
 */

import React from 'react';
import {
  Music,
  Sliders,
  Play,
  Pause,
  RefreshCw,
  Volume2,
  VolumeX,
  AlertTriangle,
  SkipBack,
  SkipForward,
  ListMusic,
  Users,
} from 'lucide-react';
import { useAudioPlayer } from '../../hooks/use-audio-player';
import { ProgressBar, formatTime } from './ProgressBar';
import { playbackService } from '../../services/playback.service';
import { useUiStore } from '../../stores/ui.store';
import { usePlayerStore } from '../../stores/player.store';
import { playbackDiagnostics } from '../../audio/playback-diagnostics';
import { getArtworkImageClass, normalizeTrackMetadata } from '../../utils/title-cleaner';
import type { PlaybackState } from '../../types/player.types';

const MiniPlayerPlayheadTime: React.FC<{ active: boolean }> = React.memo(({ active }) => {
  const wholeSec = usePlayerStore((s) =>
    active ? Math.floor(s.telemetry.currentPlayheadSec) : 0,
  );
  return <>{formatTime(wholeSec)}</>;
});
MiniPlayerPlayheadTime.displayName = 'MiniPlayerPlayheadTime';

function getMiniPlayerStatus(
  playbackState: PlaybackState,
  isAutoplayBlocked = false,
): { label: string; isError: boolean; isBlocked: boolean } {
  if (isAutoplayBlocked && playbackState !== 'error') {
    return { label: 'Tap to Resume Audio', isError: false, isBlocked: true };
  }
  switch (playbackState) {
    case 'resolving':
    case 'loading':
    case 'reconnecting':
    case 'buffering':
    case 'resynchronizing':
      return { label: '', isError: false, isBlocked: false };
    case 'playing':
      return { label: 'Playing', isError: false, isBlocked: false };
    case 'paused':
      return { label: 'Paused', isError: false, isBlocked: false };
    case 'error':
      return { label: 'Playback interrupted', isError: true, isBlocked: false };
    case 'idle':
    case 'ended':
    case 'stopped':
    default:
      return { label: 'Ready', isError: false, isBlocked: false };
  }
}

export const MiniPlayer: React.FC = () => {
  const {
    currentTrack,
    playbackState,
    playbackError,
    playbackErrorRetryable,
    isAutoplayBlocked,
    isPlaying,
    isBuffering,
    isDevStream,
    isMuted,
    volume,
    isRoomPlayback,
    currentRoom,
    togglePlayPause,
    resumeBlockedAudio,
    toggleMute,
    setVolume,
    isFullPlayerOpen,
    setFullPlayerOpen,
  } = useAudioPlayer();
  const isMobileKeyboardOpen = useUiStore((s) => s.isMobileKeyboardOpen);

  playbackDiagnostics.recordUiUpdate('MiniPlayer');

  if (isMobileKeyboardOpen || isFullPlayerOpen || (!currentTrack && !isRoomPlayback)) {
    return null;
  }

  const normalizedTrack = currentTrack
    ? normalizeTrackMetadata(currentTrack.title, currentTrack.artist)
    : null;
  const title = normalizedTrack
    ? normalizedTrack.title
    : isRoomPlayback
      ? 'No track playing'
      : 'Afterhours Player';
  const artist = normalizedTrack
    ? normalizedTrack.artist
    : isRoomPlayback
      ? currentRoom?.title || 'Ready to Twin'
      : 'Personal Library';
  const artworkUrl = currentTrack?.artworkUrl;
  const statusInfo = getMiniPlayerStatus(playbackState, isAutoplayBlocked);
  const durationSec = currentTrack?.durationSec ?? 0;

  const handlePlayPause = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAutoplayBlocked && playbackState !== 'error') {
      void resumeBlockedAudio();
      return;
    }
    if (playbackState === 'error') {
      if (playbackErrorRetryable) {
        void playbackService.retryJamPlayback();
      } else {
        usePlayerStore.getState().setPlaybackError(null);
        usePlayerStore.getState().setPlaybackState('idle');
      }
      return;
    }
    togglePlayPause();
  };

  const handleOpenPlayer = (e: React.MouseEvent) => {
    e.stopPropagation();
    setFullPlayerOpen(true);
  };

  const handleToggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleMute();
  };

  return (
    <div className="fixed inset-x-0 z-mini-player px-2.5 sm:px-5 max-w-5xl mx-auto pointer-events-none bottom-[calc(64px+env(safe-area-inset-bottom,0px))] md:bottom-4">
      <div
        data-testid="mini-player-bar"
        onClick={() => setFullPlayerOpen(true)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            setFullPlayerOpen(true);
          }
        }}
        aria-label="Expand player"
        className="pointer-events-auto relative w-full h-[52px] md:h-[64px] rounded-xl transition-all duration-200 flex items-center justify-between px-2.5 md:px-4 gap-2.5 md:gap-3 overflow-hidden cursor-pointer select-none group active:scale-[0.995]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-default)',
          boxShadow: '0 2px 10px rgba(0, 0, 0, 0.06)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Left: Square Framed Artwork + Clean Sans Track Metadata */}
        <div className="flex items-center gap-2.5 md:gap-3 min-w-0 flex-1 md:flex-initial md:w-[32%]">
          <div
            data-testid="mini-player-artwork"
            className="relative w-[38px] h-[38px] md:w-11 md:h-11 aspect-square rounded-lg flex-shrink-0 flex items-center justify-center overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-default)',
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
              <Music className="w-4 h-4 opacity-80" style={{ color: 'var(--accent)' }} />
            )}
          </div>

          <div className="flex flex-col min-w-0 flex-1 text-left justify-center">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="text-[13px] md:text-sm font-medium font-sans truncate leading-tight"
                style={{ color: 'var(--text-primary)' }}
              >
                {title}
              </span>

              {isRoomPlayback && currentTrack && (
                <span
                  data-testid="miniplayer-twin-badge"
                  className="flex-shrink-0 px-1.5 py-0.5 rounded-full text-[9px] font-semibold uppercase tracking-wider"
                  style={{
                    backgroundColor: 'var(--jam-soft)',
                    color: 'var(--jam-indicator)',
                  }}
                >
                  Twin
                </span>
              )}

              {isDevStream && (
                <span
                  className="flex-shrink-0 px-1.5 py-0.5 rounded-full text-[9px] font-medium flex items-center gap-0.5"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  <AlertTriangle className="w-2.5 h-2.5" />
                  440Hz
                </span>
              )}
            </div>

            <div
              className="flex items-center gap-1.5 mt-0.5 min-w-0 text-xs truncate leading-tight"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span className="truncate">{artist}</span>
              {(statusInfo.isBlocked || statusInfo.label) && (
                <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                  •
                </span>
              )}
              {statusInfo.isBlocked ? (
                <button
                  type="button"
                  data-testid="autoplay-unlock-mini"
                  onClick={(e) => {
                    e.stopPropagation();
                    void resumeBlockedAudio();
                  }}
                  className="text-[11px] shrink-0 font-semibold hover:underline"
                  style={{ color: 'var(--accent)' }}
                >
                  {statusInfo.label}
                </button>
              ) : statusInfo.label ? (
                <span
                  className="text-[11px] shrink-0 font-medium truncate max-w-[180px]"
                  style={{ color: statusInfo.isError ? 'var(--danger)' : 'var(--text-muted)' }}
                  title={statusInfo.isError && playbackError ? playbackError : undefined}
                >
                  {statusInfo.isError && playbackError ? playbackError : statusInfo.label}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Center (Desktop md+): Transport Controls + Thin Progress Capsule */}
        <div className="hidden md:flex flex-col items-center justify-center flex-1 max-w-md gap-1">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                playbackService.playPrevious();
              }}
              className="p-1.5 rounded-full transition-colors hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-secondary)' }}
              title="Previous track"
              aria-label="Previous track"
            >
              <SkipBack className="w-4 h-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={handlePlayPause}
              className="w-9 h-9 rounded-full flex items-center justify-center transition-transform active:scale-95"
              style={
                playbackState === 'error'
                  ? {
                      backgroundColor: 'var(--danger-soft)',
                      color: 'var(--danger)',
                      border: '1px solid var(--danger)',
                    }
                  : {
                      backgroundColor: 'var(--button-primary-bg)',
                      color: 'var(--button-primary-text)',
                    }
              }
              title={
                playbackState === 'error'
                  ? playbackErrorRetryable
                    ? 'Retry Playback'
                    : 'Dismiss Error'
                  : isPlaying || isBuffering
                    ? 'Pause'
                    : 'Play'
              }
              aria-label={
                playbackState === 'error'
                  ? playbackErrorRetryable
                    ? 'Retry Playback'
                    : 'Dismiss Error'
                  : isPlaying || isBuffering
                    ? 'Pause'
                    : 'Play'
              }
            >
              {playbackState === 'error' ? (
                playbackErrorRetryable ? (
                  <RefreshCw className="w-4 h-4" />
                ) : (
                  <AlertTriangle className="w-4 h-4" />
                )
              ) : isPlaying || isBuffering ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                playbackService.playNext();
              }}
              className="p-1.5 rounded-full transition-colors hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-secondary)' }}
              title="Next track"
              aria-label="Next track"
            >
              <SkipForward className="w-4 h-4 fill-current" />
            </button>
          </div>

          <div className="w-full flex items-center gap-2 px-2">
            <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
              <MiniPlayerPlayheadTime active={Boolean(currentTrack)} />
            </span>
            <div className="flex-1">
              <ProgressBar compact />
            </div>
            {durationSec > 0 && (
              <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {formatTime(durationSec)}
              </span>
            )}
          </div>
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
          {/* Desktop Volume Slider */}
          <div className="hidden lg:flex items-center gap-2 mr-1">
            <button
              type="button"
              onClick={handleToggleMute}
              className="p-1.5 rounded-full transition-colors hover:bg-[var(--bg-active)]"
              style={{ color: isMuted ? 'var(--accent)' : 'var(--text-secondary)' }}
              title={isMuted ? 'Unmute' : 'Mute'}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={isMuted ? 0 : volume}
              onChange={(e) => {
                e.stopPropagation();
                setVolume(parseFloat(e.target.value));
              }}
              onClick={(e) => e.stopPropagation()}
              className="w-16 h-1 rounded-lg appearance-none cursor-pointer"
              style={{
                backgroundColor: 'var(--progress-track)',
                accentColor: 'var(--accent)',
              }}
              aria-label="Volume slider"
            />
          </div>

          {/* Mobile Play/Pause (34px) + Next only on wider viewports */}
          <div className="flex md:hidden items-center gap-1">
            <button
              type="button"
              data-testid="mini-player-mobile-play-btn"
              onClick={handlePlayPause}
              className="w-[34px] h-[34px] rounded-full flex items-center justify-center transition-transform active:scale-95"
              style={
                playbackState === 'error'
                  ? {
                      backgroundColor: 'var(--danger-soft)',
                      color: 'var(--danger)',
                      border: '1px solid var(--danger)',
                    }
                  : {
                      backgroundColor: 'var(--button-primary-bg)',
                      color: 'var(--button-primary-text)',
                    }
              }
              title={
                playbackState === 'error'
                  ? playbackErrorRetryable
                    ? 'Retry Playback'
                    : 'Dismiss Error'
                  : isPlaying || isBuffering
                    ? 'Pause'
                    : 'Play'
              }
              aria-label={
                playbackState === 'error'
                  ? playbackErrorRetryable
                    ? 'Retry Playback'
                    : 'Dismiss Error'
                  : isPlaying || isBuffering
                    ? 'Pause'
                    : 'Play'
              }
            >
              {playbackState === 'error' ? (
                playbackErrorRetryable ? (
                  <RefreshCw className="w-4 h-4" />
                ) : (
                  <AlertTriangle className="w-4 h-4" />
                )
              ) : isPlaying || isBuffering ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                playbackService.playNext();
              }}
              className="hidden sm:inline-flex p-2 rounded-full transition-colors hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-secondary)' }}
              title="Next track"
              aria-label="Next track"
            >
              <SkipForward className="w-4 h-4 fill-current" />
            </button>
          </div>

          {/* Desktop Twin Quick Entry */}
          <button
            type="button"
            data-testid="miniplayer-twin-btn"
            onClick={(e) => {
              e.stopPropagation();
              useUiStore.getState().openModal('twin-session');
            }}
            className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-semibold transition-colors hover:bg-[var(--bg-active)]"
            style={
              isRoomPlayback
                ? {
                    backgroundColor: 'var(--jam-soft)',
                    color: 'var(--jam-indicator)',
                    border: '1px solid var(--jam-indicator)',
                  }
                : {
                    color: 'var(--text-secondary)',
                  }
            }
            title={isRoomPlayback ? 'Manage active Twin' : 'Listen together in Twin'}
            aria-label={isRoomPlayback ? 'Manage active Twin session' : 'Start or join Twin'}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Twin</span>
          </button>

          {/* Desktop Queue / Lyrics / EQ Expand Button */}
          <button
            type="button"
            onClick={handleOpenPlayer}
            className="hidden md:inline-flex items-center gap-1.5 p-2 rounded-full transition-colors hover:bg-[var(--bg-active)]"
            style={{ color: 'var(--text-secondary)' }}
            title="Open Full Player, Queue & Equalizer"
            aria-label="Open Full Player"
          >
            <ListMusic className="w-4 h-4" />
            <Sliders className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Mobile Thin 2px Bottom Progress Line */}
        <div className="md:hidden absolute bottom-0 inset-x-0 h-[2px] pointer-events-none">
          <ProgressBar compact />
        </div>
      </div>
    </div>
  );
};

export default MiniPlayer;
