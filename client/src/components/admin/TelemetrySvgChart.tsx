import React, { useMemo } from 'react';

export interface TelemetryChartSeries {
  id: string;
  label: string;
  color: string;
  values: Array<number | null>;
  dashed?: boolean;
  fillArea?: boolean;
  valueFormatter?: (value: number) => string;
  yMaxOverride?: number | null;
}

export interface TelemetrySvgChartProps {
  title: string;
  subtitle?: string;
  testId?: string;
  series: TelemetryChartSeries[];
  timestamps?: string[];
  yMin?: number;
  yMax?: number | null;
  minYMaxFloor?: number;
  referenceLine?: { value: number; label: string; color?: string } | null;
  valueFormatter: (value: number) => string;
  emptyStateMessage?: string;
  zeroStateMessage?: string;
  isZeroBaseline?: boolean;
  scopeBadge?: string | null;
}

const SVG_W = 320;
const SVG_H = 88;
const PAD_X = 6;
const PAD_Y = 8;

interface PlotSegment {
  d: string;
  areaD: string;
  points: Array<{ x: number; y: number; value: number; idx: number }>;
}

function buildSegmentedPaths(
  values: Array<number | null>,
  totalSlots: number,
  yMin: number,
  yMax: number,
): PlotSegment[] {
  const usableW = SVG_W - PAD_X * 2;
  const usableH = SVG_H - PAD_Y * 2;
  const spanY = yMax - yMin > 0 ? yMax - yMin : 1;
  const count = Math.max(totalSlots, values.length, 1);
  const baselineY = SVG_H - PAD_Y;

  const segments: PlotSegment[] = [];
  let currentPoints: Array<{ x: number; y: number; value: number; idx: number }> = [];

  const flushSegment = () => {
    if (currentPoints.length === 0) return;
    const d = currentPoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      .join(' ');
    const first = currentPoints[0];
    const last = currentPoints[currentPoints.length - 1];
    const areaD =
      currentPoints.length >= 2
        ? `${d} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`
        : '';
    segments.push({ d, areaD, points: currentPoints });
    currentPoints = [];
  };

  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val === null || val === undefined || !Number.isFinite(val)) {
      flushSegment();
      continue;
    }
    const xRatio = count > 1 ? i / (count - 1) : 0.5;
    const clampedVal = Math.max(yMin, Math.min(yMax, val));
    const yRatio = (clampedVal - yMin) / spanY;
    const x = PAD_X + xRatio * usableW;
    const y = SVG_H - PAD_Y - yRatio * usableH;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      currentPoints.push({ x, y, value: val, idx: i });
    }
  }
  flushSegment();

  return segments;
}

