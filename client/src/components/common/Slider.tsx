/**
 * Accessible Custom Range Slider Component
 * Worker 1 Owned: Shell & Design System
 */

import { ChangeEvent, forwardRef, useId } from 'react';
import { cn } from './Button';

export interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  onChangeEnd?: (value: number) => void;
  vertical?: boolean;
  disabled?: boolean;
  label?: string;
  className?: string;
  showValueTooltip?: boolean;
  formatTooltip?: (val: number) => string;
}

export const Slider = forwardRef<HTMLInputElement, SliderProps>(
  (
    {
      value,
      min = 0,
      max = 100,
      step = 1,
      onChange,
      onChangeEnd,
      vertical = false,
      disabled = false,
      label,
      className,
      showValueTooltip = false,
      formatTooltip = (val) => val.toString(),
    },
    ref,
  ) => {
    const id = useId();
    const clampedValue = Math.min(Math.max(value, min), max);
    const percentage = ((clampedValue - min) / (max - min)) * 100;

    const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
      onChange(parseFloat(e.target.value));
    };

    const handleMouseUp = () => {
      if (onChangeEnd) onChangeEnd(clampedValue);
    };

    const handleTouchEnd = () => {
      if (onChangeEnd) onChangeEnd(clampedValue);
    };

    return (
      <div
        className={cn(
          'relative flex items-center select-none group',
          vertical ? 'flex-col h-full w-8 justify-center py-2' : 'w-full h-8',
          className,
        )}
      >
        {label && (
          <label htmlFor={id} className="sr-only">
            {label}
          </label>
        )}

        {/* Visual Track Container */}
        <div
          className={cn(
            'relative rounded-full bg-midnight-700/70 overflow-hidden pointer-events-none border border-white/5',
            vertical ? 'w-2 h-full' : 'h-2 w-full',
          )}
        >
          {/* Filled Track Segment */}
          <div
            className="absolute rounded-full bg-accent transition-all duration-75 group-hover:bg-accent-hover"
            style={
              vertical
                ? {
                    bottom: 0,
                    width: '100%',
                    height: `${percentage}%`,
                  }
                : {
                    left: 0,
                    height: '100%',
                    width: `${percentage}%`,
                  }
            }
          />
        </div>

        {/* Real Range Input Layer */}
        <input
          ref={ref}
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={clampedValue}
          disabled={disabled}
          onChange={handleChange}
          onMouseUp={handleMouseUp}
          onTouchEnd={handleTouchEnd}
          aria-label={label || 'Slider'}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={clampedValue}
          className={cn(
            'absolute inset-0 opacity-0 cursor-pointer disabled:cursor-not-allowed',
            vertical ? 'h-full w-full [writing-mode:vertical-lr] [direction:rtl]' : 'w-full h-full',
          )}
        />

        {/* Interactive Custom Thumb Indicator */}
        <div
          className={cn(
            'absolute pointer-events-none rounded-full bg-white shadow-md border-2 border-accent transition-transform duration-75',
            'group-hover:scale-125 group-active:scale-110 group-hover:shadow-accent-glow',
            vertical ? 'w-4 h-4 left-1/2 -translate-x-1/2' : 'w-4 h-4 top-1/2 -translate-y-1/2',
          )}
          style={
            vertical
              ? { bottom: `calc(${percentage}% - 8px)` }
              : { left: `calc(${percentage}% - 8px)` }
          }
        />

        {/* Optional Value Tooltip on Hover */}
        {showValueTooltip && (
          <div
            className={cn(
              'absolute opacity-0 group-hover:opacity-100 transition-opacity duration-150 pointer-events-none px-2 py-0.5 rounded text-[11px] font-mono bg-midnight-800 border border-white/10 text-white shadow-lg whitespace-nowrap',
              vertical ? 'left-9' : '-top-7',
            )}
            style={
              vertical
                ? { bottom: `calc(${percentage}% - 10px)` }
                : { left: `calc(${percentage}% - 16px)` }
            }
          >
            {formatTooltip(clampedValue)}
          </div>
        )}
      </div>
    );
  },
);

Slider.displayName = 'Slider';
export default Slider;
