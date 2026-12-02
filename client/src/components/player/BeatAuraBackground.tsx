import React, { useEffect, useRef, useState } from 'react';
import { audioEffects } from '../../audio/audio-effects';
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
  const [beatEnergy, setBeatEnergy] = useState<number>(0);
  const smoothEnergyRef = useRef<number>(0);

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

  useEffect(() => {
    onActiveColorChange?.(rawC1);
  }, [rawC1, onActiveColorChange]);

  // Smooth harmonic + Web Audio bass/energy reactivity
  useEffect(() => {
    if (!enabled || !isPlaying) {
      smoothEnergyRef.current = 0;
      setBeatEnergy(0);
      return;
    }

    let rafId = 0;
    let lastUpdate = 0;
    let freqBuf: Uint8Array<ArrayBuffer> | null = null;

    const tick = (now: number) => {
      if (now - lastUpdate >= 60) {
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
        setBeatEnergy(smoothEnergyRef.current);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [enabled, isPlaying]);

  if (!enabled) return null;

  const blendMode = isPaper ? 'multiply' : 'screen';
  // Dark mode: 0.38 idle -> 0.65..0.85 peak during beats; Paper: 0.32..0.45 soft watercolor
  const containerOpacity = isPaper
    ? isPlaying
      ? 0.34 + beatEnergy * 0.11
      : 0.32
    : isPlaying
      ? 0.62 + beatEnergy * 0.23
      : 0.38;

  const pulseScale = isPlaying ? 1 + beatEnergy * 0.06 : 1;

  return (
    <div
      data-testid="beat-aura-bg"
      aria-hidden="true"
      className="pointer-events-none fixed z-0 overflow-hidden"
      style={{
        inset: '-16%',
        mixBlendMode: blendMode,
        opacity: containerOpacity,
        transform: `scale(${pulseScale.toFixed(3)})`,
        transition: 'opacity 320ms ease, transform 240ms ease-out',
      }}
    >
      {/* Large layered radial orbs */}
      <div
        className="editorial-aurora-orb absolute top-[4%] left-[6%] w-[58%] h-[52%] rounded-full"
        style={{
          background: `radial-gradient(circle, ${c1} 0%, transparent 70%)`,
          filter: 'blur(72px)',
        }}
      />
      <div
        className="editorial-aurora-orb absolute bottom-[6%] right-[4%] w-[62%] h-[56%] rounded-full"
        style={{
          background: `radial-gradient(circle, ${c2} 0%, transparent 72%)`,
          filter: 'blur(84px)',
          animationDelay: '-6s',
        }}
      />
      <div
        className="editorial-aurora-orb absolute top-[34%] left-[26%] w-[52%] h-[48%] rounded-full"
        style={{
          background: `radial-gradient(circle, ${c3} 0%, transparent 72%)`,
          filter: 'blur(64px)',
          animationDelay: '-11s',
        }}
      />

      {/* Overlapping soft gradient waves */}
      <div
        className="editorial-aurora-orb absolute top-[18%] right-[14%] w-[64%] h-[36%] rounded-full"
        style={{
          background: `linear-gradient(125deg, ${c1} 0%, ${c2} 55%, transparent 100%)`,
          filter: 'blur(42px)',
          opacity: 0.7,
          animationDelay: '-3s',
        }}
      />
      <div
        className="editorial-aurora-orb absolute bottom-[18%] left-[12%] w-[60%] h-[34%] rounded-full"
        style={{
          background: `linear-gradient(305deg, ${c2} 0%, ${c3} 55%, transparent 100%)`,
          filter: 'blur(42px)',
          opacity: 0.65,
          animationDelay: '-9s',
        }}
      />
    </div>
  );
};
