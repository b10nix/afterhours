/**
 * IconButton Component
 * Worker 1 Owned: Shell & Design System
 */

import { ButtonHTMLAttributes, forwardRef, ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from './Button';

export type IconButtonVariant = 'primary' | 'secondary' | 'ghost' | 'glass';
export type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  isLoading?: boolean;
  icon?: ReactNode;
  'aria-label': string; // Required for accessibility
}

const variantStyles: Record<IconButtonVariant, string> = {
  primary:
    'bg-white text-[#121212] hover:bg-[#EAEAEA] active:scale-95',
  secondary:
    'bg-[#242424] text-white hover:bg-[#2E2E2E] border border-white/[0.08] active:scale-95',
  ghost:
    'bg-transparent text-primary-secondary hover:text-white hover:bg-white/8 active:scale-95',
  glass:
    'glass-clear text-white hover:bg-[#2E2E2E] active:scale-95',
};

const sizeStyles: Record<IconButtonSize, string> = {
  xs: 'w-7 h-7 rounded-sm',
  sm: 'w-8 h-8 rounded-md',
  md: 'w-10 h-10 rounded-lg',
  lg: 'w-12 h-12 rounded-xl',
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    {
      className,
      variant = 'ghost',
      size = 'md',
      isLoading = false,
      icon,
      children,
      disabled,
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || isLoading}
        className={cn(
          'inline-flex items-center justify-center transition-all duration-150 outline-none select-none',
          'disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none',
          variantStyles[variant],
          sizeStyles[size],
          className,
        )}
        {...props}
      >
        {isLoading ? (
          <Loader2 className="w-4 h-4 animate-spin text-current" />
        ) : (
          icon || children
        )}
      </button>
    );
  },
);

IconButton.displayName = 'IconButton';
export default IconButton;
