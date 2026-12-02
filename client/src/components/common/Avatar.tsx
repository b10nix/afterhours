/**
 * Avatar Component
 * Worker 1 Owned: Shell & Design System
 */

import { useState, FC } from 'react';
import { cn } from './Button';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type AvatarStatus = 'online' | 'offline' | 'idle';

export interface AvatarProps {
  src?: string | null;
  alt?: string;
  name?: string;
  size?: AvatarSize;
  statusIndicator?: AvatarStatus;
  className?: string;
}

const sizeStyles: Record<AvatarSize, { container: string; text: string; dot: string }> = {
  xs: { container: 'w-6 h-6 rounded-sm', text: 'text-[10px]', dot: 'w-1.5 h-1.5' },
  sm: { container: 'w-8 h-8 rounded-md', text: 'text-xs', dot: 'w-2 h-2' },
  md: { container: 'w-10 h-10 rounded-lg', text: 'text-sm font-medium', dot: 'w-2.5 h-2.5' },
  lg: { container: 'w-12 h-12 rounded-xl', text: 'text-base font-semibold', dot: 'w-3 h-3' },
  xl: { container: 'w-16 h-16 rounded-2xl', text: 'text-lg font-bold', dot: 'w-3.5 h-3.5' },
};

const statusStyles: Record<AvatarStatus, string> = {
  online: 'bg-[#1ED760]',
  idle: 'bg-amber-400',
  offline: 'bg-[#717171]',
};

// Deterministic neutral dark surface tones for consistent avatar fallbacks
function getInitialsGradient(name: string): string {
  const hash = name.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  const gradients = [
    'from-[#2A2A2A] to-[#1E1E1E]',
    'from-[#333333] to-[#222222]',
    'from-[#2E2E2E] to-[#1F1F1F]',
  ];
  return gradients[hash % gradients.length];
}

function getInitials(name?: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) {
    return parts[0].substring(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export const Avatar: FC<AvatarProps> = ({
  src,
  alt,
  name = 'User',
  size = 'md',
  statusIndicator,
  className,
}) => {
  const [imageError, setImageError] = useState(false);
  const { container, text, dot } = sizeStyles[size];
  const initials = getInitials(name);
  const gradientClass = getInitialsGradient(name);

  return (
    <div className={cn('relative inline-flex flex-shrink-0 select-none', className)}>
      <div
        className={cn(
          'relative flex items-center justify-center overflow-hidden border border-white/10 bg-midnight-800',
          container,
        )}
      >
        {src && !imageError ? (
          <img
            src={src}
            alt={alt || name}
            onError={() => setImageError(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div
            className={cn(
              'w-full h-full flex items-center justify-center bg-gradient-to-tr text-white uppercase tracking-wider',
              gradientClass,
              text,
            )}
          >
            {initials}
          </div>
        )}
      </div>

      {/* Online/Status Indicator Dot */}
      {statusIndicator && (
        <span
          className={cn(
            'absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-midnight-950',
            dot,
            statusStyles[statusIndicator],
          )}
        />
      )}
    </div>
  );
};

export default Avatar;
