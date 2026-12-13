/**
 * TopBar Component
 * Single clean responsive header:
 * - Desktop: 36x36 sound-loop emblem + wordmark, centered rounded search input,
 *   compact Jam pill, 3-theme selector, and user avatar.
 * - Mobile: Compact emblem + wordmark, active Jam pill (when in Jam), theme selector, and avatar.
 */

import { useState, FC, FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, Radio, LogIn } from 'lucide-react';
import { useAuthStore } from '../../stores/auth.store';
import { useUiStore } from '../../stores/ui.store';
import { overlayHistory } from '../../services/overlay-history';
import { usePlayerStore } from '../../stores/player.store';
import { Avatar } from '../common/Avatar';
import { BrandMark } from '../common/BrandMark';
import { ThemeSelectorPopover } from '../theme/ThemeSelectorPopover';

export const TopBar: FC = () => {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeRoomId = useUiStore((s) => s.activeRoomId);
  const activeRoomTitle = useUiStore((s) => s.activeRoomTitle);
  const openModal = useUiStore((s) => s.openModal);
  const [searchValue, setSearchValue] = useState('');

  const handleDismissOverlays = () => {
    overlayHistory.dismissPlayerOverlays();
    usePlayerStore.getState().setFullPlayerOpen(false);
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = searchValue.trim();
    handleDismissOverlays();
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
  };

  return (
    <header
      className="sticky top-0 z-nav w-full glass-header border-b pt-safe select-none"
      style={{ borderColor: 'var(--border-default)' }}
    >
      <div className="h-14 md:h-16 max-w-7xl mx-auto px-3.5 sm:px-6 flex items-center justify-between gap-3">
        {/* Left: Brand Wordmark */}
        <Link
          to="/discover"
          onClick={handleDismissOverlays}
          className="group shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-lg px-0.5 py-0.5"
        >
          <span className="md:hidden">
            <BrandMark size="sm" />
          </span>
          <span className="hidden md:inline-flex">
            <BrandMark size="md" />
          </span>
        </Link>

        {/* Center (Desktop only): Rounded Search Input */}
        <form
          onSubmit={handleSearchSubmit}
          className="hidden md:flex flex-1 max-w-md mx-4 relative"
          role="search"
        >
          <Search
            className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            type="search"
            value={searchValue}
            onChange={(e) => setSearchValue(e.target.value)}
            placeholder="Search songs, artists, vibes..."
            aria-label="Search songs, artists, vibes"
            className="w-full h-10 pl-10 pr-4 rounded-full text-sm theme-input"
          />
        </form>

        {/* Right: Compact Jam Pill, Theme Selector, Avatar / Sign In */}
        <div className="flex items-center gap-2 shrink-0">
          <Link
            to={activeRoomId ? `/jam/${activeRoomId}` : '/jam'}
            onClick={handleDismissOverlays}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors max-w-[140px] sm:max-w-[180px]"
            style={{
              backgroundColor: activeRoomId ? 'var(--jam-soft)' : 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-default)',
              color: activeRoomId ? 'var(--jam-indicator)' : 'var(--text-primary)',
            }}
            title={activeRoomId ? activeRoomTitle || 'Active Twin' : 'Private Twin'}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${activeRoomId ? 'status-dot-pulse' : ''}`}
              style={{
                backgroundColor: activeRoomId ? 'var(--jam-indicator)' : 'var(--text-muted)',
              }}
            />
            <Radio className="w-3.5 h-3.5 shrink-0 hidden sm:block" />
            <span className="truncate">{activeRoomId ? (activeRoomTitle || 'Twin') : 'Twin'}</span>
          </Link>

          <ThemeSelectorPopover />

          {isAuthenticated && user ? (
            <Link
              to="/profile"
              onClick={handleDismissOverlays}
              aria-label="Open Profile"
              className="flex items-center rounded-full p-0.5 transition-opacity hover:opacity-90"
            >
              <Avatar
                src={user.profile?.avatarUrl}
                name={user.profile?.displayName || user.profile?.username || 'User'}
                size="sm"
                statusIndicator="online"
              />
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => openModal('telegram-login')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign In</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};

export default TopBar;
