/**
 * PlayerControls Component
 * Balanced 5-slot transport layout [Favorite, Previous, Play/Pause, Next, Queue]
 * with theme-aware controls and subtle volume slider.
 */

import React from 'react';
import {
  Play,
  Pause,
  RefreshCw,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
} from 'lucide-react';
import { useAudioPlayer } from '../../hooks/use-audio-player';
import { playbackService } from '../../services/playback.service';
import { useQueueStore } from '../../stores/queue.store';

export interface PlayerControlsProps {
  compact?: boolean;
  onToggleQueue?: () => void;
  isQueueOpen?: boolean;
}

export const PlayerControls: React.FC<PlayerControlsProps> = ({
  compact = false,
}) => {
  const {
    playbackState,
    isPlaying,
    isBuffering,
    togglePlayPause,
  } = useAudioPlayer();

  const shuffleEnabled = useQueueStore((s) => s.shuffleEnabled);
  const repeatMode = useQueueStore((s) => s.repeatMode);
  const toggleShuffle = useQueueStore((s) => s.toggleShuffle);
  const cycleRepeatMode = useQueueStore((s) => s.cycleRepeatMode);

  const handlePrevious = (e: React.MouseEvent) => {
    e.stopPropagation();
    playbackService.playPrevious();
  };

  const handleNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    playbackService.playNext();
  };

  const handlePlayOrRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (playbackState === 'error') {
      void playbackService.retryJamPlayback();
      return;
    }
    togglePlayPause();
  };

  if (compact) {
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handlePrevious}
          className="flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-95"
          style={{ color: 'var(--text-secondary)' }}
          title="Previous"
          aria-label="Previous track"
        >
          <SkipBack className="w-4 h-4 fill-current" />
        </button>

        <button
          type="button"
          onClick={handlePlayOrRetry}
          className="relative flex items-center justify-center w-10 h-10 rounded-full transition-all duration-200 active:scale-95"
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
          title={playbackState === 'error' ? 'Retry Playback' : isPlaying ? 'Pause' : 'Play'}
          aria-label={playbackState === 'error' ? 'Retry Playback' : isPlaying ? 'Pause' : 'Play'}
        >
          {isBuffering ? (
            <RefreshCw className="animate-spin w-4 h-4" />
          ) : playbackState === 'error' ? (
            <RefreshCw className="w-4 h-4" />
          ) : isPlaying ? (
            <Pause className="w-4 h-4 fill-current" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>

        <button
          type="button"
          onClick={handleNext}
          className="flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-95"
          style={{ color: 'var(--text-secondary)' }}
          title="Next"
          aria-label="Next track"
        >
          <SkipForward className="w-4 h-4 fill-current" />
        </button>
      </div>
    );
  }

  return (
    <div className="w-full flex flex-col items-center gap-4">
      {/* Exact 5-Slot Primary Transport Row: Shuffle | Previous | Play/Pause | Next | Repeat */}
      <div className="w-full flex items-center justify-between max-w-sm px-2">
        <button
          type="button"
          data-testid="transport-shuffle-btn"
          onClick={(e) => {
            e.stopPropagation();
            toggleShuffle();
          }}
          aria-pressed={shuffleEnabled}
          className="relative flex items-center justify-center w-10 h-10 rounded-full transition-all duration-200 active:scale-90 hover:bg-[var(--bg-active)]"
          style={{ color: shuffleEnabled ? 'var(--accent)' : 'var(--text-secondary)' }}
          title={shuffleEnabled ? 'Shuffle On' : 'Shuffle Off'}
          aria-label={shuffleEnabled ? 'Disable shuffle' : 'Enable shuffle'}
        >
          <Shuffle className="w-[18px] h-[18px]" />
          {shuffleEnabled && (
            <span
              className="absolute bottom-1 w-1 h-1 rounded-full"
              style={{ backgroundColor: 'var(--accent)' }}
            />
          )}
        </button>

        <button
          type="button"
          data-testid="transport-prev-btn"
          onClick={handlePrevious}
          className="flex items-center justify-center w-11 h-11 rounded-full transition-all active:scale-90 hover:bg-[var(--bg-active)]"
          style={{ color: 'var(--text-primary)' }}
          title="Previous track"
          aria-label="Previous track"
        >
          <SkipBack className="w-6 h-6 fill-current" />
        </button>

        <button
          type="button"
          data-testid="transport-play-pause-btn"
          onClick={handlePlayOrRetry}
          className="relative flex items-center justify-center w-14 h-14 rounded-full transition-all duration-200 active:scale-95"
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
          title={playbackState === 'error' ? 'Retry Playback' : isPlaying ? 'Pause' : 'Play'}
          aria-label={playbackState === 'error' ? 'Retry Playback' : isPlaying ? 'Pause' : 'Play'}
        >
          {isBuffering ? (
            <RefreshCw className="animate-spin w-6 h-6" />
          ) : playbackState === 'error' ? (
            <RefreshCw className="w-6 h-6" />
          ) : isPlaying ? (
            <Pause className="w-6 h-6 fill-current" />
          ) : (
            <Play className="w-6 h-6 fill-current ml-0.5" />
          )}
        </button>

        <button
          type="button"
          data-testid="transport-next-btn"
          onClick={handleNext}
          className="flex items-center justify-center w-11 h-11 rounded-full transition-all active:scale-90 hover:bg-[var(--bg-active)]"
          style={{ color: 'var(--text-primary)' }}
          title="Next track"
          aria-label="Next track"
        >
          <SkipForward className="w-6 h-6 fill-current" />
        </button>

        <button
          type="button"
          data-testid="transport-repeat-btn"
          onClick={(e) => {
            e.stopPropagation();
            cycleRepeatMode();
          }}
          className="relative flex items-center justify-center w-10 h-10 rounded-full transition-all duration-200 active:scale-90 hover:bg-[var(--bg-active)]"
          style={{
            color: repeatMode !== 'off' ? 'var(--accent)' : 'var(--text-secondary)',
          }}
          title={`Repeat: ${repeatMode}`}
          aria-label={`Repeat mode: ${repeatMode}`}
        >
          {repeatMode === 'one' ? (
            <Repeat1 className="w-[18px] h-[18px]" />
          ) : (
            <Repeat className="w-[18px] h-[18px]" />
          )}
          {repeatMode !== 'off' && (
            <span
              className="absolute bottom-1 w-1 h-1 rounded-full"
              style={{ backgroundColor: 'var(--accent)' }}
            />
          )}
        </button>
      </div>
    </div>
  );
};

export default PlayerControls;
