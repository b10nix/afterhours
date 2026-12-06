import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  Clock,
  Copy,
  Link2,
  Lock,
  Radio,
  RefreshCw,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { isPendingJoinTwinResponse, roomsApi } from '../../api/rooms.api';
import { roomSocket } from '../../realtime/room-socket';
import { audioEngine } from '../../audio';
import { playbackService } from '../../services/playback.service';
import { useAuthStore } from '../../stores/auth.store';
import { usePlayerStore } from '../../stores/player.store';
import { useRoomStore } from '../../stores/room.store';
import { useUiStore } from '../../stores/ui.store';
import type { RoomDto, RoomJoinRequestDto, TwinCodeTheme } from '../../types/api.types';
import { WsEvent } from '../../types/ws.types';
import {
  TWIN_THEME_OPTIONS,
  extractTwinInviteCode,
  validateCustomTwinPhraseInput,
} from '../../utils/twin-phrase';

export interface TwinModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TwinModal: React.FC<TwinModalProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const storeRoom = useRoomStore((s) => s.room);
  const isJoined = useRoomStore((s) => s.isJoined);
  const setRoom = useRoomStore((s) => s.setRoom);
  const openModal = useUiStore((s) => s.openModal);
  const showToast = useUiStore((s) => s.showToast);

  const [tab, setTab] = useState<'create' | 'join'>('create');
  const [titleInput, setTitleInput] = useState('');
  const [selectedTheme, setSelectedTheme] = useState<TwinCodeTheme>('mixed');
  const [useCustomPhrase, setUseCustomPhrase] = useState(false);
  const [customPhraseInput, setCustomPhraseInput] = useState('');
  const [joinInput, setJoinInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [discoveredRoom, setDiscoveredRoom] = useState<RoomDto | null>(null);
  const [pendingJoin, setPendingJoin] = useState<{
    requestId: string;
    roomId: string;
    expiresAt: string;
  } | null>(null);
  const [pendingRequests, setPendingRequests] = useState<RoomJoinRequestDto[]>([]);
  const [decidingRequestId, setDecidingRequestId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !isAuthenticated || (storeRoom && storeRoom.status !== 'closed' && isJoined)) {
      setDiscoveredRoom(null);
      return;
    }
    let cancelled = false;
    roomsApi
      .getUserActiveRoom()
      .then((room) => {
        if (!cancelled && room && room.status !== 'closed') {
          setDiscoveredRoom(room);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, isAuthenticated, storeRoom, isJoined]);

  useEffect(() => {
    const activeRoom =
      storeRoom && storeRoom.status !== 'closed' && isJoined
        ? storeRoom
        : discoveredRoom && discoveredRoom.status !== 'closed'
          ? discoveredRoom
          : null;
    if (!isOpen || !activeRoom || !user || (activeRoom.ownerId !== user.id && activeRoom.hostId !== user.id)) {
      setPendingRequests([]);
      return;
    }
    let cancelled = false;
    const loadRequests = () => {
      roomsApi
        .getJoinRequests(activeRoom.id)
        .then((reqs) => {
          if (!cancelled) setPendingRequests(Array.isArray(reqs) ? reqs : []);
        })
        .catch(() => {});
    };
    loadRequests();
    const unsub = roomSocket.onSystemEvent((event, data) => {
      if (
        (event === WsEvent.JoinRequestPending || event === WsEvent.JoinRequestResolved) &&
        (!data?.roomId || data.roomId === activeRoom.id)
      ) {
        loadRequests();
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [isOpen, storeRoom, isJoined, discoveredRoom, user]);

  useEffect(() => {
    if (!isOpen || !pendingJoin) return;
    let cancelled = false;
    const checkStatus = async () => {
      try {
        const snapshot = await roomsApi.getMyJoinRequestStatus(pendingJoin.requestId);
        if (cancelled) return;
        if (snapshot.status === 'approved' && snapshot.room) {
          setPendingJoin(null);
          await playbackService.hydrateJoinedJam(snapshot.room);
          if (cancelled) return;
          showToast(`Joined "${snapshot.room.title}"`, 'success');
          onClose();
          usePlayerStore.getState().setFullPlayerOpen(false);
          navigate(`/jam/${snapshot.room.id}`);
        } else if (snapshot.status === 'rejected') {
          setPendingJoin(null);
          showToast('The Twin host declined your request to join.', 'error');
        } else if (snapshot.status === 'expired' || snapshot.status === 'cancelled') {
          setPendingJoin(null);
          showToast('This Twin join request expired or the session ended.', 'info');
        }
      } catch {
        // Keep waiting cleanly
      }
    };
    const timer = window.setInterval(() => {
      void checkStatus();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, pendingJoin, navigate, onClose, showToast]);

  if (!isOpen) return null;

  const activeTwin =
    storeRoom && storeRoom.status !== 'closed' && isJoined
      ? storeRoom
      : discoveredRoom && discoveredRoom.status !== 'closed'
        ? discoveredRoom
        : null;

  const isHostOrOwner = Boolean(
    activeTwin &&
      user &&
      (activeTwin.ownerId === user.id || activeTwin.hostId === user.id),
  );

  const customValidation = useCustomPhrase
    ? validateCustomTwinPhraseInput(customPhraseInput)
    : null;

  const handleStartTwin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onClose();
      openModal('telegram-login');
      return;
    }
    if (useCustomPhrase && customValidation && !customValidation.valid) {
      showToast(customValidation.error || 'Enter a valid custom Twin phrase.', 'error');
      return;
    }

    audioEngine.unlockAudioContext?.();
    setIsSubmitting(true);
    try {
      const created = await playbackService.createRoomWithHandoff({
        title: titleInput.trim() || 'Twin Session',
        isPrivate: true,
        maxMembers: 2,
        codeTheme: selectedTheme,
        ...(useCustomPhrase && customValidation?.valid
          ? { customCode: customValidation.normalized }
          : {}),
      });
      setDiscoveredRoom(created);
      showToast('Twin session ready!', 'success');
    } catch (err: any) {
      const msg =
        err?.response?.data?.message || err?.message || 'Failed to start Twin session.';
      showToast(Array.isArray(msg) ? msg[0] : msg, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleJoinTwin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onClose();
      openModal('telegram-login');
      return;
    }
    const code = extractTwinInviteCode(joinInput);
    if (!code) {
      showToast('Enter a Twin phrase or invite link.', 'info');
      return;
    }
    audioEngine.unlockAudioContext?.();
    setIsSubmitting(true);
    try {
      const result = await roomsApi.joinByInvite(code);
      if (isPendingJoinTwinResponse(result)) {
        setPendingJoin({
          requestId: result.requestId,
          roomId: result.roomId,
          expiresAt: result.expiresAt,
        });
        showToast('Custom phrase request sent. Waiting for host approval.', 'info');
        return;
      }
      await playbackService.hydrateJoinedJam(result);
      showToast(`Joined "${result.title}"`, 'success');
      onClose();
      usePlayerStore.getState().setFullPlayerOpen(false);
      navigate(`/jam/${result.id}`);
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        'Could not join Twin with that code.';
      showToast(Array.isArray(msg) ? msg[0] : msg, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyPhrase = async () => {
    if (!activeTwin?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(activeTwin.inviteCode);
      setCopiedCode(true);
      showToast(`Twin code copied: ${activeTwin.inviteCode}`, 'success');
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      showToast(`Twin code: ${activeTwin.inviteCode}`, 'info');
    }
  };

  const handleCopyLink = async () => {
    if (!activeTwin?.inviteUrl) {
      await handleCopyPhrase();
      return;
    }
    try {
      await navigator.clipboard.writeText(activeTwin.inviteUrl);
      setCopiedLink(true);
      showToast('Telegram Twin invite link copied!', 'success');
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      showToast('Unable to copy invite link automatically.', 'error');
    }
  };

  const handleRegeneratePhrase = async () => {
    if (!activeTwin || !isHostOrOwner) return;
    setIsRegenerating(true);
    try {
      const updated = await roomsApi.regenerateInvite(activeTwin.id, undefined, {
        codeTheme: selectedTheme,
      });
      setRoom(updated);
      setDiscoveredRoom(updated);
      showToast('New Twin phrase ready.', 'success');
    } catch (err: any) {
      showToast(
        err?.response?.data?.message || err?.message || 'Failed to regenerate Twin phrase.',
        'error',
      );
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleOpenRoom = () => {
    if (!activeTwin) return;
    onClose();
    usePlayerStore.getState().setFullPlayerOpen(false);
    navigate(`/jam/${activeTwin.id}`);
  };

  return (
    <div
      className="fixed inset-0 z-modal flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ backgroundColor: 'var(--bg-overlay)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="twin-modal-heading"
        data-testid="twin-session-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] p-5 space-y-4 max-h-[88vh] overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--modal-shadow)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--jam-soft)',
                color: 'var(--jam-indicator)',
              }}
            >
              <Users className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3
                id="twin-modal-heading"
                className="text-base font-bold font-editorial-display truncate"
              >
                {activeTwin ? activeTwin.title : 'Listen in Twin'}
              </h3>
              <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                {activeTwin
                  ? `${activeTwin.members?.length || 1}/2 connected · Private synchronized listening`
                  : 'Private synchronized listening for two'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Twin dialog"
            className="p-1.5 rounded-full hover:bg-[var(--bg-active)] transition-colors"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {activeTwin ? (
          <div className="space-y-4">
            <div
              className="p-3.5 rounded-2xl space-y-2.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-default)',
              }}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--jam-indicator)' }}>
                  <Radio className="w-3.5 h-3.5" />
                  <span>Twin Phrase</span>
                </span>
                <span className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                  <Lock className="w-3 h-3" />
                  <span>2 Max</span>
                </span>
              </div>

              <div
                data-testid="twin-active-code"
                className="font-mono text-sm sm:text-base font-bold tracking-wide break-all py-1"
                style={{ color: 'var(--text-primary)' }}
              >
                {activeTwin.inviteCode}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyPhrase()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? 'Copied' : 'Copy Code'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold theme-btn-primary"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                  <span>{copiedLink ? 'Copied Link' : 'Copy Telegram Link'}</span>
                </button>

                {isHostOrOwner && (
                  <button
                    type="button"
                    onClick={() => void handleRegeneratePhrase()}
                    disabled={isRegenerating}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRegenerating ? 'animate-spin' : ''}`} />
                    <span>New Phrase</span>
                  </button>
                )}
              </div>
            </div>

            {isHostOrOwner && pendingRequests.length > 0 && (
              <div
                data-testid="twin-modal-join-requests"
                className="p-3 rounded-2xl space-y-2"
                style={{
                  backgroundColor: 'var(--jam-soft)',
                  border: '1px solid var(--jam-indicator)',
                }}
              >
                <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--jam-indicator)' }}>
                  Approval Required ({pendingRequests.length})
                </div>
                {pendingRequests.map((req) => {
                  const name =
                    req.requester?.profile?.displayName ||
                    req.requester?.profile?.username ||
                    'Guest Listener';
                  return (
                    <div key={req.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {name} wants to join
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={decidingRequestId === req.id}
                          onClick={() => {
                            setDecidingRequestId(req.id);
                            void roomsApi
                              .approveJoinRequest(activeTwin.id, req.id)
                              .then(() => {
                                setPendingRequests((prev) => prev.filter((r) => r.id !== req.id));
                                showToast('Guest approved and added to Twin.', 'success');
                              })
                              .catch((err: any) => {
                                showToast(err?.response?.data?.message || 'Failed to approve guest.', 'error');
                              })
                              .finally(() => setDecidingRequestId(null));
                          }}
                          className="px-2.5 py-1 rounded-full text-[11px] font-bold theme-btn-primary"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={decidingRequestId === req.id}
                          onClick={() => {
                            setDecidingRequestId(req.id);
                            void roomsApi
                              .rejectJoinRequest(activeTwin.id, req.id)
                              .then(() => {
                                setPendingRequests((prev) => prev.filter((r) => r.id !== req.id));
                                showToast('Join request declined.', 'info');
                              })
                              .finally(() => setDecidingRequestId(null));
                          }}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            border: '1px solid var(--border-default)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          Decline
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-full text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                Keep Listening Here
              </button>
              <button
                type="button"
                data-testid="twin-open-room-btn"
                onClick={handleOpenRoom}
                className="px-5 py-2 rounded-full text-xs font-bold theme-btn-primary"
              >
                Open Twin Room
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Switch between Start / Join without dropping solo playback */}
            <div
              className="grid grid-cols-2 p-1 rounded-full gap-1"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-default)',
              }}
            >
              <button
                type="button"
                onClick={() => setTab('create')}
                className="py-1.5 rounded-full text-xs font-semibold transition-all"
                style={
                  tab === 'create'
                    ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                Start Twin
              </button>
              <button
                type="button"
                onClick={() => setTab('join')}
                className="py-1.5 rounded-full text-xs font-semibold transition-all"
                style={
                  tab === 'join'
                    ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                Join Twin
              </button>
            </div>

            {tab === 'create' ? (
              <form onSubmit={(e) => void handleStartTwin(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="twin-modal-title"
                    className="block text-[11px] font-semibold uppercase tracking-wider mb-1"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Session Name (optional)
                  </label>
                  <input
                    id="twin-modal-title"
                    type="text"
                    placeholder="e.g. Midnight Vinyl"
                    value={titleInput}
                    onChange={(e) => setTitleInput(e.target.value)}
                    className="w-full h-10 px-3.5 rounded-xl theme-input text-sm"
                  />
                </div>

                {!useCustomPhrase && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                      <span>Phrase Vibe</span>
                      <span className="inline-flex items-center gap-1 font-normal normal-case" style={{ color: 'var(--text-muted)' }}>
                        <Sparkles className="w-3 h-3" />
                        No random suffixes
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {TWIN_THEME_OPTIONS.map((t) => {
                        const active = selectedTheme === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setSelectedTheme(t.id)}
                            title={t.hint}
                            className="px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors"
                            style={
                              active
                                ? {
                                    backgroundColor: 'var(--jam-soft)',
                                    color: 'var(--jam-indicator)',
                                    border: '1px solid var(--jam-indicator)',
                                  }
                                : {
                                    backgroundColor: 'var(--bg-elevated)',
                                    color: 'var(--text-secondary)',
                                    border: '1px solid var(--border-default)',
                                  }
                            }
                          >
                            {t.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Invite phrase
                    </span>
                    <button
                      type="button"
                      onClick={() => setUseCustomPhrase((prev) => !prev)}
                      className="text-xs font-semibold hover:underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      {useCustomPhrase ? 'Auto-generate phrase' : 'Write custom phrase'}
                    </button>
                  </div>

                  {useCustomPhrase && (
                    <div className="space-y-1.5">
                      <input
                        id="twin-custom-phrase-input"
                        type="text"
                        placeholder="e.g. our midnight coffee shop"
                        value={customPhraseInput}
                        onChange={(e) => setCustomPhraseInput(e.target.value)}
                        className="w-full h-10 px-3.5 rounded-xl theme-input text-sm font-mono"
                      />
                      {customPhraseInput.trim() && customValidation && (
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          {customValidation.valid ? (
                            <>
                              <span className="font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                                Code: {customValidation.normalized}
                              </span>
                              <span
                                className="shrink-0 font-semibold capitalize"
                                style={{
                                  color:
                                    customValidation.strength?.level === 'weak'
                                      ? 'var(--danger)'
                                      : 'var(--jam-indicator)',
                                }}
                              >
                                {customValidation.strength?.level}
                              </span>
                            </>
                          ) : (
                            <span style={{ color: 'var(--danger)' }}>{customValidation.error}</span>
                          )}
                        </div>
                      )}
                      {customValidation?.valid && customValidation.strength?.warning ? (
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {customValidation.strength.warning}
                        </p>
                      ) : (
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Custom phrases require your approval before admitting guests.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  data-testid="twin-create-submit-btn"
                  disabled={isSubmitting || (useCustomPhrase && !customValidation?.valid)}
                  className="w-full py-2.5 rounded-full text-sm font-bold theme-btn-primary disabled:opacity-45"
                >
                  {isSubmitting ? 'Creating Twin...' : 'Create Twin'}
                </button>
              </form>
            ) : (
              <form onSubmit={(e) => void handleJoinTwin(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="twin-modal-join-input"
                    className="block text-[11px] font-semibold uppercase tracking-wider mb-1"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Twin Phrase or Invite Link
                  </label>
                  <input
                    id="twin-modal-join-input"
                    type="text"
                    placeholder="Paste link or enter Twin phrase"
                    value={joinInput}
                    onChange={(e) => setJoinInput(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl theme-input text-sm font-mono"
                  />
                </div>
                <button
                  type="submit"
                  data-testid="twin-join-submit-btn"
                  disabled={isSubmitting || !joinInput.trim()}
                  className="w-full py-2.5 rounded-full text-sm font-bold theme-btn-primary disabled:opacity-45"
                >
                  {isSubmitting ? 'Joining Twin...' : 'Join Twin'}
                </button>
                {pendingJoin && (
                  <div
                    data-testid="twin-modal-pending-banner"
                    className="p-3 rounded-xl flex items-center justify-between gap-2 text-xs"
                    style={{
                      backgroundColor: 'var(--jam-soft)',
                      border: '1px solid var(--jam-indicator)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span className="inline-flex items-center gap-2 font-medium">
                      <Clock className="w-3.5 h-3.5 animate-pulse" style={{ color: 'var(--jam-indicator)' }} />
                      <span>Waiting for host approval...</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setPendingJoin(null)}
                      className="text-[11px] font-semibold hover:underline"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
