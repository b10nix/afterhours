import { useEffect, useState, FC } from 'react';
import { Link } from 'react-router-dom';
import { Compass, RefreshCw, Search } from 'lucide-react';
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
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Discovery.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadDiscovery();
  }, []);

  const isCompletelyUnpublished =
    Boolean(view) &&
    !view?.isPublished &&
    !view?.isPreview &&
    (view?.trendingSongs.length ?? 0) === 0 &&
    (view?.trendingAlbums.length ?? 0) === 0;

  return (
    <div className="space-y-5 pb-8 animate-in fade-in duration-300 min-w-0">
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="min-w-0">
          <h1
            className="text-2xl sm:text-3xl font-sans font-bold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Discover
          </h1>
          <p className="text-xs sm:text-sm mt-0.5 truncate" style={{ color: 'var(--text-secondary)' }}>
            Curated tracks and albums for late-night listening
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDiscovery()}
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors hover:bg-[var(--bg-elevated)] border shrink-0"
          style={{
            color: 'var(--text-secondary)',
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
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
        <div className="theme-card-soft p-6 text-center space-y-3">
          <p className="text-sm font-medium" style={{ color: 'var(--danger)' }}>
            {error}
          </p>
          <button
            type="button"
            onClick={() => void loadDiscovery()}
            className="theme-btn-primary min-h-[44px] px-5 rounded-full text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      ) : isCompletelyUnpublished ? (
        <div
          data-testid="discovery-unpublished-empty"
          className="theme-card-soft p-6 sm:p-8 text-center space-y-3"
        >
          <Compass className="w-7 h-7 mx-auto" style={{ color: 'var(--accent)' }} />
          <div className="space-y-1 max-w-sm mx-auto">
            <p className="text-base font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Nothing curated on the front page yet
            </p>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Search the catalog directly or browse your playlists and recently played tracks.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Link
              to="/search"
              className="theme-btn-primary min-h-[44px] px-5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Search Catalog</span>
            </Link>
            <Link
              to="/library"
              className="min-h-[44px] px-5 rounded-full text-xs font-semibold inline-flex items-center border"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              Open Library
            </Link>
          </div>
        </div>
      ) : view ? (
        <DiscoveryView view={view} />
      ) : null}
    </div>
  );
};

export default DiscoverPage;
