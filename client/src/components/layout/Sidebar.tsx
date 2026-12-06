/**
 * Desktop Navigation Sidebar (216px Floating Rounded Card)
 * Editorial "Your little corner" navigation for md+ screens.
 */

import type { FC } from 'react';
import { NavLink } from 'react-router-dom';
import { Sparkles, Radio, Library, User } from 'lucide-react';
import { overlayHistory } from '../../services/overlay-history';
import { usePlayerStore } from '../../stores/player.store';
import { cn } from '../common/Button';

export const Sidebar: FC = () => {
  const navLinks = [
    { to: '/discover', label: 'Discover', icon: Sparkles },
    { to: '/jam', label: 'Private Twin', icon: Radio },
    { to: '/library', label: 'Library', icon: Library },
    { to: '/profile', label: 'Profile', icon: User },
  ];

  const handleNavClick = () => {
    overlayHistory.dismissPlayerOverlays();
    usePlayerStore.getState().setFullPlayerOpen(false);
  };

  return (
    <aside className="hidden md:block w-[216px] shrink-0 select-none">
      <div
        className="sticky top-20 rounded-[20px] p-4 flex flex-col justify-between gap-6 glass-sidebar"
        style={{ minHeight: 'calc(100vh - 11rem)' }}
      >
        <div>
          <h2
            className="px-2.5 mb-3 text-base font-bold font-editorial-display tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Your little corner
          </h2>

          <nav aria-label="Sidebar navigation" className="space-y-1">
            {navLinks.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                onClick={handleNavClick}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all',
                    isActive ? 'font-semibold' : 'hover:opacity-85',
                  )
                }
                style={({ isActive }) => ({
                  backgroundColor: isActive ? 'var(--bg-active)' : 'transparent',
                  color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  border: isActive
                    ? 'var(--border-width) solid var(--border-default)'
                    : 'var(--border-width) solid transparent',
                })}
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      className="w-4 h-4 shrink-0"
                      style={{ color: isActive ? 'var(--accent)' : 'var(--text-secondary)' }}
                    />
                    <span className="truncate">{label}</span>
                  </>
                )}
              </NavLink>
            ))}
          </nav>
        </div>

        {/* Bottom Editorial Note */}
        <div
          className="pt-4 border-t px-2"
          style={{ borderColor: 'var(--border-default)' }}
        >
          <p
            className="text-xs italic font-editorial-serif leading-relaxed"
            style={{ color: 'var(--text-secondary)' }}
          >
            &ldquo;Music sounds better together. Stay a little longer.&rdquo;
          </p>
        </div>
      </div>
    </aside>
  );
};

export default Sidebar;
