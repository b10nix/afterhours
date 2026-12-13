import { useState, useMemo, useRef, useEffect, useCallback, FC } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { profileApi } from '../../api/profile.api';
import { useAuthStore } from '../../stores/auth.store';
import { useUiStore } from '../../stores/ui.store';
import { Avatar } from '../common/Avatar';
import { OverlayPortal } from '../common/OverlayPortal';

export const AVAILABLE_GENRES = [
  'Ambient',
  'Lo-Fi',
  'Synthwave',
  'R&B',
  'Electronic',
  'Indie Pop',
  'Post-Rock',
  'Nocturnal Jazz',
  'Neo-Soul',
  'Trip-Hop',
] as const;

const CANONICAL_GENRE_MAP = new Map<string, string>(
  AVAILABLE_GENRES.map((g) => [g.toLowerCase(), g]),
);

export function dedupeGenres(genres: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of genres) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      const canonical =
        CANONICAL_GENRE_MAP.get(key) ||
        trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
      seen.set(key, canonical);
    }
  }
  return Array.from(seen.values());
}

export interface EditProfileViewProps {
  onBack: () => void;
  onRegisterBackGuard?: (guard: () => void) => void;
}

export const EditProfileView: FC<EditProfileViewProps> = ({
  onBack,
  onRegisterBackGuard,
}) => {
  const { user, patchProfile, refreshProfile } = useAuthStore();
  const { addToast } = useUiStore();

  const initialName = user?.profile?.displayName || '';
  const initialBio = user?.profile?.bio || '';
  const initialGenres = useMemo(
    () => dedupeGenres(user?.profile?.favoriteGenres || []).slice(0, 5),
    [user?.profile?.favoriteGenres],
  );

  const [displayName, setDisplayName] = useState(initialName);
  const [bio, setBio] = useState(initialBio);
  const [favoriteGenres, setFavoriteGenres] = useState<string[]>(initialGenres);

  const [nameError, setNameError] = useState<string | null>(null);
  const [bioError, setBioError] = useState<string | null>(null);
  const [genresError, setGenresError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const savingRef = useRef(false);

  const isDirty =
    displayName.trim() !== initialName.trim() ||
    bio.trim() !== initialBio.trim() ||
    JSON.stringify(favoriteGenres) !== JSON.stringify(initialGenres);

  const handleRequestBack = useCallback(() => {
    if (isSaving) return;
    if (isDirty) {
      setShowDiscardDialog(true);
      return;
    }
    onBack();
  }, [isDirty, isSaving, onBack]);

  useEffect(() => {
    onRegisterBackGuard?.(handleRequestBack);
  }, [onRegisterBackGuard, handleRequestBack]);

  const validateFields = (): boolean => {
    const trimmedName = displayName.trim();
    const trimmedBio = bio.trim();
    let valid = true;

    if (!trimmedName) {
      setNameError('Display Name cannot be empty.');
      valid = false;
    } else if (trimmedName.length > 50) {
      setNameError('Display Name must be 50 characters or fewer.');
      valid = false;
    } else {
      setNameError(null);
    }

    if (trimmedBio.length > 160) {
      setBioError('Bio must be 160 characters or fewer.');
      valid = false;
    } else {
      setBioError(null);
    }

    const deduped = dedupeGenres(favoriteGenres);
    if (deduped.length > 5) {
      setGenresError('Select up to 5 favorite genres.');
      valid = false;
    } else {
      setGenresError(null);
    }

    return valid;
  };

  const toggleGenre = (genre: string) => {
    const key = genre.toLowerCase();
    setFavoriteGenres((prev) => {
      const exists = prev.some((g) => g.toLowerCase() === key);
      if (exists) {
        setGenresError(null);
        return prev.filter((g) => g.toLowerCase() !== key);
      }
      if (prev.length >= 5) {
        setGenresError('Select up to 5 favorite genres.');
        return prev;
      }
      setGenresError(null);
      return dedupeGenres([...prev, genre]);
    });
  };

  const handleSave = async () => {
    if (!isDirty || isSaving || savingRef.current) return;
    setSubmitError(null);
    if (!validateFields()) return;

    const trimmedName = displayName.trim();
    const trimmedBio = bio.trim();
    const cleanGenres = dedupeGenres(favoriteGenres).slice(0, 5);

    savingRef.current = true;
    setIsSaving(true);
    try {
      const updated = await profileApi.updateProfile({
        displayName: trimmedName,
        bio: trimmedBio,
        favoriteGenres: cleanGenres,
      });

      patchProfile({
        displayName: updated.displayName ?? trimmedName,
        bio: updated.bio !== undefined ? updated.bio : trimmedBio || null,
        favoriteGenres: updated.favoriteGenres ?? cleanGenres,
        avatarUrl: updated.avatarUrl ?? user?.profile?.avatarUrl ?? null,
      });
      void refreshProfile();

      addToast({
        type: 'success',
        message: 'Profile updated',
      });
      onBack();
    } catch (err: any) {
      const message = err?.message || 'Failed to save profile. Please try again.';
      setSubmitError(message);
      addToast({
        type: 'error',
        message,
      });
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const trimmedNameLen = displayName.trim().length;

  return (
    <>
      {/* Sticky Minimal Sans-Serif Header (Save remains accessible even when mobile keyboard is open) */}
      <header
        className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
        }}
      >
        <button
          type="button"
          data-testid="edit-profile-back-btn"
          onClick={handleRequestBack}
          disabled={isSaving}
          aria-label="Back to settings"
          className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--bg-active)] transition-colors disabled:opacity-40"
          style={{ color: 'var(--text-primary)' }}
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <h2 className="text-base font-semibold tracking-tight font-sans truncate">
          Edit Profile
        </h2>

        <button
          type="button"
          data-testid="edit-profile-save-btn"
          onClick={() => void handleSave()}
          disabled={!isDirty || isSaving}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-all disabled:opacity-40 min-h-[34px]"
          style={
            isDirty
              ? {
                  backgroundColor: 'var(--button-primary-bg)',
                  color: 'var(--button-primary-text)',
                }
              : {
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-muted)',
                }
          }
        >
          {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{isSaving ? 'Saving' : 'Save'}</span>
        </button>
      </header>

      {/* Scrollable Profile Fields */}
      <div
        className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 space-y-5 min-w-0"
        style={{
          paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom, 0px))',
        }}
      >
        {/* Identity Preview Row */}
        <div
          className="flex items-center gap-3 px-3.5 py-3 rounded-2xl border min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <Avatar
            src={user?.profile?.avatarUrl}
            name={displayName || user?.profile?.username || 'Listener'}
            size="md"
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {displayName.trim() || user?.profile?.username || 'Listener'}
            </p>
            <p className="text-xs font-mono truncate" style={{ color: 'var(--text-muted)' }}>
              @{user?.profile?.username || 'anonymous'}
            </p>
          </div>
        </div>

        {submitError && (
          <div
            data-testid="edit-profile-submit-error"
            role="alert"
            className="px-3.5 py-2.5 rounded-xl text-xs font-medium border"
            style={{
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
              borderColor: 'var(--danger-soft)',
            }}
          >
            {submitError}
          </div>
        )}

        {/* Display Name */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="edit-display-name"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Display Name
            </label>
            <span
              className="text-[11px] font-mono tabular-nums"
              style={{ color: trimmedNameLen > 50 ? 'var(--danger)' : 'var(--text-muted)' }}
            >
              {trimmedNameLen}/50
            </span>
          </div>
          <input
            id="edit-display-name"
            data-testid="edit-display-name-input"
            type="text"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (nameError) setNameError(null);
              if (submitError) setSubmitError(null);
            }}
            placeholder="Your listener name"
            className="w-full h-11 px-3.5 rounded-xl text-sm theme-input"
            aria-invalid={Boolean(nameError)}
          />
          {nameError && (
            <p
              data-testid="edit-display-name-error"
              className="text-xs font-medium"
              style={{ color: 'var(--danger)' }}
            >
              {nameError}
            </p>
          )}
        </div>

        {/* Bio */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="edit-bio"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Bio
            </label>
            <span
              className="text-[11px] font-mono tabular-nums"
              style={{ color: bio.trim().length > 160 ? 'var(--danger)' : 'var(--text-muted)' }}
            >
              {bio.length}/160
            </span>
          </div>
          <textarea
            id="edit-bio"
            data-testid="edit-bio-input"
            value={bio}
            onChange={(e) => {
              setBio(e.target.value);
              if (bioError) setBioError(null);
              if (submitError) setSubmitError(null);
            }}
            placeholder="Share what you like listening to..."
            rows={3}
            className="w-full px-3.5 py-2.5 rounded-xl text-sm theme-input resize-none"
            aria-invalid={Boolean(bioError)}
          />
          {bioError && (
            <p
              data-testid="edit-bio-error"
              className="text-xs font-medium"
              style={{ color: 'var(--danger)' }}
            >
              {bioError}
            </p>
          )}
        </div>

        {/* Favorite Genres */}
        <div data-testid="edit-genres-section" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Favorite Genres
            </span>
            <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {favoriteGenres.length}/5
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {AVAILABLE_GENRES.map((genre) => {
              const isSelected = favoriteGenres.some(
                (g) => g.toLowerCase() === genre.toLowerCase(),
              );
              return (
                <button
                  key={genre}
                  type="button"
                  data-testid={`genre-pill-${genre.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                  onClick={() => toggleGenre(genre)}
                  aria-pressed={isSelected}
                  className="px-3 py-1.5 rounded-full text-xs font-medium transition-colors"
                  style={
                    isSelected
                      ? {
                          backgroundColor: 'var(--button-primary-bg)',
                          color: 'var(--button-primary-text)',
                          border: '1px solid transparent',
                        }
                      : {
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-secondary)',
                          border: '1px solid var(--border-default)',
                        }
                  }
                >
                  {genre}
                </button>
              );
            })}
          </div>
          {genresError && (
            <p
              data-testid="edit-genres-error"
              className="text-xs font-medium"
              style={{ color: 'var(--danger)' }}
            >
              {genresError}
            </p>
          )}
        </div>
      </div>

      {/* Unsaved Edits Confirmation Dialog */}
      {showDiscardDialog && (
        <OverlayPortal isOpen={showDiscardDialog} onClose={() => setShowDiscardDialog(false)} layer="modal">
          <div
            className="w-full h-full flex items-center justify-center p-4"
            style={{ backgroundColor: 'var(--bg-overlay)' }}
            onClick={() => setShowDiscardDialog(false)}
          >
            <div
              data-testid="discard-profile-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="discard-profile-title"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xs rounded-2xl p-5 space-y-4 border"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                borderColor: 'var(--border-strong)',
                boxShadow: 'var(--modal-shadow)',
              }}
            >
              <div className="space-y-1.5">
                <h3 id="discard-profile-title" className="text-base font-semibold font-sans">
                  Discard changes?
                </h3>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  You have unsaved profile edits.
                </p>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="discard-cancel-btn"
                  onClick={() => setShowDiscardDialog(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  data-testid="discard-confirm-btn"
                  onClick={() => {
                    setShowDiscardDialog(false);
                    onBack();
                  }}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: 'var(--danger)',
                    color: '#FFFFFF',
                  }}
                >
                  Discard
                </button>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}
    </>
  );
};
