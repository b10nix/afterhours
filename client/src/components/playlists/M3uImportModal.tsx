import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FileUp,
  ImagePlus,
  ListMusic,
  Loader2,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { searchApi } from '../../api/search.api';
import {
  M3uImportPreviewDto,
  M3uPreviewEntryDto,
  playlistsApi,
} from '../../api/playlists.api';
import { useUiStore } from '../../stores/ui.store';
import { OverlayPortal } from '../common/OverlayPortal';

export interface M3uImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (playlistId: string) => void;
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
}) => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();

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

  if (!isOpen) return null;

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
                Import M3U / M3U8 Playlist
              </h3>
              <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                {step === 'upload'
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
            className="flex-1 overflow-y-auto px-5 py-4 space-y-4"
            style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))' }}
          >
            {step === 'upload' ? (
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
