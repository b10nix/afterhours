import React, { useEffect, useRef, useState } from 'react';
import { audioEffects } from '../../audio/audio-effects';
import { playbackDiagnostics } from '../../audio/playback-diagnostics';
import { useThemeStore } from '../../stores/theme.store';

export type AuraColorPreset = 'auto' | 'purple' | 'green' | 'sky' | 'orange' | 'white';

export const PRESET_COLORS: Record<Exclude<AuraColorPreset, 'auto'>, [string, string, string]> = {
  purple: ['#9333EA', '#C084FC', '#7E22CE'],
  green: ['#16A34A', '#52B788', '#2F7D57'],
  sky: ['#0284C7', '#38BDF8', '#60A5FA'],
  orange: ['#C86D51', '#F59E0B', '#DF7F60'],
  white: ['#E5E0D5', '#FFFFFF', '#D6D1C7'],
};

export interface BeatAuraBackgroundProps {
  enabled: boolean;
  preset: AuraColorPreset;
  artworkUrl?: string | null;
  isPlaying: boolean;
  onActiveColorChange?: (primaryColor: string) => void;
}

export const BeatAuraBackground: React.FC<BeatAuraBackgroundProps> = ({
  enabled,
  preset,
  artworkUrl,
  isPlaying,
  onActiveColorChange,
}) => {
  const theme = useThemeStore((s) => s.theme);
  const [autoColors, setAutoColors] = useState<[string, string, string]>([
    '#C86D51',
    '#9333EA',
    '#52B788',
  ]);
  const smoothEnergyRef = useRef<number>(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled || preset !== 'auto' || !artworkUrl) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 12;
        canvas.height = 12;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 12, 12);
        const data = ctx.getImageData(0, 0, 12, 12).data;
        let r1 = 0, g1 = 0, b1 = 0, c1 = 0;
        let r2 = 0, g2 = 0, b2 = 0, c2 = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if ((i / 4) % 2 === 0) {
            r1 += r; g1 += g; b1 += b; c1++;
          } else {
            r2 += r; g2 += g; b2 += b; c2++;
          }
        }
        if (c1 > 0 && c2 > 0) {
          const col1 = `rgb(${Math.round(r1 / c1)}, ${Math.round(g1 / c1)}, ${Math.round(b1 / c1)})`;
          const col2 = `rgb(${Math.round(r2 / c2)}, ${Math.round(g2 / c2)}, ${Math.round(b2 / c2)})`;
          setAutoColors([col1, col2, col1]);
        }
      } catch {
        // CORS-restricted artwork gracefully falls back to theme-safe colors
      }
    };
    img.src = artworkUrl;
    return () => {
      cancelled = true;
    };
  }, [enabled, preset, artworkUrl]);

  const [rawC1, rawC2, rawC3] =
    preset === 'auto' ? autoColors : PRESET_COLORS[preset];

  const isPaper = theme === 'editorial-paper';
  // On light paper theme, White/Pearl uses a cool mist/pearl wash so it remains visible
  const [c1, c2, c3] =
    isPaper && preset === 'white'
      ? ['#B8B3A8', '#CBD5E1', '#D6D1C7']
      : [rawC1, rawC2, rawC3];

  const baseIdleOpacity = isPaper ? 0.32 : 0.38;

  useEffect(() => {
    onActiveColorChange?.(rawC1);
  }, [rawC1, onActiveColorChange]);

  // Smooth harmonic + Web Audio bass/energy reactivity via direct CSS style updates (0 React re-renders)
  useEffect(() => {
    const el = containerRef.current;
    const applyVisualState = (energy: number, active: boolean) => {
      if (!el) return;
      const opacity = isPaper
        ? active
          ? 0.34 + energy * 0.11
          : 0.32
        : active
          ? 0.62 + energy * 0.23
          : 0.38;
      const scale = active ? 1 + energy * 0.05 : 1;
      el.style.opacity = opacity.toFixed(3);
      el.style.transform = `scale3d(${scale.toFixed(3)}, ${scale.toFixed(3)}, 1)`;
    };

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!enabled || !isPlaying || prefersReducedMotion) {
      smoothEnergyRef.current = 0;
      applyVisualState(0, false);
      return;
    }

    let rafId = 0;
    let active = true;
    let lastUpdate = 0;
    let freqBuf: Uint8Array<ArrayBuffer> | null = null;

    const tick = (now: number) => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        return;
      }
      if (now - lastUpdate >= 85) {
        lastUpdate = now;
        const analyser = audioEffects.getAnalyser();
        let targetEnergy = 0.25 + 0.2 * Math.sin(now / 1200);

        if (analyser) {
          if (!freqBuf || freqBuf.length !== analyser.frequencyBinCount) {
            freqBuf = new Uint8Array(analyser.frequencyBinCount);
          }
          analyser.getByteFrequencyData(freqBuf);
          // Focus on bass/low-mid bins (0..18) for smooth musical pulse
          let sum = 0;
          const bins = Math.min(18, freqBuf.length);
          for (let i = 0; i < bins; i++) {
            sum += freqBuf[i];
          }
          const avg = bins > 0 ? sum / (bins * 255) : 0;
          if (avg > 0.01) {
            targetEnergy = Math.min(1, avg * 1.45);
          }
        }

        // Smooth EMA to prevent harsh flickering
        smoothEnergyRef.current = smoothEnergyRef.current * 0.78 + targetEnergy * 0.22;
        applyVisualState(smoothEnergyRef.current, true);
        playbackDiagnostics.recordBeatAuraUpdate();
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden && active && !rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    if (typeof document === 'undefined' || !document.hidden) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, isPlaying, isPaper]);

  if (!enabled) return null;

  const blendMode = isPaper ? 'multiply' : 'screen';

  return (
    <div
      ref={containerRef}
      data-testid="beat-aura-bg"
      aria-hidden="true"
      className="pointer-events-none fixed z-0 overflow-hidden"
      style={{
        inset: '-16%',
        mixBlendMode: blendMode,
        opacity: baseIdleOpacity,
        transform: 'scale3d(1, 1, 1)',
        willChange: 'opacity, transform',
        transition: 'opacity 320ms ease, transform 240ms ease-out',
      }}
    >
      {/* Large feathered radial gradients (GPU-light, no heavy offscreen CSS filter blur passes) */}
      <div
        className="editorial-aurora-orb absolute top-[-4%] left-[-2%] w-[72%] h-[68%] rounded-full"
        style={{
          background: `radial-gradient(circle, ${c1} 0%, ${c1}55 32%, transparent 72%)`,
          opacity: 0.78,
        }}
      />
      <div
        className="editorial-aurora-orb absolute bottom-[-4%] right-[-2%] w-[76%] h-[72%] rounded-full"
        style={{
          background: `radial-gradient(circle, ${c2} 0%, ${c2}4D 34%, transparent 74%)`,
          opacity: 0.75,
          animationDelay: '-6s',
        }}
      />
      <div
        className="editorial-aurora-orb absolute top-[24%] left-[16%] w-[68%] h-[62%] rounded-full"
        style={{
          background: `radial-gradient(circle, ${c3} 0%, ${c3}40 30%, transparent 72%)`,
          opacity: 0.65,
          animationDelay: '-11s',
        }}
      />
    </div>
  );
};
