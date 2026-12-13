import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Disc3,
  Maximize2,
  Radio,
  Send,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { catalogApi } from '../../api/catalog.api';
import { roomsApi } from '../../api/rooms.api';
import { useEqualizer } from '../../hooks/use-equalizer';
import { shareTrackViaTelegram } from '../../services/telegram.service';
import { useUiStore } from '../../stores/ui.store';
import type { LyricsFormat } from '../../types/api.types';
import type { AudioMetadata } from '../../types/player.types';
import { LyricsAvailabilityBadge } from '../common/LyricsAvailabilityBadge';
import { LyricsViewer } from './LyricsViewer';

const QUICK_TUNING_PRESETS = [
  { id: 'warm', label: 'Warm' },
  { id: 'flat', label: 'Flat' },
  { id: 'bass', label: 'Bass Boost' },
  { id: 'night', label: 'Late Night' },
  { id: 'vocal', label: 'Vocal' },
  { id: 'acoustic', label: 'Acoustic' },
] as const;

export interface EditorialPlayerCardsProps {
  lyricNotesRef: React.RefObject<HTMLDivElement | null>;
  currentTrack: AudioMetadata | null;
  normalizedTitle: string;
  normalizedArtist: string;
  currentPlayheadSec?: number;
  detectedLyricsFormat: LyricsFormat | null;
  onLyricsFormatDetected: (format: LyricsFormat | null) => void;
  onOpenFullscreenLyrics: () => void;
  onOpenEqDrawer: () => void;
  isRoomPlayback: boolean;
  isFullscreenLyricsOpen?: boolean;
}

