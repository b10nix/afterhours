import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ExternalLink,
  FileUp,
  ImagePlus,
  Link2,
  ListMusic,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { searchApi } from '../../api/search.api';
import {
  M3uImportPreviewDto,
  M3uPreviewEntryDto,
  PlaylistImportJobSnapshotDto,
  PlaylistImportJobStage,
  playlistsApi,
} from '../../api/playlists.api';
import { useUiStore } from '../../stores/ui.store';
import { formatPlaybackError } from '../../utils/playback-errors';
import { OverlayPortal } from '../common/OverlayPortal';

const URL_IMPORT_STAGE_ORDER: Array<{ key: PlaylistImportJobStage; label: string }> = [
  { key: 'extracting', label: 'Extracting playlist' },
  { key: 'matching', label: 'Matching tracks' },
  { key: 'resolving', label: 'Resolving playable assets' },
  { key: 'creating', label: 'Creating playlist' },
  { key: 'completed', label: 'Completed' },
];

const DEFAULT_POLL_INTERVAL_MS = 1200;
const DEFAULT_MAX_POLL_ATTEMPTS = 120;
const DEFAULT_MAX_CONSECUTIVE_ERRORS = 4;
const MAX_POLL_DURATION_MS = 180_000;

export interface M3uImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (playlistId: string) => void;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  maxConsecutiveErrors?: number;
}

interface EditableEntry extends M3uPreviewEntryDto {
  excluded: boolean;
  customProvider?: string | null;
  customExternalId?: string | null;
  customTitle?: string;
  customArtist?: string | null;
  customDurationMs?: number;
  customCoverUrl?: string | null;
}