export const TelemetrySvgChart: React.FC<TelemetrySvgChartProps> = ({
  title,
  subtitle,
  testId,
  series,
  timestamps = [],
  yMin = 0,
  yMax = null,
  minYMaxFloor = 1,
  referenceLine = null,
  valueFormatter,
  emptyStateMessage = 'Warming up (collecting 5s samples...)',
  zeroStateMessage,
  isZeroBaseline = false,
  scopeBadge,
}) => {
  const maxSlots = useMemo(
    () => Math.max(timestamps.length, ...series.map((s) => s.values.length), 0),
    [timestamps.length, series],
  );

  const hasAnyValidPoint = useMemo(
    () => series.some((s) => s.values.some((v) => v !== null && Number.isFinite(v))),
    [series],
  );

  const computedYMax = useMemo(() => {
    if (yMax !== null && Number.isFinite(yMax) && yMax > yMin) {
      return yMax;
    }
    let maxVal = 0;
    for (const s of series) {
      for (const v of s.values) {
        if (v !== null && Number.isFinite(v) && v > maxVal) {
          maxVal = v;
        }
      }
    }
    if (referenceLine && Number.isFinite(referenceLine.value)) {
      maxVal = Math.max(maxVal, referenceLine.value);
    }
    const padded = maxVal > 0 ? maxVal * 1.15 : minYMaxFloor;
    return Math.max(minYMaxFloor, padded);
  }, [yMax, yMin, minYMaxFloor, series, referenceLine]);

  const plottedSeries = useMemo(
    () =>
      series.map((s) => {
        let seriesYMax = computedYMax;
        if (s.yMaxOverride !== undefined && s.yMaxOverride !== null && Number.isFinite(s.yMaxOverride) && s.yMaxOverride > yMin) {
          seriesYMax = s.yMaxOverride;
        } else if (s.yMaxOverride === null) {
          let maxSeriesVal = 0;
          for (const v of s.values) {
            if (v !== null && Number.isFinite(v) && v > maxSeriesVal) {
              maxSeriesVal = v;
            }
          }
          seriesYMax = Math.max(minYMaxFloor, maxSeriesVal > 0 ? maxSeriesVal * 1.15 : minYMaxFloor);
        }
        return {
          ...s,
          segments: buildSegmentedPaths(s.values, maxSlots, yMin, seriesYMax),
        };
      }),
    [series, maxSlots, yMin, computedYMax, minYMaxFloor],
  );

  const refLineY = useMemo(() => {
    if (!referenceLine || !Number.isFinite(referenceLine.value)) return null;
    const span = computedYMax - yMin > 0 ? computedYMax - yMin : 1;
    const ratio = Math.max(0, Math.min(1, (referenceLine.value - yMin) / span));
    return SVG_H - PAD_Y - ratio * (SVG_H - PAD_Y * 2);
  }, [referenceLine, computedYMax, yMin]);

  const firstTs = timestamps[0];
  const lastTs = timestamps.length > 0 ? timestamps[timestamps.length - 1] : undefined;

  return (
    <div data-testid={testId} className="theme-card p-3.5 sm:p-4 space-y-2.5 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1.5 sm:gap-2 min-w-0">
        <div className="min-w-0 sm:flex-1">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <h4
              className="text-xs font-sans font-semibold break-words"
              style={{ color: 'var(--text-primary)' }}
            >
              {title}
            </h4>
            {scopeBadge && (
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-mono border shrink-0"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                {scopeBadge}
              </span>
            )}
          </div>
          {subtitle && (
            <p className="text-[11px] leading-snug mt-0.5 break-words" style={{ color: 'var(--text-secondary)' }}>
              {subtitle}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] tabular-nums shrink-0 sm:justify-end">
          {series.map((s) => {
            const validVals = s.values.filter((v): v is number => v !== null && Number.isFinite(v));
            const latestVal = validVals.length > 0 ? validVals[validVals.length - 1] : null;
            const fmt = s.valueFormatter ?? valueFormatter;
            return (
              <span key={s.id} className="inline-flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: s.color }}
                />
                <span>{s.label}:</span>
                <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>
                  {latestVal !== null ? fmt(latestVal) : '—'}
                </strong>
              </span>
            );
          })}
        </div>
      </div>

      {!hasAnyValidPoint ? (
        <div
          data-testid={testId ? `${testId}-empty` : undefined}
          className="h-24 rounded-xl border border-dashed flex items-center justify-center px-3 text-center text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-muted)',
          }}
        >
          {emptyStateMessage}
        </div>
      ) : (
        <div
          className="rounded-xl border px-2 pt-2 pb-1.5 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums px-1 mb-0.5" style={{ color: 'var(--text-muted)' }}>
            <span>Max {valueFormatter(computedYMax)}</span>
            {referenceLine && (
              <span style={{ color: referenceLine.color || 'var(--text-secondary)' }}>
                {referenceLine.label}: {valueFormatter(referenceLine.value)}
              </span>
            )}
          </div>

          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            role="img"
            aria-label={title}
            className="w-full h-24 block overflow-visible"
            preserveAspectRatio="none"
          >
            {/* Mid and bottom grid lines */}
            <line
              x1={PAD_X}
              y1={SVG_H / 2}
              x2={SVG_W - PAD_X}
              y2={SVG_H / 2}
              stroke="var(--border-default)"
              strokeWidth="0.75"
              strokeDasharray="3 3"
              opacity="0.55"
            />
            <line
              x1={PAD_X}
              y1={SVG_H - PAD_Y}
              x2={SVG_W - PAD_X}
              y2={SVG_H - PAD_Y}
              stroke="var(--border-default)"
              strokeWidth="0.75"
              opacity="0.7"
            />

            {refLineY !== null && Number.isFinite(refLineY) && (
              <line
                x1={PAD_X}
                y1={refLineY}
                x2={SVG_W - PAD_X}
                y2={refLineY}
                stroke={referenceLine?.color || 'var(--text-muted)'}
                strokeWidth="1"
                strokeDasharray="4 3"
                opacity="0.8"
              />
            )}

            {plottedSeries.map((s) =>
              s.segments.map((seg, segIdx) => (
                <g key={`${s.id}-${segIdx}`}>
                  {s.fillArea && seg.areaD && (
                    <path d={seg.areaD} fill={s.color} fillOpacity={0.12} stroke="none" />
                  )}
                  {seg.points.length >= 2 ? (
                    <path
                      d={seg.d}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={s.dashed ? '4 3' : undefined}
                    />
                  ) : seg.points.length === 1 ? (
                    <circle
                      cx={seg.points[0].x}
                      cy={seg.points[0].y}
                      r="3"
                      fill={s.color}
                    />
                  ) : null}
                </g>
              )),
            )}
          </svg>

          <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums px-1 pt-0.5" style={{ color: 'var(--text-muted)' }}>
            <span>
              {firstTs ? new Date(firstTs).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' }) : valueFormatter(yMin)}
            </span>
            {isZeroBaseline && zeroStateMessage ? (
              <span data-testid={testId ? `${testId}-zero` : undefined} style={{ color: 'var(--text-secondary)' }}>
                {zeroStateMessage}
              </span>
            ) : (
              <span>{maxSlots} samples</span>
            )}
            <span>
              {lastTs ? new Date(lastTs).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' }) : 'Now'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
