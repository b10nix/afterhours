/**
 * Media Session API Manager
 * Sets navigator.mediaSession.metadata (title, artist, artwork)
 * Registers lock screen & notification controls: play, pause (local mute), stop
 */

import type { AudioMetadata } from '../types/player.types';

export interface MediaSessionHandlers {
  onPlay?: () => void;
  onPause?: () => void; // Local mute / pause
  onStop?: () => void;
  onSeekForward?: () => void;
  onSeekBackward?: () => void;
}

export class MediaSessionManager {
  private handlers: MediaSessionHandlers = {};

  constructor(handlers?: MediaSessionHandlers) {
    if (handlers) {
      this.handlers = handlers;
    }
    this.registerHandlers();
  }

  public setHandlers(handlers: MediaSessionHandlers): void {
    this.handlers = handlers;
    this.registerHandlers();
  }

  public updateMetadata(metadata: AudioMetadata | null): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    if (!metadata) {
      navigator.mediaSession.metadata = null;
      return;
    }

    const artwork: MediaImage[] = [];
    if (metadata.artworkUrl) {
      artwork.push(
        { src: metadata.artworkUrl, sizes: '96x96', type: 'image/jpeg' },
        { src: metadata.artworkUrl, sizes: '128x128', type: 'image/jpeg' },
        { src: metadata.artworkUrl, sizes: '192x192', type: 'image/jpeg' },
        { src: metadata.artworkUrl, sizes: '256x256', type: 'image/jpeg' },
        { src: metadata.artworkUrl, sizes: '384x384', type: 'image/jpeg' },
        { src: metadata.artworkUrl, sizes: '512x512', type: 'image/jpeg' }
      );
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album ?? 'Afterhours Room Stream',
        artwork,
      });
    } catch {
      // Ignored if browser mediaSession throws
    }
  }

  public updatePlaybackState(state: 'none' | 'paused' | 'playing'): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // Ignored
    }
  }

  public updatePositionState(durationSec?: number, positionSec?: number): void {
    if (
      typeof window === 'undefined' ||
      !('mediaSession' in navigator) ||
      !('setPositionState' in navigator.mediaSession)
    ) {
      return;
    }

    try {
      if (durationSec && durationSec > 0 && positionSec !== undefined) {
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          playbackRate: 1,
          position: Math.min(positionSec, durationSec),
        });
      } else {
        navigator.mediaSession.setPositionState();
      }
    } catch {
      // Ignored
    }
  }

  private registerHandlers(): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const setAction = (action: MediaSessionAction, handler?: () => void) => {
      try {
        if (handler) {
          navigator.mediaSession.setActionHandler(action, () => {
            handler();
          });
        } else {
          navigator.mediaSession.setActionHandler(action, null);
        }
      } catch {
        // Some actions might not be supported on all browsers
      }
    };

    setAction('play', this.handlers.onPlay);
    // Pause acts as local mute / pause for live room streams
    setAction('pause', this.handlers.onPause);
    setAction('stop', this.handlers.onStop);
    setAction('seekforward', this.handlers.onSeekForward);
    setAction('seekbackward', this.handlers.onSeekBackward);
  }

  public destroy(): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const actions: MediaSessionAction[] = ['play', 'pause', 'stop', 'seekforward', 'seekbackward'];
    for (const action of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, null);
      } catch {
        // Ignored
      }
    }
  }
}
