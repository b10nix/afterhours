import React, { useEffect, useState } from 'react';
import { Activity, ChevronDown, ChevronUp, Copy, Flag, RotateCcw } from 'lucide-react';
import {
  playbackDiagnostics,
  type PlaybackDiagnosticsSnapshot,
} from '../../audio/playback-diagnostics';

const CATEGORY_LABELS: Record<
  PlaybackDiagnosticsSnapshot['attributionSummary']['primaryCategory'],
  string
> = {
  healthy: 'Healthy',
  server_network_delay: 'Server / Network Delay',
  mse_buffer_starvation: 'MSE Buffer Starvation',
  mse_append_backlog: 'MSE Append Backpressure',
  audiocontext_interruption: 'AudioContext Interruption',
  main_thread_jank: 'Main-Thread UI Jank',
};

export interface PlaybackDiagnosticsCardProps {
  onNotify?: (message: string, type?: 'success' | 'info' | 'error') => void;
  defaultExpanded?: boolean;
  hideHeader?: boolean;
}

export const PlaybackDiagnosticsCard: React.FC<PlaybackDiagnosticsCardProps> = ({
  onNotify,
  defaultExpanded = false,
  hideHeader = false,
}) => {
  const [expanded, setExpanded] = useState(
    () => defaultExpanded || hideHeader || playbackDiagnostics.isEnabled(),
  );
  const [snapshot, setSnapshot] = useState<PlaybackDiagnosticsSnapshot>(() =>
    playbackDiagnostics.getSnapshot(),
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!expanded && !snapshot.enabled) {
      return;
    }
    setSnapshot(playbackDiagnostics.getSnapshot());
    return playbackDiagnostics.subscribe((next) => {
      setSnapshot(next);
    });
  }, [expanded, snapshot.enabled]);

  const handleToggleEnabled = () => {
    const next = !snapshot.enabled;
    playbackDiagnostics.setEnabled(next);
    const updated = playbackDiagnostics.getSnapshot();
    setSnapshot(updated);
    if (next) {
      setExpanded(true);
    }
    onNotify?.(next ? 'Playback Diagnostics enabled' : 'Playback Diagnostics disabled', 'info');
  };

  const handleMarkStutter = () => {
    playbackDiagnostics.markStutter('user_marked_stutter');
    setSnapshot(playbackDiagnostics.getSnapshot());
    setExpanded(true);
    onNotify?.('Stutter timestamp captured in diagnostics log', 'info');
  };

  const handleCopyJson = async () => {
    const current = playbackDiagnostics.getSnapshot();
    const json = JSON.stringify(current, null, 2);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(json);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      onNotify?.('Playback diagnostics JSON copied', 'success');
    } catch {
      onNotify?.('Clipboard unavailable in this browser context', 'error');
    }
  };

  const handleReset = () => {
    playbackDiagnostics.reset();
    setSnapshot(playbackDiagnostics.getSnapshot());
    onNotify?.('Playback diagnostics cleared', 'info');
  };

  const primaryLabel = CATEGORY_LABELS[snapshot.attributionSummary.primaryCategory];
  const isHealthy = snapshot.attributionSummary.primaryCategory === 'healthy';

  const statusPill = (
    <span
      data-testid="playback-diagnostics-status-pill"
      className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
      style={{
        backgroundColor: snapshot.enabled ? 'var(--accent-soft)' : 'var(--bg-elevated)',
        color: snapshot.enabled ? 'var(--accent)' : 'var(--text-muted)',
      }}
    >
      {snapshot.enabled ? 'Active' : 'Off'}
    </span>
  );

  const bodyPanel = (
    <div
      className="rounded-xl p-3 space-y-2.5 border text-xs"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              High-Frequency Telemetry Monitor
            </p>
            {hideHeader && statusPill}
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Zero overhead when off. Separates network, MSE, AudioContext, and UI jank.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={snapshot.enabled}
          data-testid="playback-diagnostics-toggle-btn"
          onClick={handleToggleEnabled}
          className="px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 transition-colors"
          style={
            snapshot.enabled
              ? {
                  backgroundColor: 'var(--button-primary-bg)',
                  color: 'var(--button-primary-text)',
                }
              : {
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-default)',
                }
          }
        >
          {snapshot.enabled ? 'Enabled' : 'Enable'}
        </button>
      </div>

      <div
        className="rounded-lg px-2.5 py-2 border flex items-center justify-between gap-2"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-default)',
        }}
      >
        <span style={{ color: 'var(--text-muted)' }}>Bottleneck Attribution</span>
        <span
          data-testid="playback-diagnostics-attribution"
          className="font-semibold"
          style={{ color: isHealthy ? 'var(--accent)' : 'var(--danger)' }}
        >
          {primaryLabel}
        </span>
      </div>

      <div
        className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums"
        style={{ color: 'var(--text-secondary)' }}
      >
        <span>Audio Graph: {snapshot.audio.audioGraphMode}</span>
        <span>Ctx: {snapshot.audio.audioContextState}</span>
        <span>Runway: {snapshot.mse.bufferRunwaySec.toFixed(2)}s</span>
        <span>Appends: {snapshot.mse.appendCount}</span>
        <span>Frag p95: {snapshot.mse.fragmentIntervalMs.p95}ms</span>
        <span>Frag Max: {snapshot.mse.fragmentIntervalMs.max}ms</span>
        <span>Long Tasks: {snapshot.performance.longTaskCount}</span>
        <span>LRC Div: {snapshot.performance.maxLrcAudioDivergenceSec.toFixed(2)}s</span>
        <span>UI Full: {snapshot.performance.uiRenderCounts.FullPlayer}</span>
        <span>UI LRC: {snapshot.performance.uiRenderCounts.LyricsViewer}</span>
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        <button
          type="button"
          data-testid="playback-diagnostics-mark-stutter-btn"
          onClick={handleMarkStutter}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <Flag className="w-3 h-3" />
          Mark Stutter
        </button>
        <button
          type="button"
          data-testid="playback-diagnostics-copy-btn"
          onClick={() => void handleCopyJson()}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <Copy className="w-3 h-3" />
          {copied ? 'Copied' : 'Copy JSON'}
        </button>
        <button
          type="button"
          data-testid="playback-diagnostics-reset-btn"
          onClick={handleReset}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          <RotateCcw className="w-3 h-3" />
          Reset
        </button>
      </div>
    </div>
  );

  if (hideHeader) {
    return (
      <section data-testid="playback-diagnostics-card" className="space-y-3">
        {bodyPanel}
      </section>
    );
  }

  return (
    <section
      data-testid="playback-diagnostics-card"
      className="pt-2 border-t border-dashed space-y-2.5"
      style={{ borderColor: 'var(--border-default)' }}
    >
      <button
        type="button"
        data-testid="playback-diagnostics-expand-btn"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between text-left text-xs font-medium py-1"
        style={{ color: 'var(--text-secondary)' }}
      >
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          <span>Playback Diagnostics</span>
          {statusPill}
        </div>
        {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>

      {expanded && bodyPanel}
    </section>
  );
};
