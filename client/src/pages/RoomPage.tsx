/**
 * Jam Session Page (/jam/:id)
 * Minimalist Spotify Jam-inspired Private 2-Person Listening View
 */

import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Copy,
  Check,
  Lock,
  Disc3,
  ListMusic,
  LogOut,
  Trash2,
  Loader2,
  AlertCircle,
  Search,
  Compass,
  Link2,
  RefreshCw,
  UserMinus,
  UserPlus,
} from 'lucide-react';
import { useAuthStore } from '../stores/auth.store';
import { useRoomStore } from '../stores/room.store';
import { useRoomSync } from '../hooks/use-room-sync';
import { useAudioPlayer } from '../hooks/use-audio-player';
import { usePlayerStore } from '../stores/player.store';
import { useQueueStore } from '../stores/queue.store';
import { roomsApi } from '../api/rooms.api';
import { playbackService } from '../services/playback.service';
import { roomSocket } from '../realtime/room-socket';
import { useUiStore } from '../stores/ui.store';
import { audioEngine } from '../audio';
import { WsEvent } from '../types';
import { getArtworkImageClass, normalizeTrackMetadata } from '../utils/title-cleaner';

export const RoomPage: React.FC = () => {
  const { id: roomId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const { addToast } = useUiStore();
  const {
    currentTrack,
    playbackState: playerPlaybackState,
    isPlaying,
    isBuffering,
    isAutoplayBlocked,
    setFullPlayerOpen,
    resumeBlockedAudio,
  } = useAudioPlayer();
  const queueCount = useQueueStore((s) =>
    Math.max(0, s.currentIndex >= 0 ? s.items.length - (s.currentIndex + 1) : s.items.length),
  );

  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);

  const {
    room,
    members,
    playbackState,
    connectionStatus,
    isLoading,
    error,
    isOwner,
    refreshRoom,
  } = useRoomSync(roomId, audioEngine);

  // Exit Jam view immediately if Host ends the Jam or removes this Guest
  useEffect(() => {
    const unsub = roomSocket.onSystemEvent((event, data) => {
      if (event === WsEvent.RoomEnded && (!data?.roomId || data.roomId === roomId)) {
        navigate('/jam', { replace: true });
      } else if (
        event === WsEvent.MemberRemoved &&
        data?.userId &&
        currentUser?.id &&
        data.userId === currentUser.id
      ) {
        navigate('/jam', { replace: true });
      }
    });
    return unsub;
  }, [roomId, currentUser?.id, navigate]);

  const inviteUrl = room?.inviteUrl || '';
  const inviteUrlError =
    room?.inviteUrlError ||
    (!inviteUrl && room?.inviteCode
      ? 'Telegram invite link is unavailable. Configure TELEGRAM_BOT_USERNAME on the server.'
      : '');

  const handleCopyInviteCode = async () => {
    if (!room?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(room.inviteCode);
      setCopiedCode(true);
      addToast({ type: 'success', message: 'Invite code copied.' });
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      addToast({ type: 'info', message: `Invite code: ${room.inviteCode}` });
    }
  };

  const handleCopyInviteLink = async () => {
    if (!inviteUrl) {
      addToast({
        type: 'error',
        message: inviteUrlError || 'Telegram invite link is not configured.',
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedLink(true);
      addToast({ type: 'success', message: 'Invite link copied.' });
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      addToast({ type: 'info', message: inviteUrl });
    }
  };

  const handleRegenerateInvite = async () => {
    if (!room) return;
    setIsRegenerating(true);
    try {
      const updated = await roomsApi.regenerateInvite(room.id);
      useRoomStore.getState().setRoom(updated);
      addToast({ type: 'success', message: 'Generated new invite link.' });
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.response?.data?.message || err?.message || 'Could not refresh invite.',
      });
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleRemoveGuest = async (targetUserId: string) => {
    if (!room) return;
    setRemovingUserId(targetUserId);
    try {
      const updated = await roomsApi.removeMember(room.id, targetUserId);
      useRoomStore.getState().setRoom(updated);
      useRoomStore.getState().setMembers(updated.members || []);
      addToast({ type: 'info', message: 'Guest removed from Jam.' });
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.response?.data?.message || err?.message || 'Failed to remove guest.',
      });
    } finally {
      setRemovingUserId(null);
    }
  };

  const handleLeaveJam = async () => {
    setIsLeaving(true);
    try {
      await playbackService.leaveRoom();
      navigate('/jam');
    } finally {
      setIsLeaving(false);
    }
  };

  const handleEndJam = async () => {
    if (!room) return;
    setIsClosing(true);
    try {
      await roomsApi.closeRoom(room.id);
      playbackService.handleJamTerminated(`Ended "${room.title}".`);
      navigate('/jam');
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.response?.data?.message || err?.message || 'Failed to end Jam.',
      });
    } finally {
      setIsClosing(false);
      setConfirmEndOpen(false);
    }
  };

  if (isLoading || (roomId && !room && !error)) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin" style={{ color: 'var(--jam-indicator)' }} />
          <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Connecting to Jam...
          </span>
        </div>
      </div>
    );
  }

  if (error || !room) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full theme-card p-6 text-center flex flex-col items-center gap-4">
          <div
            className="w-11 h-11 rounded-full flex items-center justify-center"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            <AlertCircle className="w-5 h-5" />
          </div>
          <h2 className="text-lg font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
            Jam Unavailable
          </h2>
          <p className="text-sm font-editorial-serif leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {error || 'This Jam requires a valid invite or has been ended by the host.'}
          </p>
          <div className="flex flex-col sm:flex-row w-full gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => refreshRoom()}
              className="flex-1 py-2.5 px-4 rounded-full font-semibold text-sm theme-btn-primary"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => navigate('/jam')}
              className="flex-1 py-2.5 px-4 rounded-full font-semibold text-sm"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: 'var(--border-width) solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              Back to Jam
            </button>
          </div>
        </div>
      </div>
    );
  }

  const fallbackTrack = room.playback?.track;
  const rawTitle = currentTrack?.title || fallbackTrack?.title || playbackState?.title || null;
  const rawArtist =
    currentTrack?.artist ||
    fallbackTrack?.artistName ||
    fallbackTrack?.artist?.name ||
    playbackState?.artist ||
    null;
  const artworkUrl = currentTrack?.artworkUrl || fallbackTrack?.coverUrl || playbackState?.coverUrl || null;
  const hasTrack = Boolean(rawTitle);
  const cleaned = hasTrack
    ? normalizeTrackMetadata(rawTitle!, rawArtist || 'Unknown Artist')
    : null;
  const isErrorState = playerPlaybackState === 'error';
  const activePlaying = !isAutoplayBlocked && !isErrorState && isPlaying;
  const connectionBadge =
    connectionStatus === 'connected'
      ? {
          label: 'Synced',
          color: 'var(--jam-indicator)',
          pulse: false,
        }
      : connectionStatus === 'reconnecting'
        ? {
            label: 'Reconnecting',
            color: 'var(--accent)',
            pulse: true,
          }
        : connectionStatus === 'disconnected'
          ? {
              label: 'Offline',
              color: 'var(--text-muted)',
              pulse: false,
            }
          : {
              label: 'Connecting',
              color: 'var(--text-secondary)',
              pulse: true,
            };

  const hostMember = members.find((m) => m.userId === room.ownerId) || members[0];
  const guestMember = members.find((m) => m.userId !== room.ownerId);

  const renderParticipantSlot = (
    member: typeof hostMember | undefined,
    roleLabel: 'Host' | 'Guest',
  ) => {
    if (!member) {
      return (
        <div
          className="flex-1 flex items-center gap-2.5 p-2.5 rounded-2xl border border-dashed min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <div
            className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
          >
            <UserPlus className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
              Open slot
            </p>
            <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              Share invite to join
            </p>
          </div>
        </div>
      );
    }

    const name =
      member.user?.profile?.displayName ||
      member.user?.profile?.username ||
      (roleLabel === 'Host' ? 'Host' : 'Guest');
    const avatarUrl = member.user?.profile?.avatarUrl;
    const isMe = currentUser?.id === member.userId;

    return (
      <div
        className="flex-1 flex items-center justify-between gap-2 p-2.5 rounded-2xl min-w-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-default)',
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-9 h-9 rounded-full border-2 flex items-center justify-center overflow-hidden text-xs font-semibold shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: roleLabel === 'Host' ? 'var(--jam-indicator)' : 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {avatarUrl ? (
              <img src={avatarUrl} alt={name} className="w-full h-full object-cover" />
            ) : (
              <span>{name.charAt(0).toUpperCase()}</span>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {name}
              {isMe ? ' (You)' : ''}
            </p>
            <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              {roleLabel}
            </p>
          </div>
        </div>

        {isOwner && roleLabel === 'Guest' && (
          <button
            type="button"
            onClick={() => void handleRemoveGuest(member.userId)}
            disabled={removingUserId === member.userId}
            className="p-1.5 rounded-lg transition-colors shrink-0 hover:bg-[var(--danger-soft)]"
            style={{ color: 'var(--text-secondary)' }}
            title="Remove guest from Jam"
            aria-label="Remove guest"
          >
            {removingUserId === member.userId ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <UserMinus className="w-3.5 h-3.5" />
            )}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-xl mx-auto px-1 sm:px-2 py-2 sm:py-4 flex flex-col gap-4 animate-in fade-in duration-200">
      {/* Compact Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => navigate('/jam')}
            className="w-9 h-9 mt-0.5 rounded-full flex items-center justify-center transition-colors shrink-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            title="Back to Jam"
            aria-label="Back to Jam"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="min-w-0 flex-1 flex flex-col gap-1.5">
            <h1
              className="text-xl sm:text-2xl font-bold font-editorial-display tracking-tight leading-snug break-words"
              style={{ color: 'var(--text-primary)' }}
            >
              {room.title}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Lock className="w-3 h-3" style={{ color: 'var(--jam-indicator)' }} />
                <span>Private</span>
              </span>
              <span
                data-testid="jam-connection-badge"
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  color: connectionBadge.color,
                }}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${connectionBadge.pulse ? 'animate-pulse' : ''}`}
                  style={{ backgroundColor: connectionBadge.color }}
                />
                <span>{connectionBadge.label}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Invite Share Strip */}
      {room.inviteCode && (
        <div className="theme-card-soft p-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleCopyInviteCode}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
            title="Copy invite code"
          >
            <span style={{ color: 'var(--text-secondary)' }}>Code:</span>
            <span className="font-mono tracking-wider">{room.inviteCode}</span>
            {copiedCode ? (
              <Check className="w-3.5 h-3.5" style={{ color: 'var(--jam-indicator)' }} />
            ) : (
              <Copy className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
            )}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyInviteLink}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold theme-btn-primary"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
              <span>{copiedLink ? 'Copied Link' : 'Copy Invite Link'}</span>
            </button>

            {isOwner && (
              <button
                type="button"
                onClick={handleRegenerateInvite}
                disabled={isRegenerating}
                className="p-1.5 rounded-full transition-colors disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
                title="Generate new invite link"
                aria-label="Regenerate invite link"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRegenerating ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2-Participant Slots */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        {renderParticipantSlot(hostMember, 'Host')}
        {renderParticipantSlot(guestMember, 'Guest')}
      </div>

      {/* Minimal Center Jam Surface */}
      <div className="theme-card p-6 sm:p-8 flex flex-col items-center text-center gap-5">
        {hasTrack && cleaned ? (
          <button
            type="button"
            onClick={() => {
              usePlayerStore.getState().setFullPlayerOpen(true);
              setFullPlayerOpen(true);
            }}
            className="group flex flex-col items-center gap-4 w-full focus:outline-none"
            aria-label={`Open player for ${cleaned.title}`}
          >
            <div
              className="w-48 h-48 sm:w-56 sm:h-56 aspect-square shrink-0 rounded-2xl overflow-hidden flex items-center justify-center transition-transform duration-200 group-hover:scale-[1.015]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: 'var(--border-width) solid var(--border-default)',
                boxShadow: 'var(--card-shadow)',
              }}
            >
              {artworkUrl ? (
                <img
                  src={artworkUrl}
                  alt={cleaned.title}
                  className={getArtworkImageClass(artworkUrl)}
                />
              ) : (
                <Disc3 className="w-16 h-16" style={{ color: 'var(--text-muted)' }} />
              )}
            </div>

            <div className="flex flex-col items-center gap-1.5 w-full min-w-0">
              {isAutoplayBlocked && !isErrorState && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void resumeBlockedAudio();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider theme-btn-primary"
                >
                  <span>Tap to Resume Audio</span>
                </button>
              )}
              {isErrorState && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void playbackService.retryJamPlayback();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wider"
                  style={{
                    backgroundColor: 'var(--danger-soft)',
                    color: 'var(--danger)',
                    border: '1px solid var(--danger)',
                  }}
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Playback Interrupted · Tap to Retry</span>
                </button>
              )}
              {activePlaying && (
                <span
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--jam-indicator)' }}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--jam-indicator)' }} />
                  <span>Playing</span>
                </span>
              )}
              {isBuffering && !activePlaying && !isAutoplayBlocked && !isErrorState && (
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {playerPlaybackState === 'loading' || playerPlaybackState === 'resolving'
                    ? 'Loading...'
                    : 'Buffering...'}
                </span>
              )}
              {playerPlaybackState === 'paused' && !isAutoplayBlocked && !isErrorState && (
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Paused
                </span>
              )}
              <h2
                className="text-lg sm:text-xl font-bold font-editorial-display truncate max-w-full"
                style={{ color: 'var(--text-primary)' }}
              >
                {cleaned.title}
              </h2>
              <p className="text-sm truncate max-w-full" style={{ color: 'var(--text-secondary)' }}>
                {cleaned.artist}
              </p>
            </div>

            <span
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-colors"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: 'var(--border-width) solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <ListMusic className="w-3.5 h-3.5" />
              <span>Open Player{queueCount > 0 ? ` • ${queueCount} up next` : ''}</span>
            </span>
          </button>
        ) : (
          <div className="flex flex-col items-center gap-4 py-4">
            <div
              className="w-36 h-36 rounded-2xl flex items-center justify-center"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-default)',
              }}
            >
              <Disc3 className="w-12 h-12" style={{ color: 'var(--text-muted)' }} />
            </div>
            <div className="flex flex-col gap-1 max-w-xs">
              <h2 className="text-lg font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
                Ready to Jam
              </h2>
              <p className="text-sm font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
                Pick a track from Discover or Search to play in sync.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => navigate('/discover')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary"
              >
                <Compass className="w-3.5 h-3.5" />
                <span>Discover</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/search')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: 'var(--border-width) solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <Search className="w-3.5 h-3.5" />
                <span>Search Tracks</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Jam Lifecycle Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        {!isOwner && (
          <button
            type="button"
            onClick={handleLeaveJam}
            disabled={isLeaving}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold transition-colors disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {isLeaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
            <span>Leave Jam</span>
          </button>
        )}

        {isOwner && !confirmEndOpen && (
          <button
            type="button"
            onClick={() => setConfirmEndOpen(true)}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold transition-colors"
            style={{
              backgroundColor: 'var(--danger-soft)',
              border: '1px solid var(--danger)',
              color: 'var(--danger)',
            }}
          >
            <Trash2 className="w-4 h-4" />
            <span>End Jam</span>
          </button>
        )}

        {isOwner && confirmEndOpen && (
          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={() => setConfirmEndOpen(false)}
              disabled={isClosing}
              className="px-4 py-2 rounded-full text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleEndJam}
              disabled={isClosing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold text-white transition-colors disabled:opacity-50"
              style={{ backgroundColor: 'var(--danger)' }}
            >
              {isClosing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Confirm End Jam</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
export default RoomPage;