export const EditorialPlayerCards: React.FC<EditorialPlayerCardsProps> = ({
  lyricNotesRef,
  currentTrack,
  normalizedTitle,
  normalizedArtist,
  currentPlayheadSec,
  detectedLyricsFormat,
  onLyricsFormatDetected,
  onOpenFullscreenLyrics,
  onOpenEqDrawer,
  isRoomPlayback,
  isFullscreenLyricsOpen = false,
}) => {
  const navigate = useNavigate();
  const addToast = useUiStore((s) => s.addToast);
  const { activePresetId, eqEnabled, setPreset, setEQEnabled } = useEqualizer();
  const [artistBio, setArtistBio] = useState<string | null>(null);

  const trackId = currentTrack?.trackId || currentTrack?.id;

  useEffect(() => {
    setArtistBio(null);
    if (!trackId || !/^[0-9a-f-]{36}$/i.test(trackId)) return;
    let cancelled = false;
    catalogApi
      .getTrack(trackId)
      .then((t) => {
        if (!cancelled) {
          setArtistBio(t.artist?.bio?.trim() || null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [trackId]);

  const handleShareLyricsTrack = async () => {
    if (!trackId) return;
    const res = await shareTrackViaTelegram({
      trackId,
      title: normalizedTitle,
      artist: normalizedArtist,
    });
    if (res.method === 'clipboard') {
      addToast({ type: 'success', message: 'Telegram track link copied.' });
    } else if (res.method === 'unavailable') {
      addToast({ type: 'info', message: 'Telegram share link unavailable.' });
    }
  };

  const handleStartPrivateJam = async () => {
    if (isRoomPlayback) {
      navigate('/rooms');
      return;
    }
    try {
      const room = await roomsApi.createRoom({
        title: `${normalizedArtist} Twin`,
        isPrivate: true,
        handoff: currentTrack
          ? {
              transferPersonalPlayback: true,
              trackId: currentTrack.trackId || currentTrack.id,
              provider: currentTrack.provider,
              externalId: currentTrack.externalId,
              title: currentTrack.title,
              artistName: currentTrack.artist,
              albumTitle: currentTrack.album,
              coverUrl: currentTrack.artworkUrl,
              durationMs: currentTrack.durationSec ? Math.round(currentTrack.durationSec * 1000) : undefined,
              isPlaying: true,
            }
          : undefined,
      });
      navigate(`/rooms/${room.id}`);
    } catch {
      navigate('/rooms');
    }
  };

  const isSyncedFormat =
    detectedLyricsFormat === 'standard' || detectedLyricsFormat === 'enhanced';

  const sourceLabel = currentTrack?.provider
    ? currentTrack.provider.toUpperCase()
    : 'CATALOG';

  return (
    <div className="w-full flex flex-col gap-4 pt-3 pb-8">
      {/* 5.1 Lyric Notes — Ruled-Paper Poetry Card */}
      <section
        ref={lyricNotesRef as React.RefObject<HTMLElement>}
        data-testid="lyric-notes-card"
        className="relative overflow-hidden rounded-[22px] p-4 sm:p-5 editorial-ruled-paper"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--card-shadow)',
        }}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-20 opacity-20"
          style={{
            background: 'linear-gradient(180deg, var(--accent-soft) 0%, transparent 100%)',
          }}
        />

        <div className="relative flex items-center justify-between gap-2 pb-3 border-b border-dashed" style={{ borderColor: 'var(--border-default)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-editorial-display font-bold text-base truncate" style={{ color: 'var(--text-primary)' }}>
              ✦ Lyric Notes
            </span>
            {detectedLyricsFormat && detectedLyricsFormat !== 'unavailable' && (
              <LyricsAvailabilityBadge format={detectedLyricsFormat} compact />
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void handleShareLyricsTrack()}
              aria-label="Share lyric note"
              title="Share"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Send className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onOpenFullscreenLyrics}
              aria-label="Expand lyrics fullscreen"
              title="Fullscreen Lyrics"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative py-2 overflow-hidden touch-pan-y font-editorial-serif">
          <LyricsViewer
            trackId={trackId}
            trackTitle={currentTrack?.title}
            artist={currentTrack?.artist}
            album={currentTrack?.album}
            durationSec={currentTrack?.durationSec}
            provider={currentTrack?.provider}
            externalId={currentTrack?.externalId}
            currentPlayheadSec={currentPlayheadSec}
            onLyricsFormatDetected={onLyricsFormatDetected}
            collapsed
            suspended={isFullscreenLyricsOpen}
            heightClassName="h-auto"
          />
        </div>

        <div
          className="relative flex items-center justify-between pt-2.5 border-t border-dashed text-[11px]"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-muted)' }}
        >
          <span className="font-editorial-serif italic">
            {isSyncedFormat ? 'Expand for full lyrics & seek' : 'Lyric reading mode'}
          </span>
          <span className="font-mono">LRC · Afterhours</span>
        </div>
      </section>

      {/* 5.2 Private Jam — Ticket Stub Card */}
      <section
        data-testid="jam-ticket-card"
        className="rounded-[20px] p-4 flex items-center justify-between gap-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--card-shadow)',
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-10 h-10 rounded-xl border border-dashed flex items-center justify-center shrink-0"
            style={{
              borderColor: 'var(--jam-indicator)',
              backgroundColor: 'var(--jam-soft)',
              color: 'var(--jam-indicator)',
            }}
          >
            <Radio className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold font-editorial-display truncate" style={{ color: 'var(--text-primary)' }}>
              Listen together
            </p>
            <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
              {isRoomPlayback ? 'Private Twin is active' : 'Invite a partner to a private 2-person Twin'}
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="jam-ticket-btn"
          onClick={() => void handleStartPrivateJam()}
          className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition-transform active:scale-95"
          style={{
            backgroundColor: 'var(--jam-soft)',
            color: 'var(--jam-indicator)',
            border: '1.25px solid var(--jam-indicator)',
          }}
        >
          <span>Twin</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </section>

      {/* 5.3 Sound & Tuning Card */}
      <section
        data-testid="sound-tuning-card"
        className="rounded-[20px] p-4 space-y-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--card-shadow)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <h3 className="text-sm font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
              Sound &amp; Tuning
            </h3>
          </div>
          <button
            type="button"
            data-testid="sound-tuning-open-eq-btn"
            onClick={onOpenEqDrawer}
            className="px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1 border"
            style={{
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
              backgroundColor: 'var(--bg-elevated)',
            }}
          >
            <span>Tune</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_TUNING_PRESETS.map((p) => {
            const isActive = eqEnabled && activePresetId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                data-testid={`eq-quick-preset-${p.id}`}
                onClick={() => {
                  setEQEnabled(true);
                  setPreset(p.id);
                }}
                className="px-3 py-1 rounded-full text-xs font-medium transition-all"
                style={
                  isActive
                    ? {
                        backgroundColor: 'var(--button-primary-bg)',
                        color: 'var(--button-primary-text)',
                        border: '1.25px solid var(--button-primary-bg)',
                      }
                    : {
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-secondary)',
                        border: '1.25px solid var(--border-default)',
                      }
                }
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* 5.4 Liner Notes — About the Artist */}
      <section
        data-testid="liner-notes-card"
        className="rounded-[20px] p-4 sm:p-5 space-y-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--card-shadow)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider border"
            style={{
              borderColor: 'var(--border-default)',
              color: 'var(--accent)',
              backgroundColor: 'var(--accent-soft)',
            }}
          >
            <Sparkles className="w-3 h-3" />
            <span>✦ LINER NOTES</span>
          </span>
          <Disc3 className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
        </div>

        <div>
          <h3 className="text-lg font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
            {normalizedArtist}
          </h3>
          <p className="text-[11px] font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
            SOURCE: {sourceLabel} · LYRICS:{' '}
            {detectedLyricsFormat ? detectedLyricsFormat.toUpperCase() : 'CHECKING'}
          </p>
        </div>

        <div className="border-t border-dashed pt-2.5" style={{ borderColor: 'var(--border-default)' }}>
          <p className="text-xs sm:text-sm font-editorial-serif leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {artistBio ||
              'No verified artist biography is stored in the local catalog for this recording yet.'}
          </p>
        </div>
      </section>
    </div>
  );
};
