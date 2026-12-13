import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Sliders,
  Upload,
} from 'lucide-react';
import {
  adminEqApi,
  type EqPresetCategory,
  type PublicEqPresetDto,
} from '../../api/eq.api';
import { useUiStore } from '../../stores/ui.store';
import { buildDefaultGraphic10Bands } from '../../types/eq.types';
import type { AdminSectionProps } from './admin-navigation';

export const AdminEqPresetsSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [presets, setPresets] = useState<PublicEqPresetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft' | 'retired'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  // Create / Import form state
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<EqPresetCategory>('general');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [sourceName, setSourceName] = useState('Afterhours Curated');
  const [sourceUrl, setSourceUrl] = useState('');
  const [licenseName, setLicenseName] = useState('CC0-1.0');
  const [preampDb, setPreampDb] = useState('0');
  const [parametricText, setParametricText] = useState('');
  const [publishNow, setPublishNow] = useState(true);

  const loadPresets = useCallback(async () => {
    setLoading(true);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const list = await adminEqApi.listAllPresets({
        search: search.trim() || undefined,
        status: statusFilter,
      });
      setPresets(list);
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load EQ presets';
      addToast({ type: 'error', message: msg });
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, addToast, onRefreshStateChange]);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadPresets();
    }
  }, [refreshToken, loadPresets]);

  const handleCreate = async () => {
    if (name.trim().length < 2) {
      addToast({ type: 'error', message: 'Preset name must be at least 2 characters.' });
      return;
    }
    try {
      await adminEqApi.createPreset({
        name: name.trim(),
        category,
        mode: 'graphic10',
        brand: brand.trim() || null,
        model: model.trim() || null,
        sourceName: sourceName.trim() || null,
        sourceUrl: sourceUrl.trim() || null,
        licenseName: licenseName.trim() || null,
        preampDb: Number(preampDb) || 0,
        bands: buildDefaultGraphic10Bands(),
        isPublished: publishNow,
      });
      setShowCreate(false);
      setName('');
      addToast({ type: 'success', message: 'Created EQ preset.' });
      await loadPresets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create preset';
      addToast({ type: 'error', message: msg });
    }
  };

  const handleImportParametric = async () => {
    if (name.trim().length < 2 || !sourceName.trim() || !licenseName.trim()) {
      addToast({
        type: 'error',
        message: 'Name, Source Name, and License Name are required for parametric import.',
      });
      return;
    }
    try {
      await adminEqApi.importParametricText({
        name: name.trim(),
        category,
        brand: brand.trim() || null,
        model: model.trim() || null,
        sourceName: sourceName.trim(),
        sourceUrl: sourceUrl.trim() || null,
        licenseName: licenseName.trim(),
        parametricText,
        isPublished: publishNow,
      });
      setShowImport(false);
      setName('');
      setParametricText('');
      addToast({ type: 'success', message: 'Imported parametric EQ preset.' });
      await loadPresets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to import parametric preset';
      addToast({ type: 'error', message: msg });
    }
  };

  const handleAction = async (id: string, action: 'publish' | 'unpublish' | 'retire') => {
    setBusyId(id);
    try {
      if (action === 'publish') await adminEqApi.publishPreset(id);
      if (action === 'unpublish') await adminEqApi.unpublishPreset(id);
      if (action === 'retire') await adminEqApi.retirePreset(id);
      addToast({ type: 'success', message: `Preset ${action}ed.` });
      await loadPresets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to ${action} preset`;
      addToast({ type: 'error', message: msg });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-eq-presets-section">
      <div className="theme-card p-4 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sliders className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <div className="min-w-0">
              <h2 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                EQ Presets &amp; Parametric Profiles
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Public presets, provenance, publishing lifecycle &amp; AutoEQ imports
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="admin-eq-new-btn"
              onClick={() => {
                setShowImport(false);
                setShowCreate((v) => !v);
              }}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              <Plus className="w-3.5 h-3.5" /> New Preset
            </button>
            <button
              type="button"
              data-testid="admin-eq-import-btn"
              onClick={() => {
                setShowCreate(false);
                setShowImport((v) => !v);
              }}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                borderColor: 'var(--border-default)',
              }}
            >
              <Upload className="w-3.5 h-3.5" /> Import Parametric
            </button>
            {!hideSectionHeader && (
              <button
                type="button"
                onClick={() => void loadPresets()}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl text-xs font-semibold border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                  borderColor: 'var(--border-default)',
                }}
              >
                <RefreshCw className="w-3.5 h-3.5" /> Refresh
              </button>
            )}
          </div>
        </div>

        {(showCreate || showImport) && (
          <div
            className="p-4 rounded-xl mb-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}
          >
            <h3 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
              {showImport ? 'Import AutoEQ / EqualizerAPO Parametric Text' : 'Create 10-Band Preset'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
              <input
                type="text"
                placeholder="Preset Name *"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as EqPresetCategory)}
                className="px-3 py-2 rounded-lg outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              >
                <option value="general">General</option>
                <option value="headphone">Headphone</option>
                <option value="iem">IEM</option>
                <option value="speaker">Speaker</option>
              </select>
              <input
                type="text"
                placeholder="Brand (optional)"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              <input
                type="text"
                placeholder="Model (optional)"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              <input
                type="text"
                placeholder="Source Name (provenance) *"
                value={sourceName}
                onChange={(e) => setSourceName(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              <input
                type="text"
                placeholder="License (e.g. CC0-1.0, MIT) *"
                value={licenseName}
                onChange={(e) => setLicenseName(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              <input
                type="url"
                placeholder="Source URL (https://...)"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none md:col-span-2"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
              {!showImport && (
                <input
                  type="number"
                  step={0.5}
                  min={-18}
                  max={18}
                  placeholder="Preamp dB"
                  value={preampDb}
                  onChange={(e) => setPreampDb(e.target.value)}
                  className="px-3 py-2 rounded-lg outline-none"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                />
              )}
            </div>

            {showImport && (
              <textarea
                rows={5}
                value={parametricText}
                onChange={(e) => setParametricText(e.target.value)}
                placeholder={'Preamp: -6.2 dB\nFilter 1: ON LSC Fc 105 Hz Gain 4.1 dB Q 0.70'}
                className="w-full p-3 rounded-lg text-xs font-mono outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
            )}

            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={publishNow}
                  onChange={(e) => setPublishNow(e.target.checked)}
                />
                Publish immediately to public catalog
              </label>
              <button
                type="button"
                onClick={() => void (showImport ? handleImportParametric() : handleCreate())}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                {showImport ? 'Import Preset' : 'Create Preset'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search presets by name, slug, brand, model..."
            className="px-3 py-2 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          />
          <select
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as 'all' | 'published' | 'draft' | 'retired')
            }
            className="px-3 py-2 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            <option value="all">All Statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="retired">Retired</option>
          </select>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
          </div>
        ) : (
          <>
            {/* Mobile Stacked Preset Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {presets.map((p) => (
                <div key={`card-${p.id}`} data-testid={`admin-eq-card-${p.slug}`} className="py-3 space-y-2 text-xs min-w-0">
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {p.name}
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {p.mode} · {p.category} · {p.bandsJson?.length ?? 0} bands
                      </div>
                    </div>
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0"
                      style={{
                        backgroundColor: p.isRetired
                          ? 'rgba(107,114,128,0.2)'
                          : p.isPublished
                            ? 'rgba(16,185,129,0.16)'
                            : 'rgba(245,158,11,0.16)',
                        color: p.isRetired ? '#9ca3af' : p.isPublished ? '#34d399' : '#fbbf24',
                      }}
                    >
                      {p.isRetired ? 'Retired' : p.isPublished ? 'Published' : 'Draft'}
                    </span>
                  </div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                    {p.sourceName || '—'} ({p.licenseName || '—'})
                  </div>
                  {!p.isRetired && (
                    <div className="flex flex-wrap gap-2">
                      {!p.isPublished && (
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => void handleAction(p.id, 'publish')}
                          className="min-h-[40px] inline-flex items-center gap-1 px-3 rounded-xl text-xs font-semibold"
                          style={{ backgroundColor: '#059669', color: '#fff' }}
                        >
                          <CheckCircle2 className="w-3 h-3" /> Publish
                        </button>
                      )}
                      {p.isPublished && (
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => void handleAction(p.id, 'unpublish')}
                          className="min-h-[40px] inline-flex items-center gap-1 px-3 rounded-xl text-xs font-semibold border"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', borderColor: 'var(--border-default)' }}
                        >
                          <EyeOff className="w-3 h-3" /> Unpublish
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => void handleAction(p.id, 'retire')}
                        className="min-h-[40px] inline-flex items-center gap-1 px-3 rounded-xl text-xs font-semibold"
                        style={{ backgroundColor: 'rgba(239,68,68,0.16)', color: '#f87171' }}
                      >
                        <Archive className="w-3 h-3" /> Retire
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-default)' }}>
                    <th className="py-2 pr-3 font-semibold">Preset</th>
                    <th className="py-2 pr-3 font-semibold">Mode / Category</th>
                    <th className="py-2 pr-3 font-semibold">Provenance</th>
                    <th className="py-2 pr-3 font-semibold">Status</th>
                    <th className="py-2 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {presets.map((p) => (
                    <tr
                      key={p.id}
                      data-testid={`admin-eq-row-${p.slug}`}
                      style={{ borderBottom: '1px solid var(--border-default)' }}
                    >
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {p.name}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {p.slug} · v{p.version} · preamp {p.preampDb} dB ({p.bandsJson?.length ?? 0} bands)
                        </div>
                      </td>
                      <td className="py-2.5 pr-3" style={{ color: 'var(--text-secondary)' }}>
                        {p.mode} · {p.category}
                      </td>
                      <td className="py-2.5 pr-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {p.sourceName || '—'} ({p.licenseName || '—'})
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                          style={{
                            backgroundColor: p.isRetired
                              ? 'rgba(107,114,128,0.2)'
                              : p.isPublished
                                ? 'rgba(16,185,129,0.16)'
                                : 'rgba(245,158,11,0.16)',
                            color: p.isRetired ? '#9ca3af' : p.isPublished ? '#34d399' : '#fbbf24',
                          }}
                        >
                          {p.isRetired ? 'Retired' : p.isPublished ? 'Published' : 'Draft'}
                        </span>
                      </td>
                      <td className="py-2.5 text-right space-x-1.5">
                        {!p.isRetired && !p.isPublished && (
                          <button
                            type="button"
                            disabled={busyId === p.id}
                            onClick={() => void handleAction(p.id, 'publish')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold"
                            style={{ backgroundColor: '#059669', color: '#fff' }}
                          >
                            <CheckCircle2 className="w-3 h-3" /> Publish
                          </button>
                        )}
                        {!p.isRetired && p.isPublished && (
                          <button
                            type="button"
                            disabled={busyId === p.id}
                            onClick={() => void handleAction(p.id, 'unpublish')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', borderColor: 'var(--border-default)' }}
                          >
                            <EyeOff className="w-3 h-3" /> Unpublish
                          </button>
                        )}
                        {!p.isRetired && (
                          <button
                            type="button"
                            disabled={busyId === p.id}
                            onClick={() => void handleAction(p.id, 'retire')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold"
                            style={{ backgroundColor: 'rgba(239,68,68,0.16)', color: '#f87171' }}
                          >
                            <Archive className="w-3 h-3" /> Retire
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
