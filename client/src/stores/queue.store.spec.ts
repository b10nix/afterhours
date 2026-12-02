import { beforeEach, describe, expect, it } from 'vitest';
import { useQueueStore } from './queue.store';

describe('useQueueStore (M6.10 Editable Hybrid Smart Queue)', () => {
  beforeEach(() => {
    useQueueStore.getState().clearQueue();
    useQueueStore.getState().setSmartQueueEnabled(true);
  });

  it('keeps manual items ahead of smart items and supports Play Next', () => {
    const store = useQueueStore.getState();
    store.setQueue([{ id: 't-now', title: 'Now Playing', artist: 'Artist A' }], 0);

    const epoch = useQueueStore.getState().mutationEpoch;
    store.setSmartSuggestions(
      [{ id: 't-smart-1', title: 'Smart 1', artist: 'Artist B', smartReason: 'Same artist' }],
      epoch,
    );

    store.addItem({ id: 't-manual-end', title: 'Manual End', artist: 'Artist C' });
    store.addItem(
      { id: 't-manual-next', title: 'Manual Next', artist: 'Artist D' },
      { position: 'next' },
    );

    const upcoming = useQueueStore.getState().items.slice(1);
    expect(upcoming.map((i) => i.id)).toEqual(['t-manual-next', 't-manual-end', 't-smart-1']);
    expect(upcoming[0].origin).toBe('manual');
    expect(upcoming[2].origin).toBe('smart');
  });

  it('removes only the targeted duplicate entry by queueItemId', () => {
    const store = useQueueStore.getState();
    store.setQueue([{ id: 't-now', title: 'Now', artist: 'A' }], 0);
    store.addItem({ id: 't-dup', title: 'Same Song', artist: 'B' });
    store.addItem({ id: 't-dup', title: 'Same Song', artist: 'B' });

    const items = useQueueStore.getState().items;
    expect(items).toHaveLength(3);
    const firstDupQid = items[1].queueItemId!;
    const secondDupQid = items[2].queueItemId!;

    store.removeItem(firstDupQid);
    const remaining = useQueueStore.getState().items;
    expect(remaining).toHaveLength(2);
    expect(remaining[1].queueItemId).toBe(secondDupQid);
  });

  it('promotes smart items to manual on reorder/moveToTop and ignores stale smart generations', () => {
    const store = useQueueStore.getState();
    store.setQueue([{ id: 't-now', title: 'Now', artist: 'A' }], 0);
    const staleEpoch = useQueueStore.getState().mutationEpoch;

    store.addItem({ id: 't-m1', title: 'Manual 1', artist: 'A' });
    const freshEpoch = useQueueStore.getState().mutationEpoch;

    // Stale generation from before manual edit must be ignored
    store.setSmartSuggestions(
      [{ id: 't-stale', title: 'Stale Smart', artist: 'X' }],
      staleEpoch,
    );
    expect(useQueueStore.getState().items.some((i) => i.id === 't-stale')).toBe(false);

    // Fresh generation applies
    store.setSmartSuggestions(
      [{ id: 't-s1', title: 'Smart 1', artist: 'A', smartReason: 'Favorite' }],
      freshEpoch,
    );
    const smartQid = useQueueStore.getState().items[2].queueItemId!;
    store.moveToTop(smartQid);

    const upcoming = useQueueStore.getState().items.slice(1);
    expect(upcoming.map((i) => i.id)).toEqual(['t-s1', 't-m1']);
    expect(upcoming[0].origin).toBe('manual');
    expect(upcoming[0].smartReason).toBeNull();
  });

  it('removes smart items when toggled OFF and clears upcoming items cleanly', () => {
    const store = useQueueStore.getState();
    store.setQueue([{ id: 't-now', title: 'Now', artist: 'A' }], 0);
    store.addItem({ id: 't-m1', title: 'Manual 1', artist: 'A' });
    store.setSmartSuggestions(
      [{ id: 't-s1', title: 'Smart 1', artist: 'A' }],
      useQueueStore.getState().mutationEpoch,
    );

    store.setSmartQueueEnabled(false);
    expect(useQueueStore.getState().items.map((i) => i.id)).toEqual(['t-now', 't-m1']);

    store.clearUpcoming();
    expect(useQueueStore.getState().items.map((i) => i.id)).toEqual(['t-now']);
  });
});
