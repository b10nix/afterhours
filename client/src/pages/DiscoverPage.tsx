import { useEffect, useState, FC } from 'react';
import { RefreshCw } from 'lucide-react';
import { discoveryApi, DiscoveryViewDto } from '../api/discovery.api';
import { DiscoveryView } from '../components/discovery/DiscoveryView';

export const DiscoverPage: FC = () => {
  const [view, setView] = useState<DiscoveryViewDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDiscovery = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await discoveryApi.getPublicDiscovery();
      setView(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to load Discovery.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadDiscovery();
  }, []);

  return (
    <div className="space-y-6 pb-8 animate-in fade-in duration-300 min-w-0">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1
            className="text-2xl sm:text-3xl font-bold font-editorial-display tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Discover
          </h1>
          <p className="text-xs sm:text-sm mt-0.5" style={{ color: 'var(--text-secondary)' }}>
            Trending songs and albums curated for Afterhours
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDiscovery()}
          className="p-2 rounded-full transition-colors hover:bg-[var(--bg-elevated)]"
          style={{ color: 'var(--text-secondary)' }}
          title="Refresh Discovery"
          aria-label="Refresh Discovery"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isLoading && !view ? (
        <div className="space-y-3 animate-pulse">
          <div className="h-44 rounded-2xl" style={{ backgroundColor: 'var(--bg-surface)' }} />
          <div className="h-44 rounded-2xl" style={{ backgroundColor: 'var(--bg-surface)' }} />
        </div>
      ) : error ? (
        <div className="theme-card-soft p-6 text-center space-y-2">
          <p className="text-sm font-medium" style={{ color: 'var(--danger)' }}>
            {error}
          </p>
          <button
            type="button"
            onClick={() => void loadDiscovery()}
            className="theme-btn-primary px-4 py-1.5 rounded-full text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      ) : view ? (
        <DiscoveryView view={view} />
      ) : null}
    </div>
  );
};

export default DiscoverPage;
