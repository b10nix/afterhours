import { describe, expect, it } from 'vitest';
import {
  buildTelegramTrackShareUrl,
  parseTrackStartParam,
} from './telegram.service';
import { useQueueStore } from '../stores/queue.store';

describe('M6.12 Telegram Track Deep Links & Transport Modes', () => {
  it('parses valid track_<uuid> startapp deep links and rejects invalid ones', () => {
    const validUuid = 'e8c169e5-833f-46fc-a46a-fe024c190315';
    expect(parseTrackStartParam(`track_${validUuid}`)).toBe(validUuid);
    expect(parseTrackStartParam('track_not-a-uuid')).toBeNull();
    expect(parseTrackStartParam('jam_ABC123')).toBeNull();

    expect(buildTelegramTrackShareUrl('afterhours_bot', validUuid)).toBe(
      `https://t.me/afterhours_bot?startapp=track_${validUuid}`,
    );
    expect(buildTelegramTrackShareUrl(null, validUuid)).toBeNull();
  });

  it('supports Repeat Off / All / One and Shuffle in useQueueStore', () => {
    const store = useQueueStore.getState();
    store.clearQueue();
    store.setQueue(
      [
        { id: 't-1', title: 'Track 1', artist: 'A' },
        { id: 't-2', title: 'Track 2', artist: 'B' },
      ],
      1,
    );

    // Repeat Off at end returns null
    expect(useQueueStore.getState().repeatMode).toBe('off');
    expect(useQueueStore.getState().nextTrack()).toBeNull();

    // Repeat All wraps back to index 0
    expect(store.cycleRepeatMode()).toBe('all');
    expect(useQueueStore.getState().nextTrack()?.id).toBe('t-1');

    // Repeat One stays on current track
    expect(store.cycleRepeatMode()).toBe('one');
    expect(useQueueStore.getState().nextTrack()?.id).toBe('t-1');

    // Shuffle toggles cleanly
    expect(useQueueStore.getState().shuffleEnabled).toBe(false);
    store.toggleShuffle();
    expect(useQueueStore.getState().shuffleEnabled).toBe(true);
  });
});
