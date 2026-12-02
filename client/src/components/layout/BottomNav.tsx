/**
 * Floating Pill Bottom Navigation Bar (Mobile & Telegram Mini App)
 * M6.12 Signature Editorial Sketchbook floating capsule:
 * - 60px height, capsule shape, 1.25px fine-liner border, backdrop blur(24px)
 * - 4 tabs: Home, Search, Library, Profile
 * - Hides cleanly when mobile virtual keyboard opens
 */

import type { FC, ComponentType } from 'react';
import { NavLink } from 'react-router-dom';
import { Home, Search, Library, User } from 'lucide-react';
import { useTelegram } from '../../hooks/use-telegram';
import { overlayHistory } from '../../services/overlay-history';
import { usePlayerStore } from '../../stores/player.store';
import { useUiStore } from '../../stores/ui.store';
import { cn } from '../common/Button';

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string; style?: React.CSSProperties }>;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/discover', label: 'Home', icon: Home },
  { to: '/search', label: 'Search', icon: Search },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/profile', label: 'Profile', icon: User },
];

export const BottomNav: FC = () => {
  const { hapticImpact } = useTelegram();
  const isMobileKeyboardOpen = useUiStore((s) => s.isMobileKeyboardOpen);

  if (isMobileKeyboardOpen) {
    return null;
  }

  const handleNavClick = () => {
    hapticImpact('light');
    overlayHistory.dismissPlayerOverlays();
    usePlayerStore.getState().setFullPlayerOpen(false);
  };

  return (
    <div
      className="md:hidden fixed inset-x-0 bottom-0 z-nav px-3 pointer-events-none"
      style={{
        paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom, 0px))',
      }}
    >
      <nav
        aria-label="Mobile navigation"
        className="pointer-events-auto mx-auto max-w-md h-[60px] rounded-full flex items-center justify-around px-2 transition-all"
        style={{
          backgroundColor: 'var(--bg-nav-mobile)',
          border: 'var(--border-width) solid var(--border-default)',
          backdropFilter: 'blur(24px)',
          WebkitBackdropFilter: 'blur(24px)',
          boxShadow: 'var(--pill-shadow)',
        }}
      >
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={handleNavClick}
            className={({ isActive }) =>
              cn(
                'flex flex-col items-center justify-center flex-1 h-full py-1 transition-colors select-none rounded-full',
                isActive ? 'font-semibold' : 'font-medium',
              )
            }
            style={({ isActive }) => ({
              color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
            })}
          >
            {({ isActive }) => (
              <>
                <Icon
                  className={cn(
                    'w-[19px] h-[19px] mb-0.5 transition-transform duration-150',
                    isActive ? 'stroke-[2.2px]' : 'stroke-[1.75px]',
                  )}
                  style={{ color: isActive ? 'var(--accent)' : 'var(--text-secondary)' }}
                />
                <span className="leading-none text-[10px] tracking-tight">{label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  );
};

export default BottomNav;
