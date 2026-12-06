/**
 * EqualizerPanel Component — Part 5 Web Audio EQ System
 * - 10-Band Graphic EQ (31.5Hz .. 16kHz) & Parametric EQ (up to 16 filters)
 * - Preamp + Automatic Headroom / Clipping Protection (Requested vs Effective Preamp)
 * - DB-backed Public Preset Catalog, User Custom Presets, Favorites, and Local-Only Jam Isolation
 */

import React, { useMemo, useState } from 'react';
import {
  AudioLines,
  BookmarkPlus,
  Check,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Star,
  Trash2,
  Volume2,
} from 'lucide-react';
import { useEqualizer } from '../../hooks/use-equalizer';
import { useAuthStore } from '../../stores/auth.store';
import { useUiStore } from '../../stores/ui.store';
import type { EqFilterType } from '../../types/eq.types';

const FILTER_TYPES: Array<{ value: EqFilterType; label: string }> = [
  { value: 'peaking', label: 'Peaking' },
  { value: 'lowshelf', label: 'Low Shelf' },
  { value: 'highshelf', label: 'High Shelf' },
  { value: 'lowpass', label: 'Low Pass' },
  { value: 'highpass', label: 'High Pass' },
  { value: 'notch', label: 'Notch' },
];

function formatFreq(freq: number): string {
  if (freq >= 1000) {
    const khz = freq / 1000;
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1)}k`;
  }
  return `${Math.round(freq)}`;
}

export const EqualizerPanel: React.FC = () => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const { addToast } = useUiStore();
  const {
    eqEnabled,
    mode,
    activePresetId,
    activePresetName,
    preampDb,
    effectivePreampDb,
    headroomReductionDb,
    autoHeadroom,
    bands,
    bassBoostEnabled,
    normalizationEnabled,
    monoEnabled,
    presets,
    publicPresets,
    userPresets,
    favorites,
    setPreset,
    selectPublicPreset,
    selectUserPreset,
    saveAsCustomPreset,
    deleteCustomPreset,
    toggleFavorite,
    persistCurrentToServer,
    setMode,
    setPreampDb,
    setAutoHeadroom,
    updateBand,
    addParametricBand,
    removeParametricBand,
    setEQEnabled,
    setBassBoost,
    setNormalization,
    setMono,
    resetToFlat,
  } = useEqualizer();

  const [presetSearch, setPresetSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [saveName, setSaveName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);

  const favoriteSet = useMemo(() => {
    const s = new Set<string>();
    for (const f of favorites) {
      s.add(`${f.presetType}:${f.presetId}`);
    }
    return s;
  }, [favorites]);

  const filteredPublic = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    return publicPresets.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.brand || '').toLowerCase().includes(q) ||
        (p.model || '').toLowerCase().includes(q)
      );
    });
  }, [publicPresets, presetSearch, categoryFilter]);

  const handleSaveCustom = async () => {
    const trimmed = saveName.trim();
    if (!trimmed) {
      addToast({ type: 'error', message: 'Enter a preset name first.' });
      return;
    }
    setSavingPreset(true);
    try {
      await saveAsCustomPreset(trimmed);
      setSaveName('');
      addToast({ type: 'success', message: `Saved custom preset "${trimmed}".` });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save preset';
      addToast({ type: 'error', message: msg });
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <div className="w-full theme-card p-4 sm:p-5 flex flex-col gap-4 max-w-lg mx-auto" data-testid="eq-panel">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <Sliders className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-sm tracking-wide" style={{ color: 'var(--text-primary)' }}>
                Equalizer
              </h3>
              <span
                className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                title="EQ is processed locally in your browser and never alters other Twin participants"
              >
                Local Device
              </span>
            </div>
            <span className="text-[11px] block" style={{ color: 'var(--text-muted)' }}>
              Active:{' '}
              <span className="font-medium" style={{ color: 'var(--accent)' }}>
                {activePresetName || 'Custom'}
              </span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="eq-enable-toggle"
            onClick={() => {
              setEQEnabled(!eqEnabled);
              void persistCurrentToServer();
            }}
            className="px-3 py-1.5 rounded-full text-xs font-semibold transition-all"
            style={
              eqEnabled
                ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-default)',
                  }
            }
          >
            {eqEnabled ? 'EQ On' : 'Bypassed'}
          </button>
          <button
            type="button"
            data-testid="eq-reset-flat"
            onClick={() => {
              resetToFlat();
              void persistCurrentToServer();
            }}
            title="Reset to Flat"
            className="p-1.5 rounded-full transition-colors"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-2 gap-2 p-1 rounded-xl" style={{ backgroundColor: 'var(--bg-elevated)' }}>
        <button
          type="button"
          data-testid="eq-mode-graphic10"
          onClick={() => setMode('graphic10')}
          className="py-1.5 rounded-lg text-xs font-semibold transition-all"
          style={
            mode === 'graphic10'
              ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
              : { color: 'var(--text-secondary)' }
          }
        >
          10-Band Graphic
        </button>
        <button
          type="button"
          data-testid="eq-mode-parametric"
          onClick={() => setMode('parametric')}
          className="py-1.5 rounded-lg text-xs font-semibold transition-all"
          style={
            mode === 'parametric'
              ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
              : { color: 'var(--text-secondary)' }
          }
        >
          Parametric ({bands.length})
        </button>
      </div>

      {/* Preamp & Auto Headroom Protection */}
      <div
        className="p-3 rounded-xl space-y-2"
        style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            Preamp Gain
          </span>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px]" data-testid="eq-preamp-readout" style={{ color: 'var(--text-secondary)' }}>
              Req {preampDb >= 0 ? `+${preampDb.toFixed(1)}` : preampDb.toFixed(1)} dB · Eff{' '}
              <strong style={{ color: headroomReductionDb > 0 ? '#34d399' : 'var(--text-primary)' }}>
                {effectivePreampDb >= 0 ? `+${effectivePreampDb.toFixed(1)}` : effectivePreampDb.toFixed(1)} dB
              </strong>
            </span>
          </div>
        </div>
        <input
          type="range"
          data-testid="eq-preamp-slider"
          min={-18}
          max={18}
          step={0.5}
          value={preampDb}
          onChange={(e) => setPreampDb(Number(e.target.value))}
          className="w-full accent-[var(--accent)]"
        />
        <div className="flex items-center justify-between text-[11px]">
          <button
            type="button"
            data-testid="eq-auto-headroom-toggle"
            onClick={() => setAutoHeadroom(!autoHeadroom)}
            className="inline-flex items-center gap-1.5 font-medium"
            style={{ color: autoHeadroom ? '#34d399' : 'var(--text-muted)' }}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Auto Headroom {autoHeadroom ? 'Protected' : 'Off'}
          </button>
          {headroomReductionDb > 0 && (
            <span style={{ color: '#34d399' }}>
              -{headroomReductionDb.toFixed(1)} dB anti-clipping trim
            </span>
          )}
        </div>
      </div>

      {/* Band Sliders (10-band Graphic OR Parametric) */}
      {mode === 'graphic10' ? (
        <div
          className="p-3 rounded-xl grid grid-cols-5 sm:grid-cols-10 gap-2"
          style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
          data-testid="eq-graphic10-bands"
        >
          {bands.slice(0, 10).map((band, idx) => (
            <div key={`${band.frequency}-${idx}`} className="flex flex-col items-center gap-1.5">
              <span className="text-[10px] font-mono" style={{ color: 'var(--text-secondary)' }}>
                {band.gainDb > 0 ? `+${band.gainDb.toFixed(0)}` : band.gainDb.toFixed(0)}
              </span>
              <input
                type="range"
                aria-label={`${formatFreq(band.frequency)} Hz`}
                min={-12}
                max={12}
                step={0.5}
                value={band.gainDb}
                disabled={!eqEnabled}
                onChange={(e) => updateBand(idx, { gainDb: Number(e.target.value) })}
                className="h-24 w-2 accent-[var(--accent)] cursor-pointer"
                style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
              />
              <span className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                {formatFreq(band.frequency)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2" data-testid="eq-parametric-bands">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              Parametric Filters
            </span>
            <button
              type="button"
              data-testid="eq-add-parametric-band"
              onClick={addParametricBand}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              <Plus className="w-3 h-3" /> Add Band
            </button>
          </div>
          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {bands.map((band, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded-xl grid grid-cols-12 gap-2 items-center text-[11px]"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
              >
                <select
                  value={band.type}
                  onChange={(e) => updateBand(idx, { type: e.target.value as EqFilterType })}
                  className="col-span-4 px-1.5 py-1 rounded-lg outline-none"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  {FILTER_TYPES.map((ft) => (
                    <option key={ft.value} value={ft.value}>
                      {ft.label}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={20}
                  max={20000}
                  value={band.frequency}
                  onChange={(e) => updateBand(idx, { frequency: Number(e.target.value) })}
                  className="col-span-3 px-1.5 py-1 rounded-lg font-mono outline-none"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  title="Frequency (Hz)"
                />
                <input
                  type="number"
                  min={-18}
                  max={18}
                  step={0.5}
                  value={band.gainDb}
                  onChange={(e) => updateBand(idx, { gainDb: Number(e.target.value) })}
                  className="col-span-2 px-1.5 py-1 rounded-lg font-mono outline-none"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  title="Gain (dB)"
                />
                <input
                  type="number"
                  min={0.1}
                  max={18}
                  step={0.1}
                  value={band.q}
                  onChange={(e) => updateBand(idx, { q: Number(e.target.value) })}
                  className="col-span-2 px-1.5 py-1 rounded-lg font-mono outline-none"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  title="Q Factor"
                />
                <button
                  type="button"
                  disabled={bands.length <= 1}
                  onClick={() => removeParametricBand(idx)}
                  className="col-span-1 flex justify-center text-red-400 disabled:opacity-30"
                  title="Remove band"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Public & User Preset Catalog */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={presetSearch}
            onChange={(e) => setPresetSearch(e.target.value)}
            placeholder="Search presets or headphone models..."
            className="flex-1 px-3 py-1.5 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
          />
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <option value="all">All</option>
            <option value="general">General</option>
            <option value="headphone">Headphone</option>
            <option value="iem">IEM</option>
            <option value="speaker">Speaker</option>
          </select>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {filteredPublic.length > 0
            ? filteredPublic.map((p) => {
                const isFav = favoriteSet.has(`public:${p.id}`);
                const isActive = activePresetId === p.id;
                return (
                  <div
                    key={p.id}
                    className="shrink-0 flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold"
                    style={
                      isActive
                        ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                        : {
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-subtle)',
                          }
                    }
                  >
                    <button type="button" onClick={() => void selectPublicPreset(p)}>
                      {p.name}
                    </button>
                    {isAuthenticated && (
                      <button
                        type="button"
                        onClick={() => void toggleFavorite('public', p.id)}
                        aria-label={`Favorite ${p.name}`}
                        className="opacity-80 hover:opacity-100"
                      >
                        <Star className={`w-3 h-3 ${isFav ? 'fill-current' : ''}`} />
                      </button>
                    )}
                  </div>
                );
              })
            : presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreset(p.id)}
                  className="shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold"
                  style={
                    activePresetId === p.id
                      ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                      : {
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                        }
                  }
                >
                  {p.name}
                </button>
              ))}
        </div>

        {userPresets.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {userPresets.map((up) => (
              <div
                key={up.id}
                className="shrink-0 flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold"
                style={
                  activePresetId === up.id
                    ? { backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }
                    : {
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }
                }
              >
                <button type="button" onClick={() => void selectUserPreset(up)}>
                  {up.name}
                </button>
                <button
                  type="button"
                  onClick={() => void deleteCustomPreset(up.id)}
                  aria-label={`Delete ${up.name}`}
                  className="opacity-70 hover:opacity-100"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Save Custom Preset */}
      {isAuthenticated && (
        <div className="flex items-center gap-2">
          <input
            type="text"
            data-testid="eq-save-preset-name"
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            placeholder="Save current curve as..."
            className="flex-1 px-3 py-1.5 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
          />
          <button
            type="button"
            data-testid="eq-save-preset-btn"
            disabled={savingPreset}
            onClick={() => void handleSaveCustom()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            Save
          </button>
        </div>
      )}

      {/* DSP Enhancement Toggles */}
      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <button
          type="button"
          onClick={() => setBassBoost(!bassBoostEnabled)}
          className="flex items-center justify-center gap-1.5 py-2 rounded-xl font-semibold"
          style={
            bassBoostEnabled
              ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
              : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
          }
        >
          <Sparkles className="w-3.5 h-3.5" />
          Bass+
        </button>
        <button
          type="button"
          onClick={() => setNormalization(!normalizationEnabled)}
          className="flex items-center justify-center gap-1.5 py-2 rounded-xl font-semibold"
          style={
            normalizationEnabled
              ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
              : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
          }
        >
          <Volume2 className="w-3.5 h-3.5" />
          Normalize
          {normalizationEnabled && <Check className="w-3 h-3" />}
        </button>
        <button
          type="button"
          onClick={() => setMono(!monoEnabled)}
          className="flex items-center justify-center gap-1.5 py-2 rounded-xl font-semibold"
          style={
            monoEnabled
              ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--accent)' }
              : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
          }
        >
          <AudioLines className="w-3.5 h-3.5" />
          Mono
        </button>
      </div>
    </div>
  );
};
