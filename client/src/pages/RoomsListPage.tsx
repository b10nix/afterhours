/**
 * Jam Hub Page (/jam)
 * Invite-only, private 2-person Spotify Jam entry point.
 * Public room directory and browsing are completely removed.
 */

import { useState, useEffect, useCallback, FC, FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Radio, Plus, Link2, ArrowRight, Disc3, Lock, Clock } from 'lucide-react';
import { isPendingJoinTwinResponse, roomsApi } from '../api/rooms.api';
import { audioEngine } from '../audio';
import { playbackService } from '../services/playback.service';
import { TwinCodeTheme, RoomDto } from '../types/api.types';
import {
  TWIN_THEME_OPTIONS,
  extractTwinInviteCode,
  validateCustomTwinPhraseInput,
} from '../utils/twin-phrase';
import { useAuthStore } from '../stores/auth.store';
import { useRoomStore } from '../stores/room.store';
import { useUiStore } from '../stores/ui.store';
import { Button } from '../components/common/Button';
import { Modal } from '../components/common/Modal';

export const ADMIN_LOGIN_TRIGGER = 'BENTENNYSON';

export function isAdminLoginTrigger(rawInput: string): boolean {
  return (rawInput || '').trim().toUpperCase() === ADMIN_LOGIN_TRIGGER;
}

export function extractInviteCode(rawInput: string): string {
  return extractTwinInviteCode(rawInput);
}

