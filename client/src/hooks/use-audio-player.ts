import { useCallback, useEffect } from 'react';
import { audioEngine } from '../audio/audio-engine';
import { usePlayerStore } from '../stores/player.store';
import { useRoomStore } from '../stores/room.store';
import { playbackService } from '../services/playback.service';
import { roomSocket } from '../realtime/room-socket';
import type { DecodedAudioFrame } from '../types/ws.types';

export function useAudioPlayer() {
  const playbackState = usePlayerStore((s) => s.playbackState);
  const playbackError = usePlayerStore((s) => s.playbackError);
  const playbackErrorRetryable = usePlayerStore((s) => s.playbackErrorRetryable);
  const playbackErrorCode = usePlayerStore((s) => s.playbackErrorCode);
  const isAutoplayBlocked = usePlayerStore((s) => s.isAutoplayBlocked);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const isFullPlayerOpen = usePlayerStore((s) => s.isFullPlayerOpen);
  const isDevStream = usePlayerStore((s) => s.isDevStream);

  const currentRoom = useRoomStore((s) => s.room);
  const isRoomJoined = useRoomStore((s) => s.isJoined);
  const isRoomPlayback = Boolean(
    currentRoom &&
    currentRoom.status !== 'closed' &&
    isRoomJoined &&
    !roomSocket.isPersonal() &&
    roomSocket.getCurrentRoomId() === currentRoom.id,
  );

  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);
  const toggleFullPlayer = usePlayerStore((s) => s.toggleFullPlayer);
  const setIsDevStream = usePlayerStore((s) => s.setIsDevStream);

  const isPlaying = playbackState === 'playing';
  const isBuffering =
    playbackState === 'buffering' ||
    playbackState === 'loading' ||
    playbackState === 'resolving' ||
    playbackState === 'reconnecting' ||
    playbackState === 'resynchronizing';

  const play = useCallback(async () => {
    await audioEngine.play();
  }, []);

  const stop = useCallback(() => {
    audioEngine.stop();
  }, []);

  const pause = useCallback(() => {
    audioEngine.pause();
    usePlayerStore.getState().setPlaybackState('paused');
  }, []);

  const togglePlayPause = useCallback(async () => {
    await playbackService.togglePlayPause();
  }, []);

  const resumeBlockedAudio = useCallback(async () => {
    return playbackService.resumeBlockedAudio();
  }, []);

  const togglePlayStop = togglePlayPause;

  const setVolume = useCallback((vol: number) => {
    audioEngine.setVolume(vol);
  }, []);

  const setMuted = useCallback((muted: boolean) => {
    audioEngine.setMuted(muted);
  }, []);

  const toggleMute = useCallback(() => {
    audioEngine.toggleMute();
  }, []);

  const pushAudioFrame = useCallback((frame: DecodedAudioFrame) => {
    audioEngine.pushAudioFrame(frame);
  }, []);

  const handleDiscontinuity = useCallback((streamGen: number) => {
    audioEngine.handleDiscontinuity(streamGen);
  }, []);

  const resetStream = useCallback((streamGen: number) => {
    audioEngine.resetStream(streamGen);
  }, []);

  // Sync initial volume/mute settings on mount
  useEffect(() => {
    audioEngine.setVolume(volume);
    audioEngine.setMuted(isMuted);
  }, []);

  // Bind MediaSession lock screen & notification controls to authoritative playback
  useEffect(() => {
    audioEngine.setMediaSessionHandlers({
      onPlay: togglePlayStop,
      onPause: togglePlayStop,
      onStop: stop,
    });
  }, [togglePlayStop, stop]);

  return {
    playbackState,
    playbackError,
    playbackErrorRetryable,
    playbackErrorCode,
    isAutoplayBlocked,
    isPlaying,
    isBuffering,
    currentTrack,
    volume,
    isMuted,
    isFullPlayerOpen,
    isDevStream,
    currentRoom,
    isRoomPlayback,
    play,
    pause,
    stop,
    togglePlayPause,
    togglePlayStop,
    resumeBlockedAudio,
    setVolume,
    setMuted,
    toggleMute,
    setFullPlayerOpen,
    toggleFullPlayer,
    setIsDevStream,
    pushAudioFrame,
    handleDiscontinuity,
    resetStream,
  };
}
