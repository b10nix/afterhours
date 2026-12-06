/**
 * Visualizer Component
 * Milestone 4.1 Aurora Glass Redesign
 * Real-time audio waveform and spectrum visualizer with Aurora gradients
 */

import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../../audio/audio-engine';
import { usePlayerStore } from '../../stores/player.store';

export interface VisualizerProps {
  className?: string;
  variant?: 'bars' | 'wave' | 'minimal';
  barCount?: number;
}

export const Visualizer: React.FC<VisualizerProps> = ({
  className = '',
  variant = 'bars',
  barCount = 32,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const isPlaying = playbackState === 'playing';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let active = true;
    let dataArray: Uint8Array<ArrayBuffer> | null = null;

    const drawIdle = () => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);
      if (variant === 'minimal') {
        ctx.fillStyle = 'rgba(182, 161, 255, 0.25)';
        const barW = width / 4;
        for (let i = 0; i < 4; i++) {
          const h = 3;
          ctx.fillRect(i * (barW + 2), height - h, barW - 2, h);
        }
      } else if (variant === 'wave') {
        ctx.strokeStyle = 'rgba(182, 161, 255, 0.25)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, height / 2);
        ctx.lineTo(width, height / 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(182, 161, 255, 0.18)';
        const totalBars = Math.min(barCount, 32);
        const gap = 2;
        const barWidth = (width - gap * (totalBars - 1)) / totalBars;
        for (let i = 0; i < totalBars; i++) {
          const h = 4;
          const x = i * (barWidth + gap);
          ctx.fillRect(x, height - h, barWidth, h);
        }
      }
    };

    const render = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) {
        animId = 0;
        return;
      }

      const analyser = audioEngine.getAnalyserNode();
      if (!analyser || !isPlaying) {
        drawIdle();
        animId = 0;
        return;
      }

      animId = requestAnimationFrame(render);
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      if (!dataArray || dataArray.length !== analyser.frequencyBinCount) {
        dataArray = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      }

      if (variant === 'wave') {
        analyser.getByteTimeDomainData(dataArray);

        ctx.lineWidth = 2.5;
        const gradient = ctx.createLinearGradient(0, 0, width, 0);
        gradient.addColorStop(0, 'rgba(182, 161, 255, 0.7)');
        gradient.addColorStop(0.5, 'rgba(142, 200, 255, 1)');
        gradient.addColorStop(1, 'rgba(143, 227, 208, 0.8)');
        ctx.strokeStyle = gradient;

        ctx.beginPath();
        const sliceWidth = width / dataArray.length;
        let x = 0;

        for (let i = 0; i < dataArray.length; i++) {
          const v = dataArray[i] / 128.0;
          const y = (v * height) / 2;

          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
          x += sliceWidth;
        }

        ctx.stroke();
      } else if (variant === 'minimal') {
        analyser.getByteFrequencyData(dataArray);

        const miniBars = 4;
        const gap = 2;
        const barWidth = (width - gap * (miniBars - 1)) / miniBars;
        const step = Math.floor(dataArray.length / (miniBars * 4));

        ctx.fillStyle = '#1ED760';

        for (let i = 0; i < miniBars; i++) {
          const val = dataArray[i * step] || 0;
          const barHeight = Math.max(3, (val / 255) * height);
          const x = i * (barWidth + gap);
          const y = height - barHeight;

          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, barHeight, 2);
          ctx.fill();
        }
      } else {
        // Clean neutral dark / Spotify-inspired frequency bars
        analyser.getByteFrequencyData(dataArray);

        const totalBars = Math.min(barCount, 48);
        const gap = 3;
        const barWidth = Math.max(2, (width - gap * (totalBars - 1)) / totalBars);
        const step = Math.floor(dataArray.length / (totalBars * 1.5));

        const gradient = ctx.createLinearGradient(0, height, 0, 0);
        gradient.addColorStop(0, 'rgba(255, 255, 255, 0.25)');
        gradient.addColorStop(0.7, 'rgba(255, 255, 255, 0.72)');
        gradient.addColorStop(1, 'rgba(30, 215, 96, 0.95)');
        ctx.fillStyle = gradient;

        for (let i = 0; i < totalBars; i++) {
          const val = dataArray[i * step] || 0;
          const barHeight = Math.max(3, (val / 255) * height);
          const x = i * (barWidth + gap);
          const y = height - barHeight;

          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, barHeight, [2, 2, 0, 0]);
          ctx.fill();
        }
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden && active && !animId && isPlaying) {
        render();
      }
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    render();

    return () => {
      active = false;
      if (animId) cancelAnimationFrame(animId);
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [isPlaying, variant, barCount]);

  return (
    <canvas
      ref={canvasRef}
      className={`w-full h-full block ${className}`}
      width={variant === 'minimal' ? 24 : 320}
      height={variant === 'minimal' ? 16 : 64}
    />
  );
};

export default Visualizer;
