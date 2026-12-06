// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractInviteCode, RoomsListPage } from './RoomsListPage';
import { RoomPage } from './RoomPage';
import { parseJamStartParam } from '../services/telegram.service';
import { Sidebar } from '../components/layout/Sidebar';
import { TopBar } from '../components/layout/TopBar';
import { FullPlayer } from '../components/player/FullPlayer';
import { MiniPlayer } from '../components/player/MiniPlayer';
import { TwinModal } from '../components/player/TwinModal';
import { usePlayerStore } from '../stores/player.store';
import { useRoomStore } from '../stores/room.store';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';
import { roomsApi } from '../api/rooms.api';
import { catalogApi } from '../api/catalog.api';
import { playbackService } from '../services/playback.service';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  valueSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Phase 4 & 5 Twin Rebranding, Deep Links, and Player UI Entry', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    usePlayerStore.getState().reset();
    useRoomStore.getState().reset();
    useUiStore.setState({ activeRoomId: null, activeRoomTitle: null, activeModal: null });
    useAuthStore.setState({ isAuthenticated: true, user: { id: 'u-1', displayName: 'Alex' } as any });
    vi.restoreAllMocks();
    vi.spyOn(roomsApi, 'getUserActiveRoom').mockResolvedValue(null);
    vi.spyOn(roomsApi, 'getActiveRooms').mockResolvedValue([]);
    vi.spyOn(roomsApi, 'getJoinRequests').mockResolvedValue([]);
    vi.spyOn(catalogApi, 'getTrack').mockResolvedValue(null as any);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('supports BOTH jam_ and twin_ Telegram startapp links plus phrase inputs', () => {
    expect(parseJamStartParam('jam_aI24hcsh6loh')).toBe('aI24hcsh6loh');
    expect(parseJamStartParam('twin_OURMIDNIGHTPROMISE')).toBe('OURMIDNIGHTPROMISE');
    expect(extractInviteCode('https://t.me/afterhours_bot?startapp=twin_OURMIDNIGHTPROMISE')).toBe(
      'OURMIDNIGHTPROMISE',
    );
    expect(extractInviteCode('twin_GOLDENHOURSTORY')).toBe('GOLDENHOURSTORY');
    expect(extractInviteCode('our midnight story')).toBe('our midnight story');
  });

  it('rebrands Sidebar, TopBar, RoomsListPage, RoomPage, and MiniPlayer from Jam to Twin', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(Sidebar),
          React.createElement(TopBar),
          React.createElement(RoomsListPage),
        ),
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Private Twin');
    expect(container.textContent).toContain('Start a Twin');
    expect(container.textContent).toContain('Join Twin');
    expect(container.textContent).not.toMatch(/\bPrivate Jam\b/);
    expect(container.textContent).not.toMatch(/\bStart a Jam\b/);
    expect(container.textContent).not.toMatch(/\bJoin Jam\b/);

    // MiniPlayer shows Twin badge when active in a Twin session
    await act(async () => {
      useRoomStore.getState().setRoom({
        id: 'room-1',
        title: 'Midnight',
        status: 'active',
        isPrivate: true,
        maxMembers: 2,
        ownerId: 'u-1',
        hostId: 'u-1',
        inviteCode: 'OURMIDNIGHTSTORY',
      } as any);
      useRoomStore.getState().setJoined(true);
      usePlayerStore.getState().setCurrentTrack({
        id: 't-1',
        trackId: 't-1',
        title: 'Track 1',
        artist: 'Artist 1',
        durationSec: 180,
      });
      root.render(React.createElement(MemoryRouter, null, React.createElement(MiniPlayer)));
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Twin');
    expect(container.textContent).not.toMatch(/\bJam\b/);

    // RoomPage shows Twin phrase strip and Twin actions instead of Jam copy
    vi.spyOn(roomsApi, 'getRoomById').mockResolvedValue({
      id: 'room-1',
      title: 'Velvet Duet',
      status: 'active',
      isPrivate: true,
      maxMembers: 2,
      ownerId: 'u-1',
      hostId: 'u-1',
      inviteCode: 'OURMIDNIGHTSTORY',
      inviteUrl: 'https://t.me/afterhours_bot?startapp=twin_OURMIDNIGHTSTORY',
      members: [{ userId: 'u-1', displayName: 'Alex', role: 'host' }],
    } as any);

    await act(async () => {
      usePlayerStore.getState().reset();
      root.render(
        React.createElement(
          MemoryRouter,
          { key: 'room-page-router', initialEntries: ['/twin/room-1'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/twin/:id',
              element: React.createElement(RoomPage),
            }),
          ),
        ),
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.textContent).toContain('Phrase:');
    expect(container.textContent).toContain('OURMIDNIGHTSTORY');
    expect(container.textContent).toContain('Copy Twin Link');
    expect(container.textContent).toContain('Ready to Twin');
    expect(container.textContent).toContain('End Twin');
    expect(container.textContent).not.toMatch(/\bReady to Jam\b/);
    expect(container.textContent).not.toMatch(/\bEnd Jam\b/);
  });

  it('exposes visible Twin entry button in FullPlayer utility bar that opens Twin session modal without disrupting personal playback', async () => {
    await act(async () => {
      usePlayerStore.getState().setFullPlayerOpen(true);
      usePlayerStore.getState().setCurrentTrack({
        id: 'track-solo-1',
        trackId: 'track-solo-1',
        title: 'Solo Track',
        artist: 'Solo Artist',
        durationSec: 210,
      });
      usePlayerStore.getState().setPlaybackState('playing');
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(FullPlayer),
        ),
      );
      await Promise.resolve();
    });

    const twinBtn = container.querySelector('[data-testid="fullplayer-twin-btn"]') as HTMLButtonElement;
    expect(twinBtn).not.toBeNull();
    expect(twinBtn.textContent).toContain('Twin');

    await act(async () => {
      twinBtn.click();
      await Promise.resolve();
    });

    const modal = container.querySelector('[data-testid="twin-session-modal"]');
    expect(modal).not.toBeNull();
    // Active personal playback must NOT be dropped or stopped when opening Twin modal
    expect(usePlayerStore.getState().currentTrack?.trackId).toBe('track-solo-1');
    expect(usePlayerStore.getState().playbackState).toBe('playing');
  });

  it('supports custom phrase normalization, weak-phrase warnings, theme selection, and join submission inside TwinModal', async () => {
    const createSpy = vi.spyOn(playbackService, 'createRoomWithHandoff').mockResolvedValue({
      id: 'twin-room-custom',
      title: 'Midnight Vinyl',
      status: 'active',
      isPrivate: true,
      maxMembers: 2,
      ownerId: 'u-1',
      hostId: 'u-1',
      inviteCode: 'OURMIDNIGHTCOFFEE',
      inviteUrl: 'https://t.me/afterhours_bot?startapp=twin_OURMIDNIGHTCOFFEE',
      members: [{ userId: 'u-1', displayName: 'Alex', role: 'host' }],
    } as any);

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(TwinModal, { isOpen: true, onClose: vi.fn() }),
        ),
      );
      await Promise.resolve();
    });

    // Select Late Night vibe before switching to custom phrase
    const lateNightBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Late Night',
    ) as HTMLButtonElement;
    expect(lateNightBtn).toBeTruthy();
    act(() => {
      lateNightBtn.click();
    });

    // Enable custom phrase mode
    const toggleCustomBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Write custom phrase'),
    ) as HTMLButtonElement;
    expect(toggleCustomBtn).toBeTruthy();
    act(() => {
      toggleCustomBtn.click();
    });

    const customInput = container.querySelector('#twin-custom-phrase-input') as HTMLInputElement;
    expect(customInput).not.toBeNull();

    // Weak phrase shows client-side warning
    act(() => {
      setNativeInputValue(customInput, 'iloveyou');
    });
    expect(container.textContent).toContain('weak');

    // Meaningful custom phrase normalizes cleanly without random suffix and discloses host approval
    act(() => {
      setNativeInputValue(customInput, 'our midnight coffee');
    });
    expect(container.textContent).toContain('OURMIDNIGHTCOFFEE');
    expect(container.textContent).toContain('host approval');

    const submitBtn = container.querySelector('[data-testid="twin-create-submit-btn"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      submitBtn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isPrivate: true,
        maxMembers: 2,
        codeTheme: 'late_night',
        customCode: 'OURMIDNIGHTCOFFEE',
      }),
    );
    expect(container.querySelector('[data-testid="twin-active-code"]')?.textContent).toBe(
      'OURMIDNIGHTCOFFEE',
    );
  });

  it('normalizes pasted Twin deep links or phrases on Join tab and preserves personal playback on join error', async () => {
    const joinSpy = vi
      .spyOn(roomsApi, 'joinByInvite')
      .mockRejectedValueOnce(new Error('Twin invite not found or expired.'));

    await act(async () => {
      usePlayerStore.getState().setCurrentTrack({
        id: 'track-solo-2',
        trackId: 'track-solo-2',
        title: 'Keep Playing',
        artist: 'Solo',
        durationSec: 195,
      });
      usePlayerStore.getState().setPlaybackState('playing');
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(TwinModal, { isOpen: true, onClose: vi.fn() }),
        ),
      );
      await Promise.resolve();
    });

    const joinTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Join Twin',
    ) as HTMLButtonElement;
    act(() => {
      joinTabBtn.click();
    });

    const joinInput = container.querySelector('#twin-modal-join-input') as HTMLInputElement;
    act(() => {
      setNativeInputValue(joinInput, 'https://t.me/afterhours_bot?startapp=twin_OURSTARLIGHTPROMISE');
    });

    const submitBtn = container.querySelector('[data-testid="twin-join-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(joinSpy).toHaveBeenCalledWith('OURSTARLIGHTPROMISE');
    // Personal playback remains completely untouched after failed join
    expect(usePlayerStore.getState().currentTrack?.trackId).toBe('track-solo-2');
    expect(usePlayerStore.getState().playbackState).toBe('playing');
  });

  it('displays pending host approval state for custom phrases and allows Host Approve/Decline in RoomPage', async () => {
    vi.spyOn(roomsApi, 'joinByInvite').mockResolvedValueOnce({
      joinStatus: 'pending_approval',
      requestId: 'req-123',
      roomId: 'room-custom-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(TwinModal, { isOpen: true, onClose: vi.fn() }),
        ),
      );
      await Promise.resolve();
    });

    const joinTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Join Twin',
    ) as HTMLButtonElement;
    act(() => {
      joinTabBtn.click();
    });

    const joinInput = container.querySelector('#twin-modal-join-input') as HTMLInputElement;
    act(() => {
      setNativeInputValue(joinInput, 'OURMIDNIGHTSONG');
    });

    const submitBtn = container.querySelector('[data-testid="twin-join-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const pendingBanner = container.querySelector('[data-testid="twin-modal-pending-banner"]');
    expect(pendingBanner).not.toBeNull();
    expect(pendingBanner?.textContent).toContain('Waiting for host approval');

    // Host approval panel in RoomPage
    vi.spyOn(roomsApi, 'getRoomById').mockResolvedValue({
      id: 'room-custom-1',
      title: 'Private Night',
      status: 'active',
      isPrivate: true,
      maxMembers: 2,
      ownerId: 'u-1',
      hostId: 'u-1',
      inviteCode: 'OURMIDNIGHTSONG',
      isCustomInvite: true,
      members: [{ userId: 'u-1', displayName: 'Alex', role: 'owner' }],
    } as any);
    vi.spyOn(roomsApi, 'getJoinRequests').mockResolvedValue([
      {
        id: 'req-123',
        roomId: 'room-custom-1',
        requesterUserId: 'guest-99',
        requester: { id: 'guest-99', profile: { displayName: 'Maya' } } as any,
        status: 'pending',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    ]);
    const approveSpy = vi.spyOn(roomsApi, 'approveJoinRequest').mockResolvedValueOnce({
      id: 'req-123',
      roomId: 'room-custom-1',
      requesterUserId: 'guest-99',
      status: 'approved',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { key: 'approval-room-router', initialEntries: ['/twin/room-custom-1'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/twin/:id',
              element: React.createElement(RoomPage),
            }),
          ),
        ),
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const approvalPanel = container.querySelector('[data-testid="twin-join-requests-panel"]');
    expect(approvalPanel).not.toBeNull();
    expect(approvalPanel?.textContent).toContain('Maya wants to join');

    const approveBtn = container.querySelector('[data-testid="twin-approve-request-btn"]') as HTMLButtonElement;
    expect(approveBtn).not.toBeNull();
    await act(async () => {
      approveBtn.click();
      await Promise.resolve();
    });
    expect(approveSpy).toHaveBeenCalledWith('room-custom-1', 'req-123');
  });
});