export const M3uImportModal: React.FC<M3uImportModalProps> = ({
  isOpen,
  onClose,
  onImported,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  maxPollAttempts = DEFAULT_MAX_POLL_ATTEMPTS,
  maxConsecutiveErrors = DEFAULT_MAX_CONSECUTIVE_ERRORS,
}) => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();

  const [importMode, setImportMode] = useState<'url' | 'm3u'>('url');

  // URL import state (Spotify, Apple Music, YouTube)
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [urlCustomTitle, setUrlCustomTitle] = useState('');
  const [urlIsPublic, setUrlIsPublic] = useState(true);
  const [urlJob, setUrlJob] = useState<PlaylistImportJobSnapshotDto | null>(null);
  const [isStartingUrlImport, setIsStartingUrlImport] = useState(false);
  const [isRetryingUrlImport, setIsRetryingUrlImport] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [pollWarning, setPollWarning] = useState<string | null>(null);
  const [pollResumeToken, setPollResumeToken] = useState(0);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // M3U import state
  const [step, setStep] = useState<'upload' | 'preview'>('upload');
  const [rawContent, setRawContent] = useState('');
  const [filename, setFilename] = useState('playlist.m3u8');
  const [isParsing, setIsParsing] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const [preview, setPreview] = useState<M3uImportPreviewDto | null>(null);
  const [entries, setEntries] = useState<EditableEntry[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [coverMeta, setCoverMeta] = useState<{ mimeType: string; filename: string } | null>(null);

  // Manual search state for unresolved entries
  const [searchingPos, setSearchingPos] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopPolling();
    }
    return () => {
      stopPolling();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !urlJob) {
      stopPolling();
      return;
    }
    const isActive =
      urlJob.stage === 'extracting' ||
      urlJob.stage === 'matching' ||
      urlJob.stage === 'resolving' ||
      urlJob.stage === 'creating';
    if (!isActive) {
      stopPolling();
      return;
    }

    let cancelled = false;
    let attempts = 0;
    let consecutiveErrors = 0;
    const startedAtMs = Date.now();
    const targetJobId = urlJob.jobId;

    const scheduleNext = () => {
      if (cancelled) return;
      pollTimerRef.current = setTimeout(() => {
        void runPollStep();
      }, pollIntervalMs);
    };

    const runPollStep = async () => {
      if (cancelled) return;

      if (attempts >= maxPollAttempts || Date.now() - startedAtMs >= MAX_POLL_DURATION_MS) {
        setPollWarning(
          'Checking import progress timed out. Click Refresh Status to check whether it finished.',
        );
        stopPolling();
        return;
      }

      attempts += 1;
      try {
        const fresh = await playlistsApi.getImportJob(targetJobId);
        if (cancelled) return;
        consecutiveErrors = 0;
        setPollWarning(null);
        setUrlJob(fresh);

        if (fresh.stage === 'completed' && fresh.playlistId) {
          stopPolling();
          onImported(fresh.playlistId);
          return;
        }
        if (fresh.stage === 'failed') {
          stopPolling();
          setUrlError(fresh.error || 'Playlist import was interrupted.');
          return;
        }
        scheduleNext();
      } catch (err: unknown) {
        if (cancelled) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= maxConsecutiveErrors) {
          stopPolling();
          const formatted = formatPlaybackError(err);
          setPollWarning(
            formatted.message ||
              'Unable to reach the server to check import progress. Click Refresh Status to check again.',
          );
          return;
        }
        scheduleNext();
      }
    };

    scheduleNext();
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [
    isOpen,
    urlJob?.jobId,
    urlJob?.stage,
    pollResumeToken,
    pollIntervalMs,
    maxPollAttempts,
    maxConsecutiveErrors,
  ]);

  if (!isOpen) return null;

  const handleStartUrlImport = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanUrl = playlistUrl.trim();
    if (!cleanUrl || isStartingUrlImport) return;
    setUrlError(null);
    setPollWarning(null);
    setIsStartingUrlImport(true);
    try {
      const idempotencyKey = `url:${cleanUrl}:${urlCustomTitle.trim() || 'auto'}`;
      const job = await playlistsApi.startUrlImport({
        url: cleanUrl,
        title: urlCustomTitle.trim() || undefined,
        isPublic: urlIsPublic,
        idempotencyKey,
      });
      setUrlJob(job);
      if (job.stage === 'completed' && job.playlistId) {
        onImported(job.playlistId);
      } else if (job.stage === 'failed' && job.error) {
        setUrlError(job.error);
      }
    } catch (err: unknown) {
      const formatted = formatPlaybackError(err);
      const msg = formatted.message || 'Could not start playlist import.';
      setUrlError(msg);
      addToast({ type: 'error', message: msg });
    } finally {
      setIsStartingUrlImport(false);
    }
  };

  const handleRefreshJobStatus = async () => {
    if (!urlJob) return;
    setPollWarning(null);
    try {
      const fresh = await playlistsApi.getImportJob(urlJob.jobId);
      setUrlJob(fresh);
      if (fresh.stage === 'completed' && fresh.playlistId) {
        onImported(fresh.playlistId);
      } else if (fresh.stage === 'failed') {
        setUrlError(fresh.error || 'Playlist import was interrupted.');
      } else {
        setPollResumeToken((n) => n + 1);
      }
    } catch (err: unknown) {
      const formatted = formatPlaybackError(err);
      setPollWarning(
        formatted.message || 'Could not refresh import status. Please try again.',
      );
    }
  };

  const handleRetryUnmatched = async () => {
    if (!urlJob || isRetryingUrlImport) return;
    setUrlError(null);
    setPollWarning(null);
    setIsRetryingUrlImport(true);
    try {
      const updated = await playlistsApi.retryImportJob(urlJob.jobId);
      setUrlJob(updated);
      if (updated.stage === 'failed' && updated.error) {
        setUrlError(updated.error);
      } else if (updated.playlistId) {
        onImported(updated.playlistId);
      }
    } catch (err: unknown) {
      const formatted = formatPlaybackError(err);
      addToast({ type: 'error', message: formatted.message || 'Could not retry unmatched tracks.' });
    } finally {
      setIsRetryingUrlImport(false);
    }
  };

  const handleFileChange = (file: File) => {
    setFilename(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setRawContent(String(reader.result || ''));
    };
    reader.readAsText(file, 'utf-8');
  };

  const handlePreview = async () => {
    if (!rawContent.trim()) return;
    setIsParsing(true);
    try {
      const res = await playlistsApi.previewM3uImport({
        content: rawContent,
        filename,
      });
      setPreview(res);
      setTitle(res.detectedTitle || filename.replace(/\.(m3u8?|txt)$/i, ''));
      setEntries(
        res.entries.map((e) => ({
          ...e,
          excluded: e.status === 'unmatched' || e.status === 'unavailable' || e.isDuplicate,
        })),
      );
      setStep('preview');
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to parse M3U/M3U8 file.' });
    } finally {
      setIsParsing(false);
    }
  };

  const hasUnresolvedNeedsReview = entries.some(
    (e) => !e.excluded && e.status === 'needs_review' && !e.selectedTrackId && !e.customExternalId,
  );

  const handleManualSearch = async (pos: number, q: string) => {
    setSearchingPos(pos);
    setSearchQuery(q);
    if (!q.trim()) return;
    setIsSearching(true);
    try {
      const res = await searchApi.search(q.trim());
      const combined = [...(res.tracks || []), ...(res.externalTracks || [])];
      setSearchResults(combined);
    } catch {
      setSearchResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  const handleMove = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= entries.length) return;
    const copy = [...entries];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    setEntries(copy.map((e, i) => ({ ...e, position: i })));
  };

  const handleConfirm = async () => {
    if (!title.trim() || hasUnresolvedNeedsReview || isConfirming) return;
    setIsConfirming(true);
    try {
      const res = await playlistsApi.confirmM3uImport({
        title: title.trim(),
        description: description.trim() || undefined,
        isPublic,
        coverBase64: coverPreview || undefined,
        coverMimeType: coverPreview ? coverMeta?.mimeType : undefined,
        coverFilename: coverPreview ? coverMeta?.filename : undefined,
        entries: entries.map((e, idx) => ({
          position: idx,
          trackId: e.selectedTrackId || null,
          provider: e.customProvider ?? e.selectedCandidate?.provider ?? null,
          externalId: e.customExternalId ?? e.selectedCandidate?.externalId ?? null,
          title: e.customTitle ?? e.selectedCandidate?.title ?? e.title,
          artistName: e.customArtist ?? e.selectedCandidate?.artistName ?? e.artist,
          durationMs: Math.max(0, Math.round(e.customDurationMs ?? e.selectedCandidate?.durationMs ?? 0)),
          coverUrl: e.customCoverUrl ?? e.selectedCandidate?.coverUrl ?? null,
          exclude: e.excluded,
        })),
      });
      addToast({
        type: 'success',
        message: `Imported ${res.importedCount} track(s) (${res.excludedCount} excluded).`,
      });
      onImported(res.playlist.id);
      onClose();
      navigate(`/playlist/${res.playlist.id}`);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to confirm M3U import.' });
    } finally {
      setIsConfirming(false);
    }
  };

  return (
    <OverlayPortal isOpen={isOpen} onClose={onClose}>
      <div
        data-testid="m3u-import-overlay"
        className="w-full h-full flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/65 backdrop-blur-sm"
        onClick={onClose}
      >
        <div
          data-testid="m3u-import-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Import M3U Playlist"
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-2xl max-h-[90dvh] flex flex-col rounded-t-[24px] sm:rounded-[24px] overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: 'var(--border-width) solid var(--border-strong)',
            boxShadow: 'var(--modal-shadow)',
            color: 'var(--text-primary)',
          }}
        >
          <div
            className="shrink-0 flex items-center justify-between px-5 py-4 border-b"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <div className="min-w-0">
              <h3 className="text-base font-bold font-editorial-display">
                {importMode === 'url' ? 'Import Playlist by URL' : 'Import M3U / M3U8 Playlist'}
              </h3>
              <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                {importMode === 'url'
                  ? 'Paste a Spotify, Apple Music, or YouTube playlist link'
                  : step === 'upload'
                    ? 'Upload an .m3u or .m3u8 file to match tracks against the catalog'
                    : `${preview?.filename} · ${preview?.totalEntries} entries`}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close import modal"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div
            className="shrink-0 flex items-center gap-2 px-5 pt-3 pb-2 border-b"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <button
              type="button"
              data-testid="import-tab-url"
              onClick={() => setImportMode('url')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors"
              style={
                importMode === 'url'
                  ? {
                      backgroundColor: 'var(--button-primary-bg)',
                      color: 'var(--button-primary-text)',
                      borderColor: 'transparent',
                    }
                  : {
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }
              }
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Playlist URL</span>
            </button>
            <button
              type="button"
              data-testid="import-tab-m3u"
              onClick={() => setImportMode('m3u')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors"
              style={
                importMode === 'm3u'
                  ? {
                      backgroundColor: 'var(--button-primary-bg)',
                      color: 'var(--button-primary-text)',
                      borderColor: 'transparent',
                    }
                  : {
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }
              }
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>M3U File</span>
            </button>
          </div>

          <div
            className="flex-1 overflow-y-auto px-5 py-4 space-y-4"
            style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))' }}
          >
            {importMode === 'url' ? (
              <div className="space-y-4">
                <form onSubmit={handleStartUrlImport} className="space-y-3">
                  <div>
                    <label
                      htmlFor="playlist-url-input"
                      className="block text-xs font-medium mb-1"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Spotify, Apple Music, or YouTube Playlist URL
                    </label>
                    <input
                      id="playlist-url-input"
                      data-testid="playlist-url-input"
                      type="url"
                      value={playlistUrl}
                      onChange={(e) => setPlaylistUrl(e.target.value)}
                      placeholder="https://open.spotify.com/playlist/... or https://www.youtube.com/playlist?list=..."
                      className="w-full h-10 px-3 rounded-xl text-sm theme-input"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={urlCustomTitle}
                      onChange={(e) => setUrlCustomTitle(e.target.value)}
                      placeholder="Custom playlist name (optional)"
                      className="h-9 px-3 rounded-xl text-xs theme-input"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setUrlIsPublic(!urlIsPublic)}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold border"
                        style={{ borderColor: 'var(--border-default)' }}
                      >
                        {urlIsPublic ? 'Public' : 'Private'}
                      </button>
                      <button
                        type="submit"
                        data-testid="url-import-submit-btn"
                        disabled={!playlistUrl.trim() || isStartingUrlImport}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-40"
                      >
                        {isStartingUrlImport && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Import Playlist</span>
                      </button>
                    </div>
                  </div>
                </form>

                {urlError && (
                  <div
                    data-testid="url-import-error"
                    className="flex items-start gap-2 p-3 rounded-xl border text-xs"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger)',
                      color: 'var(--danger)',
                    }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{urlError}</span>
                  </div>
                )}

                {urlJob && (
                  <div
                    data-testid="url-import-progress"
                    className="p-4 rounded-2xl border space-y-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold">
                          {urlJob.playlistTitle || 'Importing Playlist...'}
                        </p>
                        <p className="text-[11px] uppercase font-mono" style={{ color: 'var(--text-muted)' }}>
                          {urlJob.platform.replace('_', ' ')} · {urlJob.processedTracks}/{urlJob.totalTracks || '?'} tracks
                        </p>
                      </div>
                      <span
                        data-testid="url-import-stage-badge"
                        className="px-2.5 py-1 rounded-full text-[11px] font-semibold border"
                        style={{ borderColor: 'var(--border-default)' }}
                      >
                        {urlJob.stage === 'completed' &&
                        (urlJob.truncated || urlJob.isComplete === false)
                          ? 'Partially Imported'
                          : URL_IMPORT_STAGE_ORDER.find((s) => s.key === urlJob.stage)?.label ||
                            (urlJob.stage === 'failed' ? 'Failed' : urlJob.stage)}
                      </span>
                    </div>

                    {/* Stage Progress Bar */}
                    <div className="grid grid-cols-5 gap-1.5">
                      {URL_IMPORT_STAGE_ORDER.map((stageItem, idx) => {
                        const currentIdx = URL_IMPORT_STAGE_ORDER.findIndex(
                          (s) => s.key === urlJob.stage,
                        );
                        const done = currentIdx >= idx && urlJob.stage !== 'failed';
                        return (
                          <div key={stageItem.key} className="space-y-1">
                            <div
                              className="h-1.5 rounded-full transition-colors"
                              style={{
                                backgroundColor: done
                                  ? 'var(--accent)'
                                  : 'var(--bg-active)',
                              }}
                            />
                            <p
                              className="text-[10px] truncate"
                              style={{
                                color: done ? 'var(--text-primary)' : 'var(--text-muted)',
                              }}
                            >
                              {stageItem.label}
                            </p>
                          </div>
                        );
                      })}
                    </div>

                    {/* Summary Counters */}
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <span className="px-2 py-0.5 rounded-full border" style={{ borderColor: 'var(--border-default)', color: 'var(--jam-indicator)' }}>
                        YouTube matched: {urlJob.summary.youtubeMatched}
                      </span>
                      <span className="px-2 py-0.5 rounded-full border" style={{ borderColor: 'var(--border-default)', color: 'var(--accent)' }}>
                        Fallback matched: {urlJob.summary.fallbackMatched}
                      </span>
                      <span className="px-2 py-0.5 rounded-full border" style={{ borderColor: 'var(--border-default)', color: 'var(--text-muted)' }}>
                        Unmatched: {urlJob.summary.unmatched}
                      </span>
                      {urlJob.summary.failed > 0 && (
                        <span className="px-2 py-0.5 rounded-full border" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
                          Failed: {urlJob.summary.failed}
                        </span>
                      )}
                    </div>

                    {(urlJob.truncated ||
                      urlJob.isComplete === false ||
                      (urlJob.warnings && urlJob.warnings.length > 0)) && (
                      <div
                        data-testid="url-import-partial-warning"
                        className="flex items-start gap-2 p-2.5 rounded-xl border text-xs"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--accent)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
                        <span>
                          {urlJob.warnings && urlJob.warnings.length > 0
                            ? urlJob.warnings.join(' ')
                            : `Partial import: extracted ${urlJob.totalTracks}${
                                urlJob.sourceTrackCount ? ` of ${urlJob.sourceTrackCount}` : ''
                              } tracks from the source playlist.`}
                        </span>
                      </div>
                    )}

                    {/* Track-by-Track List */}
                    {urlJob.tracks.length > 0 && (
                      <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                        {urlJob.tracks.map((trk) => {
                          const badgeLabel =
                            trk.status === 'youtube_matched'
                              ? 'YouTube matched'
                              : trk.status === 'fallback_matched'
                                ? `Fallback matched${trk.provider ? ` (${trk.provider})` : ''}`
                                : trk.status === 'unmatched'
                                  ? 'Unmatched'
                                  : trk.status === 'failed'
                                    ? 'Failed'
                                    : 'Pending';
                          const badgeColor =
                            trk.status === 'youtube_matched'
                              ? 'var(--jam-indicator)'
                              : trk.status === 'fallback_matched'
                                ? 'var(--accent)'
                                : trk.status === 'failed'
                                  ? 'var(--danger)'
                                  : 'var(--text-muted)';

                          return (
                            <div
                              key={`${trk.position}-${trk.title}`}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-xs"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-default)',
                              }}
                            >
                              <div className="min-w-0 flex-1">
                                <p className="font-medium truncate">
                                  <span className="font-mono text-[10px] mr-1.5" style={{ color: 'var(--text-muted)' }}>
                                    #{trk.position + 1}
                                  </span>
                                  {trk.title}
                                  {trk.isDuplicate && (
                                    <span className="ml-1.5 text-[10px] font-mono" style={{ color: 'var(--accent)' }}>
                                      Duplicate
                                    </span>
                                  )}
                                </p>
                                <p className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                                  {trk.artist} · {trk.reason}
                                </p>
                              </div>
                              <span
                                className="px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0"
                                style={{ borderColor: 'var(--border-default)', color: badgeColor }}
                              >
                                {badgeLabel}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Polling Timeout / Connection Warning */}
                    {pollWarning && (
                      <div
                        data-testid="url-import-poll-warning"
                        className="flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <span>{pollWarning}</span>
                        <button
                          type="button"
                          data-testid="refresh-import-status-btn"
                          onClick={() => void handleRefreshJobStatus()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border shrink-0 hover:bg-[var(--bg-active)]"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Refresh Status</span>
                        </button>
                      </div>
                    )}

                    {/* Action Row on Completion or Interrupted Failure */}
                    {((urlJob.stage === 'completed' && urlJob.playlistId) || urlJob.stage === 'failed') && (
                      <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-default)' }}>
                        {(urlJob.stage === 'failed' || urlJob.summary.unmatched + urlJob.summary.failed > 0) && (
                          <button
                            type="button"
                            data-testid="retry-unmatched-btn"
                            disabled={isRetryingUrlImport}
                            onClick={() => void handleRetryUnmatched()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border hover:bg-[var(--bg-active)] disabled:opacity-40"
                            style={{ borderColor: 'var(--border-default)' }}
                          >
                            {isRetryingUrlImport ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3.5 h-3.5" />
                            )}
                            <span>{urlJob.stage === 'failed' ? 'Resume / Retry Import' : 'Retry Unmatched'}</span>
                          </button>
                        )}
                        {urlJob.stage === 'completed' && urlJob.playlistId && (
                          <button
                            type="button"
                            data-testid="open-imported-playlist-btn"
                            onClick={() => {
                              const id = urlJob.playlistId!;
                              onImported(id);
                              onClose();
                              navigate(`/playlist/${id}`);
                            }}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open Playlist</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : step === 'upload' ? (
              <>
                <label
                  className="flex flex-col items-center justify-center gap-2 p-6 rounded-2xl border-2 border-dashed cursor-pointer hover:bg-[var(--bg-elevated)] transition-colors"
                  style={{ borderColor: 'var(--border-default)' }}
                >
                  <FileUp className="w-7 h-7" style={{ color: 'var(--accent)' }} />
                  <span className="text-sm font-semibold">
                    Choose .m3u or .m3u8 file
                  </span>
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    UTF-8 track lists only (no HLS streams)
                  </span>
                  <input
                    type="file"
                    accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFileChange(f);
                    }}
                  />
                </label>

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                    Or paste M3U / M3U8 contents
                  </label>
                  <textarea
                    value={rawContent}
                    onChange={(e) => setRawContent(e.target.value)}
                    rows={6}
                    placeholder={'#EXTM3U\n#EXTINF:243,M83 - Midnight City\ntrack.mp3'}
                    className="w-full px-3 py-2 rounded-xl text-xs font-mono theme-input"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-full text-xs font-semibold border"
                    style={{ borderColor: 'var(--border-default)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="m3u-preview-btn"
                    disabled={!rawContent.trim() || isParsing}
                    onClick={() => void handlePreview()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-40"
                  >
                    {isParsing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Review Matches</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                      Playlist Name *
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      className="w-full h-10 px-3 rounded-xl text-sm theme-input"
                    />
                  </div>
                  <div className="flex items-end gap-2">
                    <div
                      className="w-10 h-10 rounded-lg overflow-hidden shrink-0 flex items-center justify-center border"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
                    >
                      {coverPreview ? (
                        <img src={coverPreview} alt="Cover" className="w-full h-full object-cover" />
                      ) : (
                        <ListMusic className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>
                    <label
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
                      style={{ borderColor: 'var(--border-default)' }}
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      <span>{coverPreview ? 'Change Cover' : 'Cover'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (!f) return;
                          const reader = new FileReader();
                          reader.onload = () => {
                            setCoverPreview(String(reader.result || ''));
                            setCoverMeta({ mimeType: f.type, filename: f.name });
                          };
                          reader.readAsDataURL(f);
                        }}
                      />
                    </label>
                    {coverPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setCoverPreview(null);
                          setCoverMeta(null);
                        }}
                        className="p-2 rounded-xl"
                        style={{ color: 'var(--danger)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Description (optional)"
                    className="flex-1 h-9 px-3 rounded-xl text-xs theme-input"
                  />
                  <button
                    type="button"
                    onClick={() => setIsPublic(!isPublic)}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold border shrink-0"
                    style={{ borderColor: 'var(--border-default)' }}
                  >
                    {isPublic ? 'Public' : 'Private'}
                  </button>
                </div>

                {/* Entries Review List */}
                <div className="space-y-2">
                  {entries.map((entry, idx) => (
                    <div
                      key={`${entry.position}-${idx}`}
                      className="p-3 rounded-xl border space-y-2 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-default)',
                        opacity: entry.excluded ? 0.55 : 1,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              #{idx + 1}
                            </span>
                            <span className="font-semibold truncate">{entry.displayTitle}</span>
                            <span
                              className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border"
                              style={{
                                borderColor: 'var(--border-default)',
                                color:
                                  entry.status === 'exact_match' || entry.status === 'strong_match'
                                    ? 'var(--jam-indicator)'
                                    : entry.status === 'needs_review'
                                      ? 'var(--accent)'
                                      : 'var(--text-muted)',
                              }}
                            >
                              {entry.status.replace('_', ' ')}
                              {entry.confidence > 0 ? ` ${Math.round(entry.confidence * 100)}%` : ''}
                            </span>
                            {entry.isDuplicate && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono" style={{ color: 'var(--accent)' }}>
                                Duplicate
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                            {entry.reason}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleMove(idx, -1)}
                            disabled={idx === 0}
                            className="p-1 rounded hover:bg-[var(--bg-active)] disabled:opacity-30"
                            aria-label="Move up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMove(idx, 1)}
                            disabled={idx === entries.length - 1}
                            className="p-1 rounded hover:bg-[var(--bg-active)] disabled:opacity-30"
                            aria-label="Move down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer ml-1">
                            <input
                              type="checkbox"
                              checked={!entry.excluded}
                              onChange={(e) =>
                                setEntries((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, excluded: !e.target.checked } : item,
                                  ),
                                )
                              }
                            />
                            <span>Include</span>
                          </label>
                        </div>
                      </div>

                      {!entry.excluded && entry.candidates.length > 0 && (
                        <select
                          value={
                            entry.selectedTrackId ||
                            (entry.customExternalId ? `yt:${entry.customExternalId}` : '')
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            const cand = entry.candidates.find(
                              (c) => (c.trackId || `yt:${c.externalId}`) === val,
                            );
                            if (!cand) return;
                            setEntries((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      selectedTrackId: cand.trackId,
                                      selectedCandidate: cand,
                                      customProvider: cand.provider,
                                      customExternalId: cand.externalId,
                                      customTitle: cand.title,
                                      customArtist: cand.artistName,
                                      customDurationMs: cand.durationMs,
                                      customCoverUrl: cand.coverUrl,
                                    }
                                  : item,
                              ),
                            );
                          }}
                          className="w-full h-8 px-2 rounded-lg text-xs theme-input"
                        >
                          <option value="">-- Select candidate --</option>
                          {entry.candidates.map((c, cIdx) => (
                            <option
                              key={cIdx}
                              value={c.trackId || `yt:${c.externalId}`}
                            >
                              {c.artistName} — {c.title} ({Math.round(c.score * 100)}%)
                            </option>
                          ))}
                        </select>
                      )}

                      {!entry.excluded && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleManualSearch(idx, `${entry.artist || ''} ${entry.title}`)
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-semibold"
                            style={{ color: 'var(--accent)' }}
                          >
                            <Search className="w-3 h-3" />
                            <span>Manual catalog search</span>
                          </button>
                        </div>
                      )}

                      {searchingPos === idx && (
                        <div className="p-2 rounded-lg border space-y-1.5" style={{ borderColor: 'var(--border-default)' }}>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={searchQuery}
                              onChange={(e) => setSearchQuery(e.target.value)}
                              className="flex-1 h-8 px-2 rounded-lg text-xs theme-input"
                            />
                            <button
                              type="button"
                              onClick={() => void handleManualSearch(idx, searchQuery)}
                              className="px-2.5 h-8 rounded-lg text-xs font-semibold theme-btn-primary"
                            >
                              {isSearching ? '...' : 'Go'}
                            </button>
                          </div>
                          {searchResults.slice(0, 4).map((tr) => (
                            <button
                              key={tr.id}
                              type="button"
                              onClick={() => {
                                const isUuid =
                                  typeof tr.id === 'string' &&
                                  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                                    tr.id,
                                  );
                                setEntries((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          status: 'strong_match',
                                          selectedTrackId: isUuid ? tr.id : null,
                                          customProvider: isUuid ? null : tr.provider || 'youtube',
                                          customExternalId: isUuid ? null : tr.externalId || null,
                                          customTitle: tr.title,
                                          customArtist: tr.artistName || null,
                                          customDurationMs: tr.durationMs || 0,
                                          customCoverUrl: tr.coverUrl || tr.artworkUrl || null,
                                          excluded: false,
                                          reason: `Manually matched: ${tr.artistName || ''} - ${tr.title}`,
                                        }
                                      : item,
                                  ),
                                );
                                setSearchingPos(null);
                              }}
                              className="w-full text-left px-2 py-1 rounded hover:bg-[var(--bg-active)] flex items-center justify-between"
                            >
                              <span className="truncate">
                                {tr.artistName || 'Unknown'} — {tr.title}
                              </span>
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--jam-indicator)' }} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {hasUnresolvedNeedsReview && (
                  <p className="text-xs font-medium" style={{ color: 'var(--danger)' }}>
                    Resolve or exclude all "Needs Review" entries before importing.
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setStep('upload')}
                    className="px-4 py-2 rounded-full text-xs font-semibold border"
                    style={{ borderColor: 'var(--border-default)' }}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    data-testid="m3u-confirm-btn"
                    disabled={!title.trim() || hasUnresolvedNeedsReview || isConfirming}
                    onClick={() => void handleConfirm()}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-40"
                  >
                    {isConfirming && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Import Playlist</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
};
