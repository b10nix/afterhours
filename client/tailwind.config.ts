import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}',
  ],
  darkMode: ['class', '[data-theme="editorial-midnight"]', '[data-theme="minimal-dark"]'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
        serif: ['var(--font-serif)'],
        display: ['var(--font-heading)'],
        mono: ['var(--font-mono)'],
      },
      colors: {
        canvas: 'var(--bg-canvas)',
        elevated: 'var(--bg-elevated)',
        active: 'var(--bg-active)',
        ink: 'var(--text-primary)',
        midnight: {
          950: 'var(--bg-canvas)',
          900: 'var(--bg-surface)',
          850: 'var(--bg-surface)',
          800: 'var(--bg-elevated)',
          700: 'var(--bg-active)',
          600: 'var(--border-strong)',
        },
        surface: {
          DEFAULT: 'rgb(var(--tw-surface-primary) / <alpha-value>)',
          secondary: 'rgb(var(--tw-surface-secondary) / <alpha-value>)',
          tertiary: 'rgb(var(--tw-surface-tertiary) / <alpha-value>)',
          hover: 'rgb(var(--tw-surface-hover) / <alpha-value>)',
          active: 'rgb(var(--tw-surface-active) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'rgb(var(--tw-accent) / <alpha-value>)',
          hover: 'rgb(var(--tw-accent-hover) / <alpha-value>)',
          glow: 'rgb(var(--tw-accent) / 0.18)',
          mint: 'var(--jam-indicator)',
          ice: 'var(--text-secondary)',
          rose: 'var(--danger)',
        },
        danger: 'var(--danger)',
        primary: {
          DEFAULT: 'rgb(var(--tw-text-primary) / <alpha-value>)',
          secondary: 'rgb(var(--tw-text-secondary) / <alpha-value>)',
          muted: 'rgb(var(--tw-text-muted) / <alpha-value>)',
        },
      },
      borderRadius: {
        'xs': 'var(--radius-xs)',
        'sm': 'var(--radius-sm)',
        'md': 'var(--radius-md)',
        'lg': 'var(--radius-lg)',
        'xl': 'var(--radius-xl)',
        'card': 'var(--radius-card)',
      },
      boxShadow: {
        'glass-sm': 'var(--shadow-sm)',
        'glass-md': 'var(--shadow-md)',
        'glass-lg': 'var(--shadow-lg)',
        'glass-regular': 'var(--glass-regular-shadow)',
        'glass-clear': 'var(--glass-clear-shadow)',
        'card': 'var(--card-shadow)',
        'pill': 'var(--pill-shadow)',
        'accent-glow': 'var(--shadow-glow)',
        'mint-glow': 'var(--shadow-glow-mint)',
        'ice-glow': 'var(--shadow-glow-ice)',
      },
      height: {
        'player': 'var(--player-height)',
        'nav': 'var(--nav-height)',
      },
      width: {
        'sidebar': 'var(--sidebar-width)',
      },
      zIndex: {
        'base': 'var(--z-base)',
        'nav': 'var(--z-nav)',
        'mini-player': 'var(--z-mini-player)',
        'sheet': 'var(--z-sheet)',
        'modal': 'var(--z-modal)',
        'toast': 'var(--z-toast)',
      },
      backdropBlur: {
        'glass': '16px',
        'glass-regular': '16px',
        'glass-clear': '12px',
        'glass-deep': '24px',
      },
    },
  },
  plugins: [],
};

export default config;