export const RoomsListPage: FC = () => {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuthStore();
  const storeRoom = useRoomStore((s) => s.room);
  const { activeModal, openModal, closeModal, showToast } = useUiStore();

  const [activeJam, setActiveJam] = useState<RoomDto | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [isJoining, setIsJoining] = useState(false);

  const [createTitle, setCreateTitle] = useState('');
  const [selectedTheme, setSelectedTheme] = useState<TwinCodeTheme>('mixed');
  const [useCustomPhrase, setUseCustomPhrase] = useState(false);
  const [customPhraseInput, setCustomPhraseInput] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [pendingRequest, setPendingRequest] = useState<{
    requestId: string;
    roomId: string;
    expiresAt: string;
  } | null>(null);

  const fetchActiveJam = useCallback(async () => {
    if (!isAuthenticated) {
      setActiveJam(null);
      return;
    }
    setIsLoading(true);
    try {
      const jam = await roomsApi.getUserActiveRoom();
      setActiveJam(jam && jam.status !== 'closed' ? jam : null);
    } catch {
      setActiveJam(null);
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void fetchActiveJam();
  }, [fetchActiveJam, storeRoom?.id]);

  const handleOpenCreateModal = () => {
    if (!isAuthenticated) {
      openModal('telegram-login');
      return;
    }
    setCreateTitle('');
    setUseCustomPhrase(false);
    setCustomPhraseInput('');
    openModal('create-room');
  };

  const handleStartJamQuick = async (customTitle?: string) => {
    if (!isAuthenticated) {
      openModal('telegram-login');
      return;
    }

    const customCheck = useCustomPhrase ? validateCustomTwinPhraseInput(customPhraseInput) : null;
    if (useCustomPhrase && activeModal === 'create-room' && customCheck && !customCheck.valid) {
      showToast(customCheck.error || 'Enter a valid custom Twin phrase.', 'error');
      return;
    }

    audioEngine.unlockAudioContext?.();
    setIsCreating(true);
    try {
      const newJam = await playbackService.createRoomWithHandoff({
        title: (customTitle || '').trim() || 'Twin Session',
        isPrivate: true,
        maxMembers: 2,
        codeTheme: selectedTheme,
        ...(useCustomPhrase && activeModal === 'create-room' && customCheck?.valid
          ? { customCode: customCheck.normalized }
          : {}),
      });
      if (activeModal === 'create-room') {
        closeModal(true);
      }
      showToast('Private Twin started!', 'success');
      navigate(`/jam/${newJam.id}`, { replace: true });
    } catch (err: any) {
      showToast(err?.response?.data?.message || err?.message || 'Failed to start Twin', 'error');
    } finally {
      setIsCreating(false);
    }
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await handleStartJamQuick(createTitle);
  };

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (isAdminLoginTrigger(inviteInput)) {
      setInviteInput('');
      navigate('/admin/login');
      return;
    }

    if (!isAuthenticated) {
      openModal('telegram-login');
      return;
    }

    const code = extractInviteCode(inviteInput);
    if (!code) {
      showToast('Enter a Twin phrase, invite code, or link.', 'info');
      return;
    }

    audioEngine.unlockAudioContext?.();
    setIsJoining(true);
    try {
      const result = await roomsApi.joinByInvite(code);
      if (isPendingJoinTwinResponse(result)) {
        setPendingRequest({
          requestId: result.requestId,
          roomId: result.roomId,
          expiresAt: result.expiresAt,
        });
        showToast('Custom phrase request sent. Waiting for host approval.', 'info');
        return;
      }
      await playbackService.hydrateJoinedJam(result);
      showToast(`Joined "${result.title}"`, 'success');
      navigate(`/jam/${result.id}`);
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        'Could not join Twin with that invite.';
      showToast(Array.isArray(msg) ? msg[0] : msg, 'error');
    } finally {
      setIsJoining(false);
    }
  };

  useEffect(() => {
    if (!pendingRequest) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const snapshot = await roomsApi.getMyJoinRequestStatus(pendingRequest.requestId);
        if (cancelled) return;
        if (snapshot.status === 'approved' && snapshot.room) {
          setPendingRequest(null);
          await playbackService.hydrateJoinedJam(snapshot.room);
          if (cancelled) return;
          showToast(`Joined "${snapshot.room.title}"`, 'success');
          navigate(`/jam/${snapshot.room.id}`);
        } else if (snapshot.status === 'rejected') {
          setPendingRequest(null);
          showToast('The Twin host declined your request to join.', 'error');
        } else if (snapshot.status === 'expired' || snapshot.status === 'cancelled') {
          setPendingRequest(null);
          showToast('This Twin join request expired or ended.', 'info');
        }
      } catch {
        // Keep waiting until expiry or user cancel
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pendingRequest, navigate, showToast]);

  const currentJam =
    storeRoom && storeRoom.status !== 'closed' ? storeRoom : activeJam;

  return (
    <div className="max-w-xl mx-auto space-y-6 animate-in fade-in duration-200 pb-8">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1
            className="text-2xl sm:text-3xl font-bold font-editorial-display tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Private Twin
          </h1>
          <p className="text-xs sm:text-sm font-editorial-serif mt-0.5" style={{ color: 'var(--text-secondary)' }}>
            Invite-only synchronized listening for two.
          </p>
        </div>

        <span
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: 'var(--border-width) solid var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          <Lock className="w-3 h-3" style={{ color: 'var(--jam-indicator)' }} />
          <span>2 max</span>
        </span>
      </div>

      {/* Active Twin Resume Card */}
      {!isLoading && currentJam && (
        <div
          className="theme-card p-4 sm:p-5 flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--jam-indicator)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--jam-soft)', color: 'var(--jam-indicator)' }}
            >
              <Radio className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div
                className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--jam-indicator)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--jam-indicator)' }} />
                <span>Active Twin</span>
              </div>
              <h2 className="text-sm sm:text-base font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                {currentJam.title}
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {currentJam.members?.length || 1}/2 in session
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate(`/jam/${currentJam.id}`)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold shrink-0"
            style={{
              backgroundColor: 'var(--jam-indicator)',
              color: '#FFFDF9',
            }}
          >
            <span>Open Twin</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Primary Action: Start a Twin */}
      <div className="theme-card p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <Disc3 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
              Start a Twin
            </h2>
            <p className="text-xs font-editorial-serif mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Create a private session with a memorable phrase and share the Telegram invite link.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleStartJamQuick()}
            disabled={isCreating}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold theme-btn-primary disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{isCreating ? 'Starting...' : 'Start a Twin'}</span>
          </button>

          <button
            type="button"
            onClick={handleOpenCreateModal}
            disabled={isCreating}
            className="inline-flex items-center justify-center px-4 py-2.5 rounded-full text-xs font-semibold transition-colors"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: 'var(--border-width) solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Custom Phrase &amp; Name
          </button>
        </div>
      </div>

      {/* Secondary Action: Join via Phrase, Code or Link */}
      <form
        onSubmit={handleJoinSubmit}
        className="theme-card-soft p-5 sm:p-6 space-y-4"
      >
        <div className="flex items-start gap-3.5">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <Link2 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
              Join with Invite
            </h2>
            <p className="text-xs font-editorial-serif mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              Paste a Telegram invite link or enter the Twin phrase from your friend.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <input
            id="jam-invite-input"
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={inviteInput}
            onChange={(e) => setInviteInput(e.target.value)}
            placeholder="Paste link or enter Twin phrase"
            className="w-full sm:flex-1 h-12 px-4 rounded-xl text-sm font-mono theme-input"
          />
          <button
            type="submit"
            disabled={isJoining || !inviteInput.trim()}
            className="w-full sm:w-auto h-12 px-6 rounded-full text-sm font-bold theme-btn-primary disabled:opacity-40 shrink-0"
          >
            {isJoining ? 'Joining...' : 'Join Twin'}
          </button>
        </div>

        {pendingRequest && (
          <div
            data-testid="twin-pending-approval-banner"
            className="p-3.5 rounded-xl flex items-center justify-between gap-3 text-xs"
            style={{
              backgroundColor: 'var(--jam-soft)',
              border: '1px solid var(--jam-indicator)',
              color: 'var(--text-primary)',
            }}
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Clock className="w-4 h-4 shrink-0 animate-pulse" style={{ color: 'var(--jam-indicator)' }} />
              <span>Waiting for host approval to enter this Twin...</span>
            </span>
            <button
              type="button"
              onClick={() => setPendingRequest(null)}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </form>

      {/* Named & Custom Twin Modal */}
      <Modal
        isOpen={activeModal === 'create-room'}
        onClose={() => closeModal()}
        title="Start a Private Twin"
        description="Invite-only synchronized listening for up to 2 participants."
        size="md"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="room-title"
              className="block text-xs font-semibold uppercase tracking-wider mb-1.5"
              style={{ color: 'var(--text-secondary)' }}
            >
              Twin Name (optional)
            </label>
            <input
              id="room-title"
              type="text"
              placeholder="e.g. Late Night Vinyl"
              value={createTitle}
              onChange={(e) => setCreateTitle(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl theme-input text-sm font-medium"
            />
          </div>

          {!useCustomPhrase && (
            <div className="space-y-1.5">
              <span
                className="block text-xs font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-secondary)' }}
              >
                Phrase Vibe
              </span>
              <div className="flex flex-wrap gap-1.5">
                {TWIN_THEME_OPTIONS.map((t) => {
                  const active = selectedTheme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTheme(t.id)}
                      className="px-2.5 py-1 rounded-full text-xs font-medium transition-colors"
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
                Twin Phrase
              </span>
              <button
                type="button"
                onClick={() => setUseCustomPhrase((p) => !p)}
                className="text-xs font-semibold hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {useCustomPhrase ? 'Auto-generate meaningful phrase' : 'Write custom phrase'}
              </button>
            </div>
            {useCustomPhrase && (() => {
              const validation = validateCustomTwinPhraseInput(customPhraseInput);
              return (
                <div className="space-y-1.5">
                  <input
                    id="custom-twin-phrase"
                    type="text"
                    placeholder="e.g. our midnight coffee shop"
                    value={customPhraseInput}
                    onChange={(e) => setCustomPhraseInput(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl theme-input text-sm font-mono"
                  />
                  {customPhraseInput.trim() && (
                    <div className="flex items-center justify-between text-[11px]">
                      {validation.valid ? (
                        <>
                          <span className="font-mono" style={{ color: 'var(--text-muted)' }}>
                            Code: {validation.normalized}
                          </span>
                          <span
                            className="font-semibold capitalize"
                            style={{
                              color:
                                validation.strength?.level === 'weak'
                                  ? 'var(--danger)'
                                  : 'var(--jam-indicator)',
                            }}
                          >
                            {validation.strength?.level}
                          </span>
                        </>
                      ) : (
                        <span style={{ color: 'var(--danger)' }}>{validation.error}</span>
                      )}
                    </div>
                  )}
                  {validation.valid && validation.strength?.warning ? (
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {validation.strength.warning}
                    </p>
                  ) : (
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Custom phrases require your approval before admitting guests.
                    </p>
                  )}
                </div>
              );
            })()}
          </div>

          <div
            className="flex items-center justify-between p-3.5 rounded-xl text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            <span className="flex items-center gap-2 font-medium" style={{ color: 'var(--text-primary)' }}>
              <Lock className="w-3.5 h-3.5" style={{ color: 'var(--jam-indicator)' }} />
              <span>Private · Invite Only</span>
            </span>
            <span className="font-mono">Max 2 people</span>
          </div>

          <div
            className="flex justify-end gap-2.5 pt-3 border-t"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={() => closeModal()}
              disabled={isCreating}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              isLoading={isCreating}
            >
              Start a Twin
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default RoomsListPage;
