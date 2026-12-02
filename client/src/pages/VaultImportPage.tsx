import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  UploadCloud,
  FileAudio,
  RefreshCw,
  ArrowLeft,
  Check,
  Search,
  Archive,
} from 'lucide-react';
import { vaultApi } from '../api/vault.api';
import { AdminVaultSection } from '../components/admin/AdminVaultSection';
import { VaultTrackItemDto } from '../types/api.types';
import { useUiStore } from '../stores/ui.store';
import { Button } from '../components/common/Button';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(ms: number): string {
  if (!ms) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

export const VaultImportPage: React.FC = () => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const [vaultTab, setVaultTab] = useState<'telegram' | 'local'>('telegram');

  const [files, setFiles] = useState<VaultTrackItemDto[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filterQuery, setFilterQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isImporting, setIsImporting] = useState(false);

  const loadFiles = async () => {
    setIsLoading(true);
    try {
      const data = await vaultApi.listVaultTracks();
      setFiles(Array.isArray(data) ? data : []);
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to list vault tracks',
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadFiles();
  }, []);

  const toggleSelect = (filename: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(filename)) {
        next.delete(filename);
      } else {
        next.add(filename);
      }
      return next;
    });
  };

  const handleSelectAllUnimported = () => {
    const unimported = files.filter((f) => !f.isImported).map((f) => f.filename);
    setSelected(new Set(unimported));
  };

  const handleClearSelection = () => {
    setSelected(new Set());
  };

  const handleImport = async () => {
    if (selected.size === 0) return;
    setIsImporting(true);
    try {
      const imported = await vaultApi.importVaultTracks(Array.from(selected));
      addToast({
        type: 'success',
        message: `Successfully imported ${imported.length} track(s) into the music catalog.`,
      });
      setSelected(new Set());
      await loadFiles();
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Import failed',
      });
    } finally {
      setIsImporting(false);
    }
  };

  const filteredFiles = files.filter((f) => {
    if (!filterQuery.trim()) return true;
    const q = filterQuery.toLowerCase();
    return (
      f.filename.toLowerCase().includes(q) ||
      f.title?.toLowerCase().includes(q) ||
      f.artist?.toLowerCase().includes(q) ||
      f.album?.toLowerCase().includes(q)
    );
  });

  const totalFiles = files.length;
  const importedCount = files.filter((f) => f.isImported).length;
  const unimportedCount = totalFiles - importedCount;

  return (
    <div className="max-w-6xl mx-auto space-y-5 animate-in fade-in duration-200 min-w-0 pb-16">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => navigate('/admin')}
            className="p-2 rounded-full border shrink-0 transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            title="Back to Admin Console"
            aria-label="Back to Admin Console"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1
              className="text-xl sm:text-2xl font-bold font-editorial-display flex items-center gap-2 truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              <Archive className="w-5 h-5 shrink-0" style={{ color: 'var(--accent)' }} />
              <span>Admin Vault Console</span>
            </h1>
            <p className="text-xs font-editorial-serif mt-0.5 truncate" style={{ color: 'var(--text-secondary)' }}>
              Telegram Vault historical inventory &amp; local disk Vault files
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setVaultTab('telegram')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              vaultTab === 'telegram'
                ? {
                    backgroundColor: 'var(--button-primary-bg)',
                    color: 'var(--button-primary-text)',
                    borderColor: 'var(--button-primary-bg)',
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    borderColor: 'var(--border-default)',
                  }
            }
          >
            Telegram Inventory
          </button>
          <button
            type="button"
            onClick={() => setVaultTab('local')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              vaultTab === 'local'
                ? {
                    backgroundColor: 'var(--button-primary-bg)',
                    color: 'var(--button-primary-text)',
                    borderColor: 'var(--button-primary-bg)',
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    borderColor: 'var(--border-default)',
                  }
            }
          >
            Local Vault Files
          </button>
        </div>
      </div>

      {vaultTab === 'telegram' ? (
        <AdminVaultSection />
      ) : (
        <>
          <div className="flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={loadFiles}
              disabled={isLoading || isImporting}
              leftIcon={<RefreshCw className={`w-3.5 h-3.5 mr-1 ${isLoading ? 'animate-spin' : ''}`} />}
            >
              Refresh Local Files
            </Button>
          </div>

          {/* Stats Cards */}
          <div className="grid grid-cols-3 gap-3">
            <div className="theme-card-soft p-4 flex flex-col justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>Total Files</span>
              <span className="text-2xl font-bold font-mono mt-1" style={{ color: 'var(--text-primary)' }}>{totalFiles}</span>
            </div>
            <div className="theme-card-soft p-4 flex flex-col justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--accent)' }}>Catalog Imported</span>
              <span className="text-2xl font-bold font-mono mt-1" style={{ color: 'var(--accent)' }}>{importedCount}</span>
            </div>
            <div className="theme-card-soft p-4 flex flex-col justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Ready to Ingest</span>
              <span className="text-2xl font-bold font-mono mt-1" style={{ color: 'var(--text-primary)' }}>{unimportedCount}</span>
            </div>
          </div>

          {/* Action Toolbar */}
          <div className="theme-card p-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="Filter files by name, title, artist..."
                className="w-full h-9 pl-9 pr-3 rounded-full text-xs theme-input"
              />
            </div>

            <div className="flex items-center gap-2">
              {unimportedCount > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleSelectAllUnimported}
                  className="text-xs"
                >
                  Select All Unimported
                </Button>
              )}

              {selected.size > 0 && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleClearSelection}
                    className="text-xs"
                  >
                    Clear ({selected.size})
                  </Button>

                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleImport}
                    disabled={isImporting}
                    className="theme-btn-primary font-bold text-xs"
                    leftIcon={<UploadCloud className="w-3.5 h-3.5 mr-1" />}
                  >
                    {isImporting ? 'Importing...' : `Import Selected (${selected.size})`}
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Files Table */}
          <div className="theme-card overflow-hidden">
            {isLoading ? (
              <div className="p-12 text-center text-xs flex items-center justify-center gap-2" style={{ color: 'var(--text-muted)' }}>
                <RefreshCw className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
                <span>Scanning vault audio files...</span>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="p-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No audio files found in vault matching criteria.
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                {filteredFiles.map((file) => {
                  const isChecked = selected.has(file.filename);
                  return (
                    <div
                      key={file.filename}
                      onClick={() => !file.isImported && toggleSelect(file.filename)}
                      className={`flex items-center justify-between p-3.5 sm:p-4 transition-colors gap-3 cursor-pointer ${
                        file.isImported ? 'opacity-70 cursor-default' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isChecked || file.isImported}
                          disabled={file.isImported}
                          onChange={() => toggleSelect(file.filename)}
                          onClick={(e) => e.stopPropagation()}
                          className="rounded w-4 h-4"
                        />

                        <div
                          className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--accent)',
                          }}
                        >
                          <FileAudio className="w-4 h-4" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <h4 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {file.title || file.filename}
                            </h4>
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {file.format}
                            </span>
                          </div>
                          <p className="text-xs truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {file.artist || 'Unknown Artist'} • {file.album || 'Unknown Album'} • {formatBytes(file.sizeBytes)} • {formatDuration(file.durationMs)}
                          </p>
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-2">
                        {file.isImported ? (
                          <span
                            className="px-2.5 py-1 rounded-full text-[11px] font-medium border flex items-center gap-1"
                            style={{
                              backgroundColor: 'var(--bg-active)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--accent)',
                            }}
                          >
                            <Check className="w-3 h-3" />
                            In Catalog
                          </span>
                        ) : (
                          <span
                            className="px-2.5 py-1 rounded-full text-[11px] font-medium border"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            Available
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
